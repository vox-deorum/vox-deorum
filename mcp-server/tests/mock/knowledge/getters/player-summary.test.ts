import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { getPlayerSummaries } from '../../../../src/knowledge/getters/player-summary.js';
import { logger } from '../../../../src/utils/logger.js';

let store: Awaited<ReturnType<typeof setupStore>>;

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  store = await setupStore(10);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

/**
 * Model fresh Lua replies for each call, including when the collector normalizes nested data.
 * The summary call returns the rows; the per-player quest call returns that player's entry
 * from questReplies, or nothing as the script does for majors.
 */
function mockSummaries(rows: unknown[], questReplies: Record<number, unknown> = {}) {
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction, ...args: any[]) {
    if (this.name === 'getCityStateQuests')
      return { success: true, result: structuredClone(questReplies[args[0]] ?? null) };
    return { success: true, result: structuredClone(rows) };
  });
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

  it('reads quests with one call per city-state and stores empty seats as empty lists', async () => {
    const record = {
      Type: 'MINOR_CIV_QUEST_CONSTRUCT_WONDER', Scope: 'Personal', Target: { Kind: 'Building', ID: 7, Name: 'Pyramids' },
      TurnsRemaining: 6, EndTurn: 105, Rewards: ['44 Influence'], Description: 'They want you to build Pyramids.',
      Text: 'They want you to build Pyramids. (Turns remaining: 6)\nPotential Quest Reward:\n44 Influence',
    };
    const bern = { ...geneva, Key: 23 };
    // The DLL serializes an empty Lua table as {}; Player2 stays absent (unknown).
    mockSummaries([rome, geneva, bern], {
      22: { Quests: { Version: 1, Player0: {}, Player1: [record] }, Problems: {} },
      23: { Quests: { Version: 1, Player1: {} }, Problems: {} },
    });
    const expected = { Version: 1, Player0: [], Player1: [record] };

    const summaries = await getPlayerSummaries();
    expect(summaries.map(summary => summary.Quests)).toEqual([undefined, expected, { Version: 1, Player1: [] }]);
    expect((await store.getMutableKnowledge('PlayerSummaries', 22))?.Quests).toEqual(expected);
    const questCalls = vi.mocked(LuaFunction.prototype.execute).mock.calls.filter(call => call.length === 1);
    expect(questCalls.map(call => call[0]).sort()).toEqual([0, 22, 23]);
  });

  it('leaves quests unknown when the quest read fails and reports each capability gap once', async () => {
    const records = vi.spyOn(logger, 'write');
    const problem = 'MinorCivQuestTypes is not available';
    mockSummaries([geneva], { 22: { Quests: { Version: 1 }, Problems: [problem] } });
    const [first] = await getPlayerSummaries();
    expect(first.Quests).toEqual({ Version: 1 });
    await getPlayerSummaries();
    const warnings = records.mock.calls.filter(([entry]: any[]) =>
      entry.level === 'warn' && entry.context === 'PlayerSummary' && String(entry.message).includes(problem));
    expect(warnings).toHaveLength(1);

    vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
      if (this.name === 'getCityStateQuests') return { success: false };
      return { success: true, result: [structuredClone(geneva)] };
    });
    const [failed] = await getPlayerSummaries();
    expect(failed).not.toHaveProperty('Quests');
  });

  it('adds record rows after older text rows in a resumed game and reads both back', async () => {
    const legacy = { Player0: ['They want you to build Pyramids. (Turns remaining: 3)'], Player1: [] };
    mockSummaries([{ ...geneva, Quests: legacy }]);
    await getPlayerSummaries();
    const record = { Type: 'MINOR_CIV_QUEST_ROUTE', Scope: 'Personal', Description: 'Route', Text: 'Route' };
    mockSummaries([geneva], { 22: { Quests: { Version: 1, Player0: [record], Player1: {} }, Problems: {} } });
    await getPlayerSummaries();

    const rows = await store.getDatabase().selectFrom('PlayerSummaries').select('Quests')
      .where('Key', '=', 22).orderBy('ID').execute();
    expect(rows.map(row => row.Quests)).toEqual([legacy, { Version: 1, Player0: [record], Player1: [] }]);
  });

  it('leaves unversioned quest maps untouched', async () => {
    mockSummaries([geneva], { 22: { Quests: { Player0: {}, Player1: 'tooltip' }, Problems: {} } });
    const [summary] = await getPlayerSummaries();
    expect(summary.Quests).toEqual({ Player0: {}, Player1: 'tooltip' });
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
