/**
 * Ordered game event intake through KnowledgeManager with real SQLite files: each event is recorded
 * under its own turn, one at a time in arrival order, with its checkpoint stored before it is
 * announced, while the live turn follows the newest event received.
 */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import type Database from 'better-sqlite3';
import { bridgeManager, gameDatabase, knowledgeManager, MCPServer } from '../../../src/server.js';
import { KnowledgeManager } from '../../../src/knowledge/manager.js';
import { KnowledgeStore } from '../../../src/knowledge/store.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { logger } from '../../../src/utils/logger.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import { enumMappingTables } from '../../../src/database/manager.js';
import { turnCheckpointCaptureName } from '../../../src/knowledge/turn-checkpoint-capture.js';
import type { GameEvent } from '../../../src/bridge/manager.js';
import type { GameIdentity } from '../../../src/knowledge/getters/game-identity.js';
import { connectNotificationClient } from '../tool-client.js';

/** One notification as MCP sends it. */
type Notice = { event: string; playerID: number; turn: number; latestID: number; data?: Record<string, any> };

let manager: KnowledgeManager;
let tmpDir: string;
let game: GameIdentity;
let notices: Notice[];
let receive: (event: Omit<GameEvent, 'timestamp'> & { id?: number }) => Promise<void>;
let bridgeConnected: () => Promise<void>;
let removeListeners: () => void;
/** Checks run when a notification leaves, while the store still holds exactly what was recorded by then. */
let onNotice: ((notice: Notice) => void) | undefined;
/** Spies on the bridge and game database (their exports are proxies that bind methods, so keep the spies). */
let executeLua: MockInstance<(script: string, target?: string) => Promise<any>>;
let reloadMappings: MockInstance<(...args: any[]) => Promise<void>>;
/** Event IDs whose recording waits for a gate, with the gate's release. */
const held = new Map<number, { gate: Promise<void>; release: () => void }>();

/** Supply the checksum table names needed by the DLL handshake fixture. */
const checksum = () => ({
  success: true, result: { tables: Object.fromEntries(enumMappingTables.map(([table]) => [table, { Count: 1, Checksum: 1 }])) },
});

/** Deliver a DLL status event. */
const dllStatus = (connected: boolean) => receive({ type: 'dll_status', payload: { connected } });

/** A civilization's turn-end capture with one opinion, its strategy, persona and one zone. */
function majorSnapshot(player: number) {
  const persona = Object.fromEntries(['VictoryCompetitiveness', 'WonderCompetitiveness', 'MinorCivCompetitiveness', 'Boldness',
    'WarBias', 'HostileBias', 'WarmongerHate', 'NeutralBias', 'FriendlyBias', 'GuardedBias', 'AfraidBias',
    'DiplomaticBalance', 'Friendliness', 'WorkWithWillingness', 'WorkAgainstWillingness', 'Loyalty',
    'MinorCivFriendlyBias', 'MinorCivNeutralBias', 'MinorCivHostileBias', 'MinorCivWarBias',
    'DenounceWillingness', 'Forgiveness', 'Meanness', 'Neediness', 'Chattiness', 'DeceptiveBias'].map(field => [field, 5]));
  return {
    PlayerOpinions: { [1 - player]: [['Wary'], ['Neutral']] },
    PlayerStrategy: { GrandStrategy: 1, EconomicStrategies: {}, MilitaryStrategies: {} },
    PlayerPersona: persona,
    MilitaryReport: [{}, { 0: { ZoneID: 0, Territory: 'None', Dominance: 'None', Domain: 'None', Units: {} } }],
  };
}

/** A round-end capture with options for both living majors and global victory progress. */
function roundSnapshot(turn: number) {
  const options = (player: number) => ({
    PlayerID: player, Technologies: {}, Policies: {}, PolicyBranches: {}, EconomicStrategies: {}, MilitaryStrategies: {},
    FirstTenets: {}, FirstTenet: -1, Ideology: -1,
  });
  return {
    PlayerSummaries: [{ Key: 0, Cities: 1, Population: turn, Gold: 1, GoldPerTurn: 1, Technologies: 1, Player0: 2, Player1: 1 }],
    CityInformations: {},
    PlayerOptions: [options(0), options(1)],
    VictoryProgress: [{ DominationVictory: {}, ScienceVictory: {}, CulturalVictory: {}, DiplomaticVictory: {} }],
  };
}

/** The events of one round: two majors, a city-state and the barbarians, with an ordinary event between. */
function roundEvents(turn: number) {
  const id = (n: number) => turn * 1_000_000 + n;
  return [
    { id: id(1), type: 'PlayerDoTurn', payload: { PlayerID: 0 } },
    { id: id(2), type: 'BarbariansCampCleared', payload: { PlotX: turn, PlotY: 6, PlayerID: 0 } },
    { id: id(3), type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) },
    { id: id(4), type: 'PlayerDoTurn', payload: { PlayerID: 1 } },
    { id: id(5), type: 'PlayerDoneTurn', payload: { PlayerID: 1, NextPlayerID: 30 }, snapshot: majorSnapshot(1) },
    { id: id(6), type: 'PlayerDoneTurn', payload: { PlayerID: 30, NextPlayerID: 63 } },
    { id: id(7), type: 'PlayerDoneTurn', payload: { PlayerID: 63, NextPlayerID: 0 }, snapshot: roundSnapshot(turn) },
  ];
}

