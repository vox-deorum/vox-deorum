"""Exercise installer staging and both source installs against disposable fixtures.

Git, build target selection, live_pack, deployment and asset copying are real. Downloads, the extracted
official package and compiler outputs are faked, so no game, network or toolchain is used.
Run: python -B -m pytest -p no:cacheprovider scripts/tests/test_prepare_vp64.py
"""

import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

import pytest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('prepare_vp64', ROOT / 'scripts/packaging/prepare-vp64.py')
prep = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prep)
vd = prep.vd
from test_build_vd import DESKTOP_BUILD, NEWER_BUILD, write_dx11

RELEASE_BUNDLE = {vd.DLL: b'release gamecore', vd.SERVER: b'release server', vd.COMPOSITE: b'release compositor'}
DEBUG_BUNDLE = {vd.DLL: b'debug gamecore', vd.SERVER: b'debug server', vd.COMPOSITE: b'debug compositor'}
PINNED_PATHS = [[], ['--deploy']]
EUI_MOD = 'MODS/' + vd.EUI


def write(path, content):
    """Create a fixture file and its parents."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(content.encode() if isinstance(content, str) else content)


def git(folder, *args):
    """Run Git on a fixture repository."""
    identity = ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid']
    return subprocess.check_output(['git', '-C', folder, *identity, *args], text=True).strip()


def commit(folder):
    """Commit everything in a fixture repository and return the revision."""
    git(folder, 'add', '-A')
    git(folder, 'commit', '-q', '-m', 'fixture')
    return git(folder, 'rev-parse', 'HEAD')


class Fixture:
    """A parent checkout, an installed game, and the fake network and compiler."""

    def __init__(self, tmp_path, monkeypatch):
        self.monkeypatch = monkeypatch
        self.repo = tmp_path / 'repo'
        self.source = self.repo / 'civ5-dll'
        self.home = tmp_path / 'home'
        self.game = tmp_path / 'game'
        self.cp = self.home / 'MODS' / vd.CP
        self.staged = self.repo / 'temp/installer-vp64'
        self.metadata = self.repo / 'scripts/.dll-cache'
        self.downloads, self.compiles = [], []
        self.build_fails = False

        for name in ('GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'CIV5_MY_GAMES', 'CIV5_GAME_DIR',
                     'C5_RELEASE_TEST_DB'):
            monkeypatch.delenv(name, raising=False)
        monkeypatch.setenv('GIT_CONFIG_GLOBAL', str(tmp_path / 'no-gitconfig'))
        monkeypatch.setenv('GIT_CONFIG_NOSYSTEM', '1')
        monkeypatch.setenv('LOCALAPPDATA', str(tmp_path / 'localappdata'))

        for path in ('VPUI/ui.lua', 'UI_bc1/bc.lua', 'VPUI Text/VPUI_tips_en_us.xml',
                     'Expansion2_VoxPopuli.Civ5Pkg', 'MinorCivSounds_VoxPopuli.xml',
                     f'{vd.CP}/Core.modinfo', f'{vd.CP}/Lua/cp.lua', f'{vd.POPULI}/VP.modinfo',
                     f'{vd.POPULI}/Lua/vp.lua', f'{vd.EUI}/EUI.modinfo', '(4a) Squads for VP/Squads.modinfo',
                     '(5) Modpack Maker for VP/Maker.modinfo'):
            write(self.source / path, path)
        write(self.source / vd.CP / vd.DLL, b'stock x86')
        git(self.source.parent, 'init', '-q', self.source)
        self.commit = commit(self.source)
        write(self.repo / 'civ5-mod/VoxDeorum.modinfo', '<Mod/>')
        shutil.copy2(ROOT / 'civ5-mod/update_md5.py', self.repo / 'civ5-mod')
        write(self.repo / '.gitignore', '/temp\n/scripts/.dll-cache\n')
        git(tmp_path, 'init', '-q', self.repo)
        commit(self.repo)
        self.patch = self.make_package(tmp_path, RELEASE_BUNDLE)
        self.url = f'{prep.RELEASES}/vd-x64-{self.commit}/{vd.BUNDLE}'
        self.publish()

        monkeypatch.setattr(prep, 'ROOT', self.repo)
        monkeypatch.setattr(vd, 'SRC', self.source)
        monkeypatch.setattr(vd, 'OUT', tmp_path / 'out')
        monkeypatch.setattr(vd, 'CACHE', tmp_path / 'out/cache')
        monkeypatch.setattr(vd, 'extract_live', self.official_package)
        self.real_run = subprocess.run
        monkeypatch.setattr(subprocess, 'run', self.run)

    def digest(self, content):
        """Hash fixture bytes the way the pin and manifest do."""
        return vd.hashlib.sha256(content).hexdigest()

    def pin(self, **fields):
        """Write the release pin the way update:dll does."""
        write(self.repo / 'scripts/dll-release-info.json', json.dumps(fields))

    def publish(self):
        """Publish only the ZIP and pin it along with the loose binary hashes."""
        archive = self.patch.parent / vd.BUNDLE
        with zipfile.ZipFile(archive, 'w') as output:
            for path in self.patch.rglob('*'):
                if path.is_file():
                    output.write(path, path.relative_to(self.patch))
        self.published = {self.url: archive.read_bytes()}
        self.pin(commit=self.commit, sha256=self.digest(RELEASE_BUNDLE[vd.DLL]),
                 serverSha256=self.digest(RELEASE_BUNDLE[vd.SERVER]),
                 compositorSha256=self.digest(RELEASE_BUNDLE[vd.COMPOSITE]), bundleSha256=vd.sha(archive))

    def install_game(self, eui=True, build=DESKTOP_BUILD):
        """Add an existing VP64 installation with player settings and a DX11 game."""
        write(self.cp / 'CvGameCore_Expansion2_x86.dll', b'stock x86')
        write(self.cp / 'VP64/manifest.json', '{}')
        write(self.cp / 'vpproxy.ini', 'mode=off')
        write(self.home / 'VP64/install/record.txt',
              f'VP64-INSTALL-RECORD\t1\nrelease\t{vd.VERSION}\nvariant\tstd\nconfig\ti3\nform\tmods\n'
              f'cpdir\tMG\\MODS\\{vd.CP}\nmygames\tfixture\n'
              f'replaced\tbackup\tprevious\tCP\\{vd.DLL}\nadded\tprevious\t-\tCP\\vp64helper.exe\nend\t2\n')
        write(self.home / 'config.ini', 'player settings')
        if eui:
            write(self.home / EUI_MOD / 'EUI.modinfo', 'installed')
        (self.game / 'Assets/DLC/Expansion2/Sounds/XML').mkdir(parents=True)
        write_dx11(self.game / 'CivilizationV_DX11.exe', *build)
        self.monkeypatch.setenv('CIV5_MY_GAMES', str(self.home))
        self.monkeypatch.setenv('CIV5_GAME_DIR', str(self.game))

    def official_package(self, stage):
        """Stand in for the extracted standard VP64 installer."""
        assert '--debug' in sys.argv, 'Release must not fetch upstream VP64'
        return self.make_package(stage, {vd.DLL: b'stock', vd.SERVER: b'stock', vd.COMPOSITE: b'stock'})

    def make_package(self, stage, bundle):
        """Make distinct VD64 and upstream patches with matching manifests."""
        package = stage / 'std'
        live = package / 'VP64'
        source = b'VD' if bundle == RELEASE_BUNDLE else b'stock'
        write(package / vd.DLL, source + b' proxy')
        write(package / 'vp64helper.exe', source + b' helper')
        write(package / 'vpproxy.ini', 'mode=default')
        write(package / 'shell_composite.ini', 'settings')
        write(package / vd.COMPOSITE, bundle[vd.COMPOSITE])
        prep.shell_manifest.write(package / vd.DLL, package / vd.COMPOSITE)
        write(live / 'release-options.txt', 'options')
        core = 'CvGameCore_Expansion2_x64.dll'
        write(live / core, bundle[vd.DLL])
        write(live / 'purity.tsv', f'dll_sha256\t{vd.sha(live / core)}\n')
        files = {vd.SERVER: bundle[vd.SERVER], 'lua51_x64.dll': source + b' Lua',
                 'CvGameDatabase_x64.dll': source + b' database', 'CvLocalization_x64.dll': source + b' localization'}
        for name, content in files.items():
            write(live / name, content)
        write(live / 'manifest.json', json.dumps({
            'release': 'Release-5.5.1', 'built': {'fork_commit': self.commit},
            'x86_dlls': [{'sha256': self.digest(b'stock x86')}],
            'x64_dll': {'file': core, 'sha256': vd.sha(live / core)},
            'files': {name: self.digest(content) for name, content in files.items()},
            'purity': {'file': 'purity.tsv', 'sha256': vd.sha(live / 'purity.tsv')},
        }))
        return package

    def run(self, cmd, *args, **kwargs):
        """Serve downloads and compiler outputs, and pass Git and the mod hash script through."""
        if cmd[0] == 'git' or cmd[1:2] == [self.source.parent / 'civ5-mod/update_md5.py']:
            return self.real_run(cmd, *args, **kwargs)
        if cmd[0] == 'curl.exe':
            url, target = cmd[-1], cmd[cmd.index('-o') + 1]
            self.downloads.append(url.rsplit('/', 1)[1])
            if url not in self.published:
                return subprocess.CompletedProcess(cmd, 22)
            write(target, self.published[url])
            return subprocess.CompletedProcess(cmd, 0)
        if cmd[0] == vd.VP / 'shell/build.cmd':
            self.compiles.append('build.cmd')
            write(Path(kwargs['env']['C5_SHELL_BUILD']) / 'bin' / vd.COMPOSITE, DEBUG_BUNDLE[vd.COMPOSITE])
            return subprocess.CompletedProcess(cmd, 0)
        script = next(Path(part).name for part in cmd if str(part).endswith('.py'))
        assert script in ('build_all.py', 'build_server.py'), cmd
        self.compiles.append(script)
        if self.build_fails:
            raise subprocess.CalledProcessError(1, cmd)
        if script == 'build_server.py':
            standalone = '--standalone-only' in cmd
            for name in (vd.DLL, vd.SERVER):
                write(cmd[cmd.index('--out') + 1] / 'bin' / name, b'standalone' if standalone else DEBUG_BUNDLE[name])
        return subprocess.CompletedProcess(cmd, 0)

    def prepare(self, *flags):
        """Run the script that install.cmd and build-installer.cmd call."""
        self.monkeypatch.setattr(sys, 'argv', ['prepare-vp64.py', *flags])
        prep.main()

    def snapshot(self):
        """Record every installed, staged and metadata file that a rejected run must keep."""
        files = [path for folder in (self.home, self.game, self.staged) for path in folder.rglob('*')]
        files += self.metadata.glob('*.txt')
        return {path: path.read_bytes() for path in files if path.is_file()}

    def check_package(self, pack, bundle):
        """The package holds the given bundle, and its manifest and purity list describe those bytes."""
        manifest = json.loads((pack / 'manifest.json').read_text())
        import shell_manifest
        assert (pack.parent / vd.COMPOSITE).read_bytes() == bundle[vd.COMPOSITE]
        assert not shell_manifest.check(pack.parent)
        assert (pack / vd.SERVER).read_bytes() == bundle[vd.SERVER]
        assert (pack / manifest['x64_dll']['file']).read_bytes() == bundle[vd.DLL]
        assert manifest['files'][vd.SERVER] == self.digest(bundle[vd.SERVER])
        if bundle == RELEASE_BUNDLE:
            for path in self.patch.rglob('*'):
                if path.is_file() and path.name != 'vpproxy.ini':
                    assert (pack.parent / path.relative_to(self.patch)).read_bytes() == path.read_bytes()
        assert manifest['x64_dll']['sha256'] == self.digest(bundle[vd.DLL])
        assert manifest['purity']['sha256'] == self.digest((pack / 'purity.tsv').read_bytes())
        assert f'dll_sha256\t{self.digest(bundle[vd.DLL])}' in (pack / 'purity.tsv').read_text()


@pytest.fixture
def checkout(tmp_path, monkeypatch):
    """Build one isolated checkout per test."""
    return Fixture(tmp_path, monkeypatch)


def check_install(checkout, bundle, tag, eui):
    """A source install refreshes code and assets and keeps the player's settings."""
    checkout.check_package(checkout.cp / 'VP64', bundle)
    assert (checkout.cp / 'vpproxy.ini').read_text() == 'mode=off'
    assert (checkout.cp / 'CvGameCore_Expansion2_x86.dll').read_bytes() == b'stock x86'
    record = (checkout.home / 'VP64/install/record.txt').read_text(encoding='utf-8-sig')
    assert f'replaced\tbackup\t{vd.sha(checkout.cp / vd.DLL)}\tCP\\{vd.DLL}' in record
    assert f'added\t{vd.sha(checkout.cp / "vp64helper.exe")}\t-\tCP\\vp64helper.exe' in record
    assert (checkout.home / 'config.ini').read_text() == 'player settings'
    assert (checkout.home / 'MODS/(5) Vox Deorum/VoxDeorum.modinfo').is_file()
    assert (checkout.game / 'Assets/DLC/VPUI/ui.lua').is_file()
    assert (checkout.game / 'Assets/DLC/UI_bc1/bc.lua').is_file() == eui
    assert (checkout.cp / 'Lua/cp.lua').is_file() != eui
    assert (checkout.metadata / 'version.txt').read_text() == '5.5.1\n'
    assert (checkout.metadata / 'release-tag.txt').read_text() == f'{tag}\n'


