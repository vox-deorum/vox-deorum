import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { MCPServer, knowledgeManager } from '../../../src/server.js';
import { KnowledgeManager } from '../../../src/knowledge/manager.js';
import { getTool } from '../../../src/tools/index.js';
import createGetGameSettingsTool from '../../../src/tools/knowledge/get-game-settings.js';
import createGetMetadataTool from '../../../src/tools/knowledge/get-metadata.js';
import { setupStore, seedPlayer } from '../helpers.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';

let tool: ReturnType<typeof createGetGameSettingsTool>;
const bridge = MCPServer.getInstance().getBridgeManager();
const settings = {
  GameSpeed: 'Epic', GameSpeedMultiplier: 1.5, MapType: 'Assets\\Maps\\Continents.lua',
  MapSize: 'Small', Difficulty: 'Prince', StartEra: 'Ancient', MaxTurns: 750, VictoryTypes: ['Domination'],
};
const rome = { Name: '우리 문명', Leader: '사용자', PlayerID: 0, Type: 'CIVILIZATION_ROME' };
const egypt = { Name: 'Egypt', Leader: 'Ramesses II', PlayerID: 2, Type: 'CIVILIZATION_EGYPT' };

let store: Awaited<ReturnType<typeof setupStore>>;
let client: ToolClient;

/** Return fresh metadata because the tool normalizes the received object in place. */
function settingsReply(identity?: typeof rome) {
  return { success: true, result: { ...settings, YouAre: identity && { ...identity } } };
}

beforeEach(async () => {
  vi.spyOn(getTool('getCivilization')!, 'getSummaries').mockResolvedValue([
    { Name: 'Rome', Type: 'CIVILIZATION_ROME', Leader: 'Augustus', Uniques: ['Legion'] },
  ]);
  vi.spyOn(bridge, 'executeLuaScript').mockResolvedValue({ success: true, result: true });
  vi.spyOn(bridge, 'callLuaFunction').mockImplementation(async (name, [playerID]) => {
    if (name !== 'default-func-get-game-settings') return { success: false };
    return settingsReply(playerID === 0 ? rome : playerID === 2 ? egypt : undefined);
  });
  store = await setupStore();
  tool = createGetGameSettingsTool();
  client = await connectToolClient(tool, createGetMetadataTool());
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  await store.close();
});

it('keeps recorded map geometry out of both public tools and the settings schema', async () => {
  vi.mocked(bridge.executeLuaScript).mockResolvedValue({ success: true, result: {
    mapWidth: 80, mapHeight: 52, mapWrapX: true, mapWrapY: false,
  } });
  vi.mocked(bridge.callLuaFunction).mockResolvedValueOnce({ success: true, result: {
    ...settings, MapWidth: 80, MapHeight: 52, MapWrapX: true, MapWrapY: false,
  } });

  const { Result } = await client.call({});
  expect(Result).toMatchObject({ MapType: 'Continents', MapSize: 'Small' });
  const publicSchema = JSON.stringify(z.toJSONSchema(tool.outputSchema));
  for (const [field, key, value] of [
    ['MapWidth', 'mapWidth', '80'], ['MapHeight', 'mapHeight', '52'],
    ['MapWrapX', 'mapWrapX', 'true'], ['MapWrapY', 'mapWrapY', 'false'],
  ]) {
    expect(Result).not.toHaveProperty(field);
    expect(publicSchema).not.toContain(field);
    expect(await store.getMetadata(key)).toBe(value);
    expect(await client.call({ Key: key }, 'get-metadata')).toBe('');
  }
  expect(await client.call({ Key: 'mapSize' }, 'get-metadata')).toBe('Small');
});

it('lists only other majors on the same team and omits an empty teammate list', async () => {
  await seedPlayer(store, 0, { civilization: 'Rome', teamID: 0 });
  await seedPlayer(store, 1, { civilization: 'Greece', leader: 'Alexander', teamID: 0 });
  await seedPlayer(store, 2, { civilization: 'Egypt', teamID: 2 });
  await seedPlayer(store, 22, { civilization: 'Geneva', teamID: 0, isMajor: 0 });

  const team = await client.call({ PlayerID: 0 });
  expect(team.Result.YouAre).toMatchObject({ PlayerID: 0, PermanentTeammates: ['Player 1: Greece (Alexander)'] });
  const solo = await client.call({ PlayerID: 2 });
  expect(solo.Result.YouAre.PlayerID).toBe(2);
  expect(solo.Result.YouAre).not.toHaveProperty('PermanentTeammates');
});

