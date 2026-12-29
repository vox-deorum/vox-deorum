/**
 * Victory archive and working database cleanup through KnowledgeManager and KnowledgeStore, with
 * real SQLite files: each victory archives its own store, PlayerVictory follows every attempt, and
 * the game database is deleted only after its store closes with a successful archive.
 */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The 10 second victory wait can be held so tests act while a victory is in progress. */
const timers = vi.hoisted(() => ({
  hold: undefined as Promise<void> | undefined,
  reached: undefined as (() => void) | undefined,
}));
vi.mock('node:timers/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:timers/promises')>();
  return {
    ...actual,
    setTimeout: (ms: number, value?: unknown) => {
      if (ms < 5000) return actual.setTimeout(ms, value);
      if (ms === 10000 && timers.hold) {
        timers.reached?.();
        return timers.hold.then(() => value);
      }
      return Promise.resolve(value);
    },
  };
});

const mockEnv = vi.hoisted(() => ({ documentsPath: '' }));
vi.mock('../../../src/utils/config.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/utils/config.js')>(),
  getDocumentsPath: vi.fn(async () => mockEnv.documentsPath),
}));

import Database from 'better-sqlite3';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { bridgeManager, gameDatabase, knowledgeManager, MCPServer } from '../../../src/server.js';
import { KnowledgeManager } from '../../../src/knowledge/manager.js';
import { KnowledgeStore } from '../../../src/knowledge/store.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappingTables, MappingMismatchError } from '../../../src/database/manager.js';
import type { GameEvent } from '../../../src/bridge/manager.js';
import type { GameIdentity } from '../../../src/knowledge/getters/game-identity.js';
import { connectToolClient } from '../tool-client.js';
import createSetStrategyTool from '../../../src/tools/actions/set-strategy.js';
import createGetNewspaperEvidenceTool from '../../../src/tools/knowledge/get-newspaper-evidence.js';
import { createSaveNewspaperCheckTool } from '../../../src/tools/knowledge/newspaper-publication.js';
import { sql } from 'kysely';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import type { HostRetention } from '../../../src/knowledge/helpers/archive.js';
import { supersedeArchiveAttempt } from '../../../src/knowledge/helpers/database-files.js';

const originalCwd = process.cwd();
let manager: KnowledgeManager;
let root: string;
let workDir: string;
let savesDir: string;
let game: GameIdentity;
let mappingsMatch: boolean;
let retention: HostRetention | undefined;
let notify: ReturnType<typeof vi.spyOn>;
let receive: (event: Omit<GameEvent, 'timestamp'> & { id?: number }) => Promise<void>;
let removeListeners: () => void;

/** Deliver a DLL status event and wait for the handler. */
const dllStatus = (connected: boolean) => receive({ type: 'dll_status', payload: { connected } });
/** Deliver a victory for player 1. */
const victory = (id: number) => receive({ id, type: 'PlayerVictory', payload: { PlayerID: 1, VictoryType: 2 } });
/** Deliver an ordinary event. */
const campCleared = (id: number) => receive({ id, type: 'BarbariansCampCleared', payload: { PlotX: 5, PlotY: 6, PlayerID: 1 } });
/** The working database of a game. */
const gameDb = (gameId: string) => path.join(workDir, 'data', `${gameId}.db`);
/** A seat telemetry database of a game. */
const seatDb = (gameId: string) => path.join(root, 'vox-agents', 'telemetry', 'simple-strategist', `${gameId}-player-0.db`);
/** The archived game database copies. */
const archivedGameDbs = () => fs.existsSync(path.join(workDir, 'archive', 'none'))
  ? fs.readdirSync(path.join(workDir, 'archive', 'none')).filter(name => /_\d+\.db$/.test(name))
    .map(name => path.join(workDir, 'archive', 'none', name))
  : [];
/** PlayerVictory notifications sent so far. */
const victories = () => notify.mock.calls.filter(call => call[0] === 'PlayerVictory');

