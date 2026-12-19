/** Headless MCP: each connected game's own game data snapshot, from a cold start through recovery and switches. */

import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import * as z from 'zod';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../../../src/utils/config.js';
import { bridgeManager, gameDatabase, MCPServer } from '../../../src/server.js';
import { KnowledgeManager } from '../../../src/knowledge/manager.js';
import { KnowledgeStore } from '../../../src/knowledge/store.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { HttpClient } from '../../../src/bridge/http-client.js';
import { connectToolClient } from '../tool-client.js';
import { DatabaseQueryTool } from '../../../src/tools/abstract/database-query.js';
import { DatabaseManager, enumMappingTables, GameDataUnavailableError, tableChecksum } from '../../../src/database/manager.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import type { GameEvent } from '../../../src/bridge/manager.js';
import type { GameIdentity } from '../../../src/knowledge/getters/game-identity.js';

// Set before the server's database manager is first used, as DB_GAME_DATA_PATH does for a headless launch.
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-game-data-'));
config.database!.gameDataPath = root;

let manager: KnowledgeManager;
let storeDir: string;
let liveHost: unknown;
let dllUp: boolean;
/** The DLL status the bridge last reported, which a feed drop can leave stale. */
let reportedUp: boolean;
let game: GameIdentity;
let paused: boolean;
let receive: (event: Omit<GameEvent, 'timestamp'>) => Promise<void>;
let removeListeners: () => void;
// The server's managers are lazy proxies, so keep the spy itself to queue one reply.
let readHost: { mockImplementationOnce(implementation: (...args: any[]) => Promise<unknown>): unknown; mock: { calls: unknown[] } };
let notifications: string[];

/** A fresh standalone host prefix. */
const newHost = () => `VD-${randomUUID()}`;

/** Write a snapshot whose mapped rules are the same for every build, and whose other rules and text name the build. */
function writeSnapshot(host: string, build: string): void {
  const dir = path.join(root, host);
  mkdirSync(dir, { recursive: true });
  const rules = new Database(path.join(dir, 'Civ5DebugDatabase.db'));
  for (const [table] of enumMappingTables) {
    rules.exec(`CREATE TABLE ${table} (ID INTEGER, Type TEXT, Description TEXT);
      INSERT INTO ${table} VALUES (0, '${table.toUpperCase()}_FIXTURE', 'TXT_KEY_FIXTURE');`);
  }
  rules.exec(`CREATE TABLE Fixture (Rule TEXT); INSERT INTO Fixture VALUES ('rules of build ${build}');`);
  rules.close();
  const localization = new Database(path.join(dir, 'Localization-Merged.db'));
  localization.exec(`CREATE TABLE LocalizedText (Language TEXT, Tag TEXT, Text TEXT);
    INSERT INTO LocalizedText VALUES ('en_US', 'TXT_KEY_POLICY_LEGALISM', 'Ceremony'), ('en_US', 'TXT_KEY_FIXTURE', 'text of build ${build}');`);
  localization.close();
}

/** The live game's table checksums, which match every fixture snapshot. */
const checksums = () => Object.fromEntries(enumMappingTables.map(([table]) =>
  [table, tableChecksum([{ ID: 0, Type: `${table.toUpperCase()}_FIXTURE` }])]));

/** Deliver a DLL status change, as the bridge does when a game connects or exits. */
function dllStatus(connected: boolean): Promise<void> {
  dllUp = reportedUp = connected;
  return receive({ type: 'dll_status', payload: { connected } });
}

/** The text MCP serves for the fixture key now. */
const fixtureText = () => gameDatabase.localize('TXT_KEY_FIXTURE');

/** Wait until the disconnected game's readers are closed, which lets its host delete the folder. */
async function removeSnapshot(host: string): Promise<void> {
  await vi.waitFor(() => fs.rm(path.join(root, host), { recursive: true }), { timeout: 5000, interval: 50 });
}

/** A gate a test opens to let a paused step continue. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>(resolve => (open = resolve));
  return { wait, open };
}

const row = z.object({ Type: z.string(), Name: z.string() });

/** A cached database query like search-database: one row naming the build's rules, with the build's text. */
class FixtureQuery extends DatabaseQueryTool<z.infer<typeof row>, z.infer<typeof row>> {
  readonly name = 'fixture-query';
  readonly description = 'Fixture rules and text';
  protected readonly summarySchema = row;
  protected readonly fullSchema = row;
  /** Runs between the rules read and the text read, so a test can switch games there. */
  betweenReads?: () => Promise<void>;

