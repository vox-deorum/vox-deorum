/** Exercise KnowledgeManager through the bridge listener, real SQLite, and an MCP client. */

import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { bridgeManager, gameDatabase, knowledgeManager, MCPServer } from '../../../src/server.js';
import { KnowledgeManager } from '../../../src/knowledge/manager.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappingTables, MappingMismatchError } from '../../../src/database/manager.js';
import type { GameEvent, LuaResponse } from '../../../src/bridge/manager.js';
import type { GameIdentity } from '../../../src/knowledge/getters/game-identity.js';
import { seedPlayer } from '../helpers.js';
import { connectNotificationClient, connectToolClient, type ToolClient } from '../tool-client.js';
import createGetReportContextTool from '../../../src/tools/knowledge/get-report-context.js';
import createGetPlayersTool from '../../../src/tools/knowledge/get-players.js';
import createGetCitiesTool from '../../../src/tools/knowledge/get-cities.js';
import createGetEventsTool from '../../../src/tools/knowledge/get-events.js';
import createGetDiplomaticEventsTool from '../../../src/tools/knowledge/get-diplomatic-events.js';
import createSetRelationshipTool from '../../../src/tools/actions/set-relationship.js';
import { composeVisibility } from '../../../src/knowledge/helpers/visibility.js';
import { createInstance, finishInstance } from '../../../../vox-agents/src/game/instance.js';
import { WorkspaceStore } from '../../../../vox-agents/src/agents/workspace/workspace-store.js';
import { resolveTelemetry, telemetryRoots } from '../../../../vox-agents/src/agents/telemetry/roots.js';

let manager: KnowledgeManager;
let tmpDir: string;
let game: GameIdentity;
let checksum: LuaResponse;
let mappingsMatch: boolean;
let paused: boolean;
let receive: (event: Omit<GameEvent, 'timestamp'> & { id?: number }) => Promise<void>;
let removeListeners: () => void;
let client: Awaited<ReturnType<typeof connectNotificationClient>> | undefined;
let reports: ToolClient | undefined;
let bridgeConnected: () => Promise<void>;

/** Bind MCP clients and store helpers to the real manager this test created. */
async function connectReports() {
  vi.spyOn(knowledgeManager, 'runAdmitted').mockImplementation(operation => manager.runAdmitted(operation));
  vi.spyOn(knowledgeManager, 'getStore').mockImplementation(() => manager.getStore());
  vi.spyOn(knowledgeManager, 'reportTimeline').mockImplementation(() => manager.reportTimeline());
  vi.spyOn(knowledgeManager, 'isCurrentTimeline').mockImplementation(bound => manager.isCurrentTimeline(bound));
  vi.spyOn(knowledgeManager, 'directiveRecorder').mockImplementation(() => manager.directiveRecorder());
  vi.spyOn(knowledgeManager, 'getTurn').mockImplementation(() => manager.getTurn());
  return reports = await connectToolClient(createGetReportContextTool(), createGetPlayersTool(),
    createGetCitiesTool(), createGetEventsTool(), createGetDiplomaticEventsTool(), createSetRelationshipTool());
}

/** Hold an asynchronous operation until the test releases it. */
function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

/** Supply the checksum table names needed by the DLL handshake fixture. */
function validChecksum(): LuaResponse {
  return {
    success: true,
    result: { tables: Object.fromEntries(enumMappingTables.map(([table]) => [table, { Count: 1, Checksum: 1 }])) },
  };
}

/** Deliver a DLL status event and wait for the registered handler to finish. */
function dllStatus(connected: boolean) {
  return receive({ type: 'dll_status', payload: { connected } });
}

/** Send ordinary input through the same route as DLL status and render cues. */
function campCleared(id: number, plotX = 5) {
  return receive({ id, type: 'BarbariansCampCleared', payload: { PlotX: plotX, PlotY: 6, PlayerID: 1 } });
}