it('keeps live display identity and enriches it by stable civilization type', async () => {
  const { Result } = await client.call({ PlayerID: 0 });
  expect(Result.YouAre).toEqual({ Name: '우리 문명', Leader: '사용자', PlayerID: 0, Uniques: ['Legion'] });
});

it('keeps live identity if catalog and teammate collection fail', async () => {
  vi.mocked(getTool('getCivilization')!.getSummaries).mockRejectedValueOnce(new Error('Catalog unavailable'));
  vi.mocked(bridge.callLuaFunction).mockResolvedValueOnce(settingsReply(rome))
    .mockRejectedValueOnce(new Error('Player collection unavailable'));
  const { Success, Result } = await client.call({ PlayerID: 0 });
  expect(Success).toBe(true);
  expect(Result.YouAre).toEqual({ Name: '우리 문명', Leader: '사용자', PlayerID: 0 });
});

it('recovers permanent teammates from live player rows when none are stored yet', async () => {
  vi.mocked(bridge.callLuaFunction).mockImplementation(async name => name === 'getPlayerInformation'
    ? { success: true, result: [
      { Key: 0, Civilization: 'Rome', Leader: 'Augustus', TeamID: 4, IsMajor: 1, IsHuman: 0 },
      { Key: 1, Civilization: 'Greece', Leader: 'Alexander', TeamID: 4, IsMajor: 1, IsHuman: 0 },
    ] }
    : settingsReply(rome));

  const { Result } = await client.call({ PlayerID: 0 });
  expect(Result.YouAre).toMatchObject({
    Name: '우리 문명', Leader: '사용자', PlayerID: 0, PermanentTeammates: ['Player 1: Greece (Alexander)'],
  });
});

it('returns general settings for omitted and negative PlayerID', async () => {
  for (const args of [{}, { PlayerID: -7 }]) {
    const { Success, Result } = await client.call(args);
    expect(Success).toBe(true);
    expect(Result).toMatchObject({ GameSpeed: 'Epic', GameSpeedMultiplier: 1.5 });
    expect(Result).not.toHaveProperty('YouAre');
  }
});

it('rejects failed Lua calls and missing or mismatched identities before accepting valid settings', async () => {
  const callLua = vi.mocked(bridge.callLuaFunction);
  callLua.mockResolvedValueOnce({
    ...settingsReply(rome), success: false, error: { code: 'UNAVAILABLE', message: 'Unavailable' },
  })
    .mockResolvedValueOnce(settingsReply())
    .mockResolvedValueOnce(settingsReply(egypt));
  for (const Code of ['UNAVAILABLE', 'IDENTITY_UNAVAILABLE', 'IDENTITY_UNAVAILABLE']) {
    expect(await client.call({ PlayerID: 0 })).toMatchObject({ Success: false, Error: { Code } });
  }
  expect(await client.call({ Key: 'gameSpeed' }, 'get-metadata')).toBe('');
  expect(await client.call({ PlayerID: 0 })).toMatchObject({
    Success: true, Result: { GameSpeed: 'Epic', YouAre: { PlayerID: 0, Name: '우리 문명', Leader: '사용자' } },
  });
  expect(await client.call({ Key: 'gameSpeed' }, 'get-metadata')).toBe('Epic');
});