/** Hold an event's recording until the returned release runs. */
function hold(id: number): () => void {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  held.set(id, { gate, release });
  return () => { held.delete(id); release(); };
}

/** Answer the checksum and identity reads from `game`, and nothing else. */
async function answerGame(this: LuaFunction) {
  if (this.name === 'getTableChecksums') return checksum();
  if (this.name === 'syncGameIdentity') return { success: true, result: { ...game } };
  return { success: false };
}

/**
 * Hold the game's identity reads until released, then answer with `report`, which reports `game`
 * by default. `started` resolves when the first read begins, while the context check that made it
 * is still in progress.
 */
function holdIdentity(report: () => { success: boolean; result?: unknown } = () => ({ success: true, result: { ...game } })) {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let begin!: () => void;
  const started = new Promise<void>(resolve => { begin = resolve; });
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') return checksum();
    if (this.name !== 'syncGameIdentity') return { success: false };
    begin();
    await gate;
    return report();
  });
  return { started, release };
}

/** The capture registrations and removals sent to the game, in order. */
const captureCalls = () => executeLua.mock.calls
  .map(([script]) => script.includes(`Game.UnregisterFunction("${turnCheckpointCaptureName}")`) ? 'unregister'
    : script.includes(`Game.RegisterFunction("${turnCheckpointCaptureName}"`) ? 'register' : 'other');

/** Checkpoint warnings logged so far, such as a missing capture. */
const checkpointWarnings = (write: MockInstance) => write.mock.calls.map(([info]: any[]) => info)
  .filter((info: any) => info.context === 'TurnCheckpoint' && info.level === 'warn').length;

/** An ordinary event with no side effects beyond its row, for turn and store checks. */
const campCleared = (id: number, plotX = 1) => receive({ id, type: 'BarbariansCampCleared', payload: { PlotX: plotX, PlotY: 1, PlayerID: 0 } });

/** The open store's SQLite connection, for synchronous reads inside a notification. */
const sqlite = () => (manager.getStore() as any).sqliteDb as Database.Database;

beforeEach(async () => {
  manager = new KnowledgeManager();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'km-order-'));
  (manager as any).config.databasePath = tmpDir;
  game = { gameId: 'game-one', turn: 80, activePlayerId: 0 };
  notices = [];
  onNotice = undefined;
  held.clear();
  enumMappings.GrandStrategy = { 1: 'Conquest' };
  const database = MCPServer.getInstance().getDatabaseManager();
  const bridge = MCPServer.getInstance().getBridgeManager();
  reloadMappings = vi.spyOn(database, 'reloadMappings').mockResolvedValue() as any;
  vi.spyOn(database, 'localizeObject').mockImplementation(async value => value);
  vi.spyOn(bridge, 'pauseGame').mockResolvedValue(true);
  executeLua = vi.spyOn(bridge, 'executeLuaScript').mockResolvedValue({ success: true, result: true }) as any;
  vi.spyOn(LuaFunction.prototype, 'register').mockResolvedValue(true);
  vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(answerGame);
  const storeEvent = KnowledgeStore.prototype.storeGameEvent;
  vi.spyOn(KnowledgeStore.prototype, 'storeGameEvent').mockImplementation(async function (this: KnowledgeStore, id, ...rest) {
    await held.get(id)?.gate;
    return storeEvent.call(this, id, ...rest);
  });
  // The store reports to the server's manager; point it at this test's manager.
  vi.spyOn(knowledgeManager, 'getTurn').mockImplementation(() => manager.getTurn());
  vi.spyOn(knowledgeManager, 'updateActivePlayer').mockImplementation(id => manager.updateActivePlayer(id));
  vi.spyOn(knowledgeManager, 'isActiveStore').mockImplementation(store => manager.isActiveStore(store));
  vi.spyOn(MCPServer.getInstance(), 'sendNotification').mockImplementation((event, playerID, turn, latestID, data) => {
    const notice = { event, playerID, turn, latestID, data };
    notices.push(notice);
    onNotice?.(notice);
  });

  const connected = bridgeManager.listeners('connected');
  const events = bridgeManager.listeners('gameEvent');
  await manager.initialize();
  const listener = bridgeManager.listeners('gameEvent').find(current => !events.includes(current))!;
  const connectedListener = bridgeManager.listeners('connected').find(current => !connected.includes(current))!;
  receive = event => listener.call(bridgeManager, { timestamp: '2026-01-01T00:00:00Z', ...event });
  bridgeConnected = () => connectedListener.call(bridgeManager);
  removeListeners = () => {
    bridgeManager.off('connected', connectedListener);
    bridgeManager.off('gameEvent', listener);
  };
});