beforeEach(async () => {
  manager = new KnowledgeManager();
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'km-test-'));
  (manager as any).config.databasePath = tmpDir;
  checksum = validChecksum();
  game = { gameId: 'game-one', turn: 10, activePlayerId: 1 };
  mappingsMatch = true;
  paused = false;
  vi.spyOn(gameDatabase, 'reloadMappings').mockImplementation(async () => {
    if (!mappingsMatch) throw new MappingMismatchError('Units differ');
  });
  vi.spyOn(bridgeManager, 'pauseGame').mockImplementation(async () => {
    paused = true;
    return true;
  });
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  vi.spyOn(LuaFunction.prototype, 'register').mockResolvedValue(true);
  vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') return checksum;
    if (this.name === 'syncGameIdentity') return { success: true, result: { ...game } };
    return { success: false };
  });

  const connected = bridgeManager.listeners('connected');
  const disconnected = bridgeManager.listeners('disconnected');
  const events = bridgeManager.listeners('gameEvent');
  await manager.initialize();
  const listener = bridgeManager.listeners('gameEvent').find(current => !events.includes(current))!;
  const connectedListener = bridgeManager.listeners('connected').find(current => !connected.includes(current))!;
  bridgeConnected = () => connectedListener.call(bridgeManager);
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
});