/** Read one metadata value and the stored event IDs from a closed database file. */
function readFile(file: string, key: string): { value?: string; events: number[] } {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare('SELECT Value FROM GameMetadata WHERE Key = ?').get(key) as { Value: string } | undefined;
    const events = db.prepare('SELECT ID FROM GameEvents ORDER BY ID').pluck().all() as number[];
    return { value: row?.Value, events };
  } finally {
    db.close();
  }
}

/** Create a closed seat telemetry database with one row. */
function writeSeat(gameId: string): void {
  fs.mkdirSync(path.dirname(seatDb(gameId)), { recursive: true });
  const db = new Database(seatDb(gameId));
  db.exec('CREATE TABLE spans (name TEXT)');
  db.close();
}

/** Hold the next victory at its last wait; resolves `reached` once it gets there. */
function holdVictory(): { reached: Promise<void>; release: () => void } {
  let release!: () => void;
  timers.hold = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { timers.reached = resolve; });
  return { reached, release: () => { timers.hold = undefined; release(); } };
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vox-store-archive-'));
  workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  // The manager reads its Lua scripts relative to the working folder.
  fs.cpSync(path.join(originalCwd, 'lua'), path.join(workDir, 'lua'), { recursive: true });
  process.chdir(workDir);
  mockEnv.documentsPath = path.join(root, 'documents');
  vi.stubEnv('LOCALAPPDATA', path.join(root, 'local'));
  savesDir = path.join(mockEnv.documentsPath, 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single', 'auto');
  fs.mkdirSync(savesDir, { recursive: true });
  fs.writeFileSync(path.join(savesDir, 'auto.Civ5Save'), 'SAVE');
  timers.hold = undefined;

  manager = new KnowledgeManager();
  (manager as any).config.databasePath = path.join(workDir, 'data');
  game = { gameId: 'game-one', turn: 10, activePlayerId: 1 };
  mappingsMatch = true;
  retention = undefined;
  vi.spyOn(gameDatabase, 'reloadMappings').mockImplementation(async () => {
    if (!mappingsMatch) throw new MappingMismatchError('Units differ');
  });
  vi.spyOn(bridgeManager, 'pauseGame').mockResolvedValue(true);
  vi.spyOn(bridgeManager, 'executeLuaScript').mockImplementation(async (_script, target) => ({
    success: true, result: target === 'client' ? retention ?? false : undefined,
  }));
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  vi.spyOn(LuaFunction.prototype, 'register').mockResolvedValue(true);
  vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') {
      return { success: true, result: { tables: Object.fromEntries(enumMappingTables.map(([table]) => [table, { Count: 1, Checksum: 1 }])) } };
    }
    if (this.name === 'syncGameIdentity') return { success: true, result: { ...game } };
    return { success: false };
  });
  // The store checks the server's manager; point it at this test's manager.
  vi.spyOn(knowledgeManager, 'isActiveStore').mockImplementation(store => manager.isActiveStore(store));
  vi.spyOn(MCPServer.getInstance(), 'sendHeartbeat').mockImplementation(() => undefined);
  notify = vi.spyOn(MCPServer.getInstance(), 'sendNotification').mockImplementation(() => undefined);

  const connected = bridgeManager.listeners('connected');
  const events = bridgeManager.listeners('gameEvent');
  await manager.initialize();
  const listener = bridgeManager.listeners('gameEvent').find(current => !events.includes(current))!;
  receive = event => listener.call(bridgeManager, { timestamp: '2026-01-01T00:00:00Z', ...event });
  removeListeners = () => {
    for (const current of bridgeManager.listeners('connected')) {
      if (!connected.includes(current)) bridgeManager.off('connected', current);
    }
    bridgeManager.off('gameEvent', listener);
  };
  await dllStatus(true);
});

afterEach(async () => {
  removeListeners();
  await manager.shutdown();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  fs.rmSync(root, { recursive: true, force: true });
});

