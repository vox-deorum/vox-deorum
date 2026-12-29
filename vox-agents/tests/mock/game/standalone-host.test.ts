import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStandaloneFolders, prepareStandalone, readSaveMods } from '../../../src/game/standalone-config.js';
import { copyInitialSave, StandaloneHost } from '../../../src/game/standalone-host.js';
import { createInstance, finishInstance, reclaimInstances } from '../../../src/game/instance.js';
import { resolveGameSettings } from '../../../src/game/game-settings.js';
import { retentionDefaults } from '../../../src/game/retention.js';
import { ensureGameData, GameDataError, type GameDataSnapshot } from '../../../src/gamedata/store.js';
import { portableLayout } from '../../../src/portable/layout.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));
vi.mock('../../../src/game/standalone-config.js', () => ({
  prepareStandalone: vi.fn(),
  getStandaloneFolders: vi.fn(),
  readSaveMods: vi.fn(),
  checkGameDatabases: vi.fn(),
}));
vi.mock('../../../src/gamedata/store.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/gamedata/store.js')>(),
  ensureGameData: vi.fn(),
}));
// Exercise the desktop host on every OS. standalone-host-wine.test.ts covers the portable host.
vi.mock('../../../src/portable/layout.js', async importOriginal => {
  const layout = await importOriginal<typeof import('../../../src/portable/layout.js')>();
  const { tmpdir: temp } = await import('node:os');
  return {
    ...layout,
    isPortable: () => false,
    portableLayout: (root?: string) => ({ ...layout.portableLayout(root), runs: join(temp(), `vd-host-test-runs-${process.pid}`) }),
  };
});

const communityPatch = 'd1b6328c-ff44-4b0d-aad7-c657f83610cd';
const saveMods = [`${communityPatch}|152|(1) Community Patch`];