afterEach(async () => {
  removeListeners();
  await client?.close();
  client = undefined;
  await reports?.close();
  reports = undefined;
  await manager.shutdown();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

it('resumes a desktop campaign after Q with the event and sibling strategist note intact', async () => {
  const first = createInstance(tmpDir, false).root;
  const seat = path.join('telemetry', 'old', 'game-one-player-1.db');
  vi.stubEnv('VD_INSTANCE_DIR', first);
  const previous = new KnowledgeManager();
  await previous.loadKnowledge(game.gameId);
  await previous.getStore().storeGameEvent(70, 'PlayerDoneTurn', { PlayerID: 1 }, [], 9);
  const notes = WorkspaceStore.open(path.join(first, seat));
  notes.commit({ kind: 'notes', turn: 9, author: 'host', changes: [{ path: 'game/a.md', type: 'file', content: 'settle east' }] });
  notes.close();
  await previous.shutdown();
  finishInstance(first);

  const next = createInstance(tmpDir, false).root;
  vi.stubEnv('VD_INSTANCE_DIR', next);
  (manager as any).config.databasePath = path.join(next, 'data');
  await dllStatus(true);
  const events = manager.getStore().getDatabase().selectFrom('GameEvents').select('ID');
  expect(await events.execute()).toEqual([{ ID: 70 }]);
  const target = path.join(next, seat);
  expect(WorkspaceStore.findSeed(path.join(next, 'telemetry', 'new', path.basename(seat)))).toBe(target);
  const resumed = WorkspaceStore.open(target);
  expect(Buffer.from(resumed.readFile('game/a.md')!).toString()).toBe('settle east');
  resumed.commit({ kind: 'notes', turn: 10, author: 'host', changes: [{ path: 'game/a.md', type: 'file', content: 'build' }] });
  resumed.close();
  await manager.getStore().storeGameEvent(71, 'PlayerDoneTurn', { PlayerID: 1 }, [], 10);
  expect(await events.execute()).toHaveLength(2);
  const local = path.join(next, 'telemetry');
  const key = '@' + path.basename(first);
  expect(telemetryRoots(local).get(key)).toBe(path.join(first, 'telemetry'));
  const old = WorkspaceStore.open(resolveTelemetry(local, key + '/old/game-one-player-1.db')!);
  expect(Buffer.from(old.readFile('game/a.md')!).toString()).toBe('settle east');
  old.close();
  const original = new KnowledgeManager();
  (original as any).config.databasePath = path.join(first, 'data');
  await original.loadKnowledge(game.gameId);
  expect(await original.getStore().getDatabase().selectFrom('GameEvents').select('ID').execute()).toEqual([{ ID: 70 }]);
  await original.shutdown();
});

it('exposes game state only after verification and advances the turn and active seat', async () => {
  manager.updateActivePlayer(4);
  expect([manager.getGameId(), manager.getTurn(), manager.getActivePlayerId()]).toEqual(['', -1, -1]);

  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect([manager.getGameId(), manager.getTurn(), manager.getActivePlayerId()]).toEqual(['game-one', 10, 1]);
  manager.updateTurn(5);
  expect(manager.getTurn()).toBe(10);
  manager.updateTurn(10);
  expect(manager.getTurn()).toBe(10);
  manager.updateTurn(15);
  manager.updateActivePlayer(4);
  manager.updateActivePlayer();
  expect([manager.getTurn(), manager.getActivePlayerId()]).toEqual([15, 4]);
});

it('announces game switches and preserves each game across switching and shutdown', async () => {
  client = await connectNotificationClient();
  await dllStatus(true);
  await manager.getStore().setMetadata('marker', 'one');
  await seedPlayer(manager.getStore(), 1, { leader: 'Augustus' });
  manager.updateTurn(12);
  await manager.saveKnowledge();
  expect(await manager.getStore().getMetadata('turn')).toBe('12');
  manager.updateTurn(13);

  await dllStatus(false);
  // A later start era begins the new game past turn 0.
  game = { gameId: 'game-two', turn: 20, startTurn: 20, activePlayerId: 2 };
  await dllStatus(true);
  expect(await manager.getStore().getMetadata('marker')).toBeUndefined();
  expect(await manager.getStore().getPublicKnowledge('PlayerInformations', 1)).toBeNull();
  await manager.getStore().setMetadata('marker', 'two');

  await dllStatus(false);
  game = { gameId: 'game-one', turn: 14, activePlayerId: 1 };
  await dllStatus(true);
  expect(await manager.getStore().getMetadata('marker')).toBe('one');
  expect(await manager.getStore().getPublicKnowledge('PlayerInformations', 1)).toMatchObject({ Leader: 'Augustus' });
  expect(await manager.getStore().getMetadata('turn')).toBe('13');
  await vi.waitFor(() => expect(client!.notifications.filter(n => n.event === 'GameSwitched')).toMatchObject([
    { turn: 10, data: { gameID: 'game-one' } },
    { turn: 20, data: { gameID: 'game-two', startTurn: 20 } },
    { turn: 14, data: { gameID: 'game-one' } },
  ]));

  await manager.shutdown();
  for (const [gameId, marker, turn] of [['game-one', 'one', '14'], ['game-two', 'two', '20']]) {
    // Reopen without connecting to the DLL so the store must read the saved turn.
    const reopened = new KnowledgeManager();
    (reopened as any).config.databasePath = tmpDir;
    try {
      await reopened.loadKnowledge(gameId);
      expect(await reopened.getStore().getMetadata('marker')).toBe(marker);
      expect(await reopened.getStore().getMetadata('turn')).toBe(turn);
    } finally {
      await reopened.shutdown();
    }
  }
});

it('pauses on an initial mismatch and opens the game only after a compatible reconnect', async () => {
  mappingsMatch = false;
  await dllStatus(true);
  expect(paused).toBe(true);
  expect(await manager.isGameVerified()).toBe(false);
  expect(manager.getGameId()).toBe('');
  expect(() => manager.getStore()).toThrow();

  // The failed connection is not checked again, even once the mappings would match.
  mappingsMatch = true;
  expect(await manager.isGameVerified()).toBe(false);
  expect(manager.getGameId()).toBe('');
  await dllStatus(false);
  await dllStatus(true);
  expect(manager.getGameId()).toBe('game-one');
  expect(await manager.isGameVerified()).toBe(true);
});

it('checks every connect status afresh, even when the exit before it was missed', async () => {
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  // The next game's tables differ, and its connect status arrives without an exit status first.
  mappingsMatch = false;
  await dllStatus(true);
  expect(paused).toBe(true);
  expect(await manager.isGameVerified()).toBe(false);
  expect(manager.getGameId()).toBe('');
});

it('closes the previous store on a later mismatch and withholds events until recovery', async () => {
  await dllStatus(true);
  await campCleared(10_000_001);
  await dllStatus(false);
  mappingsMatch = false;
  await dllStatus(true);
  expect(paused).toBe(true);
  expect(manager.getGameId()).toBe('');
  expect(() => manager.getStore()).toThrow();
  await campCleared(10_000_002);

  mappingsMatch = true;
  await dllStatus(false);
  await dllStatus(true);
  await campCleared(10_000_003);
  expect(await manager.getStore().getDatabase().selectFrom('GameEvents').select('ID').orderBy('ID').execute())
    .toEqual([{ ID: 10_000_001 }, { ID: 10_000_003 }]);
});

it('retries missing and malformed checksum replies without pausing or exposing a game', async () => {
  for (const reply of [
    { success: false, error: { code: 'DLL_DISCONNECTED', message: 'not connected' } },
    { success: true, result: { tables: null } },
  ]) {
    checksum = reply;
    await dllStatus(true);
    expect(await manager.isGameVerified()).toBe(false);
    expect(manager.getGameId()).toBe('');
    expect(paused).toBe(false);
  }

  checksum = validChecksum();
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect(manager.getGameId()).toBe('game-one');
});

it('announces DLL disconnect and reconnect and resumes event intake', async () => {
  // Without a game data path, MCP keeps the desktop cache and never asks the game for a headless host.
  const readHost = vi.spyOn(bridgeManager, 'executeLuaScript');
  const releaseGameData = vi.spyOn(gameDatabase, 'releaseGameData');
  client = await connectNotificationClient();
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  await campCleared(10_000_001);
  await dllStatus(false);
  expect(await manager.isGameVerified()).toBe(false);
  await dllStatus(true);
  expect(await manager.isGameVerified()).toBe(true);
  expect(manager.getGameId()).toBe('game-one');
  expect(paused).toBe(false);
  expect(readHost).not.toHaveBeenCalledWith('return VoxDeorumHost', 'client');
  expect(releaseGameData).not.toHaveBeenCalled();

  await campCleared(10_000_001, 8);
  expect(await manager.getStore().getDatabase().selectFrom('GameEvents').select(['ID', 'Payload']).execute()).toMatchObject([
    { ID: 10_000_001, Payload: { PlotX: 8 } },
  ]);
  await vi.waitFor(() => expect(client!.notifications.map(n => n.event)).toEqual([
    'GameSwitched', 'DLLConnected', 'DLLDisconnected', 'DLLConnected',
  ]));
});

it('names the game to a client that connected after the game unloaded, once it loads again', async () => {
  game = { gameId: 'game-one', turn: 10, startTurn: 4, activePlayerId: 1 };
  const first = await connectNotificationClient();
  await dllStatus(true);
  await first.close();
  await dllStatus(false);

  client = await connectNotificationClient();
  game.turn = 12;
  await dllStatus(true);
  const { timeline } = (await manager.reportTimeline())!;
  await vi.waitFor(() => expect(client!.notifications).toMatchObject([
    { event: 'GameSwitched', turn: 12, data: { gameID: 'game-one', startTurn: 4, Timeline: timeline } },
    { event: 'DLLConnected', data: { Timeline: timeline } },
  ]));
});

it('names the game after a feed drop only to the client that has not heard of it', async () => {
  const connected = await connectNotificationClient();
  try {
    await dllStatus(true);
    vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
    vi.spyOn(bridgeManager, 'checkHealth').mockResolvedValue(true);
    bridgeManager.emit('disconnected');
    client = await connectNotificationClient();
    await bridgeConnected();
    await vi.waitFor(() => expect(client!.notifications.map(n => [n.event, n.data.gameID])).toEqual([['GameSwitched', 'game-one']]));
    expect(connected.notifications.map(n => n.event)).toEqual(['GameSwitched', 'DLLConnected']);
  } finally {
    await connected.close();
  }
});

it('stores render cues but broadcasts only allowed names', async () => {
  client = await connectNotificationClient();
  await dllStatus(true);
  await campCleared(10_000_001);
  await receive({ type: 'Render:CameraMoved', payload: { time: 880, turn: 10, playerID: 3 } });
  await receive({ type: 'Render:PlayerPanelSwitch', payload: { time: 999, turn: 10, playerID: 3, panel: 'City' } });

  const db = manager.getStore().getDatabase();
  expect(await db.selectFrom('GameEvents').select('Type').execute()).toEqual([{ Type: 'BarbariansCampCleared' }]);
  expect(await db.selectFrom('RenderEvents').select(['Time', 'Turn', 'Event', 'Payload']).orderBy('Time').execute()).toEqual([
    { Time: 880, Turn: 10, Event: 'CameraMoved', Payload: { playerID: 3 } },
    { Time: 999, Turn: 10, Event: 'PlayerPanelSwitch', Payload: { playerID: 3, panel: 'City' } },
  ]);
  await vi.waitFor(() => expect(client!.notifications.filter(n => n.event !== 'GameSwitched' && n.event !== 'DLLConnected')).toEqual([
    { event: 'PlayerPanelSwitch', turn: 10, playerID: 3, latestID: -1, data: { playerID: 3, panel: 'City' } },
  ]));
});

/** A steered player's raw options at a round end, as Lua returns them, naming no enum this test leaves unloaded. */
const roundOptions = {
  PlayerID: 1, IsStrategist: true, Waiting: [], FirstTenetWindowOpen: false,
  EconomicStrategies: [], MilitaryStrategies: [], Technologies: [], NextResearch: null,
  Policies: {}, PolicyBranches: [], NextPolicy: null, NextBranch: null, FirstTenets: {}, FirstTenet: -1, Ideology: -1,
};

/** Deliver a round end the DLL captured, resolving once it is recorded. */
function roundEnd(id: number) {
  return receive({ id, type: 'PlayerDoneTurn', payload: { PlayerID: 63, NextPlayerID: 0 }, snapshot: { PlayerOptions: [roundOptions] } });
}

/** The instructions each round end froze for player 1, by event. */
async function frozenDirectives() {
  return manager.getStore().getDatabase().selectFrom('PlayerOptions').select(['CheckpointEventID', 'Directives'])
    .where('PlayerID', '=', 1).orderBy('CheckpointEventID').execute();
}

it('gives each verified connection its own timeline, names it in notices and binds instructions to it', async () => {
  client = await connectNotificationClient();
  expect(await manager.reportTimeline()).toBeUndefined();
  await dllStatus(true);
  const first = (await manager.reportTimeline())!;
  expect(first.store).toBe(manager.getStore());
  expect(manager.isCurrentTimeline(first)).toBe(true);

  const pottery = { Technology: 'Pottery', Rationale: 'Pots first', Turn: 10 };
  const record = manager.directiveRecorder();
  record(1, { Research: pottery });
  // A turn end freezes the instructions known when it arrived; a later action waits for the next one
  const recorded = roundEnd(10_000_100);
  record(1, { Research: { Technology: 'Writing', Rationale: 'Later', Turn: 10 } });
  await recorded;
  expect(await frozenDirectives()).toEqual([{ CheckpointEventID: 10_000_100, Directives: { Research: pottery } }]);

  await dllStatus(false);
  expect(await manager.reportTimeline()).toBeUndefined();
  expect(manager.isCurrentTimeline(first)).toBe(false);
  await dllStatus(true);
  const second = (await manager.reportTimeline())!;
  expect(second.timeline).not.toBe(first.timeline);
  expect([manager.isCurrentTimeline(first), manager.isCurrentTimeline(second)]).toEqual([false, true]);

  // An action that started on the old connection completes after the reconnect; nothing carries over
  record(1, { Research: { Technology: 'Mining', Rationale: 'Stale', Turn: 10 } });
  await roundEnd(10_000_200);
  expect(await frozenDirectives()).toEqual([
    { CheckpointEventID: 10_000_100, Directives: { Research: pottery } },
    { CheckpointEventID: 10_000_200, Directives: { Research: pottery } },
  ]);

  await vi.waitFor(() => expect(client!.notifications.map(n => [n.event, n.data.Timeline])).toEqual([
    ['GameSwitched', first.timeline], ['DLLConnected', first.timeline], ['PlayerDoneTurn', first.timeline],
    ['DLLDisconnected', undefined], ['DLLConnected', second.timeline], ['PlayerDoneTurn', second.timeline],
  ]));
});

it('caps report reads below a reloaded earlier turn until its first event replaces the later history', async () => {
  await dllStatus(true);
  await roundEnd(10_000_100);
  const store = manager.getStore();
  expect(await store.readHeads()).toEqual({ checkpointId: 10_000_100, eventId: 10_000_100, ceiling: Infinity });

  await dllStatus(false);
  game = { gameId: 'game-one', turn: 8, activePlayerId: 0 };
  await dllStatus(true);
  expect(manager.getStore()).toBe(store);
  // The reloaded save is at turn 8, so turn 10's checkpoint is no longer part of any picture
  expect(await store.readHeads()).toEqual({ checkpointId: -1, eventId: -1, ceiling: 8_000_000 });

  await campCleared(8_000_001);
  expect(await store.readHeads()).toEqual({ checkpointId: -1, eventId: 8_000_001, ceiling: Infinity });
  expect(await store.getDatabase().selectFrom('GameEvents').select('ID').execute()).toEqual([{ ID: 8_000_001 }]);
});

/** Round summaries can introduce a player whose identity has not been recorded. */
function picture(id: number, keys = [1]) {
  return receive({ id, type: 'PlayerDoneTurn', payload: { PlayerID: 63, NextPlayerID: 0 },
    snapshot: {
      PlayerSummaries: keys.map(Key => ({
        Key, Cities: 1, Population: 4, Gold: Math.floor(id / 1_000_000), GoldPerTurn: 2,
        Technologies: 3, Player1: 2,
      })),
      CityInformations: {},
      PlayerOptions: [roundOptions],
      VictoryProgress: [{ DominationVictory: {}, ScienceVictory: {}, CulturalVictory: {}, DiplomaticVictory: {} }],
    },
  });
}

it('refuses MCP report admission during a delayed check that switches games', async () => {
  await dllStatus(true);
  await seedPlayer(manager.getStore(), 1);
  await picture(10_000_050);
  const api = await connectReports();
  const old = await api.call({});
  const waiting = gate(), started = gate();
  vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') return checksum;
    if (this.name === 'syncGameIdentity') {
      started.release();
      await waiting.wait;
      return { success: true, result: { ...game } };
    }
    return { success: false };
  });
  game = { gameId: 'game-two', turn: 4, activePlayerId: 0 };
  const check = bridgeConnected();
  try {
    await started.wait;
    expect(manager.isCurrentTimeline({ timeline: old.Timeline, store: manager.getStore() })).toBe(false);
    await expect(api.call({})).rejects.toThrow(/NO_PICTURE/);
    await expect(api.call({ PlayerID: 1 }, 'get-players')).rejects.toThrow(/NO_PICTURE/);
  } finally {
    waiting.release();
    await check;
  }
  expect(await api.call({})).toMatchObject({ GameID: 'game-two', CheckpointID: -1, EventID: -1 });
  await expect(api.call({ PlayerID: 1 }, 'get-players')).rejects.toThrow(/NO_PICTURE/);
});