it('serializes overlapping switches and keeps the original game when Civ loads another save during victory', async () => {
  writeSeat('game-one');
  const store = manager.getStore();
  const held = holdVictory();
  const victoryDone = victory(10_000_001);
  await held.reached;

  game = { gameId: 'game-two', turn: 1, activePlayerId: 0 };
  fs.writeFileSync(path.join(savesDir, 'auto.Civ5Save'), 'NEW GAME SAVE');
  const switched = dllStatus(true);
  const switchedAgain = dllStatus(true);
  // The closing store still belongs to the victory and refuses new work.
  await vi.waitFor(() => expect(store.isClosing()).toBe(true));
  expect(manager.getGameId()).toBe('game-one');
  await campCleared(10_000_002);
  held.release();
  await Promise.all([victoryDone, switched, switchedAgain]);

  expect(victories()).toEqual([[
    'PlayerVictory', 1, expect.any(Number), 10_000_001,
    { gameID: 'game-one', attemptId: null, archivedTelemetry: [] },
  ]]);
  expect(manager.getGameId()).toBe('game-two');
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
  expect(fs.existsSync(gameDb('game-two'))).toBe(true);
  expect(notify.mock.calls.filter(call => call[0] === 'GameSwitched')).toHaveLength(2);
  expect(archivedGameDbs()).toHaveLength(0);
  expect(readFile(gameDb('game-one'), 'lastSave').events).toEqual([10_000_001]);
  // Telemetry is Vox Agents' to delete.
  expect(fs.existsSync(seatDb('game-one'))).toBe(true);
});

it('lets a mapping mismatch close wait for cleanup before the same game reopens fresh', async () => {
  const store = manager.getStore();
  const held = holdVictory();
  const victoryDone = victory(10_000_001);
  await held.reached;

  mappingsMatch = false;
  await dllStatus(false);
  const mismatch = dllStatus(true);
  await vi.waitFor(() => expect(store.isClosing()).toBe(true));
  held.release();
  await Promise.all([victoryDone, mismatch]);
  expect(fs.existsSync(gameDb('game-one'))).toBe(false);
  expect(archivedGameDbs()).toHaveLength(1);

  mappingsMatch = true;
  await dllStatus(false);
  await dllStatus(true);
  expect(manager.getGameId()).toBe('game-one');
  expect(await manager.getStore().getMetadata('victoryType')).toBeUndefined();
  await manager.shutdown();
  // The reopened store had no archive attempt, so its file stays.
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
});

it('still sends PlayerVictory after a failed attempt and keeps the database', async () => {
  writeSeat('game-one');
  fs.rmSync(savesDir, { recursive: true });
  await victory(10_000_001);
  expect(victories()).toEqual([[
    'PlayerVictory', 1, expect.any(Number), 10_000_001, { gameID: 'game-one', attemptId: null, archivedTelemetry: [] },
  ]]);
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
  expect(fs.existsSync(seatDb('game-one'))).toBe(true);
});

it('records later events while a victory archives and labels the victory with its own turn', async () => {
  const store = manager.getStore();
  const held = holdVictory();
  const victoryDone = victory(10_000_005);
  await held.reached;

  // Later events are recorded and announced while the archive is still waiting.
  await campCleared(11_000_001);
  await campCleared(12_000_002);
  expect(manager.getTurn()).toBe(12);
  expect(notify.mock.calls.filter(call => call[0] === 'BarbariansCampCleared').map(call => call.slice(2, 4)))
    .toEqual([[11, 11_000_001], [12, 12_000_002]]);
  expect(victories()).toEqual([]);

  held.release();
  await victoryDone;
  expect(victories()).toEqual([[
    'PlayerVictory', 1, 10, 10_000_005, expect.objectContaining({ gameID: 'game-one' }),
  ]]);
  const rows = (store as any).sqliteDb.prepare('SELECT ID, Turn FROM GameEvents ORDER BY ID').all();
  expect(rows).toEqual([
    { ID: 10_000_005, Turn: 10 }, { ID: 11_000_001, Turn: 11 }, { ID: 12_000_002, Turn: 12 },
  ]);
});

