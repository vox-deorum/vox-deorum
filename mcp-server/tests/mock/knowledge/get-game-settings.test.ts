import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as z from 'zod';
import { MCPServer } from '../../../src/server.js';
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