afterEach(async () => {
  for (const { release } of held.values()) release();
  removeListeners();
  await manager.shutdown();
  vi.restoreAllMocks();
  delete (enumMappings as any).GrandStrategy;
  await fs.rm(tmpDir, { recursive: true, force: true });
});

it('records a delayed backlog under each event turn and announces it in game order without a client', async () => {
  await dllStatus(true);
  // A live read at turn 100 records the same opinions the delayed captures will carry.
  const backlog = Array.from({ length: 19 }, (_, index) => roundEvents(81 + index)).flat();
  const release = hold(backlog[0].id);
  const delivered = backlog.map(event => receive(event));
  const latest = receive({ id: 100_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0 } });
  expect(manager.getTurn()).toBe(100);
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getAllPlayerOpinions') return { success: true, result: { 1: [['Wary'], ['Neutral']] } };
    return { success: false };
  });
  const { getPlayerOpinions } = await import('../../../src/knowledge/getters/player-opinions.js');
  await manager.runAdmitted(() => getPlayerOpinions(0));
  vi.mocked(LuaFunction.prototype.execute).mockClear();

  // Each turn-end notice finds its own checkpoint and every earlier event already stored.
  const checked: number[] = [];
  const failures: string[] = [];
  onNotice = notice => {
    if (notice.event !== 'PlayerDoneTurn') return;
    try {
      checkNotice(notice);
      checked.push(notice.latestID);
    } catch (error) {
      failures.push(`${notice.latestID}: ${String(error)}`);
    }
  };
  /** Check one turn-end notice against what the store holds at that moment. */
  const checkNotice = (notice: Notice) => {
    const db = sqlite();
    const turn = Math.floor(notice.latestID / 1_000_000);
    expect(notice.turn).toBe(turn);
    const expectedEvents = backlog.filter(event => event.id <= notice.latestID).map(event => event.id);
    expect(db.prepare('SELECT ID FROM GameEvents WHERE ID <= ? ORDER BY ID').pluck().all(notice.latestID)).toEqual(expectedEvents);
    const linked = (table: string) => db.prepare(`SELECT Turn FROM ${table} WHERE CheckpointEventID = ?`).pluck().all(notice.latestID);
    if (notice.playerID < 22) {
      expect(['TacticalZones', 'PlayerOpinions', 'StrategyChanges', 'PersonaChanges'].map(linked))
        .toEqual([[turn], [turn], [turn], [turn]]);
    } else if (notice.playerID === 63) {
      expect(linked('PlayerOptions')).toEqual([turn, turn]);
      expect(linked('PlayerSummaries')).toEqual([turn]);
      expect(linked('VictoryProgress')).toEqual([turn]);
    }
  };
  release();
  await Promise.all([...delivered, latest]);
  expect(failures).toEqual([]);

  const turnEnds = backlog.filter(event => event.type === 'PlayerDoneTurn').map(event => event.id);
  expect(checked).toEqual(turnEnds);
  expect(notices.filter(n => n.event === 'PlayerDoneTurn' || n.event === 'PlayerDoTurn').map(n => n.latestID))
    .toEqual(backlog.filter(event => event.type !== 'BarbariansCampCleared').map(event => event.id));
  // No checkpoint was read live, and the live turn never moved back. The game never answered for
  // identities, so the summarized player's missing one was asked for once, across all 19 rounds.
  const requests = vi.mocked(LuaFunction.prototype.execute).mock.contexts.map(context => (context as LuaFunction).name);
  expect(requests).toEqual(['getPlayerInformation']);
  expect(manager.getTurn()).toBe(100);
  expect(manager.getActivePlayerId()).toBe(0);

  const db = sqlite();
  for (const row of db.prepare('SELECT ID, Turn FROM GameEvents').all() as { ID: number; Turn: number }[]) {
    expect(row.Turn).toBe(Math.floor(row.ID / 1_000_000));
  }
  // Every major's zones and every living major's options exist for each turn, under that turn.
  for (let turn = 81; turn <= 99; turn++) {
    expect(db.prepare('SELECT PlayerID FROM TacticalZones WHERE Turn = ? ORDER BY PlayerID').pluck().all(turn)).toEqual([0, 1]);
    expect(db.prepare('SELECT PlayerID FROM PlayerOptions WHERE Turn = ? ORDER BY PlayerID').pluck().all(turn)).toEqual([0, 1]);
  }
  // Checkpoint versions follow game order after the live turn 100 read, unchanged ones included.
  const history = db.prepare('SELECT Version, Turn, IsLatest, CheckpointEventID FROM PlayerOpinions WHERE Key = 0 ORDER BY Version').all() as any[];
  expect(history.map(row => row.Turn)).toEqual([100, ...Array.from({ length: 19 }, (_, index) => 81 + index)]);
  expect(history[0].CheckpointEventID).toBeNull();
  expect(history.at(-1)).toMatchObject({ IsLatest: 1, CheckpointEventID: 99_000_003 });
});

