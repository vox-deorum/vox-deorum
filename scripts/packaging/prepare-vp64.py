"""Stage the live VP64 payload and EUI assets for the Windows installer."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'civ5-dll'))
import build_vd as vd
sys.path.insert(0, str(vd.VP / 'proxy/tools'))
import shell_manifest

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
    for field in (*BINARIES.values(), 'bundleSha256'):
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


def release_bundle(pack):
    """Extract the verified VD64 patch in a fresh staging directory."""
    pin = pinned_commit()
    tag = f'vd-x64-{pin["commit"]}'
    folder = ROOT / 'scripts/.dll-cache' / tag
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / vd.BUNDLE
    digest = pin['bundleSha256']
    if not path.is_file() or vd.sha(path) != digest:
        url = f'{RELEASES}/{tag}/{vd.BUNDLE}'
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            incoming = Path(tmp) / vd.BUNDLE
            result = subprocess.run(['curl.exe', '-fsSL', '--retry', '2', '-o', incoming, url])
            if result.returncode or not incoming.is_file():
                sys.exit(f'Cannot download {vd.BUNDLE} from release {tag}. Check the connection and release: {GUIDE}')
            if vd.sha(incoming) != digest:
                sys.exit(f'SHA-256 mismatch for {vd.BUNDLE} from release {tag}. The download does not match the pin. '
                         f'Run again, and if it still differs report the release to a maintainer: {url}')
            incoming.replace(path)
    with zipfile.ZipFile(path) as archive:
        archive.extractall(pack)
    live = pack / 'VP64'
    manifest = json.loads((live / 'manifest.json').read_text(encoding='utf-8'))
    if manifest['built']['fork_commit'] != pin['commit']:
        sys.exit(f'Wrong source revision in {vd.BUNDLE} for {tag}')
    for name in ('vp64helper.exe', 'vpproxy.ini', 'shell_composite.ini', 'VP64/release-options.txt'):
        if not (pack / name).is_file():
            sys.exit(f'Missing {name} in {vd.BUNDLE}')
    for problem in shell_manifest.check(pack):
        sys.exit(f'Incorrect shell manifest: {problem}')
    for entry in (manifest['x64_dll'], manifest['purity']):
        if vd.sha(live / entry['file']) != entry['sha256']:
            sys.exit(f'Incorrect live runtime: {entry["file"]}')
    for name, expected in manifest['files'].items():
        if vd.sha(live / name) != expected:
            sys.exit(f'Incorrect live runtime: {name}')
    for name, actual in ((vd.DLL, manifest['x64_dll']['sha256']), (vd.SERVER, manifest['files'][vd.SERVER]),
                         (vd.COMPOSITE, vd.sha(pack / vd.COMPOSITE))):
        if actual != pin[BINARIES[name]]:
            sys.exit(f'{name} in {vd.BUNDLE} does not match its release pin')
    return manifest, tag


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


def deploy(pack, debug):
    """Refresh a standard install and keep the installer's rollback hashes in sync."""
    home, game = vd.install_dirs()
    if not home or not game or not (game / 'Assets/DLC/Expansion2/Sounds/XML').is_dir():
        sys.exit('Set CIV5_MY_GAMES and CIV5_GAME_DIR to the installed game folders.')
    cp = home / 'MODS' / vd.CP
    fallback = cp / 'CvGameCore_Expansion2_x86.dll'
    record = home / 'VP64/install/record.txt'
    if not (cp / 'VP64/manifest.json').is_file() or not fallback.is_file() or not record.is_file():
        sys.exit(f'Install standard VP64 {vd.VERSION} before deploying: check {cp}')
    lines = record.read_text(encoding='utf-8-sig').splitlines()
    if (f'release\t{vd.VERSION}' not in lines or 'variant\tstd' not in lines or
            lines[-1] != f'end\t{len(lines) - 8}'):
        sys.exit(f'Expected a complete standard VP64 {vd.VERSION} installation: check {record}')
    if debug:
        root, tag = debug_bundle(pack)
        vd.live_pack(pack, root, fallback)
        manifest = json.loads((pack / 'VP64/manifest.json').read_text())
    else:
        manifest, tag = release_bundle(pack)
        check_fallback(fallback, manifest)

    # The proxy is a replacement. Keep its original backup hash; only update the installed hash.
    if (cp / 'vpproxy.ini').is_file():
        (pack / 'vpproxy.ini').unlink()
    installed = {'CP\\' + str(file.relative_to(pack)).replace('/', '\\'): vd.sha(file)
                 for file in pack.rglob('*') if file.is_file()}
    for i, line in enumerate(lines):
        fields = line.split('\t')
        if len(fields) == 4 and fields[0] in ('added', 'replaced') and fields[3] in installed:
            fields[1 if fields[0] == 'added' else 2] = installed[fields[3]]
            lines[i] = '\t'.join(fields)
    shutil.copytree(pack, cp, dirs_exist_ok=True)
    with tempfile.TemporaryDirectory(dir=record.parent) as tmp:
        updated = Path(tmp) / record.name
        updated.write_text('\n'.join(lines) + '\n', encoding='utf-8-sig', newline='\r\n')
        updated.replace(record)
    vd.copy_assets(home, game, (home / 'MODS' / vd.EUI).is_dir())
    metadata(ROOT / 'scripts/.dll-cache', manifest['release'].removeprefix('Release-'), tag)
    print(f'Deployed {tag} to {cp}')


def check_fallback(fallback, manifest):
    """Only install over a stock x86 gamecore accepted by this proxy."""
    if vd.sha(fallback) not in {entry['sha256'] for entry in manifest['x86_dlls']}:
        sys.exit(f'{fallback} does not match the VD64 desktop patch')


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
        if args.deploy:
            deploy(vd.extract_live(stage) if args.debug else stage / 'patch', args.debug)
            return
        bundle = stage / 'bundle'
        manifest, tag = release_bundle(bundle / 'patch')
        fallback = vd.SRC / vd.CP / vd.DLL
        check_fallback(fallback, manifest)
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