  protected async fetchSummaries() {
    const rows = await gameDatabase.getDatabase().selectFrom('Fixture' as any).select('Rule').execute() as { Rule: string }[];
    const between = this.betweenReads;
    this.betweenReads = undefined;
    await between?.();
    return rows.map(({ Rule }) => ({ Type: Rule, Name: 'TXT_KEY_FIXTURE' }));
  }

  protected async fetchFullInfo(): Promise<z.infer<typeof row>> {
    throw new Error('Not used');
  }
}

beforeEach(async () => {
  manager = new KnowledgeManager();
  storeDir = await fs.mkdtemp(path.join(os.tmpdir(), 'km-game-data-'));
  (manager as any).config.databasePath = storeDir;
  game = { gameId: 'game-one', turn: 10, activePlayerId: 1 };
  paused = false;
  dllUp = reportedUp = false;
  vi.spyOn(HttpClient.prototype, 'get').mockImplementation(async () => ({ result: { success: true, dll_connected: dllUp } }) as any);
  vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockImplementation(() => reportedUp);
  notifications = [];
  vi.spyOn(MCPServer.getInstance(), 'sendNotification').mockImplementation((event: string) => { notifications.push(event); });
  vi.spyOn(bridgeManager, 'pauseGame').mockImplementation(async () => (paused = true));
  // Like the bridge, a disconnected DLL answers no Lua call.
  readHost = vi.spyOn(bridgeManager, 'executeLuaScript').mockImplementation(async (script, target) => {
    if (target === 'gameplay') {
      return dllUp ? { success: true, result: true } : { success: false, error: { code: 'DLL_DISCONNECTED', message: 'DLL is not connected' } };
    }
    expect([script, target]).toEqual(['return VoxDeorumHost', 'client']);
    return dllUp ? { success: true, result: liveHost } : { success: false, error: { code: 'DLL_DISCONNECTED', message: 'DLL is not connected' } };
  });
  vi.spyOn(LuaFunction.prototype, 'register').mockResolvedValue(true);
  vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async function (this: LuaFunction) {
    if (!dllUp) return { success: false };
    if (this.name === 'getTableChecksums') return { success: true, result: { language: 'en_US', tables: checksums() } };
    if (this.name === 'syncGameIdentity') return { success: true, result: { ...game } };
    return { success: false };
  });
  const events = bridgeManager.listeners('gameEvent');
  const connected = bridgeManager.listeners('connected');
  const disconnected = bridgeManager.listeners('disconnected');
  await manager.initialize();
  const listener = bridgeManager.listeners('gameEvent').find(current => !events.includes(current))!;
  receive = event => listener.call(bridgeManager, { timestamp: '2026-01-01T00:00:00Z', ...event });
  removeListeners = () => {
    for (const current of bridgeManager.listeners('connected')) {
      if (!connected.includes(current)) bridgeManager.off('connected', current);
    }
    for (const current of bridgeManager.listeners('disconnected')) {
      if (!disconnected.includes(current)) bridgeManager.off('disconnected', current);
    }
    bridgeManager.off('gameEvent', listener);
  };
  await gameDatabase.initialize();
});

afterEach(async () => {
  removeListeners();
  await manager.shutdown();
  await gameDatabase.releaseGameData();
  vi.restoreAllMocks();
  await fs.rm(storeDir, { recursive: true, force: true });
  for (const entry of await fs.readdir(root)) await fs.rm(path.join(root, entry), { recursive: true, force: true });
});

afterAll(async () => {
  await gameDatabase.close();
  await fs.rm(root, { recursive: true, force: true });
});

it('starts cold, keeps each game on its own snapshot through recovery, and switches for the next game', async () => {
  // No snapshot, pointer or database exists yet, and startup does not wait for one.
  expect(await fs.readdir(root)).toEqual([]);
  expect(gameDatabase.isInitialized()).toBe(true);
  expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError);

  const first = newHost();
  writeSnapshot(first, 'A');
  liveHost = first;
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect(await fixtureText()).toBe('text of build A');

  // Another launch builds B after a text-only change while game A plays on.
  const second = newHost();
  writeSnapshot(second, 'B');

  // Game A crashes and recovers with its own text, not B's.
  await dllStatus(false);
  expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError);
  expect(enumMappings.UnitType).toBeUndefined();
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect(await fixtureText()).toBe('text of build A');
  expect(enumMappings.UnitType?.[0]).toBe('text of build A');

  // Game A ends, its host deletes its snapshot, and the next game uses B.
  await dllStatus(false);
  await removeSnapshot(first);
  liveHost = second;
  game = { gameId: 'game-two', turn: 0, activePlayerId: 0 };
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect(await fixtureText()).toBe('text of build B');
  expect(enumMappings.UnitType?.[0]).toBe('text of build B');
  expect(paused).toBe(false);

  await dllStatus(false);
  await removeSnapshot(second);
});

