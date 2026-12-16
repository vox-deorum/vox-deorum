import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStore, seedPlayer } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import * as playerSummary from '../../../src/knowledge/getters/player-summary.js';
import { connectToolClient } from '../tool-client.js';
import createGetPlayersTool from '../../../src/tools/knowledge/get-players.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';

const tool = createGetPlayersTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  store = await setupStore(12);
  await seedPlayer(store, 0, { civilization: 'Rome', leader: 'Augustus', teamID: 0 });
  await seedPlayer(store, 1, { civilization: 'Egypt', leader: 'Ramesses', teamID: 1 });
  await seedPlayer(store, 2, { civilization: 'Greece', leader: 'Alexander', teamID: 2 });
  vi.spyOn(playerSummary, 'getPlayerSummaries').mockResolvedValue([
    { Key: 0, Player0: 2, Score: 180, Era: 'Classical', Gold: 120, GoldPerTurn: 8, MilitaryUnits: 5, MilitaryStrength: 44 } as any,
    { Key: 1, Player0: 2, Score: 145, Era: 'Medieval', Gold: 75, GoldPerTurn: 4, MilitaryUnits: 3, MilitaryStrength: 29 } as any,
    { Key: 2, Player0: 0, Player1: 2, Score: 132, Era: 'Ancient' } as any,
  ]);
  client = await connectToolClient(tool);
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  await store.close();
});