it('reports the exact host save and closed game snapshot for a retained victory', async () => {
  retention = { prefix: 'VD-host-one', saves: 'final', rlRecording: false };
  const save = path.join(savesDir, 'VD-host-one-Victory.Civ5Save');
  fs.writeFileSync(save, 'VICTORY');
  // A newer save and additional telemetry for a similarly named game are not selected.
  fs.writeFileSync(path.join(savesDir, 'VD-host-two-Victory.Civ5Save'), 'OTHER');
  fs.utimesSync(save, new Date('2026-01-01'), new Date('2026-01-01'));
  writeSeat('game-one');
  writeSeat('game-one-other');
  const store = manager.getStore();
  await store.setMetadata('requestedGameSettings', '{"map":"Continents"}');
  await store.setMetadata('mapRandSeed', '123');

  // Add a write after the initial snapshot, but before the store can finish closing.
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const admitted = store.admit(async () => {
    await gate;
    await store.setMetadata('syncRandSeed', '456');
  });
  const done = victory(10_000_001);
  try {
    await vi.waitFor(() => expect(store.isClosing()).toBe(true));
    expect(victories()).toHaveLength(0);
  } finally { release(); }
  await Promise.all([done, admitted]);

  const [notification] = victories();
  expect(notification.slice(0, 4)).toEqual(['PlayerVictory', 1, 10, 10_000_001]);
  const report = notification[4] as any;
  expect(report).toMatchObject({
    gameID: 'game-one', hostPrefix: retention.prefix, victoryType: 2,
    archiveSucceeded: true, attemptId: expect.any(String), recordingPath: null,
    archivedTelemetry: [{ source: seatDb('game-one'), archive: expect.any(String) }],
  });
  expect(path.dirname(report.archiveFolder)).toBe(path.dirname(gameDb('game-one')));
  expect(path.dirname(report.databasePath)).toBe(report.archiveFolder);
  expect(fs.readFileSync(report.savePath, 'utf8')).toBe('VICTORY');
  expect(fs.existsSync(gameDb('game-one'))).toBe(false);
  expect(fs.existsSync(seatDb('game-one'))).toBe(true);
  expect(readFile(report.databasePath, 'requestedGameSettings').value).toBe('{"map":"Continents"}');
  expect(readFile(report.databasePath, 'mapRandSeed').value).toBe('123');
  expect(readFile(report.databasePath, 'syncRandSeed')).toEqual({ value: '456', events: [10_000_001] });
  expect(Number(readFile(report.databasePath, 'victoryType').value)).toBe(2);
  expect(store.isInitialized()).toBe(false);
  expect(archivedGameDbs()).toHaveLength(0);
});

it('reports the numeric victory type while the stored event and metadata keep its name', async () => {
  retention = { prefix: 'VD-host-one', saves: 'none', rlRecording: false };
  enumMappings.VictoryType = { 2: 'Domination' };
  try {
    await victory(10_000_001);
  } finally {
    delete enumMappings.VictoryType;
  }
  const report = victories()[0][4] as any;
  expect(report.victoryType).toBe(2);
  expect(readFile(report.databasePath, 'victoryType').value).toBe('Domination');
  const db = new Database(report.databasePath, { readonly: true, fileMustExist: true });
  try {
    const payload = db.prepare('SELECT Payload FROM GameEvents WHERE ID = ?').pluck().get(10_000_001) as string;
    expect(JSON.parse(payload)).toMatchObject({ PlayerID: 1, VictoryType: 'Domination' });
  } finally {
    db.close();
  }
});