describe('capture registration', () => {
  it('registers both hooks after a restart with the DLL already connected, and resyncs on its first disconnect', async () => {
    vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
    await bridgeConnected();
    expect(await manager.isGameVerified()).toBe(true);
    expect(captureCalls()).toEqual(['register']);
    expect(LuaFunction.prototype.register).toHaveBeenCalledTimes(1);
    expect((vi.mocked(LuaFunction.prototype.register).mock.contexts[0] as LuaFunction).name).toBe('!PostProcessGameEvent');
    // Both register only after the mappings were checked.
    const checked = vi.mocked(LuaFunction.prototype.execute).mock.invocationCallOrder[0];
    expect(executeLua.mock.invocationCallOrder[0]).toBeGreaterThan(checked);
    expect(notices.map(n => n.event)).toEqual(['GameSwitched']);

    await receive({ id: 80_000_003, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) });
    expect(sqlite().prepare('SELECT Turn FROM TacticalZones WHERE CheckpointEventID = 80000003').pluck().all()).toEqual([80]);
    await receive({ id: 80_000_004, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0 } });

    // The first disconnect marks resync, and a reconnect to the same game registers afresh.
    await dllStatus(false);
    await dllStatus(true);
    expect(captureCalls()).toEqual(['register', 'register']);
    expect(notices.map(n => n.event).slice(-2)).toEqual(['DLLDisconnected', 'DLLConnected']);
    const connectedAt = vi.mocked(MCPServer.getInstance().sendNotification).mock.invocationCallOrder.at(-1)!;
    expect(executeLua.mock.invocationCallOrder.at(-1)).toBeLessThan(connectedAt);
    await receive({ id: 80_000_003, type: 'BarbariansCampCleared', payload: { PlotX: 2, PlotY: 2, PlayerID: 0 } });
    expect(sqlite().prepare('SELECT ID FROM GameEvents ORDER BY ID').pluck().all()).toEqual([80_000_003]);
    expect(sqlite().prepare('SELECT COUNT(*) FROM TacticalZones WHERE CheckpointEventID IS NULL').pluck().get()).toBe(1);

    // Shutdown removes the capture before the store closes.
    const close = vi.spyOn(KnowledgeStore.prototype, 'close');
    await manager.shutdown();
    expect(captureCalls().at(-1)).toBe('unregister');
    expect(executeLua.mock.invocationCallOrder.at(-1)).toBeLessThan(close.mock.invocationCallOrder[0]);
  });

  it('tries each hook on its own and reuses successful registrations across overlapping checks', async () => {
    vi.mocked(LuaFunction.prototype.register).mockResolvedValueOnce(false);
    executeLua.mockResolvedValueOnce({ success: false, error: { code: 'LUA_ERROR', message: 'boom' } } as any);
    await dllStatus(true);
    expect([vi.mocked(LuaFunction.prototype.register).mock.calls.length, executeLua.mock.calls.length]).toEqual([1, 1]);

    // Overlapping checks on the same connection retry only the failed hooks, and only once.
    vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
    vi.mocked(LuaFunction.prototype.register).mockResolvedValueOnce(true);
    await Promise.all([bridgeConnected(), bridgeConnected(), dllStatus(true)]);
    expect([vi.mocked(LuaFunction.prototype.register).mock.calls.length, executeLua.mock.calls.length]).toEqual([2, 2]);
  });

  it('registers nothing until a game exists and its mappings are verified', async () => {
    vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
      if (this.name === 'getTableChecksums') return checksum();
      return { success: false };
    });
    await dllStatus(true);
    expect(manager.getGameId()).toBe('');
    expect(captureCalls()).toEqual([]);
    vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
      if (this.name === 'getTableChecksums') return checksum();
      if (this.name === 'syncGameIdentity') return { success: true, result: { ...game } };
      return { success: false };
    });
    reloadMappings.mockRejectedValueOnce(new Error('Units differ'));
    await dllStatus(false);
    await dllStatus(true);
    expect(captureCalls()).toEqual([]);
    await dllStatus(false);
    await dllStatus(true);
    expect(captureCalls()).toEqual(['register']);
  });
});