describe('get-players', () => {
  it('preserves diplomat thresholds, resource display counts, relationships and minor-civ stripping', async () => {
    await seedPlayer(store, 22, { civilization: 'Geneva', teamID: 24, isMajor: 0 });
    const foreign = {
      Key: 1, Player0: 1, CulturePerTurn: 5, SciencePerTurn: 9, CurrentResearch: 'Writing',
      MilitaryUnits: 3, MilitarySupply: 8, PolicyBranches: { Tradition: ['Aristocracy', 'Oligarchy'] },
      DiplomaticDeals: { Rome: [{ WeGive: ['Gold'], TheyGive: ['Iron'] }] },
      Resources: { Iron: '2 / 7', Horses: '0 / 3' },
      Relationships: { Rome: ['War; War Weariness: 10%'], Greece: ['Friendship'] }
    };
    const policies = ['Aristocracy', 'Oligarchy'];
    const visibleDeals = { Rome: [{ WeGive: ['Gold'], TheyGive: ['Iron'] }] };
    const thresholds = [
      [199, 2, undefined, undefined],
      [200, policies, undefined, undefined],
      [499, policies, undefined, undefined],
      [500, policies, 3, undefined],
      [799, policies, 3, undefined],
      [800, policies, 3, visibleDeals],
    ] as const;
    for (const [points, tradition, units, deals] of thresholds) {
      vi.mocked(playerSummary.getPlayerSummaries).mockResolvedValue([
        { Key: 0, Player0: 2, DiplomatPoints: { Player1: points } }, foreign,
        { Key: 2, Player0: 0 },
        { Key: 22, Player0: 1, Gold: 100, CulturePerTurn: 7, Era: 'Classical', Quests: { Version: 1, Player0: [{ Type: 'MINOR_CIV_QUEST_ROUTE', Scope: 'Personal', Description: 'Quest', Text: 'Quest' }] } }
      ] as any);
      const result = await client.call({ PlayerID: 0 });
      const rival = result['1'];
      expect(rival.PolicyBranches, `${points} diplomat points`).toEqual({ Tradition: tradition });
      expect(rival.MilitaryUnits, `${points} diplomat points`).toBe(units);
      expect(rival.DiplomaticDeals, `${points} diplomat points`).toEqual(deals);
      expect(rival.ResourcesAvailable).toEqual({ Iron: 2 });
      expect(rival.Relationships).toEqual({ Rome: ['War'] });
      for (const key of ['Resources', 'SciencePerTurn', 'CurrentResearch', 'MilitarySupply']) expect(rival).not.toHaveProperty(key);
      for (const key of ['Gold', 'CulturePerTurn', 'Era', 'TeamID']) expect(result['22']).not.toHaveProperty(key);
      expect(result['22'].Quests).toEqual(['Quest']);
    }
  });

  it('spends only the viewing player\'s diplomat points on that player\'s rivals', async () => {
    const unlocked = {
      Key: 1, Player0: 1, Player2: 1, MilitaryUnits: 3,
      PolicyBranches: { Tradition: ['Aristocracy', 'Oligarchy'] },
      DiplomaticDeals: { Rome: [{ WeGive: ['Gold'], TheyGive: ['Iron'] }] },
    };
    const locked = {
      Key: 2, Player0: 1, Player1: 1, MilitaryUnits: 4,
      PolicyBranches: { Tradition: ['Aristocracy'] },
      DiplomaticDeals: { Egypt: [{ WeGive: ['Gold'], TheyGive: ['Iron'] }] },
    };
    vi.mocked(playerSummary.getPlayerSummaries).mockResolvedValue([
      {
        Key: 0, Player0: 2, Player1: 1, Player2: 1, MilitaryUnits: 9,
        PolicyBranches: { Tradition: ['Aristocracy'] }, DiplomatPoints: { Player1: 800 },
      },
      unlocked,
      locked,
    ] as any);

    const rome = await client.call({ PlayerID: 0 });
    expect(rome['1'].MilitaryUnits).toBe(3);
    expect(rome['1'].DiplomaticDeals).toEqual(unlocked.DiplomaticDeals);
    expect(rome['1'].PolicyBranches).toEqual(unlocked.PolicyBranches);
    expect(rome['2']).not.toHaveProperty('MilitaryUnits');
    expect(rome['2']).not.toHaveProperty('DiplomaticDeals');
    expect(rome['2'].PolicyBranches).toEqual({ Tradition: 1 });

    const greece = await client.call({ PlayerID: 2 });
    expect(greece['1']).not.toHaveProperty('MilitaryUnits');
    expect(greece['1']).not.toHaveProperty('DiplomaticDeals');
    expect(greece['1'].PolicyBranches).toEqual({ Tradition: 2 });
  });

  it('redacts both war weariness spellings from foreign relationships and keeps visible weariness', async () => {
    await seedPlayer(store, 3, { civilization: 'Songhai', leader: 'Askia', teamID: 0 });
    vi.mocked(playerSummary.getPlayerSummaries).mockResolvedValue([
      { Key: 0, Player0: 2, Relationships: { Egypt: ['War (Our Score: 12%; Our War Weariness: 40%)'] } },
      {
        Key: 1, Player0: 1,
        Relationships: {
          Rome: ['War (Our Score: -38%; Our War Weariness: 71%)'],
          Songhai: ['War; War Weariness: 10%'],
        }
      },
      { Key: 2, Player0: 0 },
      { Key: 3, Player0: 2, Relationships: { Egypt: ['War (Our Score: -12%; Our War Weariness: 24%)'] } },
    ] as any);

    const result = await client.call({ PlayerID: 0 });

    expect(result['1'].Relationships).toEqual({
      Rome: ['War (Our Score: -38%)'],
      Songhai: ['War'],
    });
    expect(result['0'].Relationships).toEqual({ Egypt: ['War (Our Score: 12%; Our War Weariness: 40%)'] });
    expect(result['3'].Relationships).toEqual({ Egypt: ['War (Our Score: -12%; Our War Weariness: 24%)'] });
  });

  it('returns civilization names and documented summary fields for each player', async () => {
    const result = await client.call({ PlayerID: 0 });

    expect(result['0']).toMatchObject({ Civilization: 'Rome', Leader: 'Augustus', Era: 'Classical', Score: 180 });
    expect(result['1']).toMatchObject({
      Civilization: 'Egypt',
      Leader: 'Ramesses',
      Era: 'Medieval',
      Score: 145,
      Gold: 75,
      GoldPerTurn: 4,
      MilitaryUnits: 3,
      MilitaryStrength: 29,
    });
    expect(result['2']).toBe('Unmet Major Civilization');

    const egyptView = await client.call({ PlayerID: 1 });
    expect(egyptView['2']).toMatchObject({ Civilization: 'Greece', Leader: 'Alexander', Era: 'Ancient', Score: 132 });
  });

  it('shows each viewer only their own city-state quests, read through the getter and storage', async () => {
    await seedPlayer(store, 22, { civilization: 'Geneva', teamID: 24, isMajor: 0 });
    vi.mocked(playerSummary.getPlayerSummaries).mockRestore();
    const wonder = {
      Type: 'MINOR_CIV_QUEST_CONSTRUCT_WONDER', Scope: 'Personal', Target: { Kind: 'Building', ID: 7, Name: 'Pyramids' },
      TurnsRemaining: 6, EndTurn: 105, Rewards: ['44 Influence', '220 Gold'], Description: 'They want you to build Pyramids.',
      Text: 'They want you to build Pyramids. (Turns remaining: 6)\nPotential Quest Reward:\n44 Influence\n220 Gold',
    };
    const married = { Type: 'NOTICE_MARRIED', Scope: 'Event', Description: 'You are married.', Text: 'You are married.' };
    const required = { Cities: 1, Population: 1, Gold: 0, GoldPerTurn: 0, Technologies: 0 };
    const geneva = { ...required, Key: 22, Player0: 1, Player1: 1, Player2: 1, Player3: 1 };
    // Viewer 2's seat mixes a valid quest with a wonder quest whose target is a player.
    const misnamed = { ...wonder, Target: { Kind: 'Player', ID: 1, Name: 'Egypt' } };
    // The DLL serializes an empty Lua table, such as viewer 0's seat, as {}.
    const quests = { Version: 1, Player0: {}, Player1: [wonder, married], Player2: [wonder, misnamed] };
    const summaries = [
      { ...required, Key: 0, Player0: 2, Player1: 1, Player2: 1 }, { ...required, Key: 1, Player0: 1, Player1: 2, Player2: 1 },
      { ...required, Key: 2, Player0: 1, Player1: 1, Player2: 2 }, geneva,
    ];
    vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction, ...args: any[]) {
      if (this.name === 'getCityStateQuests')
        return { success: true, result: args[0] === 22 ? structuredClone({ Quests: quests, Problems: {} }) : null };
      return { success: true, result: structuredClone(summaries) };
    });

    // Viewer 1 sees their quest with its reward and their notice; nothing from another seat.
    expect((await client.call({ PlayerID: 1 }))['22'].Quests).toEqual([wonder.Text, married.Text]);
    // Viewer 0 has a confirmed empty list.
    expect((await client.call({ PlayerID: 0 }))['22'].Quests).toEqual([]);
    // A seat with a malformed record shows nothing, not even its valid quest.
    expect((await client.call({ PlayerID: 2 }))['22']).not.toHaveProperty('Quests');
    // Viewer 3 has no recorded seat, and a call without a viewer omits quests.
    expect((await client.call({ PlayerID: 3 }))['22']).not.toHaveProperty('Quests');
    expect((await client.call({}))['22']).not.toHaveProperty('Quests');
    expect((await store.getMutableKnowledge('PlayerSummaries', 22))?.Quests)
      .toEqual({ Version: 1, Player0: [], Player1: [wonder, married], Player2: [wonder, misnamed] });
  });

  it('omits quests from older rows that hold tooltip text', async () => {
    await seedPlayer(store, 22, { civilization: 'Geneva', teamID: 24, isMajor: 0 });
    vi.mocked(playerSummary.getPlayerSummaries).mockResolvedValue([
      { Key: 0, Player0: 2 }, { Key: 1, Player0: 1 }, { Key: 2, Player0: 1 },
      { Key: 22, Player0: 1, Quests: { Player0: ['They want you to build Pyramids.'], Player1: [] } },
    ] as any);
    expect((await client.call({ PlayerID: 0 }))['22']).not.toHaveProperty('Quests');
  });
});