describe('StandaloneHost', () => {
  let userDir: string;
  let autosave: string;
  let host: StandaloneHost;
  let child: ChildProcess;
  /** The host's snapshot: its folder and the build's save list. */
  const snapshot = (prefix = host.prefix) => ({
    dir: join(portableLayout().runs, prefix), saveMods,
  });

  beforeEach(async () => {
    userDir = await mkdtemp(join(tmpdir(), 'vd-tests-'));
    autosave = join(userDir, 'ModdedSaves', 'single', 'auto');
    await mkdir(autosave, { recursive: true });
    await mkdir(join(userDir, 'MODS/CP v152'), { recursive: true });
    await writeFile(join(userDir, 'MODS/CP v152/map.lua'), 'v152');
    host = new StandaloneHost();
    vi.mocked(getStandaloneFolders).mockResolvedValue({ userDir, gameDir: userDir });
    vi.mocked(prepareStandalone).mockResolvedValue({ executable: 'VP64Server.exe', configPath: 'server.cfg' });
    // A snapshot holds a real gameplay database, so a test can keep it open as MCP does.
    vi.mocked(ensureGameData).mockImplementation(async destination => {
      await mkdir(destination, { recursive: true });
      new Database(join(destination, 'Civ5DebugDatabase.db')).exec('CREATE TABLE Units(ID)').close();
      const mods = [{ id: communityPatch, directory: 'MODS/CP v152', files: [{ root: 'userDir', path: 'MODS/CP v152/map.lua', digest: createHash('sha256').update('v152').digest('hex') }] }];
      return { fingerprint: 'build', manifest: { saveMods, mods, nativeAssets: [], folders: { userDir } } } as unknown as GameDataSnapshot;
    });
    // Saves list the build's mods unless a test says otherwise.
    vi.mocked(readSaveMods).mockResolvedValue(saveMods);
    vi.mocked(delay).mockImplementation(() => new Promise(() => {}));
    vi.mocked(spawn).mockImplementation(() => {
      child = Object.assign(new EventEmitter(), {
        pid: 123,
        kill: vi.fn(() => child.emit('close', null)),
      }) as unknown as ChildProcess;
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
  });

  afterEach(async () => {
    host.destroy();
    await host.killGame();
    await rm(userDir, { recursive: true });
    await rm(portableLayout().runs, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  /** Write a candidate with an explicit modification time to avoid filesystem clock ties. */
  async function save(name: string, time: number): Promise<string> {
    const path = join(autosave, name);
    await writeFile(path, 'CIV5');
    await utimes(path, time, time);
    return path;
  }

  it('reclaims only abandoned writers, keeping diagnostics and recovery files', async () => {
    const { root } = createInstance(userDir, false);
    const run = join(root, 'tmp', 'vd-test');
    await mkdir(join(run, 'cache'), { recursive: true });
    await writeFile(join(run, 'crash.log'), 'error');
    await writeFile(join(root, 'data', 'campaign.db'), 'history');
    const owner = join(root, 'owner');
    const writer = join(root, 'child-1');
    await writeFile(owner, '100');
    await writeFile(writer, '101');
    const probe = vi.spyOn(process, 'kill').mockImplementation(pid => {
      if (pid === 101) return true;
      throw Object.assign(new Error('gone'), { code: 'ESRCH' });
    });
    try {
      expect(reclaimInstances(userDir)).toEqual([]);
      expect(existsSync(join(run, 'cache'))).toBe(true);
      await rm(writer);
      expect(reclaimInstances(userDir)).toEqual([root]);
      expect(existsSync(join(run, 'cache'))).toBe(false);
      expect(existsSync(join(run, 'crash.log'))).toBe(true);
      expect(existsSync(join(root, 'data', 'campaign.db'))).toBe(true);
    } finally { probe.mockRestore(); }
  });

  it.each([true, false])('copies the selected input once and recovers only A with a newer B (explicit=%s)', async explicit => {
    const { root, env } = createInstance(userDir, true);
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const privateSaveDir = join(env.DB_DOCUMENTS_PATH!, 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single');
    const source = await save('A.Civ5Save', 1);
    if (explicit) {
      vi.stubEnv('VD_LOAD_SAVE', source);
      await save('B.Civ5Save', 2);
    } else {
      vi.stubEnv('VD_TEST_RUN', '1');
      const test = createInstance(userDir, true);
      await writeFile(join(test.root, 'd', 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single', 'auto', 'Test-1.Civ5Save'), 'CIV5');
      finishInstance(test.root);
    }
    await host.startGame('LoadGame.lua');
    const first = vi.mocked(prepareStandalone).mock.lastCall![0];
    expect(first.loadSave).toBe(join(privateSaveDir, basename(source)));
    expect(first.gameData.dir).toBe(join(root, 'runs', host.prefix));
    child.emit('close', 1);
    await writeFile(source, 'changed');
    await save('B.Civ5Save', 3);
    await host.startGame('LoadGame.lua');
    expect(await readFile(vi.mocked(prepareStandalone).mock.lastCall![0].loadSave!, 'utf8')).toBe('CIV5');
    child.emit('close', 1);
    autosave = first.autosaveDir;
    const own = await save(host.prefix + '-1.Civ5Save', 4);
    await save('VD-B-1.Civ5Save', 5);
    await host.startGame('LoadGame.lua');
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].loadSave).toBe(own);
  });

  it('pins --load across early failures, then prefers the latest owned playable slot', async () => {
    const original = await save('AutoSave.Civ5Save', 1);
    await save('VD-finished-1.Civ5Save', 2);
    await save('VD-finished-Victory.Civ5Save', 3);
    await host.startGame('LoadGame.lua');
    child.emit('close', 1);
    await save('other.Civ5Save', 10);
    expect(await host.hasCheckpoint()).toBe(false);
    const recover = () => host.startGame('LoadGame.lua');
    await recover();
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].loadSave).toBe(original);
    child.emit('close', 1);
    const latest = await save(host.prefix + '-1.Civ5Save', 3);
    await save(host.prefix + '-2.Civ5Save', 2);
    await save(host.prefix + '-Victory.Civ5Save', 4);
    await save(host.prefix + '-2.Civ5Save.tmp', 5);
    expect(await host.hasCheckpoint()).toBe(true);
    await recover();
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].loadSave).toBe(latest);
  });

  it('reuses the same random and configured seeds when retrying turn zero, and passes the settings through', async () => {
    vi.stubEnv('gamepipe_TCP_PORT', '4112');
    const settings = resolveGameSettings({ llmPlayers: { 7: { strategist: 'none-strategist' } }, game: { speed: 'Quick', tacticalInference: 2 } });
    await host.startGame('StartGame.lua', false, { sync: 123 }, settings);
    const seeds = vi.mocked(prepareStandalone).mock.lastCall![0].seeds;
    expect(seeds).toEqual({ sync: 123, map: expect.any(Number) });
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].settings).toBe(settings);
    expect(vi.mocked(spawn).mock.lastCall![2]?.env?.VOX_DEORUM_TCP_PORT).toBe('4112');
    child.emit('close', 1);
    await host.startGame('StartGame.lua', false, undefined, settings);
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].seeds).toEqual(seeds);
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].settings).toBe(settings);
    child.emit('close', 1);
    const checkpoint = await save(host.prefix + '-1.Civ5Save', 1);
    await host.startGame('LoadGame.lua');
    expect(vi.mocked(prepareStandalone).mock.lastCall![0]).toMatchObject({
      loadSave: checkpoint, settings: { tacticalInference: 2 },
    });
  });

  it('keeps crash diagnostics without retaining private database copies', async () => {
    await host.startGame('StartGame.lua');
    const { runDir } = vi.mocked(prepareStandalone).mock.lastCall![0];
    try {
      await writeFile(join(runDir, 'server.log'), 'crash');
      await writeFile(join(runDir, 'game.db'), 'private');
      child.emit('close', 1);
      await vi.waitFor(async () => expect(await readdir(runDir)).toEqual(['server.log']));
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });

  it('disables inherited capture when the retention section is absent', async () => {
    vi.stubEnv('VOX_RL_CAPTURE', '1');
    await host.startGame('StartGame.lua');
    expect(vi.mocked(spawn).mock.lastCall![2]?.env?.VOX_RL_CAPTURE).toBe('0');
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].retention).toBeUndefined();
    const { runDir } = vi.mocked(prepareStandalone).mock.lastCall![0];
    await host.close(async () => child.emit('close', 0));
    await vi.waitFor(async () => expect(await readdir(runDir).catch(() => 'removed')).toBe('removed'));
  });

  it('lets a retained game decide capture and keeps each run\'s logs across relaunches', async () => {
    vi.stubEnv('VOX_RL_CAPTURE', '1');
    host = new StandaloneHost(retentionDefaults);
    const runs: string[] = [];
    try {
      await host.startGame('StartGame.lua');
      const first = vi.mocked(prepareStandalone).mock.lastCall![0];
      runs.push(first.runDir);
      expect(first.retention).toEqual(retentionDefaults);
      expect(vi.mocked(spawn).mock.lastCall![2]?.env?.VOX_RL_CAPTURE).toBe('0');
      await writeFile(join(first.runDir, 'server.log'), 'crash');
      await writeFile(join(first.runDir, 'turn-times.tsv'), 'turn\tseconds\tupdates\n');
      await writeFile(join(first.runDir, 'Civ5DebugDatabase.db'), 'copy');
      await mkdir(join(first.runDir, 'game', 'Assets'), { recursive: true });
      child.emit('close', 1);
      await host.startGame('StartGame.lua');
      runs.push(vi.mocked(prepareStandalone).mock.lastCall![0].runDir);
      expect(vi.mocked(spawn).mock.lastCall![2]?.env?.VOX_RL_CAPTURE).toBe('0');
      await host.close(async () => child.emit('close', 0));
      expect(await host.retainedRuns()).toEqual(runs);
      expect((await readdir(runs[0]!)).sort()).toEqual(['server.log', 'turn-times.tsv']);
    } finally {
      for (const run of runs) await rm(run, { recursive: true, force: true });
    }
  });

  it('forwards the capture settings to the game', async () => {
    const settings = {
      VOX_RL_CAPTURE_PLAYERS: '0,1', VOX_RL_CAPTURE_TIMINGS: '1', VOX_RL_DANGER_TRACE: '1', VOX_RL_BORDER_TRACE: '1',
    };
    for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
    await host.startGame('StartGame.lua');
    expect(vi.mocked(spawn).mock.lastCall![2]?.env).toMatchObject(settings);
  });

  it('turns capture on for a retained recording at every launch, even when the launcher turned it off', async () => {
    vi.stubEnv('VOX_RL_CAPTURE', '0');
    host = new StandaloneHost({ ...retentionDefaults, rlRecording: true });
    const runs: string[] = [];
    try {
      await host.startGame('StartGame.lua');
      runs.push(vi.mocked(prepareStandalone).mock.lastCall![0].runDir);
      expect(vi.mocked(prepareStandalone).mock.lastCall![0].retention).toMatchObject({ rlRecording: true });
      expect(vi.mocked(spawn).mock.lastCall![2]?.env?.VOX_RL_CAPTURE).toBe('1');
      child.emit('close', 1);
      await host.startGame('StartGame.lua');
      runs.push(vi.mocked(prepareStandalone).mock.lastCall![0].runDir);
      expect(vi.mocked(spawn)).toHaveBeenCalledTimes(2);
      expect(vi.mocked(spawn).mock.lastCall![2]?.env?.VOX_RL_CAPTURE).toBe('1');
      await host.close(async () => child.emit('close', 0));
    } finally {
      for (const run of runs) await rm(run, { recursive: true, force: true });
    }
  });

  it('discards only its own run folders and saves after publication, never the loaded save', async () => {
    host = new StandaloneHost(retentionDefaults);
    const other = await save('VD-other-1.Civ5Save', 1);
    const otherTemporary = await save('VD-other-2.Civ5Save.tmp', 1);
    const input = await save('AutoSave.Civ5Save', 2);
    await host.startGame('LoadGame.lua');
    const { runDir, loadSave } = vi.mocked(prepareStandalone).mock.lastCall![0];
    expect(loadSave).toBe(input);
    await save(`${host.prefix}-1.Civ5Save`, 3);
    // The server leaves its temporary copy when a locked slot cannot be replaced.
    await save(`${host.prefix}-2.Civ5Save.tmp`, 3);
    await save(`${host.prefix}-Victory.Civ5Save`, 4);
    await host.close(async () => child.emit('close', 0));
    await host.discardGameFiles();
    expect((await readdir(autosave)).sort()).toEqual([basename(input), basename(other), basename(otherTemporary)]);
    await expect(readdir(runDir)).rejects.toThrow();
    expect(await host.retainedRuns()).toEqual([]);
  });

  it('loads, recovers, captures and discards only under the private check user folder', async () => {
    const installedAutosave = autosave;
    const installed = await save('AutoSave.Civ5Save', 100);
    const run = join(userDir, 'check');
    const documents = join(run, 'Documents');
    const privateUser = join(documents, 'My Games', "Sid Meier's Civilization 5");
    autosave = join(privateUser, 'ModdedSaves', 'single', 'auto');
    await mkdir(autosave, { recursive: true });
    const privateInput = await save('AutoSave.Civ5Save', 1);
    vi.stubEnv('VD_INSTANCE_DIR', run);
    vi.stubEnv('VD_LOAD_SAVE', privateInput);
    vi.stubEnv('DB_DOCUMENTS_PATH', documents);
    vi.stubEnv('VOX_RL_CAPTURE_ROOT', join(privateUser, 'VoxDeorumRL'));
    vi.stubEnv('gamepipe_ID', 'vd-private');
    vi.stubEnv('gamepipe_TCP_PORT', '4123');
    vi.stubEnv('VOX_DEORUM_PAUSE_MUTEX_NAME', 'TurnByTurn_vd-private');
    host = new StandaloneHost({ ...retentionDefaults, rlRecording: true });
    await host.startGame('LoadGame.lua');
    expect(vi.mocked(prepareStandalone).mock.lastCall![0]).toMatchObject({ loadSave: join(privateUser, "ModdedSaves", "single", basename(privateInput)), autosaveDir: autosave });
    const env = {
      VOX_DEORUM_PIPE_NAME: 'vd-private', VOX_DEORUM_TCP_PORT: '4123',
      VOX_DEORUM_PAUSE_MUTEX_NAME: 'TurnByTurn_vd-private',
      VOX_RL_CAPTURE_ROOT: join(privateUser, 'VoxDeorumRL', host.prefix), VOX_RL_CAPTURE: '1',
    };
    expect(vi.mocked(spawn).mock.lastCall![2]?.env).toMatchObject(env);
    const checkpoint = await save(host.prefix + '-1.Civ5Save', 2);
    await writeFile(join(installedAutosave, host.prefix + '-2.Civ5Save'), 'unrelated');
    child.emit('close', 1);
    await host.startGame('LoadGame.lua');
    expect(vi.mocked(prepareStandalone).mock.lastCall![0]).toMatchObject({
      loadSave: checkpoint, autosaveDir: autosave,
      gameData: { ...snapshot(), dir: join(run, 'runs', host.prefix) },
    });
    expect(vi.mocked(spawn).mock.lastCall![2]?.env).toMatchObject(env);
    await save(host.prefix + '-Victory.Civ5Save', 3);
    await host.close(async () => child.emit('close', 0));
    await host.discardGameFiles();
    expect(await readdir(autosave)).toEqual([basename(privateInput)]);
    expect(await readFile(installed, 'utf8')).toBe('CIV5');
    expect(await readFile(join(installedAutosave, host.prefix + '-2.Civ5Save'), 'utf8')).toBe('unrelated');
  });

  it('does not fall back to installed saves if the isolated Documents path is missing', async () => {
    vi.stubEnv('VD_INSTANCE_DIR', userDir);
    vi.stubEnv('DB_DOCUMENTS_PATH', undefined);
    await save('AutoSave.Civ5Save', 100);
    await expect(host.startGame('LoadGame.lua')).rejects.toThrow(/DB_DOCUMENTS_PATH/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses an invalid initial save and copies a valid one into the private save folder', async () => {
    const { root: instanceRoot } = createInstance(userDir, true);
    const saveDir = join(userDir, 'private', 'ModdedSaves', 'single');
    await mkdir(saveDir, { recursive: true });
    vi.stubEnv('VD_INSTANCE_DIR', instanceRoot);
    const missing = await copyInitialSave(instanceRoot, saveDir).catch((error: Error) => error.message);
    expect(missing).toMatch(/checkpoint/i);
    expect(missing).toContain('--load');
    const victory = await save('VD-finished-Victory.Civ5Save', 1);
    const invalid = await copyInitialSave(instanceRoot, saveDir, victory).catch((error: Error) => error.message);
    expect(invalid).toContain(victory);
    expect(invalid).toMatch(/empty/i);
    const valid = await save('AutoSave.Civ5Save', 2);
    expect(await copyInitialSave(instanceRoot, saveDir, valid)).toBe(join(saveDir, 'AutoSave.Civ5Save'));
    expect(await readFile(join(saveDir, 'AutoSave.Civ5Save'), 'utf8')).toBe('CIV5');
    const longName = 'a'.repeat(80) + '.Civ5Save';
    const longSource = join(userDir, longName);
    await writeFile(longSource, 'CIV5');
    const longDir = join(userDir, 'p'.repeat(160));
    const tooLong = await copyInitialSave(instanceRoot, longDir, longSource).catch((error: Error) => error.message);
    expect(tooLong).toContain(join(longDir, longName));
    expect(tooLong).toMatch(/save name/i);
  });

  it('returns false while a game is running or the host is closing', async () => {
    await host.startGame('StartGame.lua');
    expect(await host.startGame('StartGame.lua')).toBe(false);
    expect(prepareStandalone).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
    await host.close(async () => child.emit('close', 0));
    expect(await host.startGame('StartGame.lua')).toBe(false);
    expect(prepareStandalone).toHaveBeenCalledOnce();
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('never falls back to another game after a fresh start', async () => {
    await host.startGame('StartGame.lua');
    child.emit('close', 1);
    await save('other.Civ5Save', 2);
    await expect(host.startGame('LoadGame.lua')).rejects.toThrow();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('reports crashes but accepts graceful exit even if the close reply is lost', async () => {
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    child.emit('close', 1);
    expect(exited).toHaveBeenCalledWith(1);
    await host.startGame('StartGame.lua');
    await host.close(async () => {
      child.emit('close', 0);
      throw new Error('IPC closed');
    });
    expect(child.kill).not.toHaveBeenCalled();
    expect(exited).toHaveBeenCalledTimes(1);
  });

  it('takes one game data snapshot for the whole game and recovers from it after a crash', async () => {
    await host.startGame('StartGame.lua');
    const { dir } = snapshot();
    expect(vi.mocked(ensureGameData).mock.calls).toEqual([[dir]]);
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].gameData).toEqual(snapshot());
    expect(readSaveMods).not.toHaveBeenCalled();
    const stagedScript = join(dir, 'game/Assets/DLC/VoxDeorum/CP v152/map.lua');
    expect(await readFile(stagedScript, 'utf8')).toBe('v152');
    child.emit('close', 1);
    await rm(join(userDir, 'MODS/CP v152'), { recursive: true });
    // The checkpoint the server wrote lists the build's mods, which the recovery keeps.
    const checkpoint = await save(host.prefix + '-1.Civ5Save', 2);
    await host.startGame('StartGame.lua');
    expect(ensureGameData).toHaveBeenCalledOnce();
    expect(readSaveMods).toHaveBeenCalledExactlyOnceWith(checkpoint);
    expect(vi.mocked(prepareStandalone).mock.lastCall![0]).toMatchObject({ loadSave: checkpoint, gameData: snapshot() });
    expect(await readFile(stagedScript, 'utf8')).toBe('v152');
    await host.close(async () => child.emit('close', 0));
    expect(existsSync(dir)).toBe(false);
  });

  it('refuses an explicit --load whose save lists other mod versions than the game data, starting nothing', async () => {
    const loaded = await save('AutoSave.Civ5Save', 1);
    vi.mocked(readSaveMods).mockResolvedValueOnce([`${communityPatch}|151|(1) Community Patch`]);
    const failure = host.startGame('LoadGame.lua');
    await expect(failure).rejects.toBeInstanceOf(GameDataError);
    await expect(failure).rejects.toThrow(`${loaded} was saved with other mods than the installed ones ` +
      '(only in the save: (1) Community Patch v151; only installed: (1) Community Patch v152)');
    expect(readSaveMods).toHaveBeenCalledExactlyOnceWith(loaded);
    expect(prepareStandalone).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
    await host.close(async () => {});
    expect(existsSync(snapshot().dir)).toBe(false);
  });

  /** Make the next snapshot a CP v3 build, chosen by VD_GAMEDATA_MODS when `selection` is given. */
  function buildWithCommunityPatch3(selection?: string[]): void {
    const original = vi.mocked(ensureGameData).getMockImplementation()!;
    vi.mocked(ensureGameData).mockImplementationOnce(async (destination, options) => {
      const built = await original(destination, options);
      return { ...built, manifest: { ...built.manifest, saveMods: [`${communityPatch}|3|(1) Community Patch`], selection } };
    });
  }

  it('advises how to match an explicit build to a loaded or recovered save from its snapshot, not the environment', async () => {
    const selection = [communityPatch, '8411a7a8-dad3-4622-a18e-fcc18324c799', '04c67ca5-d408-4b9e-be1b-bbc00e67fd8e'];
    const older = [`${communityPatch}|2|(1) Community Patch`];
    const expectExplicitFix = async (start: Promise<boolean>) => {
      await expect(start).rejects.toBeInstanceOf(GameDataError);
      const message = await start.catch((error: Error) => error.message);
      expect(message).toMatch(/save.*Community Patch v2.*installed.*Community Patch v3/i);
      expect(message).toMatch(/VD_GAMEDATA_MODS.*highest installed/i);
      expect(message).toMatch(/unset.*VD_GAMEDATA_MODS.*enable.*Mods menu.*exit/i);
    };
    await save('AutoSave.Civ5Save', 1);
    buildWithCommunityPatch3(selection);
    vi.mocked(readSaveMods).mockResolvedValueOnce(older);
    await expectExplicitFix(host.startGame('LoadGame.lua'));
    expect(spawn).not.toHaveBeenCalled();
    await host.close(async () => {});

    host = new StandaloneHost();
    buildWithCommunityPatch3(selection);
    await host.startGame('StartGame.lua');
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].gameData?.selection).toEqual(selection);
    child.emit('close', 1);
    await save(host.prefix + '-1.Civ5Save', 2);
    vi.mocked(readSaveMods).mockResolvedValueOnce(older);
    await expectExplicitFix(host.startGame('StartGame.lua'));
  });

  it('keeps the Mods menu advice for a desktop build even when VD_GAMEDATA_MODS is set later', async () => {
    await save('AutoSave.Civ5Save', 1);
    buildWithCommunityPatch3();
    vi.stubEnv('VD_GAMEDATA_MODS', communityPatch);
    vi.mocked(readSaveMods).mockResolvedValueOnce([`${communityPatch}|2|(1) Community Patch`]);
    const message = await host.startGame('LoadGame.lua').catch((error: Error) => error.message);
    expect(message).toMatch(/enable.*Mods menu.*exit.*new game/i);
    expect(message).not.toContain('VD_GAMEDATA_MODS');
  });

  it('resolves the game data again for the next game, including an explicit --load', async () => {
    await save('AutoSave.Civ5Save', 1);
    await host.startGame('StartGame.lua');
    await host.close(async () => child.emit('close', 0));
    host = new StandaloneHost();
    await host.startGame('LoadGame.lua');
    expect(vi.mocked(ensureGameData).mock.calls.map(([dir]) => basename(dir))).toEqual([expect.any(String), host.prefix]);
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].gameData).toEqual(snapshot());
    await host.close(async () => child.emit('close', 0));
  });

  it('starts no game and keeps no snapshot when the game data cannot be prepared', async () => {
    const error = new GameDataError('Game data: test preparation failure');
    vi.mocked(ensureGameData).mockImplementationOnce(async destination => {
      await mkdir(destination, { recursive: true });
      throw error;
    });
    const failure = host.startGame('StartGame.lua');
    await expect(failure).rejects.toBe(error);
    expect(spawn).not.toHaveBeenCalled();
    expect(prepareStandalone).not.toHaveBeenCalled();
    expect(existsSync(join(portableLayout().runs, host.prefix))).toBe(false);
  });

  it('cleans up the snapshot without interrupting an open MCP reader', async () => {
    await host.startGame('StartGame.lua');
    const dir = join(portableLayout().runs, host.prefix);
    const reader = new Database(join(dir, 'Civ5DebugDatabase.db'), { readonly: true });
    reader.prepare('SELECT count(*) FROM Units').get();
    let closed = false;
    const closing = host.close(async () => child.emit('close', 0)).then(() => { closed = true; });
    try {
      if (process.platform === 'win32') {
        // Windows holds the file until the reader closes it, so cleanup must retry.
        await new Promise(resolve => globalThis.setTimeout(resolve, 300));
        expect(closed).toBe(false);
        expect(existsSync(join(dir, 'Civ5DebugDatabase.db'))).toBe(true);
      } else {
        // Unix unlinks the file while the reader still has a valid handle.
        await closing;
        expect(existsSync(dir)).toBe(false);
        expect(reader.prepare('SELECT count(*) FROM Units').pluck().get()).toBe(0);
      }
    } finally {
      reader.close();
    }
    await closing;
    expect(existsSync(dir)).toBe(false);
  });

  it('lets a slow native game exit after 15 seconds without forcing termination', async () => {
    await host.startGame('StartGame.lua');
    vi.mocked(delay).mockImplementation(async ms => {
      if (ms! > 15000) child.emit('close', 0);
    });
    await host.close(async () => undefined);
    expect(child.kill).not.toHaveBeenCalled();
  });

  it('waits for a retained game to close when Windows refuses termination', async () => {
    host = new StandaloneHost(retentionDefaults);
    await host.startGame('StartGame.lua');
    vi.mocked(delay).mockResolvedValueOnce(undefined);
    vi.mocked(child.kill).mockImplementationOnce(() => {
      setImmediate(() => child.emit('close', 0));
      return false;
    });
    try {
      await host.close(async () => undefined);
      expect(child.kill).toHaveBeenCalledOnce();
      expect(existsSync(snapshot().dir)).toBe(false);
    } finally {
      await host.discardGameFiles();
    }
  });

  it('keeps the snapshot when termination was refused and the game never closed', async () => {
    await host.startGame('StartGame.lua');
    vi.mocked(child.kill).mockReturnValueOnce(false);
    vi.mocked(delay).mockResolvedValue(undefined);
    await expect(host.close(async () => undefined)).rejects.toThrow(/failed to exit/);
    expect(existsSync(snapshot().dir)).toBe(true);
  });

  it('bounds an unresponsive close request by killing the child', async () => {
    await host.startGame('StartGame.lua');
    vi.mocked(delay).mockResolvedValue(undefined);
    await host.close(() => new Promise(() => {}));
    expect(child.kill).toHaveBeenCalledOnce();
  });
});
