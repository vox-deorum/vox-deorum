import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { getPlayerSummaries } from '../../../../src/knowledge/getters/player-summary.js';

let store: Awaited<ReturnType<typeof setupStore>>;

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  store = await setupStore(10);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

/** Model a fresh Lua reply for each call, since the collector normalizes nested data in place. */
function mockSummaries(rows: unknown[]) {
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async () =>
    ({ success: true, result: structuredClone(rows) }));
}

const rome = {
  Key: 0, Era: 'ERA_MEDIEVAL', Cities: 3, Population: 12, Gold: 500, GoldPerTurn: 25.5,
  Technologies: 18, Player0: 2, Player1: 0,
};
const geneva = {
  Key: 22, Cities: 1, Population: 6, Gold: 71, GoldPerTurn: 3,
  Technologies: 11, MajorAlly: 'Rome', Player0: 1, Player1: 0,
};

describe('getPlayerSummaries', () => {
  it('returns no summaries and saves nothing after a failed or malformed Lua reply', async () => {
    for (const reply of [
      { success: false, result: [rome] },
      { success: true, result: rome },
    ]) {
      vi.mocked(LuaFunction.prototype.execute).mockResolvedValueOnce(reply);
      expect(await getPlayerSummaries()).toEqual([]);
      expect(await store.getMutableKnowledge('PlayerSummaries', 0)).toBeUndefined();
    }
  });

  it('returns major and minor summaries on a no-save read and saves them by player by default', async () => {
    mockSummaries([rome, geneva]);
    const expected = [{ Key: 0, Era: 'Medieval', Cities: 3 }, { Key: 22, Gold: 71, MajorAlly: 'Rome' }];

    expect(await getPlayerSummaries(false)).toMatchObject(expected);
    expect(await store.getMutableKnowledge('PlayerSummaries', 0)).toBeUndefined();
    expect(await store.getMutableKnowledge('PlayerSummaries', 22)).toBeUndefined();

    expect(await getPlayerSummaries()).toMatchObject(expected);
    expect(await store.getMutableKnowledge('PlayerSummaries', 0, 0)).toMatchObject({
      Key: 0, Era: 'Medieval', Cities: 3, Turn: 10,
    });
    expect(await store.getMutableKnowledge('PlayerSummaries', 22, 0)).toMatchObject({
      Key: 22, Gold: 71, MajorAlly: 'Rome', Turn: 10,
    });
    expect(await store.getMutableKnowledge('PlayerSummaries', 0, 1)).toBeUndefined();
    expect(await store.getMutableKnowledge('PlayerSummaries', 22, 1)).toBeUndefined();
  });

  it('reads quests from the summary call and stores empty seats as empty lists', async () => {
    const entry = {
      Type: 'MINOR_CIV_QUEST_CONSTRUCT_WONDER', Target: { Kind: 'Building', Name: 'Pyramids' },
      EndTurn: 105, Rewards: ['44 Influence'],
      Text: 'They want you to build Pyramids. (Turns remaining: 6)\nPotential Quest Reward:\n44 Influence',
    };
    // The DLL serializes an empty Lua table as {}; Player2 stays absent (unknown).
    mockSummaries([rome, { ...geneva, Quests: { Player0: {}, Player1: [entry] } }]);
    const expected = { Player0: [], Player1: [entry] };

    const summaries = await getPlayerSummaries();
    expect(summaries.map(summary => summary.Quests)).toEqual([undefined, expected]);
    expect((await store.getMutableKnowledge('PlayerSummaries', 22))?.Quests).toEqual(expected);
    const calls = vi.mocked(LuaFunction.prototype.execute).mock.contexts.map(context => (context as LuaFunction).name);
    expect(calls.filter(name => name === 'getPlayerSummary')).toHaveLength(1);
    expect(calls).not.toContain('getCityStateQuests');
  });

  it('adds entry rows after older text rows in a resumed game and reads both back', async () => {
    const legacy = { Player0: ['They want you to build Pyramids. (Turns remaining: 3)'], Player1: 'tooltip' };
    mockSummaries([{ ...geneva, Quests: legacy }]);
    await getPlayerSummaries();
    const entry = { Type: 'MINOR_CIV_QUEST_ROUTE', Text: 'Route' };
    mockSummaries([{ ...geneva, Quests: { Player0: [entry], Player1: {} } }]);
    await getPlayerSummaries();

    const rows = await store.getDatabase().selectFrom('PlayerSummaries').select('Quests')
      .where('Key', '=', 22).orderBy('ID').execute();
    expect(rows.map(row => row.Quests)).toEqual([legacy, { Player0: [entry], Player1: [] }]);
  });

  it('drops TurnsRemaining for permanent or already-expired deals and keeps finite terms', async () => {
    mockSummaries([{ ...rome, DiplomaticDeals: { Egypt: [
      { TurnsRemaining: -1, WeGive: ['Embassy'], TheyGive: ['Embassy'] },
      { TurnsRemaining: 0, WeGive: ['Open Borders'], TheyGive: ['Gold per turn: 5'] },
      { TurnsRemaining: 12, WeGive: ['Gold: 100'], TheyGive: ['Iron'] },
    ] } }]);
    const expected = { Egypt: [
      { WeGive: ['Embassy'], TheyGive: ['Embassy'] },
      { WeGive: ['Open Borders'], TheyGive: ['Gold per turn: 5'] },
      { TurnsRemaining: 12, WeGive: ['Gold: 100'], TheyGive: ['Iron'] },
    ] };

    const [summary] = await getPlayerSummaries();
    expect(summary.DiplomaticDeals).toEqual(expected);
    expect((await store.getMutableKnowledge('PlayerSummaries', 0))?.DiplomaticDeals).toEqual(expected);
  });
});