it('includes only reported game settings in the retained victory recording', async () => {
  retention = { prefix: 'VD-host-one', saves: 'none', rlRecording: true };
  const captures = path.join(root, 'captures');
  vi.stubEnv('VOX_RL_CAPTURE_ROOT', captures);
  const segments = path.join(captures, 'game-one', 'segments');
  fs.mkdirSync(segments, { recursive: true });
  fs.writeFileSync(path.join(segments, 'stream.bin'), 'stream');
  const store = manager.getStore();
  await store.setMetadata('mapType', 'Vox_Deorum');
  await store.setMetadata('mapSize', 'Standard');
  await store.setMetadata('unrelated', 'private');
  await victory(10_000_001);
  const report = victories()[0][4] as { recordingPath: string };
  expect(report).toMatchObject({ archiveSucceeded: true });
  const settings = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c',
    'import sys, zipfile; print(zipfile.ZipFile(sys.argv[1]).read("game-one/settings.json").decode())',
    report.recordingPath], { encoding: 'utf8' });
  expect(JSON.parse(settings)).toEqual({ mapType: 'Vox_Deorum', mapSize: 'Standard' });
});

it('reports a partial retained archive as failed without substituting a different save', async () => {
  retention = { prefix: 'VD-host-one', saves: 'final', rlRecording: false };
  writeSeat('game-one');
  await victory(10_000_001);
  const report = victories()[0][4] as any;
  expect(report).toMatchObject({
    gameID: 'game-one', hostPrefix: retention.prefix, archiveSucceeded: false,
    savePath: null, databasePath: expect.any(String),
    archivedTelemetry: [{ source: seatDb('game-one'), archive: expect.any(String) }],
  });
  expect(Number(readFile(report.databasePath, 'victoryType').value)).toBe(2);
  expect(fs.existsSync(path.join(savesDir, 'auto.Civ5Save'))).toBe(true);
});

it('reports failure and keeps the working database if the retained snapshot cannot be refreshed', async () => {
  retention = { prefix: 'VD-host-one', saves: 'none', rlRecording: false };
  const backup = Database.prototype.backup;
  let copies = 0;
  vi.spyOn(Database.prototype, 'backup').mockImplementation(function (this: Database.Database, dest, options) {
    if (this.name === gameDb('game-one') && ++copies === 2) return Promise.reject(new Error('refresh failed'));
    return backup.call(this, dest, options);
  });
  await victory(10_000_001);
  const report = victories()[0][4] as any;
  expect(report).toMatchObject({ archiveSucceeded: false, savePath: null, databasePath: expect.any(String) });
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
  expect(fs.existsSync(report.databasePath)).toBe(true);
});

it('reports a failed retained victory even when recording its last event ID fails', async () => {
  retention = { prefix: 'VD-host-one', saves: 'none', rlRecording: false };
  const store = manager.getStore();
  const write = store.setMetadata.bind(store);
  vi.spyOn(store, 'setMetadata').mockImplementation(async (key, value) => {
    if (key === 'lastID') throw new Error('last event ID write failed');
    await write(key, value);
  });
  await victory(10_000_001);
  expect(victories()[0][4]).toMatchObject({ archiveSucceeded: false, hostPrefix: retention.prefix });
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
});

it('grants no retained cleanup permission after a newer attempt supersedes it before close', async () => {
  retention = { prefix: 'VD-host-one', saves: 'none', rlRecording: false };
  writeSeat('game-one');
  const store = manager.getStore();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const admitted = store.admit(() => gate);
  const done = victory(10_000_001);
  try {
    await vi.waitFor(() => expect(store.isClosing()).toBe(true));
    const newer = await supersedeArchiveAttempt(path.dirname(path.dirname(seatDb('game-one'))), 'game-one');
    await newer.release();
  } finally { release(); }
  await Promise.all([done, admitted]);
  expect(victories()[0][4]).toMatchObject({
    archiveSucceeded: false, attemptId: null, archivedTelemetry: [],
  });
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
  expect(fs.existsSync(seatDb('game-one'))).toBe(true);
});

it('drops the permission of an earlier attempt when a repeated victory fails', async () => {
  await victory(10_000_001);
  expect(victories().at(-1)![4]).toMatchObject({ gameID: 'game-one' });
  fs.rmSync(savesDir, { recursive: true });
  await victory(10_000_002);
  expect(victories()).toHaveLength(2);
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
});

