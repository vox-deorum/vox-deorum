import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  exportFromCheckout, exportLinuxPackage, publicationLockFile, publishPackage, stagePackage, type ExportSources,
} from '../../../src/portable/export.js';
import {
  gameDataLogFile, gameDataManifestFile, gameDataPointerFile, releaseBin, serverFiles, shippedBuildFiles, strategyFiles,
} from '../../../src/portable/layout.js';
import { loadShippedBuild, validatePackage } from '../../../src/portable/validate.js';
import { main as gameDataCommand } from '../../../src/gamedata/cli.js';
import type { GameDataManifest } from '../../../src/gamedata/store.js';
import { database, prepareExportFixture, put, readTracked, strategies } from '../../helpers/export-fixture.js';
import { installMod, mockDatabaseServer, requiredModIds, writeFixture } from '../../helpers/game-data-install.js';
import { launchMockFixture } from '../../helpers/launch-mock-fixture.mjs';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}));

let base: string;
let sources: ExportSources;
let output: string;

/** List every file below a folder with forward slashes. */
async function files(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
}

/** Staging folders left beside the output. */
async function stagingFolders(): Promise<string[]> {
  const entries = await readdir(dirname(output), { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory() && entry.name.startsWith(`${relative(dirname(output), output)}.staging`))
    .map(entry => entry.name);
}

/** Report whether a path exists. */
const exists = (path: string) => access(path).then(() => true, () => false);

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'vd export '));
  sources = { repo: join(base, 'repo'), gameDir: join(base, 'game'), userDir: join(base, 'user') };
  output = join(base, 'repo', 'scripts', 'dist', 'vox-deorum-linux');
  vi.mocked(spawn).mockReset();
  mockDatabaseServer('success');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

/** Build a complete checkout, game and user folder, with decoys that must not ship. */
async function prepareInputs(): Promise<void> {
  await put(join(output, 'stale.txt'), 'old');
  sources = await prepareExportFixture(base);
}

/** Run one independent exporter process against the prepared fixture. */
async function runContender(commit: string, mode: 'ok' | 'fail' = 'ok'): Promise<{ code: number | null; output: string }> {
  const { spawn: realSpawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const voxAgentsRoot = join(import.meta.dirname, '..', '..', '..');
  const child = launchMockFixture(() => realSpawn(process.execPath, ['--import', 'tsx',
    join(import.meta.dirname, '..', '..', 'helpers', 'export-contender.ts'),
    sources.repo, sources.gameDir, sources.userDir, output, commit, mode], {
    cwd: voxAgentsRoot, stdio: ['ignore', 'pipe', 'pipe'],
  }));
  let text = '';
  child.stdout!.on('data', chunk => { text += String(chunk); });
  child.stderr!.on('data', chunk => { text += String(chunk); });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', resolve);
  });
  return { code, output: text };
}

/** Hold the output publication lock from another process until its stdin ends or it is killed. */
async function holdPublicationLock(): Promise<{ child: ChildProcess; exited: Promise<unknown> }> {
  const { spawn: realSpawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  const script = `const Database = require('better-sqlite3');
const db = new Database(process.env.LOCK_PATH, { timeout: 0 });
db.exec('BEGIN IMMEDIATE');
process.stdout.write('locked\\n');
process.stdin.resume();
process.stdin.on('end', () => { db.exec('ROLLBACK'); db.close(); process.exit(0); });`;
  const child = launchMockFixture(() => realSpawn(process.execPath, ['-e', script], {
    cwd: join(import.meta.dirname, '..', '..', '..'),
    env: { ...process.env, LOCK_PATH: publicationLockFile(output) },
    stdio: ['pipe', 'pipe', 'pipe'],
  }));
  const exited = new Promise(resolve => child.once('exit', resolve));
  await new Promise<void>((resolve, reject) => {
    let text = '';
    child.stdout!.on('data', chunk => { text += String(chunk); if (text.includes('locked')) resolve(); });
    child.stderr!.on('data', chunk => { text += String(chunk); });
    void exited.then(() => reject(new Error(`The lock holder exited early:\n${text}`)));
  });
  return { child, exited };
}

/** Whether a promise is still pending after several publication lock retries. */
async function stillPending(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 800));
  return !settled;
}