describe('the player leaving a game', () => {
  /** Deliver the mod's report that the player is leaving. */
  const playerLeft = (id: number, Reason: unknown) => receive({ id, type: 'PlayerLeftGame', payload: { Reason } });

  it('announces it before the disconnect and ahead of a slow queue, without storing it', async () => {
    await dllStatus(true);
    const connectedOn = notices.at(-1)!.data!.Timeline;
    expect(connectedOn).toEqual(expect.any(String));
    const before = notices.length;
    const release = hold(81_000_001);
    const queued = [
      campCleared(81_000_001),
      receive({ id: 81_000_002, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) }),
    ];
    const left = playerLeft(81_000_003, 'menu');
    const disconnected = dllStatus(false);
    // Both are out while the slow event still holds back everything queued before them.
    expect(notices.slice(before).map(n => n.event)).toEqual(['PlayerLeftGame', 'DLLDisconnected']);
    expect(notices[before]).toEqual({ event: 'PlayerLeftGame', playerID: -1, turn: 81, latestID: 81_000_003, data: { Reason: 'menu', Timeline: connectedOn } });

    release();
    await Promise.all([...queued, left, disconnected]);
    // The turn that ended before the player left follows with its own, smaller ID.
    expect(notices.at(-1)).toMatchObject({ event: 'PlayerDoneTurn', turn: 81, latestID: 81_000_002 });
    expect(sqlite().prepare('SELECT ID FROM GameEvents ORDER BY ID').pluck().all()).toEqual([81_000_001, 81_000_002]);
  });

  it('announces it while the first check runs and no store is open, but never after the disconnect', async () => {
    const identity = holdIdentity();
    const check = dllStatus(true);
    await identity.started;
    await playerLeft(80_000_001, 'quit');
    const disconnected = dllStatus(false);
    await playerLeft(80_000_002, 'quit');
    identity.release();
    await Promise.all([check, disconnected]);
    expect(notices.map(n => [n.event, n.latestID])).toEqual([['PlayerLeftGame', 80_000_001], ['DLLDisconnected', -1]]);
  });

  it('passes on only the known reasons', async () => {
    await dllStatus(true);
    const reasons = ['menu', 'load', 'quit', 'restart', undefined];
    for (const [index, reason] of reasons.entries()) await playerLeft(81_000_001 + index, reason);
    expect(notices.filter(n => n.event === 'PlayerLeftGame').map(n => n.data)).toMatchObject([{ Reason: 'menu' }, { Reason: 'load' }, { Reason: 'quit' }]);
  });

  it('reaches a connected client before the disconnect', async () => {
    vi.mocked(MCPServer.getInstance().sendNotification).mockRestore();
    const client = await connectNotificationClient();
    try {
      await dllStatus(true);
      await playerLeft(81_000_001, 'load');
      await dllStatus(false);
      await vi.waitFor(() => expect(client.notifications.slice(-2)).toEqual([
        { event: 'PlayerLeftGame', playerID: -1, turn: 81, latestID: 81_000_001, data: { Reason: 'load', Timeline: expect.any(String) } },
        expect.objectContaining({ event: 'DLLDisconnected' }),
      ]));
    } finally {
      await client.close();
    }
  });
});