it('detects a same-game rewind across a stream outage and caps reads through head publication and failure', async () => {
  await dllStatus(true);
  const store = manager.getStore();
  await seedPlayer(store, 1);
  await picture(89_000_050);
  await receive({ id: 89_000_060, type: 'TeamMeet', payload: { CurrentTeamID: 0, OtherTeamID: 1 }, visibility: composeVisibility([1]) });
  await picture(99_000_050);
  await receive({ id: 99_000_060, type: 'TeamMeet', payload: { CurrentTeamID: 1, OtherTeamID: 2 }, visibility: composeVisibility([1]) });
  await picture(100_000_050);
  const api = await connectReports();
  const old = await api.call({});
  const checkWait = gate(), checkStarted = gate(), headsWait = gate(), headsStarted = gate(), retryWait = gate(), retryStarted = gate();
  vi.spyOn(MCPServer.getInstance().getBridgeManager(), 'dllConnected', 'get').mockReturnValue(true);
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') return checksum;
    if (this.name === 'syncGameIdentity') {
      checkStarted.release();
      await checkWait.wait;
      return { success: true, result: { ...game } };
    }
    return { success: false };
  });
  const retainedHeads = (store as any).retainedHeads.bind(store);
  vi.spyOn(store as any, 'retainedHeads').mockImplementationOnce(async () => {
    headsStarted.release();
    await headsWait.wait;
    throw new Error('head publication failed');
  }).mockImplementationOnce(async () => {
    retryStarted.release();
    await retryWait.wait;
    return retainedHeads();
  });
  // No DLL status, only the event stream returning after a load at turn 90.
  vi.spyOn(bridgeManager, 'checkHealth').mockResolvedValue(true);
  bridgeManager.emit('disconnected');
  game.turn = 90;
  const check = bridgeConnected();
  let arrivals: Promise<void>[] = [];
  try {
    await checkStarted.wait;
    arrivals = [campCleared(90_000_001), campCleared(100_000_001)];
    await expect(api.call({})).rejects.toThrow(/NO_PICTURE/);
    checkWait.release();
    await check;
    await headsStarted.wait;
    expect(manager.getTurn()).toBe(100);
    const current = await api.call({});
    expect(current.Timeline).not.toBe(old.Timeline);
    const assertCapped = async () => {
      expect(await api.call({})).toMatchObject({ CheckpointID: 89_000_050, EventID: 89_000_060 });
        expect(await api.call({ PlayerID: 1 }, 'get-players')).toMatchObject({ _Turn: 89, 1: { Gold: 89 } });
        expect(await api.call({ PlayerID: 1 }, 'get-cities')).toEqual({ _Turn: 89 });
        const events = await api.call({ PlayerID: 1, Original: true }, 'get-events');
        expect(events.events.map((event: any) => event.ID)).toEqual([89_000_060]);
        expect(Object.keys(await api.call({ PlayerID: 1 }, 'get-diplomatic-events'))).toEqual(['89']);
    };
    await assertCapped();
    headsWait.release();
    await retryStarted.wait;
    await assertCapped();
  } finally {
    checkWait.release();
    headsWait.release();
    retryWait.release();
    await Promise.all([check, ...arrivals]);
  }
  expect(await api.call({})).toMatchObject({ CheckpointID: 89_000_050, EventID: 100_000_001 });
  expect(await api.call({ PlayerID: 1 }, 'get-players')).toMatchObject({ _Turn: 89, 1: { Gold: 89 } });
});