describe('exportLinuxPackage', () => {
  it('names each missing prerequisite with the command that fixes it', async () => {
    const problems = await exportLinuxPackage(sources, output, readTracked);
    const text = problems.map(entry => `${entry.problem} => ${entry.fix}`).join('\n');
    expect(text).toMatch(/VP64Server\.exe => cd civ5-dll; \.\\build_vd\.cmd --release/);
    expect(text).toMatch(/strategist[\\/]console\.js => npm install; npm run build:all/);
    expect(text).toMatch(/Assets => Install Civ V and Vox Populi 64-bit/);
    expect(text).toMatch(/manifest\.json => Install Vox Populi 64-bit/);
    expect(await exists(output)).toBe(false);
  });

  it('lists checkout and Release problems together when the game install cannot be found', async () => {
    const noInstall = () => Promise.reject(new Error('installer-folders.txt not found'));
    const problems = await exportFromCheckout(sources.repo, output, noInstall, readTracked);
    const text = problems.map(entry => `${entry.problem} => ${entry.fix}`).join('\n');
    expect(text).toMatch(/installer-folders\.txt not found => Install Vox Populi 64-bit/);
    expect(text).toMatch(/VP64Server\.exe => cd civ5-dll; \.\\build_vd\.cmd --release/);
    expect(text).toMatch(/strategist[\\/]console\.js => npm install; npm run build:all/);
    expect(text).toMatch(/flavors\.json => git checkout HEAD -- mcp-server\/docs\/strategies\/flavors\.json/);
    expect(await exists(output)).toBe(false);
  });

  it('names a missing runtime resource and an uncommitted default before staging', async () => {
    await prepareInputs();
    await rm(join(sources.repo, 'mcp-server', 'docs', 'strategies', 'military.json'));
    await rm(join(sources.repo, 'vox-agents', 'prompts'), { recursive: true });
    const uncommitted = (repo: string, path: string) => {
      if (path.endsWith('self-play.json')) throw new Error('not in HEAD');
      return readTracked(repo, path);
    };
    const problems = await exportLinuxPackage(sources, output, uncommitted);
    const text = problems.map(entry => `${entry.problem} => ${entry.fix}`).join('\n');
    expect(text).toMatch(/military\.json => git checkout HEAD -- mcp-server\/docs\/strategies\/military\.json/);
    expect(text).toMatch(/prompts => git checkout HEAD -- vox-agents\/prompts/);
    expect(text).toMatch(/scripts\/linux\/self-play\.json is not committed.* => git add scripts\/linux\/self-play\.json/);
    expect(problems).toHaveLength(3);
    expect(await readFile(join(output, 'stale.txt'), 'utf8')).toBe('old');
  });

  it('ships every strategy table MCP reads, and setup validation rejects a damaged one', async () => {
    // A new table in mcp-server/docs/strategies must be added to strategyFiles.
    expect((await readdir(strategies)).filter(name => name.endsWith('.json')).sort()).toEqual([...strategyFiles].sort());
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    for (const name of strategyFiles) {
      const shipped = await readFile(join(output, 'mcp-server', 'docs', 'strategies', name), 'utf8');
      expect(shipped, name).toBe(await readFile(join(strategies, name), 'utf8'));
    }
    const flavors = JSON.parse(await readFile(join(output, 'mcp-server', 'docs', 'strategies', 'flavors.json'), 'utf8'));
    expect(Object.keys(flavors).length).toBeGreaterThan(0);
    await writeFile(join(output, 'mcp-server', 'docs', 'strategies', 'flavors.json'), '{"Offense": ');
    await rm(join(output, 'mcp-server', 'docs', 'strategies', 'economic.json'));
    const problems = (await validatePackage(output)).map(entry => entry.problem).join('\n');
    expect(problems).toMatch(/flavors\.json/);
    expect(problems).toMatch(/economic\.json/);
  });

  it('exports a separate Release build into the standard package layout', async () => {
    await prepareInputs();
    const build = join(base, 'autoplay build');
    await rename(join(sources.repo, 'temp', 'vp64'), build);
    vi.stubEnv('VD_BUILD_DIR', build);
    try {
      expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
      expect(await exists(join(output, 'temp', 'vp64', 'release', 'bin', serverFiles.executable))).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('stages the shipped game data build completely without desktop caches, locks, other builds or runs', async () => {
    await prepareInputs();
    const stage = join(base, 'stage');
    await mkdir(stage);
    await stagePackage(sources, stage, readTracked, () => 'abc');
    expect(await validatePackage(stage)).toEqual([]);
    const shipped = await files(stage);
    expect(shipped).toContain(`temp/gamedata/${gameDataPointerFile}`);
    const pointer = JSON.parse(await readFile(join(stage, 'temp', 'gamedata', gameDataPointerFile), 'utf8')) as { fingerprint: string };
    const build = `temp/gamedata/${pointer.fingerprint}`;
    expect(shipped.filter(file => file.startsWith(build + '/')).sort())
      .toEqual([...shippedBuildFiles].map(file => `${build}/${file}`).sort());
    expect(await readFile(join(stage, build, gameDataLogFile), 'utf8')).toMatch(/Built in/);
    const shippedBuild = await loadShippedBuild(stage);
    expect(shippedBuild.problems).toEqual([]);
    expect(shippedBuild.build?.fingerprint).toBe(pointer.fingerprint);
    expect(shippedBuild.build?.manifest.binaries.map(entry => entry.path).sort())
      .toEqual([...Object.values(serverFiles), 'helper.dll'].sort());
    expect(shipped.filter(file => file.startsWith('temp/vp64/release/bin/')).sort())
      .toEqual(shippedBuild.build!.manifest.binaries.map(entry => `temp/vp64/release/bin/${entry.path}`).sort());
    expect(shipped).not.toContain('temp/vp64/release/bin/civ5save.exe');
    expect(shipped.every(file => !file.startsWith('Documents/') && !/\/cache\/(Civ5|Localization|Other)/.test(file))).toBe(true);
    expect(shipped.some(file => file.includes('/gamedata/lock.db') || file.includes('/gamedata/build-') ||
      file.includes('old-build') || file.includes('/runs/'))).toBe(false);
    expect(await readFile(join(output, 'stale.txt'), 'utf8')).toBe('old');
  });

  it('publishes a complete folder from the allowlist and replaces stale output', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    const shipped = await files(output);
    expect(shipped).toEqual(expect.arrayContaining([
      'setup.sh', 'Dockerfile', '.dockerignore', 'batch.sh', 'run-batch.sh',
      'scripts/vox-deorum.sh', 'scripts/maintenance/archive-raw.mjs', 'package.json', 'package-lock.json',
      'patches/a.patch', 'vox-agents/dist/portable/supervisor.js', 'vox-agents/configs/self-play.json', 'vox-agents/.env.default',
      'mcp-server/docs/strategies/event-categories.json', 'temp/vp64/release/bin/VP64Server.exe', 'temp/vp64/release/bin/helper.dll',
      'game/Assets/Maps/Fixture.lua', 'game/Locale/text.dat', 'game/Assets/DLC/VoxDeorum/VD.Civ5Pkg',
      'game/Assets/DLC/VoxDeorum/CP v2/Lua/Core.lua', 'game/Assets/DLC/VoxDeorum/VP/Maps/Communitu_79a.lua',
      'game/Assets/DLC/VoxDeorum/VD/Lua/VoxDeorumReference.lua',
      'scripts/.dll-cache/version.txt',
      'temp/vp64/release/bin/lua51_x64.dll', 'mcp-server/lua/a.lua', 'mcp-server/dist/index.js',
      'vox-agents/prompts/a.md', 'vox-agents/prompts/shared/b.md', 'vox-agents/dist-ui/index.html',
    ]));
    expect(await readFile(join(output, 'game', 'Assets', 'DLC', 'VoxDeorum', 'CP v2', 'Lua', 'Core.lua'), 'utf8'))
      .toBe('selected cp v2');
    expect(await readFile(join(output, 'game', 'Assets', 'DLC', 'VoxDeorum', 'VP', 'Maps', 'Communitu_79a.lua'), 'utf8'))
      .toBe('selected map');
    expect(await readFile(join(output, 'game', 'Assets', 'DLC', 'VoxDeorum', 'VD', 'Lua', 'VoxDeorumReference.lua'), 'utf8'))
      .toBe('selected reference');
    for (const decoy of ['stale.txt', 'vox-agents/.env', 'vox-agents/config.json', 'vox-agents/configs/experiment.json',
      'vox-agents/configs/self-play.seating.json', 'vox-agents/telemetry/game.db', 'mcp-server/archive/a.db',
      'temp/vp64/release/bin/VP64Server.pdb', 'temp/vp64/release/bin/civ5save.exe', 'game/Assets/Art/texture.dds',
      'game/Assets/DLC/VoxDeorum/CP v3/Lua/Core.lua', 'game/Assets/DLC/VoxDeorum/(1) Community Patch/Core.lua',
      'game/Assets/DLC/VoxDeorum/(2) Vox Populi/Communitu_79a.lua', 'game/Assets/DLC/VoxDeorum/(5) Vox Deorum/Lua/VoxDeorumReference.lua',
      'temp/vp64/release/bin/server.cfg', 'temp/vp64/release/bin/.env', 'temp/vp64/release/bin/VP64Server.log',
      'temp/vp64/release/bin/game.db', 'vox-agents/prompts/.env', 'vox-agents/prompts/notes.log',
      'mcp-server/lua/session.db', 'mcp-server/dist/.env', 'mcp-server/dist/index.js.map', 'patches/local.txt',
      'vox-agents/dist-ui/.env', 'vox-agents/dist-ui/server.log']) {
      expect(shipped, decoy).not.toContain(decoy);
    }
    expect(shipped.some(file => file.includes('node_modules'))).toBe(false);
    expect(shipped.some(file => file.startsWith('Documents/'))).toBe(false);
    for (const file of shipped) {
      expect(await readFile(join(output, file), 'utf8'), file).not.toContain('secret');
    }
    const pointer = JSON.parse(await readFile(join(output, 'temp', 'gamedata', gameDataPointerFile), 'utf8')) as { fingerprint: string };
    const build = `temp/gamedata/${pointer.fingerprint}`;
    expect(shipped.filter(file => file.startsWith('temp/gamedata/')).sort())
      .toEqual([`temp/gamedata/${gameDataPointerFile}`, ...shippedBuildFiles.map(file => `${build}/${file}`)].sort());
    const manifest = JSON.parse(await readFile(join(output, build, gameDataManifestFile), 'utf8')) as { fingerprint: string; saveMods: string[] };
    expect(manifest.fingerprint).toBe(pointer.fingerprint);
    expect(manifest.saveMods).toEqual([
      `${requiredModIds[0]}|2|CP v2`, `${requiredModIds[2]}|1|VD`, `${requiredModIds[1]}|1|VP`,
    ]);
    expect(JSON.parse(await readFile(join(output, 'bridge-service', 'config.json'), 'utf8'))).toEqual({ tracked: 'bridge-service/config.json' });
    expect(JSON.parse(await readFile(join(output, 'package.json'), 'utf8')).scripts).toEqual({ postinstall: 'patch-package' });
    expect(await readFile(join(output, 'setup.sh'), 'utf8')).toBe('#!/usr/bin/env bash\necho setup\n');
    expect(await readFile(join(output, 'scripts', 'vox-deorum.sh'), 'utf8')).not.toContain('\r');
    expect(await readFile(join(output, 'scripts', '.dll-cache', 'version.txt'), 'utf8')).toBe('5.0.1\n');
    expect(await readFile(join(output, 'scripts', '.dll-cache', 'release-tag.txt'), 'utf8')).toBe('vd-x64-abc\n');
    expect(await stagingFolders()).toEqual([]);
  });

  it('stages only the selected mod scripts from the build manifest', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    const overlay = join(output, 'game', 'Assets', 'DLC', 'VoxDeorum');
    expect(await readFile(join(overlay, 'CP v2', 'Lua', 'Core.lua'), 'utf8')).toBe('selected cp v2');
    expect(await readFile(join(overlay, 'VP', 'Maps', 'Communitu_79a.lua'), 'utf8')).toBe('selected map');
    expect(await readFile(join(overlay, 'VD', 'Lua', 'VoxDeorumReference.lua'), 'utf8')).toBe('selected reference');
    for (const unselected of ['CP v3', '(1) Community Patch', '(2) Vox Populi', '(5) Vox Deorum']) {
      await expect(access(join(overlay, unselected)), unselected).rejects.toThrow();
    }
    expect(await validatePackage(output)).toEqual([]);
  });

  it.each([
    ['a game map script', () => join(sources.gameDir, 'Assets', 'Maps', 'Fixture.lua')],
    ['a selected mod script', () => join(sources.userDir, 'MODS', 'CP v2', 'Lua', 'Core.lua')],
  ])('rejects %s changed after building and keeps the previous export', async (_label, changed) => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'initial')).toEqual([]);
    expect(await validatePackage(output)).toEqual([]);
    await rm(join(sources.repo, 'temp', 'gamedata'), { recursive: true, force: true });
    mockDatabaseServer('success', () => writeFixture(changed(), 'changed'));
    const problems = await exportLinuxPackage(sources, output, readTracked, () => 'changed');
    expect(problems).toHaveLength(1);
    expect(problems[0].problem).toMatch(/^Game data: .*changed.*Resolve the inputs again\./s);
    expect(problems[0].fix).toBe('Fix the cause named above, then run npm run package:linux again.');
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')).commit).toBe('initial');
    expect(await validatePackage(output)).toEqual([]);
    expect(await stagingFolders()).toEqual([]);
  });

  it('serializes concurrent exports to one output and leaves a complete published folder', async () => {
    await prepareInputs();
    const [first, second] = await Promise.all([
      exportLinuxPackage(sources, output, readTracked, () => 'first'),
      exportLinuxPackage(sources, output, readTracked, () => 'second'),
    ]);
    expect(first).toEqual([]);
    expect(second).toEqual([]);
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')).commit).toBe('second');
    expect(await validatePackage(output)).toEqual([]);
    expect(await stagingFolders()).toEqual([]);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);
  });

  it('serializes independent exporter processes and preserves the previous export when a contender fails', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'initial')).toEqual([]);
    expect(await validatePackage(output)).toEqual([]);

    const failed = await runContender('failed', 'fail');
    expect(failed.code).not.toBe(0);
    expect(failed.output).toMatch(/self-play\.json/);
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')).commit).toBe('initial');
    expect(await validatePackage(output)).toEqual([]);
    expect(await exists(`${output}.previous`)).toBe(false);

    const [first, second] = await Promise.all([runContender('first'), runContender('second')]);
    expect(first.code, first.output).toBe(0);
    expect(second.code, second.output).toBe(0);
    const commit = JSON.parse(await readFile(join(output, 'version.json'), 'utf8')).commit;
    expect(['first', 'second']).toContain(commit);
    expect(await validatePackage(output)).toEqual([]);
    expect(await exists(`${output}.previous`)).toBe(false);
    expect(await stagingFolders()).toEqual([]);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(1);
  });

  it('recovers an interrupted swap and restores the previous export when publication fails', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'prior')).toEqual([]);
    await rename(output, `${output}.previous`);
    await expect(publishPackage(join(base, 'missing-stage'), output)).rejects.toThrow();
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')).commit).toBe('prior');
    expect(await validatePackage(output)).toEqual([]);
    expect(await exists(`${output}.previous`)).toBe(false);
  });

  it('waits for another process to release the publication lock and recovers when that process dies', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'initial')).toEqual([]);
    const next = join(base, 'next');
    expect(await exportLinuxPackage(sources, next, readTracked, () => 'next')).toEqual([]);
    const stage = join(base, 'next-stage');
    await rename(next, stage);

    const holder = await holdPublicationLock();
    const publishing = publishPackage(stage, output);
    expect(await stillPending(publishing)).toBe(true);
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')).commit).toBe('initial');
    holder.child.kill('SIGKILL');
    await holder.exited;
    await publishing;
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')).commit).toBe('next');
    expect(await validatePackage(output)).toEqual([]);
    expect(await exists(`${output}.previous`)).toBe(false);
  });

  it('keeps the previous folder when the staged one fails validation', async () => {
    await prepareInputs();
    const broken = (repo: string, path: string) => path.endsWith('self-play.json') ? '{' : readTracked(repo, path);
    const problems = await exportLinuxPackage(sources, output, broken);
    expect(problems.map(entry => entry.problem).join('\n')).toMatch(/self-play\.json/);
    expect(problems.map(entry => entry.fix).join('\n')).toMatch(/exporter fault/);
    expect(await readFile(join(output, 'stale.txt'), 'utf8')).toBe('old');
    expect(await stagingFolders()).toEqual([]);
  });

  it('reports a game data build failure with the re-export fix and keeps the previous folder', async () => {
    await prepareInputs();
    const db = new Database(join(sources.userDir, 'cache', 'Civ5ModsDatabase.db'));
    db.prepare('UPDATE Mods SET Activated = 0 WHERE ModID = ?').run(requiredModIds[2]);
    db.close();
    const problems = await exportLinuxPackage(sources, output, readTracked);
    expect(problems).toHaveLength(1);
    expect(problems[0].problem).toMatch(/^Game data: Vox Deorum is not enabled in Civ V's Mods menu/);
    expect(problems[0].fix).toBe('Fix the cause named above, then run npm run package:linux again.');
    expect(await readFile(join(output, 'stale.txt'), 'utf8')).toBe('old');
    expect(await stagingFolders()).toEqual([]);
  });

  it('ships the build whose fingerprint the command printed for VD_GAMEDATA_MODS, whatever Civ V activates meanwhile', async () => {
    await prepareInputs();
    const install = { gameDir: sources.gameDir, userDir: sources.userDir, binDir: releaseBin(sources.repo) };
    const squads = '3645dbca-bdfb-4d86-bdc5-46cb5a426cc2';
    installMod(install, 'Squads', squads, 1, requiredModIds[0], 'SELECT 1', { references: [requiredModIds[1]], files: { 'Lua/Squads.lua': 'squads' } });
    const list = [...requiredModIds, squads];
    vi.stubEnv('VD_GAMEDATA_MODS', list.join(','));
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await gameDataCommand(['--fingerprint'], install);
    const printed = String(stdout.mock.calls[0][0]).trim();
    stdout.mockRestore();
    const db = new Database(join(sources.userDir, 'cache', 'Civ5ModsDatabase.db'));
    db.prepare('UPDATE Mods SET Activated = 0 WHERE ModID = ?').run(requiredModIds[0]);
    db.close();

    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    const pointer = JSON.parse(await readFile(join(output, 'temp', 'gamedata', gameDataPointerFile), 'utf8')) as { fingerprint: string };
    expect(pointer.fingerprint).toBe(printed);
    const manifest = JSON.parse(await readFile(join(output, 'temp', 'gamedata', printed, gameDataManifestFile), 'utf8')) as GameDataManifest;
    expect(manifest.selection).toEqual(list);
    expect(manifest.activated.map(mod => mod.id)).toEqual(list);
    expect(manifest.mods.map(mod => mod.directory)).toEqual(['MODS/CP v3', 'MODS/VP', 'MODS/VD', 'MODS/Squads']);
    expect(manifest.mods.at(-1)!.files.map(file => file.path)).toContain('MODS/Squads/Lua/Squads.lua');
    const overlay = join(output, 'game', 'Assets', 'DLC', 'VoxDeorum');
    expect(await readFile(join(overlay, 'CP v3', 'Lua', 'Core.lua'), 'utf8')).toBe('unselected cp v3');
    expect(await readFile(join(overlay, 'VP', 'Maps', 'Communitu_79a.lua'), 'utf8')).toBe('selected map');
    for (const absent of ['CP v2', 'Squads']) expect(await exists(join(overlay, absent)), absent).toBe(false);
    expect(await validatePackage(output)).toEqual([]);
  });

  it('reports a refused VD_GAMEDATA_MODS selection with the re-export fix and keeps the previous folder', async () => {
    await prepareInputs();
    const script = 'Core Files/Overrides/Includes/AssignStartingPlots.lua';
    installMod({ gameDir: sources.gameDir, userDir: sources.userDir, binDir: releaseBin(sources.repo) }, 'CP v3', requiredModIds[0], 3,
      undefined, "INSERT INTO ValuesTable VALUES ('cp3')", { files: { [script]: null } });
    for (const [list, message] of [
      [`${requiredModIds[0]},,${requiredModIds[1]}`, /VD_GAMEDATA_MODS.*entry 2.*empty/i],
      [requiredModIds.join(','), join(sources.userDir, 'MODS', 'CP v3', script)],
    ] as const) {
      vi.stubEnv('VD_GAMEDATA_MODS', list);
      const problems = await exportLinuxPackage(sources, output, readTracked);
      expect(problems).toHaveLength(1);
      expect(problems[0].problem).toMatch(message);
      if (typeof message === 'string') expect(problems[0].problem).toMatch(/reinstall/i);
      expect(problems[0].fix).toContain('npm run package:linux');
      expect(await readFile(join(output, 'stale.txt'), 'utf8')).toBe('old');
      expect(await stagingFolders()).toEqual([]);
    }
  });

  it('rebuilds the game data store when its published build log is missing', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'first')).toEqual([]);
    const pointer = JSON.parse(await readFile(join(sources.repo, 'temp', 'gamedata', gameDataPointerFile), 'utf8')) as { fingerprint: string };
    await rm(join(sources.repo, 'temp', 'gamedata', pointer.fingerprint, gameDataLogFile));
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'second')).toEqual([]);
    expect(vi.mocked(spawn)).toHaveBeenCalledTimes(2);
    const build = `temp/gamedata/${pointer.fingerprint}`;
    expect(await readFile(join(output, build, gameDataLogFile), 'utf8')).toMatch(/Built in/);
    expect(await validatePackage(output)).toEqual([]);
  });

  it('records the checkout commit in the shipped version file for machines without Git', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'abc1234')).toEqual([]);
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')))
      .toEqual({ major: 0, minor: 15, revision: 0, commit: 'abc1234' });
  });

  it('rejects exported server binaries that differ from the build inputs or are not part of them', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    await writeFile(join(output, 'temp', 'vp64', 'release', 'bin', 'CvGameCore_Expansion2.dll'), 'changed');
    await writeFile(join(output, 'temp', 'vp64', 'release', 'bin', 'civ5save.exe'), 'save tool');
    const problems = await validatePackage(output);
    const text = problems.map(entry => `${entry.problem} => ${entry.fix}`).join('\n');
    expect(text).toMatch(/CvGameCore_Expansion2\.dll does not match the game data build input CvGameCore_Expansion2\.dll => Export the folder again on Windows/);
    expect(text).toMatch(/civ5save\.exe is not part of the game data build inputs => Export the folder again on Windows/);
    expect(problems.every(entry => entry.fix === 'Export the folder again on Windows with npm run package:linux and copy it over.')).toBe(true);
  });

  it('names a local gamecore by its digest when it is not the pinned release', async () => {
    await prepareInputs();
    await put(join(sources.repo, 'temp', 'vp64', 'release', 'bin', 'CvGameCore_Expansion2.dll'), 'local build');
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    const digest = createHash('sha256').update('local build').digest('hex').slice(0, 12);
    expect(await readFile(join(output, 'scripts', '.dll-cache', 'release-tag.txt'), 'utf8')).toBe(`local-${digest}\n`);
  });
});