describe('connections and game switches', () => {
  it('records events received before a disconnect, then resyncs from the first event after it', async () => {
    await dllStatus(true);
    const release = hold(81_000_001);
    const first = [
      receive({ id: 81_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0 } }),
      receive({ id: 81_000_002, type: 'BarbariansCampCleared', payload: { PlotX: 2, PlotY: 1, PlayerID: 0 } }),
      receive({ id: 81_000_003, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) }),
    ];
    const disconnected = dllStatus(false);
    // The disconnect notice leaves at once, before the held events are recorded.
    expect(notices.map(n => n.event)).toEqual(['GameSwitched', 'DLLConnected', 'DLLDisconnected']);
    expect(await manager.isGameVerified()).toBe(false);
    const reconnected = dllStatus(true);
    const replay = receive({ id: 81_000_002, type: 'BarbariansCampCleared', payload: { PlotX: 9, PlotY: 1, PlayerID: 0 } });
    // A render cue does not wait for the backlog.
    await receive({ type: 'Render:PlayerPanelSwitch', payload: { time: 5, turn: 81, playerID: 0, panel: 'City' } });
    expect(sqlite().prepare('SELECT COUNT(*) FROM RenderEvents').pluck().get()).toBe(1);
    expect(sqlite().prepare('SELECT COUNT(*) FROM GameEvents').pluck().get()).toBe(0);

    release();
    await Promise.all([...first, disconnected, reconnected, replay]);
    const db = sqlite();
    expect(db.prepare('SELECT ID, json_extract(Payload, \'$.PlotX\') AS X FROM GameEvents ORDER BY ID').all())
      .toEqual([{ ID: 81_000_001, X: 1 }, { ID: 81_000_002, X: 9 }]);
    // The replaced checkpoint keeps its rows but no longer links to an event.
    expect(db.prepare('SELECT CheckpointEventID FROM TacticalZones').pluck().all()).toEqual([null]);
    expect(notices.filter(n => n.event === 'PlayerDoneTurn').map(n => n.latestID)).toEqual([81_000_003]);
  });

  it('keeps queued events with the game they arrived in', async () => {
    await dllStatus(true);
    const release = hold(81_000_001);
    const first = receive({ id: 81_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0 } });
    const second = receive({ id: 81_000_002, type: 'BarbariansCampCleared', payload: { PlotX: 2, PlotY: 1, PlayerID: 0 } });
    const disconnected = dllStatus(false);
    game = { gameId: 'game-two', turn: 5, activePlayerId: 0 };
    const switched = dllStatus(true);
    // Arrives during the switch check: it belongs to the closing game and is dropped.
    const late = receive({ id: 5_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 3, PlotY: 1, PlayerID: 0 } });
    release();
    await Promise.all([first, second, disconnected, switched, late]);

    expect(manager.getGameId()).toBe('game-two');
    expect(sqlite().prepare('SELECT COUNT(*) FROM GameEvents').pluck().get()).toBe(0);
    await manager.shutdown();
    const reopened = new KnowledgeManager();
    (reopened as any).config.databasePath = tmpDir;
    try {
      await reopened.loadKnowledge('game-one');
      expect((await reopened.getStore().getDatabase().selectFrom('GameEvents').select('ID').orderBy('ID').execute()).map(row => row.ID))
        .toEqual([81_000_001, 81_000_002]);
    } finally {
      await reopened.shutdown();
    }
  });

  it('drains events received before shutdown into the closing store', async () => {
    await dllStatus(true);
    const release = hold(81_000_001);
    const recorded = receive({ id: 81_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0 } });
    const stopped = manager.shutdown();
    release();
    await Promise.all([recorded, stopped]);
    const reopened = new KnowledgeManager();
    (reopened as any).config.databasePath = tmpDir;
    try {
      await reopened.loadKnowledge('game-one');
      expect(await reopened.getStore().getDatabase().selectFrom('GameEvents').select('ID').execute()).toEqual([{ ID: 81_000_001 }]);
    } finally {
      await reopened.shutdown();
    }
  });

  it('starts a new live turn for an earlier save of the same game and keeps newer received turns', async () => {
    await dllStatus(true);
    await receive({ id: 90_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0 } });
    expect(manager.getTurn()).toBe(90);
    await dllStatus(false);
    game = { gameId: 'game-one', turn: 70, activePlayerId: 3 };
    await dllStatus(true);
    expect([manager.getTurn(), manager.getActivePlayerId()]).toEqual([70, 3]);

    // Events received while a check runs are applied once it verifies the game.
    await dllStatus(false);
    let receivedDuringCheck: Promise<void> | undefined;
    reloadMappings.mockImplementationOnce(async () => {
      receivedDuringCheck = receive({ id: 72_000_001, type: 'BarbariansCampCleared', payload: { PlotX: 1, PlotY: 1, PlayerID: 0 } });
      expect(manager.getTurn()).toBe(70);
    });
    const check = dllStatus(true);
    const during = receive({ id: 72_000_002, type: 'BarbariansCampCleared', payload: { PlotX: 2, PlotY: 1, PlayerID: 0 } });
    expect(manager.getTurn()).toBe(70);
    await Promise.all([check, during, receivedDuringCheck]);
    expect(manager.getTurn()).toBe(72);
  });

  it('keeps the live turn and player through a later check of the same connection', async () => {
    await dllStatus(true);
    await campCleared(99_000_001);
    expect([manager.getTurn(), manager.getActivePlayerId()]).toEqual([99, 0]);

    // The event pipe takes over from SSE, calling the connected listener with no disconnect first.
    // The game's identity read reports turn 99 and player 4, while a turn 100 event arrives before
    // it returns.
    vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
    game = { gameId: 'game-one', turn: 99, activePlayerId: 4 };
    const identity = holdIdentity();
    const during: number[][] = [];
    vi.spyOn(manager as any, 'refreshNewspaperGameCatalog').mockImplementation(async () => {
      during.push([manager.getTurn(), manager.getActivePlayerId()]);
    });
    const check = bridgeConnected();
    await identity.started;
    const newer = campCleared(100_000_001);
    // Its turn waits until the check confirms the game, and counts before tools can run again.
    expect(manager.getTurn()).toBe(99);
    identity.release();
    await Promise.all([check, newer]);

    // Tools never saw the turn move back, and the active player still follows the recorded events.
    expect(during).toEqual([[100, 0]]);
    expect([manager.getTurn(), manager.getActivePlayerId()]).toEqual([100, 0]);
    expect(sqlite().prepare('SELECT ID FROM GameEvents ORDER BY ID').pluck().all()).toEqual([99_000_001, 100_000_001]);
  });

  it('counts turns received before the first store opens', async () => {
    // MCP restarts mid-game: the game reports turn 80, but events up to turn 83 arrive while the
    // first context check reads it, before any store is open to take them.
    vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
    const identity = holdIdentity();
    const check = bridgeConnected();
    await identity.started;
    await campCleared(83_000_001);
    identity.release();
    await check;
    expect(manager.getTurn()).toBe(83);
    expect(notices.filter(n => n.event === 'GameSwitched').map(n => n.turn)).toEqual([83]);
  });

  it('drops events of a game whose context check did not finish and leaves the open game intact', async () => {
    await dllStatus(true);
    await receive({ id: 81_000_003, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) });
    await dllStatus(false);

    // Game two loads. Its checksums pass, but it reports no identity yet. An event of game two
    // arrives meanwhile, while game one's store is still open and waiting to resync.
    game = { gameId: 'game-two', turn: 5, activePlayerId: 0 };
    vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
      return this.name === 'getTableChecksums' ? checksum() : { success: false };
    });
    await Promise.all([dllStatus(true), campCleared(5_000_001)]);
    expect(await manager.isGameVerified()).toBe(false);

    // On the next connection, the DLL drops while game two's identity is read.
    await dllStatus(false);
    const identity = holdIdentity();
    const interrupted = dllStatus(true);
    await identity.started;
    const late = campCleared(5_000_002);
    const dropped = dllStatus(false);
    identity.release();
    await Promise.all([interrupted, late, dropped]);

    // Neither event reached game one, so nothing was resynced away and no client was pointed at it.
    expect(manager.getGameId()).toBe('game-one');
    expect(sqlite().prepare('SELECT ID FROM GameEvents').pluck().all()).toEqual([81_000_003]);
    expect(sqlite().prepare('SELECT CheckpointEventID FROM TacticalZones').pluck().all()).toEqual([81_000_003]);
    expect(notices.filter(n => n.event === 'DLLConnected')).toHaveLength(1);

    // Recovery: the next connection verifies game two, and its events are recorded there.
    await dllStatus(true);
    expect(manager.getGameId()).toBe('game-two');
    expect(await manager.isGameVerified()).toBe(true);
    expect(notices.map(n => n.event).slice(-2)).toEqual(['GameSwitched', 'DLLConnected']);
    await campCleared(5_000_003);
    expect(sqlite().prepare('SELECT ID FROM GameEvents').pluck().all()).toEqual([5_000_003]);

    await manager.shutdown();
    const reopened = new KnowledgeManager();
    (reopened as any).config.databasePath = tmpDir;
    try {
      await reopened.loadKnowledge('game-one');
      const db = reopened.getStore().getDatabase();
      expect(await db.selectFrom('GameEvents').select('ID').execute()).toEqual([{ ID: 81_000_003 }]);
      expect(await db.selectFrom('TacticalZones').select('CheckpointEventID').execute()).toEqual([{ CheckpointEventID: 81_000_003 }]);
    } finally {
      await reopened.shutdown();
    }
  });

  it('drops events received during a failed later check of a verified connection until a check succeeds', async () => {
    await dllStatus(true);
    await receive({ id: 81_000_003, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) });
    expect(await manager.isGameVerified()).toBe(true);
    const before = notices.length;

    // The event pipe takes over from SSE with no disconnect first and no DLL status, so another
    // game may be loaded now, such as a turn 200 save. The identity read that would tell is held,
    // then finds no game. A turn 201 checkpoint arrives meanwhile.
    vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
    const identity = holdIdentity(() => ({ success: false }));
    const check = bridgeConnected();
    await identity.started;
    const during = receive({ id: 201_000_003, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) });
    expect(manager.getTurn()).toBe(81);
    const verifying = manager.isGameVerified();
    identity.release();
    await Promise.all([check, during]);

    // Clients asking during or after the failed check are not pointed at game one, and nothing of
    // the unverified game reaches its store or its live turn, including a later event.
    expect(await verifying).toBe(false);
    expect(await manager.isGameVerified()).toBe(false);
    await campCleared(201_000_004);
    expect(sqlite().prepare('SELECT ID FROM GameEvents').pluck().all()).toEqual([81_000_003]);
    expect(sqlite().prepare('SELECT CheckpointEventID FROM TacticalZones').pluck().all()).toEqual([81_000_003]);
    expect(notices.slice(before)).toEqual([]);
    expect([manager.getTurn(), manager.getActivePlayerId()]).toEqual([81, 1]);
    await manager.saveKnowledge();
    expect(await manager.getStore().getMetadata('turn')).toBe('81');

    // Recovery: the next check finds game one. A game one event received during it counts toward
    // the live turn once the check confirms the game, and its events are recorded there again.
    game.turn = 81;
    const recovery = holdIdentity();
    const recovered = bridgeConnected();
    await recovery.started;
    const resumed = campCleared(82_000_001);
    expect(manager.getTurn()).toBe(81);
    recovery.release();
    await Promise.all([recovered, resumed]);
    expect([manager.getTurn(), manager.getActivePlayerId()]).toEqual([82, 1]);
    expect(await manager.isGameVerified()).toBe(true);
    await receive({ id: 82_000_003, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) });
    expect(sqlite().prepare('SELECT ID FROM GameEvents ORDER BY ID').pluck().all()).toEqual([81_000_003, 82_000_001, 82_000_003]);
    expect(sqlite().prepare('SELECT CheckpointEventID FROM TacticalZones ORDER BY CheckpointEventID').pluck().all())
      .toEqual([81_000_003, 82_000_003]);
    expect(notices.slice(before).map(n => n.latestID)).toEqual([82_000_001, 82_000_003]);
    await manager.saveKnowledge();
    expect(await manager.getStore().getMetadata('turn')).toBe('82');
  });

  it.each([
    ['an earlier', 5],
    ['a later', 200],
  ])('checks a different game found by a later check of the connection as a new connection, at %s turn', async (_, start) => {
    const write = vi.spyOn(logger, 'write');
    const turn = start + 1;
    const id = (n: number) => turn * 1_000_000 + n;
    await dllStatus(true);
    await campCleared(100_000_001);
    await receive({ id: 100_000_002, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 } });
    expect([manager.getTurn(), checkpointWarnings(write)]).toEqual([100, 1]);
    const checksums = () => vi.mocked(LuaFunction.prototype.execute).mock.contexts
      .filter(context => (context as LuaFunction).name === 'getTableChecksums').length;
    expect([checksums(), reloadMappings.mock.calls.length, captureCalls()]).toEqual([1, 1, ['register']]);

    // Game two was loaded while MCP was not receiving events. The event pipe takes over from SSE
    // with no disconnect first and no DLL status, and a game two event of the next turn arrives
    // while the check reads the identity.
    vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
    game = { gameId: 'game-two', turn: start, activePlayerId: 2 };
    const identity = holdIdentity();
    const check = bridgeConnected();
    await identity.started;
    const during = campCleared(id(1));
    // Its turn waits until the check tells which game it belongs to.
    expect(manager.getTurn()).toBe(100);
    identity.release();
    await Promise.all([check, during]);

    // Game two starts from its own turn and the turns received for it, not game one's turn 100.
    expect(manager.getGameId()).toBe('game-two');
    expect([manager.getTurn(), manager.getActivePlayerId()]).toEqual([turn, 2]);
    expect(notices.filter(n => n.event === 'GameSwitched').map(n => n.turn)).toEqual([80, turn]);
    expect(notices.filter(n => n.event === 'DLLConnected')).toHaveLength(1);
    // Its mappings were verified and both hooks registered afresh before it was announced.
    expect([checksums(), reloadMappings.mock.calls.length, captureCalls()]).toEqual([2, 2, ['register', 'register']]);
    expect(LuaFunction.prototype.register).toHaveBeenCalledTimes(2);
    const switchedAt = vi.mocked(MCPServer.getInstance().sendNotification).mock.invocationCallOrder.at(-1)!;
    expect(reloadMappings.mock.invocationCallOrder[1]).toBeLessThan(executeLua.mock.invocationCallOrder[1]);
    expect(executeLua.mock.invocationCallOrder[1]).toBeLessThan(switchedAt);
    expect(await manager.isGameVerified()).toBe(true);

    // The event that arrived during the check was dropped with game one, and game two's
    // checkpoints are recorded under their own turns, with missing-capture warnings starting over.
    await receive({ id: id(3), type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 }, snapshot: majorSnapshot(0) });
    await receive({ id: id(5), type: 'PlayerDoneTurn', payload: { PlayerID: 1, NextPlayerID: 30 } });
    const db = sqlite();
    expect(db.prepare('SELECT ID FROM GameEvents ORDER BY ID').pluck().all()).toEqual([id(3), id(5)]);
    expect(db.prepare('SELECT Turn FROM TacticalZones WHERE CheckpointEventID = ?').pluck().all(id(3))).toEqual([turn]);
    expect(notices.slice(-2).map(n => [n.event, n.turn, n.latestID]))
      .toEqual([['PlayerDoneTurn', turn, id(3)], ['PlayerDoneTurn', turn, id(5)]]);
    expect([manager.getTurn(), checkpointWarnings(write)]).toEqual([turn, 2]);

    // Game one closed with its own turn, not one received for game two.
    const reopened = new KnowledgeManager();
    (reopened as any).config.databasePath = tmpDir;
    try {
      await reopened.loadKnowledge('game-one');
      expect(await reopened.getStore().getMetadata('turn')).toBe('100');
    } finally {
      await reopened.shutdown();
    }
  });
});

it('warns once per missing-capture reason on each connection', async () => {
  const write = vi.spyOn(logger, 'write');
  const warnings = () => checkpointWarnings(write);
  await dllStatus(true);
  await receive({ id: 81_000_001, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 } });
  await receive({ id: 81_000_002, type: 'PlayerDoneTurn', payload: { PlayerID: 1, NextPlayerID: 30 } });
  await receive({ id: 81_000_003, type: 'PlayerDoneTurn', payload: { PlayerID: 30, NextPlayerID: 63 } });
  expect(warnings()).toBe(1);
  // The event and its notice still go through.
  expect(notices.filter(n => n.event === 'PlayerDoneTurn').map(n => n.latestID)).toEqual([81_000_001, 81_000_002, 81_000_003]);
  await dllStatus(false);
  await dllStatus(true);
  await receive({ id: 82_000_001, type: 'PlayerDoneTurn', payload: { PlayerID: 0, NextPlayerID: 1 } });
  expect(warnings()).toBe(2);
});