@pytest.mark.parametrize('eui', [True, False])
@pytest.mark.parametrize('build', [DESKTOP_BUILD, NEWER_BUILD])
def test_release_install_deploys_the_pinned_bundle_without_compiling(checkout, eui, build):
    """Deploy the verified release on either DX11 build."""
    checkout.install_game(eui, build)
    checkout.prepare('--deploy')
    check_install(checkout, RELEASE_BUNDLE, f'vd-x64-{checkout.commit}', eui)
    assert checkout.compiles == []


def test_staging_prepares_the_installer_without_a_game(checkout):
    checkout.prepare()
    staged = checkout.staged
    checkout.check_package(staged / 'patch/VP64', RELEASE_BUNDLE)
    assert (staged / 'patch/vpproxy.ini').is_file()
    assert (staged / vd.DLL).read_bytes() == b'stock x86'
    for path in (f'{EUI_MOD}/EUI.modinfo', 'MODS/(5) Vox Deorum/VoxDeorum.modinfo',
                 'MODS/(5) Modpack Maker for VP/Maker.modinfo', 'game/Assets/DLC/VPUI/ui.lua',
                 'game/Assets/DLC/UI_bc1/bc.lua', 'game/Assets/DLC/Expansion2/Expansion2.Civ5Pkg',
                 'Text/VPUI_tips_en_us.xml'):
        assert (staged / path).is_file(), path
    assert (staged / 'metadata/version.txt').read_text() == '5.5.1\n'
    assert (staged / 'metadata/release-tag.txt').read_text() == f'vd-x64-{checkout.commit}\n'
    assert '#define VoxPopuliVersion "5.5.1"' in (staged / 'version.iss').read_text()
    assert checkout.compiles == []


