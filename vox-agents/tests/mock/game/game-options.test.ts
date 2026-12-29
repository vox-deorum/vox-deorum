/**
 * What the setup editor can offer: read from Civ V's cache, or from a build when there is none.
 * The build itself is faked here; `game-options-worker.test.ts` runs the real worker.
 */

import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readGameOptions } from '../../../src/game/game-options-reader.js';
import { findMap } from '../../../src/game/game-settings.js';
import { gameplayFile, localizationFile } from '../../../src/portable/layout.js';
import { buildMapsSql, writeGameCache } from '../../helpers/game-options-data.js';

/** The fake build worker and the platform, shared with the hoisted mocks. */
const host = vi.hoisted(() => ({ windows: true, root: '', workers: [] as { job: { copy: string }; worker: import('node:events').EventEmitter }[] }));

vi.mock('node:worker_threads', async importOriginal => ({
  ...await importOriginal<typeof import('node:worker_threads')>(),
  Worker: class {
    constructor(_entry: unknown, options: { workerData: { copy: string } }) {
      const worker: EventEmitter = Object.assign(new EventEmitter(), { unref() {}, postMessage() {}, terminate: async () => worker.emit('exit', 1) });
      host.workers.push({ job: options.workerData, worker });
      return worker;
    }
  },
}));
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  /** Answer the registry query the way `reg` prints it. */
  execFile: (_file: string, _args: string[], _options: unknown, done: (error: null, output: { stdout: string }) => void) =>
    done(null, { stdout: "\r\nHKEY_CURRENT_USER\\Software\\Vox Deorum\r\n    GameDir    REG_SZ    D:\\Games\\Sid Meier's Civilization V\r\n" }),
}));
vi.mock('../../../src/portable/layout.js', async importOriginal => {
  const layout = await importOriginal<typeof import('../../../src/portable/layout.js')>();
  return {
    ...layout, isPortable: () => !host.windows,
    portableLayout: (root = host.root) => layout.portableLayout(root),
  };
});

let userDir: string;
let cache: string;
let options: typeof import('../../../src/game/game-options.js');

beforeEach(async () => {
  host.root = mkdtempSync(join(tmpdir(), 'vd-options-'));
  host.windows = true;
  host.workers.length = 0;
  vi.stubEnv('DB_DOCUMENTS_PATH', host.root);
  userDir = join(host.root, 'My Games', "Sid Meier's Civilization 5");
  cache = join(userDir, 'cache');
  vi.resetModules();
  options = await import('../../../src/game/game-options.js');
});

afterEach(() => {
  // The parent removes a worker's folder once it exits.
  for (const { worker } of host.workers) worker.emit('exit', 0);
  vi.unstubAllEnvs();
  rmSync(host.root, { recursive: true, force: true });
});

/** Install the VP64 server, by default where the player's installer puts it. */
function installServer(folder = join(userDir, 'MODS', '(1) Community Patch', 'VP64')): void {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'VP64Server.exe'), '');
}

/** Start the preparation and wait until it asks for a build. */
async function startBuild() {
  installServer();
  const done = options.prepareGameOptions();
  await vi.waitFor(() => expect(host.workers).toHaveLength(1));
  return { done, worker: host.workers[0].worker };
}

/** Options read from another fixture, standing in for a build's. */
function builtOptions() {
  const folder = join(host.root, 'built');
  writeGameCache(folder, { maps: buildMapsSql });
  return readGameOptions(join(folder, gameplayFile), join(folder, localizationFile));
}

