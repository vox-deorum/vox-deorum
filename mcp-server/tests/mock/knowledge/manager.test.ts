/** Exercise KnowledgeManager through the bridge listener, real SQLite, and an MCP client. */

import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { bridgeManager, gameDatabase } from '../../../src/server.js';
import { KnowledgeManager } from '../../../src/knowledge/manager.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappingTables, MappingMismatchError } from '../../../src/database/manager.js';
import type { GameEvent, LuaResponse } from '../../../src/bridge/manager.js';
import type { GameIdentity } from '../../../src/knowledge/getters/game-identity.js';
import { seedPlayer } from '../helpers.js';
import { connectNotificationClient } from '../tool-client.js';

let manager: KnowledgeManager;
let tmpDir: string;
let game: GameIdentity;
let checksum: LuaResponse;
let mappingsMatch: boolean;
let paused: boolean;
let receive: (event: Omit<GameEvent, 'timestamp'> & { id?: number }) => Promise<void>;
let removeListeners: () => void;
let client: Awaited<ReturnType<typeof connectNotificationClient>> | undefined;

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
});

afterEach(async () => {
  removeListeners();
  await client?.close();
  client = undefined;
  await manager.shutdown();
  vi.restoreAllMocks();
  await fs.rm(tmpDir, { recursive: true, force: true });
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
  expect(manager.getStartTurn()).toBe(20);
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

  mappingsMatch = true;
  await dllStatus(true);
  expect(manager.getGameId()).toBe('');
  await dllStatus(false);
  await dllStatus(true);
  expect(manager.getGameId()).toBe('game-one');
  expect(await manager.isGameVerified()).toBe(true);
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

  await campCleared(10_000_001, 8);
  expect(await manager.getStore().getDatabase().selectFrom('GameEvents').select(['ID', 'Payload']).execute()).toMatchObject([
    { ID: 10_000_001, Payload: { PlotX: 8 } },
  ]);
  await vi.waitFor(() => expect(client!.notifications.map(n => n.event)).toEqual([
    'GameSwitched', 'DLLConnected', 'DLLDisconnected', 'DLLConnected',
  ]));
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