@pytest.mark.parametrize('build', [DESKTOP_BUILD, NEWER_BUILD])
def test_debug_install_builds_and_deploys_without_a_pin(checkout, build):
    """Build locally from the original VP64 package on either DX11 build."""
    checkout.pin(commit='0' * 40, sha256='0' * 64)
    checkout.install_game(build=build)
    checkout.prepare('--deploy', '--debug')
    check_install(checkout, DEBUG_BUNDLE, f'debug-{checkout.digest(DEBUG_BUNDLE[vd.DLL])[:12]}', True)
    assert checkout.compiles == ['build_all.py', 'build_server.py', 'build.cmd']
    assert checkout.downloads == []


def test_cache_hits_are_verified_and_repaired(checkout):
    checkout.prepare()
    assert checkout.downloads == [vd.BUNDLE]
    checkout.downloads.clear()
    checkout.prepare()
    assert checkout.downloads == []
    cache = checkout.metadata / f'vd-x64-{checkout.commit}' / vd.BUNDLE
    write(cache, b'corrupt')
    checkout.prepare()
    assert checkout.downloads == [vd.BUNDLE]
    assert cache.read_bytes() == checkout.published[checkout.url]


def unpublish(checkout):
    """Remove the archive from the fake release."""
    checkout.published.clear()
    return vd.BUNDLE