describe('reading the game data', () => {
  /** Read the options of a cache written for this test. */
  const read = (settings?: Parameters<typeof writeGameCache>[1]) => {
    writeGameCache(cache, settings);
    return readGameOptions(join(cache, gameplayFile), join(cache, localizationFile));
  };

  it('offers what the tables hold, under the names the game shows', () => {
    const found = read();
    expect(found.eras).toEqual([{ key: 'ERA_ANCIENT', name: 'Ancient Era' }, { key: 'ERA_ENLIGHTENMENT', name: 'Enlightenment Era' }]);
    expect(found.difficulties.map(option => option.name)).toEqual(['Chieftain', 'Prince']);
    expect(found.sizes).toEqual([
      { key: 'WORLDSIZE_DUEL', name: 'Duel', players: 2, cityStates: 4 }, { key: 'WORLDSIZE_GIANT', name: 'Giant', players: 16, cityStates: 30 },
    ]);
    expect(found).toMatchObject({ maxPlayers: 16, maxCityStates: 41 });
  });

  it('offers playable civilizations that have a leader and says which a computer player can take', () => {
    expect(read().civilizations).toEqual([
      { key: 'CIVILIZATION_HUMAN_ONLY', name: 'Atlantis', computer: false },
      { key: 'CIVILIZATION_ROME', name: 'Rome', computer: true },
      { key: 'CIVILIZATION_ZULU', name: 'The Zulus', computer: true },
    ]);
  });

  it("offers a mod's map in place of the original with the same file name, and no hidden or multiplayer map", () => {
    expect(read().maps).toEqual([
      { key: 'Assets\\Maps\\Boreal.lua', name: 'Boreal for VP' },
      { key: 'Assets\\Maps\\Communitu_79a.lua', name: 'Communitu_79a v3.1.0' },
      { key: 'Assets\\Maps\\Continents.lua', name: 'Continents' },
      { key: 'Assets\\Maps\\Highlands.lua', name: 'Highlands for VP' },
      { key: 'Assets\\DLC\\Expansion\\Maps\\Shuffle.lua', name: 'Shuffle' },
    ]);
  });

  it('offers the same maps from a build, which registers a mod\'s map under the short path', () => {
    expect(read({ maps: buildMapsSql }).maps).toEqual([
      { key: 'Assets\\Maps\\Boreal.lua', name: 'Boreal for VP' }, { key: 'Assets\\Maps\\Highlands.lua', name: 'Highlands for VP' },
      { key: 'Assets\\DLC\\Expansion\\Maps\\Shuffle.lua', name: 'Shuffle' },
    ]);
  });

  it('recognizes a setup that names a map in another way or one it does not offer', () => {
    const found = read();
    expect(findMap(found, 'assets/maps/highlands.lua')?.name).toBe('Highlands for VP');
    expect(findMap(found, 'Assets\\DLC\\Expansion\\Maps\\Boreal.lua')?.name).toBe('Boreal');
    expect(findMap(found, 'Assets/Maps/Secret.lua')?.name).toBe('Secret');
    expect(findMap(found, 'Assets\\Maps\\Atlantis.lua')).toBeUndefined();
  });

  it('starts a new setup on defaults the game has', () => {
    expect(read().defaults).toEqual({
      mapScript: 'Assets\\Maps\\Communitu_79a.lua', difficulty: 'HANDICAP_PRINCE', speed: 'GAMESPEED_STANDARD',
      era: 'ERA_ANCIENT', climate: 'CLIMATE_TEMPERATE', seaLevel: undefined,
    });
  });

  it('refuses the data of a game without the mods and an unfinished cache', () => {
    expect(() => read({ modded: false })).toThrow(/Vox Deorum/);
    rmSync(cache, { recursive: true });
    expect(() => read({ maps: '' })).toThrow(/incomplete/);
  });
});

describe('preparing at startup', () => {
  it("uses Civ V's cache without building", async () => {
    writeGameCache(cache);
    installServer();
    await options.prepareGameOptions();
    expect(await options.getGameOptionsState()).toMatchObject({ state: 'ready', options: { maxPlayers: 16 } });
    expect(host.workers).toHaveLength(0);
  });

  it.each([['no cache', undefined], ['a cache without the mods', false]])('builds from the installed server with %s', async (_, modded) => {
    if (modded !== undefined) writeGameCache(cache, { modded });
    const { done, worker } = await startBuild();
    expect(host.workers[0].job).toMatchObject({
      store: expect.stringMatching(/gamedata-options$/),
      folders: { gameDir: "D:\\Games\\Sid Meier's Civilization V", userDir, binDir: join(userDir, 'MODS', '(1) Community Patch', 'VP64') },
    });
    expect(await options.getGameOptionsState()).toEqual({ state: 'building' });
    const built = builtOptions();
    worker.emit('message', { options: built });
    await done;
    expect(await options.getGameOptionsState()).toEqual({ state: 'ready', options: built });
    expect(host.workers).toHaveLength(1);
  });

  it("prefers a checkout's own server, with the game folder Vox Deorum's installer recorded", async () => {
    const binDir = join(host.root, 'temp', 'vp64', 'release', 'bin');
    installServer(binDir);
    await startBuild();
    expect(host.workers[0].job).toMatchObject({ folders: { gameDir: "D:\\Games\\Sid Meier's Civilization V", userDir, binDir } });
  });

  it('removes the private copy of a build that shutdown ends by force', async () => {
    const { processManager } = await import('../../../src/agents/runtime/process-manager.js');
    const register = vi.spyOn(processManager, 'register').mockImplementation(() => {});
    const { done } = await startBuild();
    const { copy } = host.workers[0].job;
    writeFileSync(join(copy, gameplayFile), 'half written');
    await register.mock.calls[0][1]();
    await done;
    expect(existsSync(copy)).toBe(false);
  });

  it("prefers a cache Civ V writes during or after the build", async () => {
    const { done, worker } = await startBuild();
    writeGameCache(cache);
    const fromCache = await options.getGameOptionsState();
    expect(fromCache.state).toBe('ready');
    worker.emit('message', { options: builtOptions() });
    await done;
    expect(await options.getGameOptionsState()).toEqual(fromCache);
  });

  it.each([
    ['reports a failure', (worker: EventEmitter) => worker.emit('message', { error: 'Game data: Cannot read the game.' }), /^Cannot read the game\.$/],
    ['crashes', (worker: EventEmitter) => worker.emit('error', new Error('Out of memory')), /Out of memory/],
    ['is interrupted', (worker: EventEmitter) => worker.emit('exit', 1), /stopped/],
  ])('keeps the reason when the build %s, until Civ V has written a cache', async (_, fail, reason) => {
    const { done, worker } = await startBuild();
    fail(worker);
    await expect(done).resolves.toBeUndefined();
    expect(await options.getGameOptionsState()).toEqual({ state: 'unavailable', reason: expect.stringMatching(reason) });
    expect(host.workers).toHaveLength(1);
    writeGameCache(cache);
    expect((await options.getGameOptionsState()).state).toBe('ready');
  });

  it.each([['without the server', true], ['off Windows', false]])('ends as unavailable %s', async (_, windows) => {
    host.windows = windows;
    if (!windows) installServer();
    await options.prepareGameOptions();
    expect(await options.getGameOptionsState()).toEqual({ state: 'unavailable', reason: expect.any(String) });
    expect(host.workers).toHaveLength(0);
  });
});

