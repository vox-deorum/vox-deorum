/**
 * Mock-tier tests for the strategy/flavor DB-lookup tools:
 *   - get-economic-strategies / get-military-strategies (AiStrategyTool)
 *   - get-flavors (DatabaseQueryTool over the flavors JSON)
 *
 * Controlled SQLite tables supply strategy rows. For get-flavors, the JSON loader
 * is mocked and localizeObjects is a pass-through (no localization DB here).
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import type { DB } from '../../../src/database/database.js';

vi.mock('../../../src/utils/file-utils.js', async (importOriginal) => ({
  ...(await importOriginal() as any),
  writeJsonIfChanged: vi.fn(async () => undefined),
}));

// The strategy tools load descriptions from the JSON files; supply controlled fixture data there.
vi.mock('../../../src/utils/strategies/loader.js', async (importOriginal) => {
  const actual = (await importOriginal()) as any;
  return {
    ...actual,
    loadFlavorDescriptions: vi.fn(),
    loadEconomicStrategies: vi.fn(),
    loadMilitaryStrategies: vi.fn(),
  };
});

import { gameDatabase, knowledgeManager } from '../../../src/server.js';
import { resolveFlavors } from '../../../src/utils/strategies/flavors.js';
import * as strategiesLoader from '../../../src/utils/strategies/loader.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import createGetEconomicStrategyTool from '../../../src/tools/databases/get-economic-strategy.js';
import createGetMilitaryStrategyTool from '../../../src/tools/databases/get-military-strategy.js';
import createGetFlavorsTool from '../../../src/tools/databases/get-flavors.js';
import { projectStrategies } from '../../../src/tools/databases/ai-strategy-tool.js';
import { callToolOnce, connectToolClient } from '../tool-client.js';

const ECONOMIC = [
  { Type: 'Expansion', Production: { Expansion: 10 }, Overall: { Growth: 5 }, Description: 'Settle wide' },
  { Type: 'Growth', Production: { Growth: 8 }, Overall: { Growth: 12 }, Description: 'Tall cities' },
  { Type: 'Tradition', Production: { Culture: 4 }, Overall: { Culture: 9 }, Description: 'Cultural focus' },
];
const MILITARY = [
  { Type: 'Conquest', Production: { Offense: 10 }, Overall: { Offense: 8 }, Description: 'Crush enemies' },
  { Type: 'Defense', Production: { Defense: 9 }, Overall: { Defense: 7 }, Description: 'Hold the line' },
];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('get-economic-strategies / get-military-strategies', () => {
  let db: Kysely<DB>;

  beforeAll(() => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE AIEconomicStrategies (Type TEXT);
      CREATE TABLE AIEconomicStrategy_City_Flavors (AIEconomicStrategyType TEXT, FlavorType TEXT, Flavor INTEGER);
      CREATE TABLE AIEconomicStrategy_Player_Flavors (AIEconomicStrategyType TEXT, FlavorType TEXT, Flavor INTEGER);
      CREATE TABLE AIMilitaryStrategies (Type TEXT);
      CREATE TABLE AIMilitaryStrategy_City_Flavors (AIMilitaryStrategyType TEXT, FlavorType TEXT, Flavor INTEGER);
      CREATE TABLE AIMilitaryStrategy_Player_Flavors (AIMilitaryStrategyType TEXT, FlavorType TEXT, Flavor INTEGER);
      INSERT INTO AIEconomicStrategies VALUES ('ECONOMICAISTRATEGY_EXPANSION'), ('ECONOMICAISTRATEGY_GROWTH'), ('ECONOMICAISTRATEGY_TRADITION');
      INSERT INTO AIEconomicStrategy_City_Flavors VALUES ('ECONOMICAISTRATEGY_EXPANSION', 'FLAVOR_EXPANSION', 10), ('ECONOMICAISTRATEGY_GROWTH', 'FLAVOR_GROWTH', 8), ('ECONOMICAISTRATEGY_TRADITION', 'FLAVOR_CULTURE', 4);
      INSERT INTO AIEconomicStrategy_Player_Flavors VALUES ('ECONOMICAISTRATEGY_EXPANSION', 'FLAVOR_GROWTH', 5), ('ECONOMICAISTRATEGY_GROWTH', 'FLAVOR_GROWTH', 12), ('ECONOMICAISTRATEGY_TRADITION', 'FLAVOR_CULTURE', 9);
      INSERT INTO AIMilitaryStrategies VALUES ('MILITARYAISTRATEGY_CONQUEST'), ('MILITARYAISTRATEGY_DEFENSE');
      INSERT INTO AIMilitaryStrategy_City_Flavors VALUES ('MILITARYAISTRATEGY_CONQUEST', 'FLAVOR_OFFENSE', 10), ('MILITARYAISTRATEGY_DEFENSE', 'FLAVOR_DEFENSE', 9);
      INSERT INTO AIMilitaryStrategy_Player_Flavors VALUES ('MILITARYAISTRATEGY_CONQUEST', 'FLAVOR_OFFENSE', 8), ('MILITARYAISTRATEGY_DEFENSE', 'FLAVOR_DEFENSE', 7);
    `);
    db = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
  });

  afterAll(async () => {
    await db.destroy();
  });

  beforeEach(() => {
    vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(db);
    vi.spyOn(gameDatabase, 'localizeObjects').mockImplementation(async (rows: any) => rows);
    // The JSON loader supplies only descriptions; weights must come from the SQLite flavor tables.
    vi.mocked(strategiesLoader.loadFlavorDescriptions).mockResolvedValue({});
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: true, result: false } as any);
    vi.mocked(strategiesLoader.loadEconomicStrategies)
      .mockResolvedValue(ECONOMIC.map(({ Type, Description }) => ({ Type, Description })) as any);
    vi.mocked(strategiesLoader.loadMilitaryStrategies)
      .mockResolvedValue(MILITARY.map(({ Type, Description }) => ({ Type, Description })) as any);
  });

  it('maps both strategy weight sets without changing the cached keys or consulting the live game', async () => {
    const tool = createGetMilitaryStrategyTool();
    vi.mocked(strategiesLoader.loadFlavorDescriptions).mockResolvedValue({
      Military: { Offense: { default: 'Advance', whenPresent: { Risk: ['Attack', 'Advance'] } }, Risk: 'Risk' },
    });
    const enabled = await tool.getSummaries(true);
    expect(enabled.find(row => row.Type === 'Conquest')).toMatchObject({ Production: { Attack: 10 }, Overall: { Attack: 8 } });
    expect(await tool.getSummaries(false)).toEqual(expect.arrayContaining(MILITARY));
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it.each([
    { tool: 'get-economic-strategies', create: createGetEconomicStrategyTool, expected: ECONOMIC },
    { tool: 'get-military-strategies', create: createGetMilitaryStrategyTool, expected: MILITARY },
  ])('$tool returns each strategy with its own city and player weights and description', async ({ create, expected }) => {
    const result = await callToolOnce(create(), { MaxResults: 20 });

    expect(result.Count).toBe(expected.length);
    expect(result.Items).toEqual(expect.arrayContaining(expected));
  });

  it('omits hidden flavor keys while keeping mod-specific strategy weights', async () => {
    vi.mocked(strategiesLoader.loadFlavorDescriptions).mockResolvedValue({ Military: {
      Offense: 'Offense',
      Hidden: { hidden: true },
      Derived: { deriveFrom: 'Offense' },
    } });

    const projected = await projectStrategies([{
      Type: 'Conquest',
      Production: { Offense: 10, Hidden: 50, Derived: 10, ModOnly: 3 },
      Overall: { Offense: 8, Hidden: 50 },
      Description: '',
    }], false, true);

    expect(projected).toEqual([{
      Type: 'Conquest',
      Production: { Offense: 10, ModOnly: 3 },
      Overall: { Offense: 8 },
      Description: '',
    }]);
  });
});

describe('get-flavors', () => {
  let gameId: ReturnType<typeof vi.spyOn>;
  let execute: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.spyOn(gameDatabase, 'localizeObjects').mockImplementation(async (rows: any) => rows);
    gameId = vi.spyOn(knowledgeManager, 'getGameId').mockReturnValue('game-a');
    execute = vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: true, result: false } as any);
  });

  it('rejects duplicate public names across categories', () => {
    expect(() => resolveFlavors({ Army: { Offense: ['Focus', 'Advance'] }, Economy: { Focus: 'Work' } }, false))
      .toThrow(/duplicate flavor/i);
  });

  it('browses and searches the same catalog by flavor name without a Type field', async () => {
    vi.mocked(strategiesLoader.loadFlavorDescriptions).mockResolvedValue({ Military: {
      Offense: 'Tendency toward aggressive military action',
      Defense: 'Tendency to fortify and protect',
      Gold: 'Tendency to prioritize economy',
    } });
    const client = await connectToolClient(createGetFlavorsTool());
    try {
      const browsed = await client.call({ MaxResults: 20 });
      expect(browsed.Count).toBe(3);
      expect(browsed.Items.map((item: any) => item.Name).sort()).toEqual(['Defense', 'Gold', 'Offense']);
      expect(browsed.Items.find((item: any) => item.Name === 'Gold'))
        .toEqual({ Category: 'Military', Name: 'Gold', Description: 'Tendency to prioritize economy' });

      const searched = await client.call({ Search: 'Offense', MaxResults: 20 });
      expect(searched.Count).toBe(1);
      expect(searched.Items[0]).toEqual({ Category: 'Military', Name: 'Offense', Description: 'Tendency toward aggressive military action' });
    } finally {
      await client.close();
    }
  });

  it('returns an empty list when no flavor descriptions exist', async () => {
    vi.mocked(strategiesLoader.loadFlavorDescriptions).mockResolvedValue({});
    const result = await callToolOnce(createGetFlavorsTool(), { MaxResults: 20 });

    expect(result.Count).toBe(0);
    expect(result.Items).toEqual([]);
  });

  it('lists tactical flavors only while the game enables them', async () => {
    vi.mocked(strategiesLoader.loadFlavorDescriptions).mockResolvedValue({ Military: {
      Offense: { default: 'Accepts casualties', whenPresent: { Risk: 'Attack', Occupation: 'Occupy' } },
      Risk: 'Accepts losses for a decisive result',
      Occupation: 'Prefers holding captured cities',
      Attrition: 'Wears the enemy down',
      HoldCity: 'Prioritizes defending our own cities',
      HoldGround: 'Holds strategic ground',
    } });
    const client = await connectToolClient(createGetFlavorsTool());
    try {
      const disabled = await client.call({ MaxResults: 20 });
      expect(disabled.Items.map((item: any) => item.Name)).toEqual(['Offense']);

      expect(disabled.Items[0].Description).toBe('Accepts casualties');

      // A game with the tactical option on refreshes the same client's cached list.
      gameId.mockReturnValue('game-b');
      execute.mockResolvedValue({ success: true, result: true } as any);
      const enabled = await client.call({ MaxResults: 20 });
      expect(enabled.Items.find((item: any) => item.Name === "Offense").Description).toBe("Attack");
      expect(enabled.Items.map((item: any) => item.Name).sort()).toEqual(
        ['Attrition', 'HoldCity', 'HoldGround', 'Occupation', 'Offense', 'Risk']
      );
    } finally {
      await client.close();
    }
  });

  it('omits hidden flavors from the listing', async () => {
    vi.mocked(strategiesLoader.loadFlavorDescriptions).mockResolvedValue({ Expansion: {
      NavalGrowth: 'Naval growth',
      NavalTileImprovement: { deriveFrom: 'NavalGrowth' },
      Infrastructure: { hidden: true },
    } });
    const result = await callToolOnce(createGetFlavorsTool(), { MaxResults: 20 });

    expect(result.Items).toEqual([
      { Category: 'Expansion', Name: 'NavalGrowth', Description: 'Naval growth' },
    ]);
  });
});