it('binds a game already running when MCP starts, and checks the next game even after a missed exit', async () => {
  const first = newHost();
  writeSnapshot(first, 'A');
  liveHost = first;
  // MCP starts during game A: the startup health check finds the DLL connected, and the event feed
  // connects, but no DLL status arrives.
  dllUp = reportedUp = true;
  bridgeManager.emit('connected');
  await vi.waitFor(async () => expect(await manager.isGameVerified()).toBe(true));
  expect(await fixtureText()).toBe('text of build A');

  // Game A exits unseen, and game B's connection is the next status MCP receives.
  const second = newHost();
  writeSnapshot(second, 'B');
  liveHost = second;
  game = { gameId: 'game-two', turn: 0, activePlayerId: 0 };
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect(await fixtureText()).toBe('text of build B');
  expect(manager.getGameId()).toBe('game-two');
});

it('checks the live game again after the event feed reconnects across a game switch', async () => {
  const first = newHost();
  writeSnapshot(first, 'A');
  liveHost = first;
  await dllStatus(true);
  expect(await fixtureText()).toBe('text of build A');

  // The feed drops; A exits and B connects while no status can arrive.
  bridgeManager.emit('disconnected');
  await vi.waitFor(() => expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError));
  expect(await manager.isGameVerified()).toBe(false);
  const second = newHost();
  writeSnapshot(second, 'B');
  liveHost = second;
  game = { gameId: 'game-two', turn: 0, activePlayerId: 0 };

  bridgeManager.emit('connected');
  await vi.waitFor(async () => expect(await manager.isGameVerified()).toBe(true));
  expect(await fixtureText()).toBe('text of build B');
  expect(manager.getGameId()).toBe('game-two');
});

it('asks for no game on cold start, but refreshes DLL status after a feed drop before queued Lua checks', async () => {
  // Exercise the actual LuaFunction and BridgeManager gate and queue, mocking only their wire replies.
  vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockRestore();
  vi.mocked(LuaFunction.prototype.execute).mockRestore();
  const batch = vi.spyOn(HttpClient.prototype, 'post').mockImplementation(async (route, body) => {
    if (route === '/lua/batch') {
      const calls = body as { function: string }[];
      return { success: true, result: { results: calls.map(call => ({ success: true, result:
        call.function === 'getTableChecksums' ? { language: 'en_US', tables: checksums() } : { ...game },
      })) } } as any;
    }
    return { success: true } as any;
  });
  await bridgeManager.checkHealth();
  expect(bridgeManager.dllConnected).toBe(false);
  // MCP starts before any game, as a headless launch does: the feed connects with nothing to check.
  bridgeManager.emit('connected');
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(readHost.mock.calls).toHaveLength(0);

  // The feed drops, and game A connects while its status cannot arrive, so the bridge still reports none.
  bridgeManager.emit('disconnected');
  const first = newHost();
  writeSnapshot(first, 'A');
  liveHost = first;
  dllUp = true;
  bridgeManager.emit('connected');
  await vi.waitFor(async () => expect(await manager.isGameVerified()).toBe(true));
  expect(bridgeManager.dllConnected).toBe(true);
  expect(batch).toHaveBeenCalledWith('/lua/batch', expect.arrayContaining([expect.objectContaining({ function: 'getTableChecksums' })]));
  expect(await fixtureText()).toBe('text of build A');
});

it('drops only a check that game B overtook, then verifies B with its own text', async () => {
  const first = newHost();
  const second = newHost();
  writeSnapshot(first, 'A');
  writeSnapshot(second, 'B');
  liveHost = first;
  // Game A's host reply is delayed until after A exits and B connects.
  const reply = gate();
  readHost.mockImplementationOnce(async () => {
    await reply.wait;
    return { success: true, result: first };
  });
  const connectA = dllStatus(true);
  await vi.waitFor(() => expect(readHost.mock.calls).toHaveLength(1));
  const disconnectA = dllStatus(false);
  liveHost = second;
  game = { gameId: 'game-two', turn: 0, activePlayerId: 0 };
  const connectB = dllStatus(true);
  reply.open();
  await Promise.all([connectA, disconnectA, connectB]);

  expect(await manager.isGameVerified()).toBe(true);
  expect(await fixtureText()).toBe('text of build B');
  expect(manager.getGameId()).toBe('game-two');
  expect(paused).toBe(false);
  expect(notifications.filter(event => event === 'DLLConnected')).toHaveLength(1);
  expect(notifications.filter(event => event === 'GameSwitched')).toHaveLength(1);
});

