import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStandaloneFolders, prepareStandalone } from '../../../src/game/standalone-config.js';
import { StandaloneHost } from '../../../src/game/standalone-host.js';
import { GameDataError } from '../../../src/gamedata/store.js';
import {
  gameDataLogFile, gameDataManifestFile, gameDataPointerFile, gameplayFile, localizationFile,
} from '../../../src/portable/layout.js';
import { stopWinePrefix, toWindowsPaths } from '../../../src/portable/wine.js';

/** Temporary package folders for the mocked portable layout. */
const portable = vi.hoisted(() => ({ root: '', runs: '' }));

// Run the host as it runs from the exported Linux folder.
vi.mock('../../../src/portable/layout.js', async importOriginal => {
  const layout = await importOriginal<typeof import('../../../src/portable/layout.js')>();
  return {
    ...layout,
    isPortable: () => true,
    portableLayout: (root?: string) => {
      const base = root ?? portable.root;
      return { ...layout.portableLayout(base), runs: portable.runs };
    },
  };
});
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));
vi.mock('../../../src/game/standalone-config.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/game/standalone-config.js')>(),
  prepareStandalone: vi.fn(),
  getStandaloneFolders: vi.fn(),
}));
vi.mock('../../../src/portable/wine.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/portable/wine.js')>(),
  toWindowsPaths: vi.fn(),
  stopWinePrefix: vi.fn(),
}));