def corrupt(checkout):
    """Serve bytes that do not match the pin."""
    checkout.published[checkout.url] = b'corrupt'
    return vd.BUNDLE


def broken_runtime(checkout):
    """Publish a valid ZIP containing the wrong runtime library."""
    write(checkout.patch / 'VP64/lua51_x64.dll', b'stock Lua')
    checkout.publish()
    return 'lua51_x64.dll'


def mismatched_proxy(checkout):
    """Publish a proxy that does not match its compositor."""
    write(checkout.patch / vd.DLL, b'another proxy')
    checkout.publish()
    return 'proxy'


def legacy_pin(checkout):
    """Simulate the last release with only loose binaries."""
    checkout.pin(commit=checkout.commit, **{field: '0' * 64 for field in prep.BINARIES.values()})
    return 'bundleSha256'


def mismatched_pin(checkout):
    """Pin an unrelated gamecore next to the archive."""
    checkout.pin(commit=checkout.commit, bundleSha256=checkout.digest(checkout.published[checkout.url]),
                 **{field: '0' * 64 for field in prep.BINARIES.values()})
    return vd.DLL


def old_pin(checkout):
    checkout.pin(commit='1' * 40, sha256='0' * 64, serverSha256='0' * 64)
    return checkout.commit


def dll_only_pin(checkout):
    checkout.pin(commit=checkout.commit, sha256=checkout.digest(RELEASE_BUNDLE[vd.DLL]))
    return 'serverSha256'