it('waits for identity discovery before publishing a new picture, and keeps the published roster until then', async () => {
  await dllStatus(true);
  await seedPlayer(manager.getStore(), 1);
  await picture(10_000_010);
  const api = await connectReports();
  const before = await api.call({ PlayerID: 1 }, 'get-players');
  const waiting = gate(), started = gate();
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
    if (this.name !== 'getPlayerInformation') return { success: false };
    started.release();
    await waiting.wait;
    return { success: true, result: [{ Key: 2, TeamID: 2, Civilization: 'Egypt', Leader: 'Ramesses', IsHuman: 0, IsMajor: 1 }] };
  });
  const capture = picture(11_000_010, [1, 2]);
  try {
    await started.wait;
    expect(await api.call({})).toMatchObject({ CheckpointID: 10_000_010 });
    expect(await api.call({ PlayerID: 1 }, 'get-players')).toEqual(before);
  } finally {
    waiting.release();
    await capture;
  }
  expect(await api.call({ PlayerID: 1 }, 'get-players')).toMatchObject({ _Turn: 11, 2: { Civilization: 'Egypt' } });
});

it('discards a late identity response from a connection that switched games during discovery', async () => {
  await dllStatus(true);
  const store = manager.getStore();
  const waiting = gate(), started = gate();
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') return checksum;
    if (this.name === 'syncGameIdentity') return { success: true, result: { ...game } };
    if (this.name === 'getPlayerInformation') {
      if (game.gameId === 'game-one') {
        started.release();
        await waiting.wait;
      }
      return { success: true, result: [{ Key: 2, TeamID: 2, Civilization: 'Egypt', Leader: 'Ramesses', IsHuman: 0, IsMajor: 1 }] };
    }
    return { success: false };
  });
  const capture = picture(11_000_010, [2]);
  await started.wait;
  const disconnect = dllStatus(false);
  game = { gameId: 'game-two', turn: 20, activePlayerId: 0 };
  const switched = dllStatus(true);
  waiting.release();
  await Promise.all([capture, disconnect, switched]);
  expect(manager.getStore()).not.toBe(store);
  expect(await manager.getStore().getPublicKnowledge('PlayerInformations', 2)).toMatchObject({ Civilization: 'Egypt' });
  // Reopen the saved database offline. Do not ask the new game's DLL for its identities.
  vi.mocked(LuaFunction.prototype.execute).mockResolvedValue({ success: false });
  await manager.loadKnowledge('game-one');
  expect(await manager.getStore().getPublicKnowledge('PlayerInformations', 2)).toBeNull();
});

