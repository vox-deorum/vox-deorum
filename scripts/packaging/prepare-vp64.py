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


def git(folder, *args):
    """Read the checked-out source identity without changing either repository."""
    return subprocess.check_output(['git', '-C', folder, *args], text=True).strip()


def release_dll():
    """Resolve the same immutable gamecore for source installs and release packaging."""
    pin = json.loads((ROOT / 'scripts/dll-release-info.json').read_text())
    commit = git(ROOT, 'rev-parse', 'HEAD:civ5-dll')
    if pin['commit'] != commit or git(vd.SRC, 'rev-parse', 'HEAD') != commit:
        sys.exit('DLL pin and civ5-dll must match the committed submodule revision.')
    if git(vd.SRC, 'status', '--porcelain', '-uno'):
        sys.exit('Check out clean civ5-dll sources before installing the pinned DLL.')
    tag = f'vd-x64-{commit}'
    url = f'https://github.com/CIVITAS-John/vox-populi/releases/download/{tag}/{vd.DLL}'
    folder = ROOT / 'scripts/.dll-cache' / tag
    folder.mkdir(parents=True, exist_ok=True)
    dll = folder / vd.DLL
    if not dll.is_file() or vd.sha(dll) != pin['sha256']:
        with tempfile.TemporaryDirectory(dir=folder) as tmp:
            incoming = Path(tmp) / vd.DLL
            result = subprocess.run(['curl.exe', '-fsSL', '--retry', '2', '-o', incoming, url])
            if result.returncode:
                sys.exit(f'Cannot download {tag}. Check the connection and confirm the push workflow published the DLL.')
            if vd.sha(incoming) != pin['sha256']:
                sys.exit(f'SHA-256 mismatch: {url}')
            incoming.replace(dll)
    return dll, tag


def metadata(folder, version, tag):
    """Keep the two version fields consumed by the MCP knowledge store."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'version.txt').write_text(version + '\n')
    (folder / 'release-tag.txt').write_text(tag + '\n')


def main():
    """Deploy from source or stage the installer with the same VP64 package."""
    parser = argparse.ArgumentParser()
    parser.add_argument('--deploy', action='store_true')
    parser.add_argument('--debug', action='store_true')
    args = parser.parse_args()
    if args.debug and not args.deploy:
        parser.error('--debug requires --deploy')
    if args.debug:
        dll = vd.build(argparse.Namespace(release=False, server=False, dll=True))
        tag = f'debug-{vd.sha(dll)[:12]}'
    else:
        dll, tag = release_dll()
    if args.deploy:
        vd.OUT.mkdir(parents=True, exist_ok=True)
        vd.deploy(dll, True)
        home, _ = vd.install_dirs()
        manifest = json.loads((home / 'MODS' / vd.CP / 'VP64/manifest.json').read_text())
        metadata(ROOT / 'scripts/.dll-cache', manifest['release'].removeprefix('Release-'), tag)
        return
    cache = ROOT / 'temp'
    cache.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=cache) as work:
        stage = Path(work)
        fallback = vd.SRC / vd.CP / vd.DLL
        pack = vd.live_pack(stage, dll, fallback)
        live = pack / 'VP64'
        manifest = json.loads((live / 'manifest.json').read_text())
        for name, digest in manifest['files'].items():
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
        print(f'Staged VP {version}, VP64 {vd.VERSION}, gamecore {vd.sha(dll)}')


if __name__ == '__main__':
    main()