it('never publishes a snapshot whose connection ended during the mapping check', async () => {
  const host = newHost();
  writeSnapshot(host, 'A');
  liveHost = host;
  // Hold the real mapping check at its final step, then hold the queued release separately.
  const started = gate();
  const mapping = gate();
  const releasing = gate();
  const database = MCPServer.getInstance().getDatabaseManager();
  const buildMapping = (DatabaseManager.prototype as any).buildEnumMapping;
  const buildSpy = vi.spyOn(database as any, 'buildEnumMapping').mockImplementationOnce(async (...args: any[]) => {
    started.open();
    await mapping.wait;
    return buildMapping.apply(database, args);
  });
  const connection = dllStatus(true);
  await started.wait;
  const release = database.releaseGameData.bind(database);
  const releaseSpy = vi.spyOn(database, 'releaseGameData').mockImplementationOnce(async () => {
    await releasing.wait;
    await release();
  });
  const disconnect = dllStatus(false);
  try {
    mapping.open();
    await connection;
    await vi.waitFor(() => expect(releaseSpy).toHaveBeenCalled());
    expect(buildSpy).toHaveBeenCalled();
    expect(enumMappings.UnitType).toBeUndefined();
    expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError);
    expect(await manager.isGameVerified()).toBe(false);
    expect(notifications).not.toContain('DLLConnected');
  } finally {
    releasing.open();
    await disconnect;
  }
});

it('never pauses a game that connected while a failed check closed the previous store', async () => {
  const first = newHost();
  writeSnapshot(first, 'A');
  liveHost = first;
  await dllStatus(true);
  expect(manager.getGameId()).toBe('game-one');

  // A game whose snapshot is missing fails its check, and closing A's store is slow.
  await dllStatus(false);
  liveHost = newHost();
  const closing = gate();
  const close = KnowledgeStore.prototype.close;
  const closeSpy = vi.spyOn(KnowledgeStore.prototype, 'close').mockImplementationOnce(async function (this: KnowledgeStore, ...args) {
    await closing.wait;
    return close.apply(this, args);
  });
  const failing = dllStatus(true);
  await vi.waitFor(() => expect(closeSpy).toHaveBeenCalled());

  // That game exits and game B connects before the store finishes closing.
  const disconnectA = dllStatus(false);
  const second = newHost();
  writeSnapshot(second, 'B');
  liveHost = second;
  game = { gameId: 'game-two', turn: 0, activePlayerId: 0 };
  const connectB = dllStatus(true);
  closing.open();
  await Promise.all([failing, disconnectA, connectB]);

  expect(paused).toBe(false);
  expect(await manager.isGameVerified()).toBe(true);
  expect(await fixtureText()).toBe('text of build B');
});

it('blocks a game without a headless host or a readable snapshot, closing what it opened, then accepts a valid reconnect', async () => {
  // A desktop Civ V game has no VoxDeorumHost.
  liveHost = undefined;
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(false);
  expect(paused).toBe(true);
  expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError);

  // The snapshot folder is absent.
  paused = false;
  await dllStatus(false);
  const host = newHost();
  liveHost = host;
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(false);
  expect(paused).toBe(true);
  expect(enumMappings.UnitType).toBeUndefined();

  // The files exist but hold no game data: empty files, then a database without the game's tables.
  const files = ['Civ5DebugDatabase.db', 'Localization-Merged.db'];
  for (const write of [
    () => files.forEach(file => writeFileSync(path.join(root, host, file), '')),
    () => files.forEach(file => new Database(path.join(root, host, file)).exec('CREATE TABLE Other (ID INTEGER)').close()),
  ]) {
    paused = false;
    await dllStatus(false);
    mkdirSync(path.join(root, host), { recursive: true });
    write();
    await dllStatus(true);
    expect(await manager.isGameVerified()).toBe(false);
    expect(paused).toBe(true);
    expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError);
    await expect(fixtureText()).rejects.toThrow(GameDataUnavailableError);
    // Its readers are closed, so the folder can go at once.
    await fs.rm(path.join(root, host), { recursive: true });
  }

  paused = false;
  await dllStatus(false);
  writeSnapshot(host, 'A');
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect(paused).toBe(false);
});

