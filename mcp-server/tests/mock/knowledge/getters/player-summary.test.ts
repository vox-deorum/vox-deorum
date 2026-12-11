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

/** Model a fresh Lua reply for each call, including when the collector normalizes nested data. */
function mockSummaries(...rows: unknown[]) {
  vi.mocked(LuaFunction.prototype.execute)
    .mockImplementation(async () => ({ success: true, result: structuredClone(rows) }));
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
    mockSummaries(rome, geneva);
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

  it('keeps each reward with the quest it follows', async () => {
    mockSummaries({ ...geneva, Quests: {
      Player0: 'Global Quests:[NEWLINE]* Build a Wonder[NEWLINE]Reward is gold[NEWLINE]* Bully a City-State[NEWLINE]Reward is influence',
    } });

    const [summary] = await getPlayerSummaries();
    expect((summary.Quests as Record<string, string[]>).Player0).toEqual([
      'Build a Wonder\nReward is gold',
      'Bully a City-State\nReward is influence',
    ]);
  });

  it('groups the EUI tooltip by its icon markers and keeps each reward with its quest', async () => {
    // Markup from the shipped helper and reward strings: the (3a) EUI CityStateStatusHelper
    // prefixes quests with type icons and joins them with [NEWLINE] under one heading, while
    // CvMinorCivQuest::GetRewardString appends the coloured heading and reward bullet lines.
    mockSummaries({ ...geneva, Quests: {
      Player0: '[COLOR_POSITIVE_TEXT]Personal Quests:[ENDCOLOR][NEWLINE]' +
        '[ICON_PIRATE] They want you to bully a City-State. (Turns remaining: 5)[NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]     Potential Quest Reward:[ENDCOLOR][NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]      [ICON_BULLET] 44[ENDCOLOR] [ICON_INFLUENCE] Influence' +
        '[NEWLINE][ICON_WONDER] They want you to build Stonehenge. (Turns remaining: 10)[NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]     Potential Quest Reward:[ENDCOLOR][NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]      [ICON_BULLET] 220[ENDCOLOR] [ICON_GOLD] Gold' +
        '[NEWLINE][ICON_CAPITAL] They want you to find a City-State. (Turns remaining: 20)' +
        '[NEWLINE][NEWLINE][COLOR_POSITIVE_TEXT]Other Information:[ENDCOLOR][NEWLINE]' +
        '[ICON_RAZING] Barbarians are threatening Geneva!',
    } });

    const [summary] = await getPlayerSummaries();
    expect((summary.Quests as Record<string, string[]>).Player0).toEqual([
      'They want you to bully a City-State. (Turns remaining: 5)\nPotential Quest Reward:\n* 44 Influence',
      'They want you to build Stonehenge. (Turns remaining: 10)\nPotential Quest Reward:\n* 220 Gold',
      'They want you to find a City-State. (Turns remaining: 20)',
      'Barbarians are threatening Geneva!',
    ]);
  });

  it('groups the non-EUI tooltip by its bullet markers', async () => {
    // The non-EUI helpers join every quest with [NEWLINE] and start each entry with
    // [ICON_BULLET], so only the reward heading and its coloured bullets continue an entry.
    mockSummaries({ ...geneva, Quests: {
      Player0: '[ICON_BULLET]They want you to build Stonehenge. (Turns remaining: 10)[NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]     Potential Quest Reward:[ENDCOLOR][NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]      [ICON_BULLET] 220[ENDCOLOR] [ICON_GOLD] Gold[NEWLINE]' +
        '[ICON_BULLET]They want you to bully a City-State. (Turns remaining: 5)[NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]     Potential Quest Reward:[ENDCOLOR][NEWLINE]' +
        '[COLOR_POSITIVE_TEXT]      [ICON_BULLET] 44[ENDCOLOR] [ICON_INFLUENCE] Influence',
    } });

    const [summary] = await getPlayerSummaries();
    expect((summary.Quests as Record<string, string[]>).Player0).toEqual([
      'They want you to build Stonehenge. (Turns remaining: 10)\nPotential Quest Reward:\n* 220 Gold',
      'They want you to bully a City-State. (Turns remaining: 5)\nPotential Quest Reward:\n* 44 Influence',
    ]);
  });

  it('drops TurnsRemaining for permanent or already-expired deals and keeps finite terms', async () => {
    mockSummaries({ ...rome, DiplomaticDeals: { Egypt: [
      { TurnsRemaining: -1, WeGive: ['Embassy'], TheyGive: ['Embassy'] },
      { TurnsRemaining: 0, WeGive: ['Open Borders'], TheyGive: ['Gold per turn: 5'] },
      { TurnsRemaining: 12, WeGive: ['Gold: 100'], TheyGive: ['Iron'] },
    ] } });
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
