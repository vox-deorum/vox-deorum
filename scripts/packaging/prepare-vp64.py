"""Stage the live VP64 payload and EUI assets for the Windows installer."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'civ5-dll'))
import build_vd as vd

RELEASES = 'https://github.com/CIVITAS-John/vox-populi/releases/download'
GUIDE = 'docs/developers/distribution/releasing.md#the-pre-built-desktop-bundle'
BINARIES = {vd.DLL: 'sha256', vd.SERVER: 'serverSha256', vd.COMPOSITE: 'compositorSha256'}


def git(folder, *args):
    """Read the checked-out source identity without changing either repository."""
    return subprocess.check_output(['git', '-C', folder, *args], text=True).strip()


def pinned_commit():
    """Require a complete pin that matches a clean civ5-dll checkout."""
    pin = json.loads((ROOT / 'scripts/dll-release-info.json').read_text())
    commit = git(ROOT, 'rev-parse', 'HEAD:civ5-dll')
    if pin['commit'] != commit:
        sys.exit(f'The release pin names civ5-dll {pin["commit"]}, but this checkout uses {commit}. '
                 f'Use a checkout with a matching pin, or a maintainer must publish and pin this revision: {GUIDE}')
    for field in BINARIES.values():
        if not pin.get(field):
            sys.exit(f'The release pin for civ5-dll {commit} needs {field}. '
                     f'A maintainer must publish and pin the desktop bundle: {GUIDE}')
    head = git(vd.SRC, 'rev-parse', 'HEAD')
    if head != commit:
        sys.exit(f'civ5-dll is at {head}, but this checkout needs {commit}. '
                 'Run: git submodule update --init civ5-dll')
    if git(vd.SRC, 'status', '--porcelain', '--untracked-files=normal'):
        sys.exit(f'civ5-dll has local changes. Stash or remove them to install the pinned {commit}.')
    return pin


def release_bundle():
    """Resolve the same desktop binaries for source installs and release packaging."""
    pin = pinned_commit()
    tag = f'vd-x64-{pin["commit"]}'
    root = ROOT / 'scripts/.dll-cache' / tag
    folder = root / 'desktop/bin'
    folder.mkdir(parents=True, exist_ok=True)
    for name, field in BINARIES.items():
        digest = pin[field]
        path = folder / name
        if path.is_file() and vd.sha(path) == digest:
            continue
        url = f'{RELEASES}/{tag}/{name}'
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            incoming = Path(tmp) / name
            result = subprocess.run(['curl.exe', '-fsSL', '--retry', '2', '-o', incoming, url])
            if result.returncode or not incoming.is_file():
                sys.exit(f'Cannot download {name} from release {tag}. Check the connection and that the '
                         f'release has all three binaries, then run again: {GUIDE}')
            if vd.sha(incoming) != digest:
                sys.exit(f'SHA-256 mismatch for {name} from release {tag}. The download does not match the pin. '
                         f'Run again, and if it still differs report the release to a maintainer: {url}')
            incoming.replace(path)
    return root, tag


def metadata(folder, version, tag):
    """Keep the two version fields consumed by the MCP knowledge store."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'version.txt').write_text(version + '\n')
    (folder / 'release-tag.txt').write_text(tag + '\n')


def debug_bundle(package):
    """Build the Debug desktop bundle for a local deployment."""
    root = vd.build(argparse.Namespace(release=False, server=False, dll=False, desktop=True), package)
    for name in BINARIES:
        if not (root / 'desktop/bin' / name).is_file():
            sys.exit(f'The Debug build did not produce {root / "desktop/bin" / name}')
    return root, f'debug-{vd.sha(root / "desktop/bin" / vd.DLL)[:12]}'


def main():
    """Deploy from source or stage the installer with the same VP64 package."""
    parser = argparse.ArgumentParser()
    parser.add_argument('--deploy', action='store_true')
    parser.add_argument('--debug', action='store_true')
    args = parser.parse_args()
    if args.debug and not args.deploy:
        parser.error('--debug requires --deploy')
    if args.deploy:
        vd.require_desktop_game()
    cache = ROOT / 'temp'
    cache.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache) as work:
        stage = Path(work)
        pack = vd.extract_live(stage)
        root, tag = debug_bundle(pack) if args.debug else release_bundle()
        if args.deploy:
            vd.deploy(pack, root, True, None)
            home, _ = vd.install_dirs()
            manifest = json.loads((home / 'MODS' / vd.CP / 'VP64/manifest.json').read_text())
            metadata(ROOT / 'scripts/.dll-cache', manifest['release'].removeprefix('Release-'), tag)
            return
        fallback = vd.SRC / vd.CP / vd.DLL
        vd.live_pack(pack, root, fallback)
        live = pack / 'VP64'
        manifest = json.loads((live / 'manifest.json').read_text())
        checked = [*manifest['files'].items(),
                   *((manifest[key]['file'], manifest[key]['sha256']) for key in ('x64_dll', 'purity'))]
        for name, digest in checked:
            if vd.sha(live / name) != digest:
                sys.exit(f'Incorrect live runtime: {name}')
        bundle = stage / 'bundle'
        bundle.mkdir()
        pack.rename(bundle / 'patch')
        shutil.copy2(fallback, bundle)
        (bundle / 'game/Assets/DLC/Expansion2/Sounds/XML').mkdir(parents=True)
        vd.copy_assets(bundle, bundle / 'game', eui=True)
        maker = '(5) Modpack Maker for VP'
        shutil.copytree(vd.SRC / maker, bundle / 'MODS' / maker,
                        ignore=shutil.ignore_patterns('*.civ5proj', '*.civ5sln', '*.civ5suo'))
        if not (bundle / 'MODS/(5) Vox Deorum/VoxDeorum.modinfo').is_file():
            sys.exit('Missing Vox Deorum mod')
        version = manifest['release'].removeprefix('Release-')
        metadata(bundle / 'metadata', version, tag)
        (bundle / 'version.iss').write_text(
            f'#define VoxPopuliVersion "{version}"\n#define VP64Version "{vd.VERSION}"\n')
        target = cache / 'installer-vp64'
        if target.exists():
            shutil.rmtree(target)
        bundle.rename(target)
        print(f'Staged VP {version}, VP64 {vd.VERSION}, gamecore {manifest["x64_dll"]["sha256"]}, '
              f'server {manifest["files"][vd.SERVER]}, compositor {vd.sha(target / "patch" / vd.COMPOSITE)}')


if __name__ == '__main__':
    main()