it('waits on shutdown for admitted work and queued writes, refusing later work', async () => {
  const store = manager.getStore();
  let open!: () => void;
  const gate = new Promise<void>(resolve => { open = resolve; });
  const admitted = store.admit(async () => {
    await gate;
    await store.setMetadata('held', 'written');
  });
  const shutdown = manager.shutdown();
  await vi.waitFor(() => expect(store.isClosing()).toBe(true));
  await store.insertRenderEvent(1, 10, 'AnimationStarted', {});
  await campCleared(10_000_003);
  expect(await store.admit(async () => 'late')).toBeUndefined();
  open();
  await Promise.all([admitted, shutdown]);
  await expect(store.setMetadata('after', 'close')).rejects.toThrow();

  const file = gameDb('game-one');
  expect(readFile(file, 'held')).toEqual({ value: 'written', events: [] });
  expect(readFile(file, 'lastSave').value).toBeDefined();
  const db = new Database(file, { readonly: true });
  expect(db.prepare('SELECT COUNT(*) FROM RenderEvents').pluck().get()).toBe(0);
  db.close();
});

it('drains a real strategy tool and autosave before shutdown, refreshing the eligible archive', async () => {
  await victory(10_000_001);
  const store = manager.getStore();
  vi.spyOn(knowledgeManager, 'runAdmitted').mockImplementation(operation => manager.runAdmitted(operation));
  vi.spyOn(knowledgeManager, 'getStore').mockImplementation(() => manager.getStore());
  const tool = createSetStrategyTool();
  enumMappings.GrandStrategy = { 1: 'Conquest', 2: 'Culture' };
  let resume!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  const enteredTool = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'default-func-set-strategy') {
      entered();
      await gate;
      return { success: true, result: { Changed: true, GrandStrategy: 1, EconomicStrategies: [], MilitaryStrategies: [] } };
    }
    return { success: true, result: true };
  });
  const client = await connectToolClient(tool);
  let saved!: () => void;
  let releaseSave!: () => void;
  const enteredSave = new Promise<void>(resolve => { saved = resolve; });
  const saveGate = new Promise<void>(resolve => { releaseSave = resolve; });
  const original = store.setMetadata.bind(store);
  vi.spyOn(store, 'setMetadata').mockImplementation(async (key, value) => {
    if (key === 'lastSave') { saved(); await saveGate; }
    await original(key, value);
  });
  const args = { PlayerID: 0, GrandStrategy: 'Culture', Rationale: 'Final strategy' };
  try {
    const action = client.call(args);
    const autosave = manager.saveKnowledge();
    await Promise.race([Promise.all([enteredTool, enteredSave]), action.then(() => { throw new Error('Tool finished before reaching its Lua gate'); })]);
    const shutdown = manager.shutdown();
    await vi.waitFor(() => expect(store.isClosing()).toBe(true));
    await expect(client.call(args)).rejects.toThrow('closing');
    resume();
    releaseSave();
    await Promise.all([action, autosave, shutdown]);
    expect(fs.existsSync(gameDb('game-one'))).toBe(false);
    const db = new Database(archivedGameDbs()[0], { readonly: true });
    try {
      expect(db.prepare('SELECT GrandStrategy FROM StrategyChanges ORDER BY Version').pluck().all()).toEqual(['Conquest', 'Culture']);
    } finally { db.close(); }
  } finally {
    resume();
    releaseSave();
    await client.close();
    delete (enumMappings as any).GrandStrategy;
  }
});

it('keeps an eligible game database when a final admitted write fails', async () => {
  await victory(10_000_001);
  const store = manager.getStore();
  const write = store.admit(() => store.runWriteTransaction(trx => sql`INSERT INTO MissingTable VALUES (1)`.execute(trx)));
  await expect(write).rejects.toThrow('MissingTable');
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
});