def modified_source(checkout):
    write(checkout.source / vd.CP / 'Lua/cp.lua', 'local change')
    return checkout.commit


def untracked_source(checkout):
    write(checkout.source / 'untracked.cpp', 'input')
    return checkout.commit


def moved_checkout(checkout):
    write(checkout.source / 'another.lua', 'next')
    commit(checkout.source)
    return checkout.commit


@pytest.mark.parametrize('flags', PINNED_PATHS)
@pytest.mark.parametrize('breaking', [
    unpublish, corrupt, broken_runtime, mismatched_proxy, old_pin, dll_only_pin, legacy_pin, mismatched_pin,
    modified_source, untracked_source, moved_checkout,
])
def test_pinned_paths_stop_before_writing(checkout, flags, breaking):
    checkout.install_game()
    write(checkout.staged / 'previous.txt', 'previous staging')
    write(checkout.metadata / 'release-tag.txt', 'previous\n')
    named = breaking(checkout)
    before = checkout.snapshot()
    with pytest.raises(SystemExit) as stop:
        checkout.prepare(*flags)
    assert named in str(stop.value)
    assert checkout.snapshot() == before


@pytest.mark.parametrize('flags', [['--deploy'], ['--deploy', '--debug']], ids=['release', 'debug'])
@pytest.mark.parametrize('executable', ['missing', 'malformed', 'unknown'])
def test_source_installs_refuse_other_game_builds_before_compiling(checkout, flags, executable):
    checkout.install_game()
    exe = checkout.game / 'CivilizationV_DX11.exe'
    if executable == 'missing':
        exe.unlink()
    elif executable == 'malformed':
        exe.write_bytes(b'not an executable')
    else:
        write_dx11(exe, NEWER_BUILD[0], DESKTOP_BUILD[1])
    before = checkout.snapshot()
    with pytest.raises(SystemExit) as stop:
        checkout.prepare(*flags)
    assert '4390913' in str(stop.value) and '26577625' in str(stop.value)
    assert checkout.compiles == []
    assert checkout.snapshot() == before


@pytest.mark.parametrize('flags', [['--deploy'], ['--deploy', '--debug']], ids=['release', 'debug'])
def test_source_installs_keep_an_incomplete_installation(checkout, flags):
    checkout.install_game()
    (checkout.home / 'VP64/install/record.txt').unlink()
    before = checkout.snapshot()
    with pytest.raises(SystemExit):
        checkout.prepare(*flags)
    assert checkout.snapshot() == before


def test_failed_debug_build_keeps_the_installation(checkout):
    checkout.install_game()
    checkout.build_fails = True
    before = checkout.snapshot()
    with pytest.raises(subprocess.CalledProcessError):
        checkout.prepare('--deploy', '--debug')
    assert checkout.snapshot() == before