describe('a cache that changes', () => {
  /** Change the cache's gameplay data and its file time. */
  function change(sql: string, seconds: number) {
    const db = new Database(join(cache, gameplayFile));
    db.exec(sql);
    db.close();
    utimesSync(join(cache, gameplayFile), seconds, seconds);
  }
  /** The era names on offer now. */
  const eras = async () => {
    const state = await options.getGameOptionsState();
    return state.state === 'ready' ? state.options.eras.map(era => era.name) : state;
  };

  it('is read again, and keeps the last modded game while Civ V runs without the mods', async () => {
    writeGameCache(cache);
    await options.prepareGameOptions();
    expect(await eras()).toEqual(['Ancient Era', 'Enlightenment Era']);
    change("INSERT INTO Eras VALUES (2, 'ERA_SPACE', 'Space Era')", 1000);
    expect(await eras()).toContain('Space Era');
    change('UPDATE CustomModOptions SET Value = 0; DELETE FROM Eras', 2000);
    expect(await eras()).toContain('Space Era');
  });

  it('is read once Civ V has released it, without waiting', async () => {
    writeGameCache(cache);
    host.windows = false;
    const writer = new Database(join(cache, gameplayFile));
    writer.exec('BEGIN EXCLUSIVE');
    try {
      const start = Date.now();
      await options.prepareGameOptions();
      expect((await options.getGameOptionsState()).state).toBe('unavailable');
      expect(Date.now() - start).toBeLessThan(2000);
    } finally {
      writer.exec('ROLLBACK');
      writer.close();
    }
    expect((await options.getGameOptionsState()).state).toBe('ready');
  });

  it('is read again when Civ V replaced it during the read', async () => {
    writeGameCache(cache);
    await options.prepareGameOptions();
    change("INSERT INTO Eras VALUES (2, 'ERA_SPACE', 'Space Era')", 1000);
    const reader = await import('../../../src/game/game-options-reader.js');
    const read = reader.readGameOptions;
    vi.spyOn(reader, 'readGameOptions').mockImplementationOnce((...files) => {
      const mixed = read(...files);
      change("INSERT INTO Eras VALUES (3, 'ERA_LATE', 'Late Era')", 2000);
      return mixed;
    });
    expect(await eras()).toEqual(['Ancient Era', 'Enlightenment Era']);
    expect(await eras()).toContain('Late Era');
  });

  it('is looked for again after its folder could not be found', async () => {
    host.windows = false;
    writeGameCache(cache);
    const files = await import('../../../src/game/civ5-user-files.js');
    vi.spyOn(files, 'getCiv5UserFilePath').mockRejectedValueOnce(new Error('No Documents folder'));
    expect((await options.getGameOptionsState()).state).toBe('unavailable');
    expect((await options.getGameOptionsState()).state).toBe('ready');
  });

  it('keeps the same result while the files stay the same', async () => {
    writeGameCache(cache);
    await options.prepareGameOptions();
    const first = await options.getGameOptionsState();
    const second = await options.getGameOptionsState();
    expect(first.state === 'ready' && second.state === 'ready' && first.options === second.options).toBe(true);
  });
});