it('serves no cached text after its game disconnects, and never mixes one game\'s rules with the next game\'s text', async () => {
  const query = new FixtureQuery();
  const first = newHost();
  writeSnapshot(first, 'A');
  liveHost = first;
  await dllStatus(true);
  expect((await query.execute({ MaxResults: 20, Detailed: false })).Items).toEqual([{ Type: 'rules of build A', Name: 'text of build A' }]);

  // The warmed query has no game to answer for until the next one is verified.
  await dllStatus(false);
  expect(await query.execute({ MaxResults: 20, Detailed: false })).toMatchObject({ Count: 0, Items: [], Error: expect.stringMatching(/not available/) });

  // Game A recovers, and a query reads A's rules just before A exits and B takes its place.
  await dllStatus(true);
  const second = newHost();
  writeSnapshot(second, 'B');
  query.betweenReads = async () => {
    await dllStatus(false);
    liveHost = second;
    game = { gameId: 'game-two', turn: 0, activePlayerId: 0 };
    await dllStatus(true);
  };
  expect((await query.execute({ MaxResults: 20, Detailed: false })).Items).toEqual([{ Type: 'rules of build B', Name: 'text of build B' }]);
});

it('records queued events with the game\'s snapshot before releasing it on disconnect', async () => {
  const host = newHost();
  writeSnapshot(host, 'A');
  liveHost = host;
  await dllStatus(true);
  const query = new FixtureQuery();
  const warmClient = await connectToolClient(query);
  expect((await warmClient.call({})).Items).toEqual([{ Type: 'rules of build A', Name: 'text of build A' }]);
  await warmClient.close();

  // Hold the first queued event while a second and the disconnect arrive.
  const started = gate();
  const recording = gate();
  const storeGameEvent = KnowledgeStore.prototype.storeGameEvent;
  vi.spyOn(KnowledgeStore.prototype, 'storeGameEvent').mockImplementationOnce(async function (this: KnowledgeStore, ...args) {
    started.open();
    await recording.wait;
    return storeGameEvent.apply(this, args);
  });
  const first = receive({ id: 10_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0, Note: 'TXT_KEY_FIXTURE' } });
  await started.wait;
  const second = receive({ id: 10_000_002, type: 'BarbariansCampCleared', payload: { PlotX: 2, PlotY: 1, PlayerID: 0, Note: 'TXT_KEY_FIXTURE' } });
  const disconnected = dllStatus(false);

  const next = newHost();
  writeSnapshot(next, 'B');
  liveHost = next;
  // B uses the same game identity so its store retains the A events for verification.
  const connected = dllStatus(true);
  const client = await connectToolClient(query);
  try {
    // The new client can neither read A's rules nor use its already warmed cache while A drains.
    expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError);
    await expect(fixtureText()).rejects.toThrow(GameDataUnavailableError);
    expect(await client.call({})).toMatchObject({ Count: 0, Items: [], Error: expect.stringMatching(/not available/) });
  } finally {
    recording.open();
    await Promise.all([first, second, disconnected, connected]);
    await client.close();
  }

  // The snapshot was released once the queued events finished.
  expect(await fixtureText()).toBe('text of build B');
  const rows = await manager.getStore().getDatabase().selectFrom('GameEvents').select(['ID', 'Payload']).orderBy('ID').execute();
  expect(rows).toMatchObject([
    { ID: 10_000_001, Payload: { Note: 'text of build A' } },
    { ID: 10_000_002, Payload: { Note: 'text of build A' } },
  ]);
});

it('closes released readers only after the read running on them finishes', async () => {
  const host = newHost();
  writeSnapshot(host, 'A');
  liveHost = host;
  await dllStatus(true);

  const started = gate();
  const reading = gate();
  const held = gameDatabase.getDatabase().connection().execute(async db => {
    started.open();
    await reading.wait;
    return db.selectFrom('Fixture' as any).select('Rule').execute();
  });
  await started.wait;
  let released = false;
  const release = gameDatabase.releaseGameData().then(() => (released = true));
  // New reads stop at once, while the running one keeps its connection.
  expect(() => gameDatabase.getDatabase()).toThrow(GameDataUnavailableError);
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(released).toBe(false);

  reading.open();
  expect(await held).toEqual([{ Rule: 'rules of build A' }]);
  await release;
  expect(released).toBe(true);
});