describe('StandaloneHost under Wine', () => {
  const fingerprint = 'portable-build';
  const saveMods = ['d1b6328c-ff44-4b0d-aad7-c657f83610cd|152|(1) Community Patch'];
  let userDir: string;
  let testRoot: string;
  let host: StandaloneHost;
  let child: ChildProcess;

  /** Build the start of a Civ V save with the given mod list, as readSaveMods parses it. */
  function saveWithMods(mods: { id: string; version: number; name: string }[]): Buffer {
    const number = (value: number) => {
      const part = Buffer.alloc(4);
      part.writeUInt32LE(value);
      return part;
    };
    const text = (value: string) => {
      const bytes = Buffer.from(value, 'utf8');
      return Buffer.concat([number(bytes.length), bytes]);
    };
    const parts = [Buffer.from('CIV5', 'latin1'), number(1), text('1.0'), text('1.0'), number(0), Buffer.from([0])];
    for (let index = 0; index < 7; index++) parts.push(text(''));
    parts.push(number(0), number(mods.length));
    for (const mod of mods) parts.push(text(mod.id), number(mod.version), text(mod.name));
    return Buffer.concat(parts);
  }

  /** Write the shipped game data build and game folder into the portable root. */
  async function writeShippedBuild(): Promise<void> {
    const gamedata = join(testRoot, 'temp', 'gamedata');
    const folder = join(gamedata, fingerprint);
    await mkdir(folder, { recursive: true });
    const gameplay = new Database(join(folder, gameplayFile));
    gameplay.exec("CREATE TABLE CustomModOptions AS SELECT 'IPC_CHANNEL' Name, 1 Value");
    gameplay.close();
    const localization = new Database(join(folder, localizationFile));
    localization.exec("CREATE TABLE Language_en_US AS SELECT 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF' Tag");
    localization.close();
    await writeFile(join(folder, gameDataManifestFile), JSON.stringify({ fingerprint, saveMods, binaries: [] }));
    await writeFile(join(folder, gameDataLogFile), 'Built in 1.0 s\n');
    await writeFile(join(gamedata, gameDataPointerFile), JSON.stringify({ fingerprint }) + '\n');
    const game = join(testRoot, 'game', 'Assets', 'DLC', 'VoxDeorum');
    await mkdir(game, { recursive: true });
    await writeFile(join(game, 'VD.Civ5Pkg'), '<Priority>9999</Priority>');
    await writeFile(join(game, 'Communitu_79a.lua'), 'map');
  }

  beforeEach(async () => {
    testRoot = await mkdtemp(join(tmpdir(), 'vd wine root '));
    portable.root = testRoot;
    portable.runs = join(testRoot, 'temp', 'runs');
    userDir = await mkdtemp(join(tmpdir(), 'vd wine tests '));
    await writeShippedBuild();
    host = new StandaloneHost();
    vi.stubEnv('VOX_DEORUM_LAUNCHER', '1');
    vi.stubEnv('gamepipe_TCP_PORT', '4112');
    vi.stubEnv('gamepipe_ID', 'vd-test');
    vi.stubEnv('OPENAI_API_KEY', 'secret');
    vi.stubEnv('DISPLAY', ':0');
    vi.stubEnv('VOX_RL_CAPTURE_ROOT', join(userDir, 'VoxDeorumRL'));
    vi.mocked(getStandaloneFolders).mockResolvedValue({ userDir, gameDir: join(testRoot, 'game') });
    vi.mocked(prepareStandalone).mockResolvedValue({ executable: '/vd root/VP64Server.exe', configPath: '/run dir/server.cfg' });
    vi.mocked(toWindowsPaths).mockImplementation(async paths => paths.map(path => `Z:${path.replaceAll('/', '\\')}`));
    vi.mocked(stopWinePrefix).mockResolvedValue(undefined);
    vi.mocked(delay).mockImplementation(() => new Promise(() => {}));
    vi.mocked(spawn).mockImplementation(() => {
      child = Object.assign(new EventEmitter(), {
        pid: 123,
        kill: vi.fn(() => { queueMicrotask(() => child.emit('close', null)); return true; }),
      }) as unknown as ChildProcess;
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
  });

  afterEach(async () => {
    host.destroy();
    vi.mocked(stopWinePrefix).mockResolvedValue(undefined);
    await host.killGame();
    await rm(userDir, { recursive: true });
    await rm(testRoot, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('refuses to start outside the launcher that owns the prefix', async () => {
    vi.stubEnv('VOX_DEORUM_LAUNCHER', '');
    await expect(host.startGame('StartGame.lua')).rejects.toThrow(/vox-deorum\.sh/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('starts the server through Wine with Windows paths, the shipped snapshot and a restricted environment', async () => {
    await host.startGame('StartGame.lua');
    const options = vi.mocked(prepareStandalone).mock.lastCall![0];
    const snapshot = join(portable.runs, host.prefix);
    expect(options.gameData).toEqual({ dir: snapshot, saveMods });
    expect(await options.toGamePaths!(['/a b/c'])).toEqual(['Z:\\a b\\c']);
    expect((await readdir(snapshot)).sort())
      .toEqual([gameplayFile, localizationFile, gameDataManifestFile, 'game'].sort());
    expect(JSON.parse(await readFile(join(snapshot, gameDataManifestFile), 'utf8')).fingerprint).toBe(fingerprint);
    expect(await readFile(join(snapshot, 'game', 'Assets', 'DLC', 'VoxDeorum', 'VD.Civ5Pkg'), 'utf8'))
      .toBe('<Priority>9999</Priority>');
    const [command, args, spawnOptions] = vi.mocked(spawn).mock.lastCall!;
    expect(command).toBe('wine');
    expect(args).toEqual(['Z:\\vd root\\VP64Server.exe', '--config', 'Z:\\run dir\\server.cfg']);
    const env = spawnOptions!.env!;
    expect(env).toMatchObject({ VOX_DEORUM_TCP_PORT: '4112', VOX_DEORUM_PIPE_NAME: 'vd-test' });
    expect(env.VOX_RL_CAPTURE_ROOT).toMatch(/^Z:.*\\VoxDeorumRL$/);
    expect(env.WINEPREFIX).toMatch(/\.wine$/);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.DISPLAY).toBeUndefined();
  });

  it('takes one shipped snapshot per host and recovers from it after a crash', async () => {
    await host.startGame('StartGame.lua');
    const first = vi.mocked(prepareStandalone).mock.lastCall![0];
    const snapshot = join(portable.runs, host.prefix);
    expect(first.gameData).toEqual({ dir: snapshot, saveMods });

    // The shipped folder changing or disappearing must not affect a recovery.
    await rm(join(testRoot, 'temp', 'gamedata'), { recursive: true, force: true });
    const exited = new Promise(done => host.onGameExit(() => done(undefined)));
    child.emit('close', 1);
    await exited;
    const autosave = join(userDir, 'ModdedSaves', 'single', 'auto');
    await mkdir(autosave, { recursive: true });
    const checkpoint = join(autosave, `${host.prefix}-1.Civ5Save`);
    await writeFile(checkpoint, saveWithMods([
      { id: 'd1b6328c-ff44-4b0d-aad7-c657f83610cd', version: 152, name: '(1) Community Patch' },
    ]));
    expect(await host.startGame('LoadGame.lua')).toBe(true);
    const second = vi.mocked(prepareStandalone).mock.lastCall![0];
    expect(second.loadSave).toBe(checkpoint);
    expect(second.gameData).toEqual({ dir: snapshot, saveMods });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(await readFile(join(snapshot, 'game', 'Assets', 'DLC', 'VoxDeorum', 'VD.Civ5Pkg'), 'utf8'))
      .toBe('<Priority>9999</Priority>');
    const db = new Database(join(snapshot, gameplayFile), { readonly: true });
    try {
      expect(db.prepare("SELECT Value FROM CustomModOptions WHERE Name = 'IPC_CHANNEL'").pluck().get()).toBe(1);
    } finally {
      db.close();
    }
  });

  it('refuses to start and asks for a re-export when the shipped game data build is missing', async () => {
    await rm(join(testRoot, 'temp', 'gamedata'), { recursive: true, force: true });
    const failure = host.startGame('StartGame.lua');
    await expect(failure).rejects.toBeInstanceOf(GameDataError);
    await expect(failure).rejects.toThrow(/The shipped game data build in .* is incomplete\..*Export the folder again on Windows with npm run package:linux/);
    expect(prepareStandalone).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    await expect(access(join(portable.runs, host.prefix))).rejects.toThrow();
  });

  it('refuses an explicit --load that lists other mod versions and sends Linux users to a re-export', async () => {
    const saveDir = join(userDir, 'ModdedSaves', 'single');
    await mkdir(saveDir, { recursive: true });
    await writeFile(join(saveDir, 'AutoSave.Civ5Save'), saveWithMods([
      { id: 'd1b6328c-ff44-4b0d-aad7-c657f83610cd', version: 151, name: '(1) Community Patch' },
    ]));
    const failure = host.startGame('LoadGame.lua');
    await expect(failure).rejects.toBeInstanceOf(GameDataError);
    await expect(failure).rejects.toThrow(
      /\(only in the save: \(1\) Community Patch v151; only installed: \(1\) Community Patch v152\)[\s\S]*Fix: export again on Windows with the mod versions the save lists, then copy the folder over, or start a new game\./);
    expect(prepareStandalone).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it('reports a wrapper exit only after the prefix is empty, and holds the next game until then', async () => {
    let finishStop!: () => void;
    vi.mocked(stopWinePrefix).mockImplementationOnce(() => new Promise(done => { finishStop = done; }));
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    child.emit('close', 0);
    await Promise.resolve();
    expect(exited).not.toHaveBeenCalled();

    const next = new StandaloneHost();
    const starting = next.startGame('StartGame.lua');
    await new Promise(done => setImmediate(done));
    expect(spawn).toHaveBeenCalledTimes(1);
    finishStop();
    await starting;
    expect(exited).toHaveBeenCalledWith(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    next.destroy();
    await next.killGame();
  });

  it('kills the game through the prefix, not just the Wine wrapper', async () => {
    await host.startGame('StartGame.lua');
    expect(await host.killGame()).toBe(true);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(stopWinePrefix).toHaveBeenCalledOnce();
  });

  it('shares one delayed watchdog stop with the wrapper exit and recovers only after it', async () => {
    let finishStop!: () => void;
    vi.mocked(stopWinePrefix).mockImplementationOnce(() => new Promise(done => { finishStop = done; }));
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    const first = child;
    const killed = host.killGame();
    // The wrapper closes at once, but the watchdog's prefix stop is still running.
    await new Promise(done => setImmediate(done));
    expect(first.kill).toHaveBeenCalledWith('SIGKILL');
    expect(stopWinePrefix).toHaveBeenCalledOnce();
    expect(exited).not.toHaveBeenCalled();
    const recovery = host.startGame('LoadGame.lua').catch(() => false);
    await new Promise(done => setImmediate(done));
    expect(spawn).toHaveBeenCalledOnce();

    finishStop();
    expect(await killed).toBe(true);
    expect(exited).toHaveBeenCalledWith(null);
    await recovery;
    // No second stop ran after the first completed, so nothing can kill the next game.
    expect(stopWinePrefix).toHaveBeenCalledOnce();
  });

  it('holds a start in another host until the active game has started and stopped', async () => {
    let finishPrepare!: () => void;
    vi.mocked(prepareStandalone).mockImplementationOnce(() => new Promise(done => {
      finishPrepare = () => done({ executable: '/vd root/VP64Server.exe', configPath: '/run dir/server.cfg' });
    }));
    const starting = host.startGame('StartGame.lua');
    await vi.waitFor(() => expect(prepareStandalone).toHaveBeenCalledOnce());
    const next = new StandaloneHost();
    const nextStarting = next.startGame('StartGame.lua');
    await new Promise(done => setImmediate(done));
    expect(prepareStandalone).toHaveBeenCalledOnce();

    finishPrepare();
    expect(await starting).toBe(true);
    await new Promise(done => setImmediate(done));
    expect(prepareStandalone).toHaveBeenCalledOnce();
    child.emit('close', 0);
    expect(await nextStarting).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(2);
    next.destroy();
    await next.killGame();
  });

  // Runs last: the failure deliberately blocks every later game in this process.
  it('keeps the run files, fails the session and blocks every later start when the prefix cannot be confirmed empty', async () => {
    vi.mocked(stopWinePrefix).mockRejectedValueOnce(new Error('wineserver -w timed out'));
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    const runDir = vi.mocked(prepareStandalone).mock.lastCall![0].runDir;
    expect(await host.killGame()).toBe(false);
    await vi.waitFor(() => expect(exited).toHaveBeenCalled());
    expect(exited).toHaveBeenCalledWith(null, expect.objectContaining({ message: expect.stringMatching(/Cannot confirm.*timed out/) }));
    await expect(access(runDir)).resolves.toBeUndefined();
    expect(stopWinePrefix).toHaveBeenCalledOnce();
    await expect(host.startGame('StartGame.lua')).rejects.toThrow(/Cannot confirm/);
    await expect(host.close(async () => undefined)).rejects.toThrow(/Cannot confirm/);
    expect(await host.killGame()).toBe(false);
    const next = new StandaloneHost();
    await expect(next.startGame('StartGame.lua')).rejects.toThrow(/Cannot confirm/);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