it('deletes the archived game database after a read-only tool error and a rolled-back tool rejection', async () => {
  vi.spyOn(knowledgeManager, 'runAdmitted').mockImplementation(operation => manager.runAdmitted(operation));
  vi.spyOn(knowledgeManager, 'getStore').mockImplementation(() => manager.getStore());
  vi.spyOn(knowledgeManager, 'getTurn').mockImplementation(() => manager.getTurn());
  const client = await connectToolClient(createGetNewspaperEvidenceTool());
  try {
    // Asking for evidence up to the current turn is refused before SQLite is touched.
    await expect(client.call({ PlayerID: 0, previousCheckTurn: -1, cutoffTurn: manager.getTurn() }))
      .rejects.toThrow('cutoff before the current game turn');
  } finally { await client.close(); }
  const store = manager.getStore();
  await expect(store.admit(() => store.runWriteTransaction(async trx => {
    await trx.insertInto('GameMetadata').values({ Key: 'rolledBack', Value: 'yes' }).execute();
    throw new Error('Cannot enact proposal 7');
  }))).rejects.toThrow('Cannot enact proposal 7');

  await victory(10_000_001);
  await store.setMetadata('afterVictory', 'kept');
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-one'))).toBe(false);
  const archived = archivedGameDbs();
  expect(archived).toHaveLength(1);
  expect(readFile(archived[0], 'afterVictory').value).toBe('kept');
  expect(readFile(archived[0], 'rolledBack').value).toBeUndefined();
});

/** Bind the server singleton's lookups to this test's manager and connect the newspaper save tool. */
async function connectSaveCheck() {
  vi.spyOn(knowledgeManager, 'runAdmitted').mockImplementation(operation => manager.runAdmitted(operation));
  vi.spyOn(knowledgeManager, 'getStore').mockImplementation(() => manager.getStore());
  vi.spyOn(knowledgeManager, 'getGameId').mockImplementation(() => manager.getGameId());
  const client = await connectToolClient(createSaveNewspaperCheckTool());
  return {
    /** Save a live check for player 0 that was prepared for `ExpectedGameID`. */
    save: (ExpectedGameID: string, CutoffTurn: number) =>
      client.call({ ExpectedGameID, PlayerID: 0, CutoffTurn, Checkpoint: { cutoff: CutoffTurn } }),
    close: () => client.close(),
  };
}

it('deletes the archived game database after newspaper saves were refused for another game or a repeated cutoff', async () => {
  const tool = await connectSaveCheck();
  try {
    // A check prepared for the previous game finishes after the switch.
    await expect(tool.save('game-zero', 5)).rejects.toThrow('expected game game-zero');
    expect(await tool.save('game-one', 5)).toEqual({ Saved: true });
    // The same cutoff again, as after a reload.
    await expect(tool.save('game-one', 5)).rejects.toThrow('already at or past this cutoff');
  } finally { await tool.close(); }

  await victory(10_000_001);
  await manager.getStore().setMetadata('afterVictory', 'kept');
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-one'))).toBe(false);
  const archived = archivedGameDbs();
  expect(archived).toHaveLength(1);
  expect(readFile(archived[0], 'afterVictory').value).toBe('kept');
  const db = new Database(archived[0], { readonly: true });
  try {
    expect(db.prepare('SELECT CutoffTurn FROM NewspaperCheckpoints').pluck().all()).toEqual([5]);
  } finally { db.close(); }
});

it('keeps the archived game database after SQLite fails a newspaper save', async () => {
  const tool = await connectSaveCheck();
  try {
    await victory(10_000_001);
    const other = new Database(gameDb('game-one'));
    other.exec('ALTER TABLE NewspaperCheckpoints RENAME TO MovedCheckpoints');
    other.close();
    await expect(tool.save('game-one', 5)).rejects.toThrow('NewspaperCheckpoints');
  } finally { await tool.close(); }
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
});

it('retains the source and waits for a write that outlived its queue timeout', async () => {
  await victory(10_000_001);
  const store = manager.getStore();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const write = store.admit(() => store.runWriteTransaction(async trx => {
    await gate;
    await trx.insertInto('GameMetadata').values({ Key: 'heldWrite', Value: 'finished' }).execute();
  }));
  try {
    await expect(write).rejects.toThrow();
    const shutdown = manager.shutdown();
    await vi.waitFor(() => expect(store.isClosing()).toBe(true));
    expect(store.isInitialized()).toBe(true);
    release();
    await shutdown;
    expect(readFile(gameDb('game-one'), 'heldWrite').value).toBe('finished');
  } finally { release(); }
});