describe('observed game setup', () => {
  /** A live read from the game the helper store belongs to ("test") unless another ID is given. */
  const observed = (cityStates: number, turn = 0, { startTurn = 0, gameId = 'test' } = {}) => ({ success: true, result: {
    gameId, turn, startTurn, climate: 'CLIMATE_TEMPERATE', seaLevel: 'SEALEVEL_MEDIUM', cityStates,
    civilizations: { 0: 'CIVILIZATION_ROME', 1: 'CIVILIZATION_EGYPT' },
  } });
  /** Answer the setup read with the given replies in order, and geometry reads with a fixed map. */
  function liveSetup(...replies: unknown[]) {
    vi.mocked(bridge.executeLuaScript).mockImplementation(async (script: string) => script.includes('Map.GetClimate')
      ? (replies.length > 1 ? replies.shift() : replies[0]) as any
      : { success: true, result: { mapWidth: 80, mapHeight: 52, mapWrapX: true, mapWrapY: false } });
  }
  /** The stored snapshot; the store already parses JSON values when it reads them. */
  const snapshot = async (target = store): Promise<any> => {
    const value: unknown = await target.getMetadata('observedGameSetup');
    return typeof value === 'string' ? JSON.parse(value) : value;
  };

  it('records the live setup once, keeps the first snapshot after later losses, and keeps it from players', async () => {
    // A request for eight city-states on a map that placed six.
    liveSetup(observed(6), observed(4, 80));
    await client.call({});
    expect(await snapshot()).toEqual({
      turn: 0, startTurn: 0, climate: 'CLIMATE_TEMPERATE', seaLevel: 'SEALEVEL_MEDIUM', cityStates: 6,
      civilizations: { 0: 'CIVILIZATION_ROME', 1: 'CIVILIZATION_EGYPT' },
    });

    await client.call({ PlayerID: 0 });
    expect((await snapshot()).cityStates).toBe(6);
    expect(JSON.stringify((await client.call({ PlayerID: 0 })).Result)).not.toContain('CIVILIZATION_EGYPT');
    expect(JSON.stringify(z.toJSONSchema(tool.outputSchema))).not.toContain('observedGameSetup');
    expect(await client.call({ Key: 'observedGameSetup' }, 'get-metadata')).toBe('');
  });

  it('keeps a snapshot a loaded save already has', async () => {
    await store.setMetadata('observedGameSetup', JSON.stringify({ turn: 0, cityStates: 8 }));
    liveSetup(observed(3, 150));
    await client.call({});
    expect(await snapshot()).toEqual({ turn: 0, cityStates: 8 });
  });

  it('labels a snapshot from an older save with the turn it was read', async () => {
    liveSetup(observed(5, 150));
    await client.call({});
    expect(await snapshot()).toMatchObject({ turn: 150, startTurn: 0, cityStates: 5 });
  });

  it('records the start turn of a fresh later-era game, so it reads as a start and not a midgame observation', async () => {
    liveSetup(observed(8, 101, { startTurn: 101 }));
    await client.call({});
    const { turn, startTurn } = await snapshot();
    expect(turn - startTurn).toBe(0);
  });

  it('retries a failed or early read on the next request', async () => {
    liveSetup({ success: false }, { success: true, result: null }, observed(7));
    await client.call({});
    expect(await snapshot()).toBeUndefined();
    await client.call({});
    expect(await snapshot()).toBeUndefined();
    await client.call({});
    expect((await snapshot()).cityStates).toBe(7);
  });

  /**
   * Serve calls the way production does: the manager's own store, with every call admitted to it,
   * so the call keeps that store even while a switch closes it. Returns a restore function.
   */
  function serveFromManager() {
    const manager = MCPServer.getInstance().getKnowledgeManager() as any;
    // Undo the helper's fixed store: the real lookup honors the store a call was admitted to.
    vi.spyOn(knowledgeManager, 'getStore').mockImplementation(() => KnowledgeManager.prototype.getStore.call(manager));
    const previous = { store: manager.knowledgeStore, identity: manager.gameIdentity };
    manager.knowledgeStore = store;
    manager.gameIdentity = { gameId: 'test', turn: 0 };
    return () => Object.assign(manager, { knowledgeStore: previous.store, gameIdentity: previous.identity });
  }
  const setupWrites = (writes: ReturnType<typeof vi.spyOn>) =>
    writes.mock.calls.filter(([key]) => key === 'observedGameSetup');

  it('keeps a restarted game\'s roster out of the store the call was admitted to, and retries', async () => {
    const restore = serveFromManager();
    try {
      // The player restarted while the call ran: the live game now carries another ID.
      liveSetup(observed(4, 0, { gameId: 'restarted' }), observed(6));
      await client.call({});
      expect(await snapshot()).toBeUndefined();
      await client.call({});
      expect((await snapshot()).cityStates).toBe(6);
    } finally {
      restore();
    }
  });

  it('records nothing when the store starts closing during the read', async () => {
    const restore = serveFromManager();
    const writes = vi.spyOn(store, 'setMetadata');
    let closing: Promise<void> | undefined;
    try {
      vi.mocked(bridge.executeLuaScript).mockImplementation(async (script: string) => {
        if (!script.includes('Map.GetClimate')) return { success: true, result: { mapWidth: 80, mapHeight: 52, mapWrapX: true, mapWrapY: false } };
        // A game switch begins closing the store; close waits for this admitted call.
        closing = store.close();
        return observed(6) as any;
      });
      await client.call({});
      await closing;
      expect(store.isClosing()).toBe(true);
      expect(setupWrites(writes)).toEqual([]);
    } finally {
      restore();
    }
  });

  it('keeps the requested settings from players', async () => {
    await store.setMetadata('requestedGameSettings', JSON.stringify({ host: 'desktop', civilizations: [{ seat: 1, type: 'CIVILIZATION_ROME' }] }));
    expect(await client.call({ Key: 'requestedGameSettings' }, 'get-metadata')).toBe('');
  });
});