it('freezes a successfully applied action before its delayed history write and preserves later updates', async () => {
  await dllStatus(true);
  const store = manager.getStore();
  await seedPlayer(store, 1);
  await seedPlayer(store, 2);
  const api = await connectReports();
  vi.mocked(LuaFunction.prototype.execute).mockResolvedValue({
    success: true, result: { PreviousPublic: 0, PreviousPrivate: 0, TargetPlayerName: 'Civ2' },
  });
  const waiting = gate(), started = gate();
  const write = store.storeTimedKnowledgeBatch.bind(store);
  let first = true;
  vi.spyOn(store, 'storeTimedKnowledgeBatch').mockImplementation(async (table: any, rows: any) => {
    if (table === 'RelationshipChanges' && first) {
      first = false;
      started.release();
      await waiting.wait;
    }
    return write(table, rows);
  });
  const action = (Public: number) => api.call({ PlayerID: 1, TargetID: 2, Public, Rationale: String(Public) }, 'set-relationship');
  const initial = action(10);
  try {
    await started.wait;
    const captured = roundEnd(10_000_050);
    expect((await action(20)).Success).toBe(true);
    await captured;
    await roundEnd(10_000_100);
  } finally {
    waiting.release();
    await initial;
  }
  expect(await frozenDirectives()).toMatchObject([
    { CheckpointEventID: 10_000_050, Directives: { Relationships: { 2: { Public: 10 } } } },
    { CheckpointEventID: 10_000_100, Directives: { Relationships: { 2: { Public: 20 } } } },
  ]);
  await roundEnd(10_000_150);
  expect((await frozenDirectives()).at(-1)).toMatchObject({ Directives: { Relationships: { 2: { Public: 20 } } } });
});