it('keeps the game database when its initial backup fails but the seat copy succeeds', async () => {
  writeSeat('game-one');
  const backup = Database.prototype.backup;
  vi.spyOn(Database.prototype, 'backup').mockImplementation(function (this: Database.Database, dest, options) {
    if (this.name === gameDb('game-one')) return Promise.reject(new Error('game backup failed'));
    return backup.call(this, dest, options);
  });
  await victory(10_000_001);
  expect(victories().at(-1)![4]).toMatchObject({ archivedTelemetry: [{ source: seatDb('game-one') }] });
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-one'))).toBe(true);
  expect(archivedGameDbs()).toHaveLength(0);
});

it('joins shutdown with a transition waiting on the old store', async () => {
  const store = manager.getStore();
  const held = holdVictory();
  const victoryDone = victory(10_000_001);
  await held.reached;
  game = { gameId: 'game-two', turn: 1, activePlayerId: 0 };
  const switched = dllStatus(true);
  await vi.waitFor(() => expect(store.isClosing()).toBe(true));
  const shutdown = manager.shutdown();
  held.release();
  await Promise.all([victoryDone, switched, shutdown]);
  expect(manager.getGameId()).toBe('');
  expect(store.isInitialized()).toBe(false);
  expect(fs.existsSync(gameDb('game-two'))).toBe(false);
});

it('opens one replacement for overlapping switches during an old game backup', async () => {
  const old = manager.getStore();
  const initialize = vi.spyOn(KnowledgeStore.prototype, 'initialize');
  const originalBackup = Database.prototype.backup;
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  vi.spyOn(Database.prototype, 'backup').mockImplementation(async function (this: Database.Database, dest, options) {
    if (this.name === gameDb('game-one')) { entered(); await gate; }
    return originalBackup.call(this, dest, options);
  });
  const attempt = victory(10_000_001);
  await reached;
  game = { gameId: 'game-two', turn: 1, activePlayerId: 0 };
  const first = dllStatus(true);
  const second = dllStatus(true);
  try {
    await vi.waitFor(() => expect(old.isClosing()).toBe(true));
    expect(initialize).not.toHaveBeenCalled();
    expect(fs.existsSync(gameDb('game-one'))).toBe(true);
  } finally { release(); }
  await Promise.all([attempt, first, second]);
  expect(initialize).toHaveBeenCalledOnce();
  expect(manager.getGameId()).toBe('game-two');
  expect(fs.existsSync(gameDb('game-one'))).toBe(false);
  await manager.shutdown();
  expect(fs.existsSync(gameDb('game-two'))).toBe(true);
});

it('waits for an opening replacement to finish before shutdown closes it', async () => {
  const initialize = KnowledgeStore.prototype.initialize;
  let release!: () => void;
  let entered!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const reached = new Promise<void>(resolve => { entered = resolve; });
  let replacement: KnowledgeStore | undefined;
  vi.spyOn(KnowledgeStore.prototype, 'initialize').mockImplementation(async function (this: KnowledgeStore, file, id) {
    await initialize.call(this, file, id);
    replacement = this;
    entered();
    await gate;
  });
  game = { gameId: 'game-two', turn: 1, activePlayerId: 0 };
  const switchDone = dllStatus(true);
  await reached;
  let stopped = false;
  const shutdown = manager.shutdown().then(() => { stopped = true; });
  try {
    await Promise.resolve();
    expect(stopped).toBe(false);
    expect(replacement?.isInitialized()).toBe(true);
  } finally { release(); }
  await Promise.all([switchDone, shutdown]);
  expect(replacement?.isInitialized()).toBe(false);
  expect(manager.getGameId()).toBe('');
});
