import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as z from 'zod';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import type { LuaResponse } from '../../../../src/bridge/manager.js';
import type { DB } from '../../../../src/database/database.js';
import { bridgeManager, gameDatabase } from '../../../../src/server.js';
import { DatabaseQueryTool } from '../../../../src/tools/abstract/database-query.js';
import createGetTechnologyTool from '../../../../src/tools/databases/get-technology.js';
import { connectToolClient, type ToolClient } from '../../tool-client.js';

vi.mock('../../../../src/server.js', () => ({
  gameDatabase: { getDatabase: vi.fn(), getGeneration: vi.fn(), localizeObjects: vi.fn(), assertGameDataReadable: vi.fn() },
  bridgeManager: { callLuaFunction: vi.fn(), executeLuaScript: vi.fn() },
  knowledgeManager: { runAdmitted: (run: () => unknown) => run() },
}));

const summarySchema = z.object({ Type: z.string(), Name: z.string() });
const reportSchema = summarySchema.extend({ Detail: z.string() });
type Summary = z.infer<typeof summarySchema>;
type Report = z.infer<typeof reportSchema>;

/** In-memory catalog for generation changes and fetch errors without a database or game. */
class FixtureQuery extends DatabaseQueryTool<Summary, Report> {
  readonly name = 'fixture-query';
  readonly description = 'Lists fixture reports';
  protected readonly summarySchema = summarySchema;
  protected readonly fullSchema = reportSchema;
  summaries: Summary[] | Error = [
    { Type: 'CATALOG_FIRST', Name: 'First entry' },
    { Type: 'CATALOG_SECOND', Name: 'Second entry' },
  ];
  unavailable?: string;

  /** Read the current fixture summaries or simulate a catalog read failure. */
  protected async fetchSummaries() {
    if (this.summaries instanceof Error) throw this.summaries;
    return this.summaries;
  }

  /** Read a known report or simulate a failure for its identifier. */
  protected async fetchFullInfo(type: string) {
    const summary = (await this.fetchSummaries()).find(item => item.Type === type);
    if (!summary || type === this.unavailable) throw new Error('Report unavailable');
    return { ...summary, Detail: 'Full report' };
  }
}

beforeEach(() => {
  vi.mocked(gameDatabase.getGeneration).mockReturnValue(0);
  vi.mocked(gameDatabase.localizeObjects).mockImplementation(async rows => rows);
});
afterEach(() => {
  vi.resetAllMocks();
});

/** A failed listing returns an error instead of partial results. */
function expectQueryError(result: unknown) {
  expect(result).toEqual({ Count: 0, Items: [], Error: expect.any(String) });
}

describe('database query failures and cache generation', () => {
  let tool: FixtureQuery;
  let client: ToolClient;

  beforeEach(async () => {
    tool = new FixtureQuery();
    client = await connectToolClient(tool);
  });
  afterEach(async () => client.close());

  it('keeps cached summaries until the game database generation changes', async () => {
    const generation = vi.mocked(gameDatabase.getGeneration);
    const before = await client.call({});
    expect(before.Items.map((item: Summary) => item.Name)).toEqual(['First entry', 'Second entry']);

    tool.summaries = [
      { Type: 'CATALOG_FIRST', Name: 'Updated entry' },
      { Type: 'CATALOG_THIRD', Name: 'New entry' },
    ];
    expect(await client.call({})).toEqual(before);
    generation.mockReturnValue(1);
    expect(await client.call({})).toEqual({
      Count: 2, Items: [
        { Type: 'CATALOG_FIRST', Name: 'Updated entry' },
        { Type: 'CATALOG_THIRD', Name: 'New entry' },
      ],
    });
  });

  it('keeps a single summary on detail failure but rejects an incomplete detailed listing', async () => {
    expect(await client.call({ Detailed: true })).toEqual({
      Count: 2, Items: [
        { Type: 'CATALOG_FIRST', Name: 'First entry', Detail: 'Full report' },
        { Type: 'CATALOG_SECOND', Name: 'Second entry', Detail: 'Full report' },
      ],
    });
    tool.unavailable = 'CATALOG_SECOND';
    expect(await client.call({ Search: 'Second entry' })).toEqual({
      Count: 1, Items: [{ Type: 'CATALOG_SECOND', Name: 'Second entry' }],
    });
    expectQueryError(await client.call({ Detailed: true }));
  });

  it('reports a catalog read failure through MCP', async () => {
    tool.summaries = new Error('Catalog offline');
    expectQueryError(await client.call({}));
  });
});

describe('technology reports through MCP', () => {
  let db: Kysely<DB>;
  let client: ToolClient;

  beforeAll(() => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE Technologies (Type TEXT, Description TEXT, Era TEXT, Help TEXT, Cost INTEGER);
      CREATE TABLE Eras (Type TEXT);
      CREATE TABLE Technology_PrereqTechs (TechType TEXT, PrereqTech TEXT);
      CREATE TABLE Units (Description TEXT, PrereqTech TEXT);
      CREATE TABLE Buildings (Description TEXT, BuildingClass TEXT, PrereqTech TEXT);
      CREATE TABLE BuildingClasses (Type TEXT, MaxGlobalInstances INTEGER, MaxPlayerInstances INTEGER);
      CREATE TABLE Builds (ImprovementType TEXT, PrereqTech TEXT);
      CREATE TABLE Improvements (Type TEXT, Description TEXT);
      CREATE TABLE Resources (ID INTEGER, IconString TEXT, Description TEXT, TechReveal TEXT);
      CREATE TABLE Projects (Description TEXT, TechPrereq TEXT, Cost INTEGER);
      CREATE TABLE Yields (ID INTEGER, IconString TEXT, Description TEXT);
      INSERT INTO Yields VALUES (0, '[ICON_PRODUCTION]', 'Production'), (1, '[ICON_GOLD]', 'Gold'),
        (2, '[ICON_PEACE]', 'Faith'), (9, '[ICON_GOLD]', 'Loot');
      INSERT INTO Resources VALUES (0, '[ICON_RES_IRON]', 'Iron', NULL), (1, '[ICON_RES_HORSE]', 'Horses', NULL);
      INSERT INTO Units VALUES ('Archer', 'TECH_ARCHERY');
      INSERT INTO Eras VALUES ('ERA_ANCIENT'), ('ERA_INDUSTRIAL');
      INSERT INTO Technologies VALUES ('TECH_POTTERY', 'Pottery', 'ERA_ANCIENT', 'Unlocks granary', 35),
        ('TECH_ARCHERY', 'Archery', 'ERA_ANCIENT', 'Unlocks archers', 55),
        ('TECH_WRITING', 'Writing', 'ERA_ANCIENT', 'Unlocks libraries', 55);
    `);
    const insert = sqlite.prepare("INSERT INTO Technologies VALUES (?, ?, 'ERA_INDUSTRIAL', 'Research advances', 500)");
    for (let i = 1; i <= 60; i++) insert.run(`TECH_RESEARCH_${i}`, `Research ${i}`);
    sqlite.pragma('query_only = ON');
    db = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
  });
  afterAll(async () => db.destroy());

  beforeEach(async () => {
    vi.mocked(gameDatabase.getDatabase).mockReturnValue(db);
    vi.mocked(bridgeManager.callLuaFunction).mockImplementation(async (_name, [, types]) => ({
      success: true,
      result: Object.fromEntries((types as string[]).map(type => [type, `Recherche : ${type}[NEWLINE][ICON_BULLET]Détail`])),
    }));
    client = await connectToolClient(createGetTechnologyTool());
  });
  afterEach(async () => client.close());

  /** Verify the returned list consists of summaries even when full reports are available. */
  function expectSummaries(result: { Count: number; Items: { Name: string }[] }, count: number) {
    expect(result.Count).toBe(count);
    expect(result.Items).toHaveLength(count);
    for (const item of result.Items) expect(item).not.toHaveProperty('UnitsUnlocked');
  }

  it('browses and fuzzy-searches summaries, with an empty list for no match', async () => {
    const browse = await client.call({ MaxResults: 3 });
    const fuzzy = await client.call({ Search: 'Unloks' });
    for (const result of [browse, fuzzy]) {
      expectSummaries(result, 3);
      expect(result.Items.map((item: Summary) => item.Name).sort()).toEqual(['Archery', 'Pottery', 'Writing']);
    }
    expect(await client.call({ Search: 'zzzzzzzzzzz' })).toEqual({ Count: 0, Items: [] });
  });

  it('applies the default and explicit caps before expanding a single result', async () => {
    expectSummaries(await client.call({}), 20);
    const higherCap = await client.call({ MaxResults: 21 });
    expectSummaries(higherCap, 21);
    expect(new Set(higherCap.Items.map((item: Summary) => item.Type)).size).toBe(21);
    expectSummaries(await client.call({ Search: 'Unloks', MaxResults: 2 }), 2);
    for (const args of [{ Search: 'Archery' }, { Search: 'Archer', MaxResults: 1 }]) {
      const result = await client.call(args);
      expect(result.Count).toBe(1);
      expect(result.Items).toMatchObject([{ Type: 'TECH_ARCHERY', UnitsUnlocked: ['Archer'] }]);
    }
  });

  it('returns full reports with live help for every item in a large detailed listing', async () => {
    const { Count, Items } = await client.call({ Detailed: true, MaxResults: 100 });
    expect(Count).toBe(63);
    expect(Items).toHaveLength(63);
    for (const item of Items) expect(item.UnitsUnlocked).toEqual(expect.any(Array));
    const help = new Map(Items.map((item: { Type: string; Help: string }) => [item.Type, item.Help]));
    expect(help.get('TECH_POTTERY')).toBe('Recherche : TECH_POTTERY\n* Détail');
    expect(help.get('TECH_RESEARCH_60')).toBe('Recherche : TECH_RESEARCH_60\n* Détail');
  });

  it.each([{}, { TECH_ARCHERY: ' \n ' }])('rejects a detailed listing with an omitted or blank tooltip (%j)', async archery => {
    vi.mocked(bridgeManager.callLuaFunction).mockResolvedValue({
      success: true, result: { TECH_POTTERY: 'Pottery tooltip', TECH_WRITING: 'Writing tooltip', ...archery },
    });
    expectQueryError(await client.call({ Search: 'Unloks', Detailed: true }));
  });

  it.each<[string, LuaResponse]>([
    ['a missing entry', { success: true, result: {} }],
    ['a disconnected game', { success: false, error: { code: 'DLL_DISCONNECTED', message: 'Game offline' } }],
  ])('keeps full database detail and Help for %s in a single lookup', async (_case, response) => {
    vi.mocked(bridgeManager.callLuaFunction).mockResolvedValue(response);
    const result = await client.call({ Search: 'Archery' });
    expect(result.Error).toBeUndefined();
    expect(result.Items).toMatchObject([{ Type: 'TECH_ARCHERY', Help: 'Unlocks archers', UnitsUnlocked: ['Archer'] }]);
  });

  it('names tooltip amounts without duplicating yield or resource names or changing browse Help', async () => {
    vi.mocked(bridgeManager.callLuaFunction).mockResolvedValue({
      success: true, result: {
        TECH_POTTERY: '[ICON_RES_IRON] Iron: +1 [ICON_PRODUCTION] +1 [ICON_GOLD][NEWLINE][ICON_PEACE] Faith from [ICON_RES_HORSE] Horse',
      },
    });
    const detail = await client.call({ Search: 'Pottery' });
    const help = detail.Items[0].Help;
    expect(help).toContain('+1 Production');
    expect(help).toContain('+1 Gold');
    expect(help).toMatch(/\bIron:\s/);
    expect(help).toContain('Faith from Horse');
    expect(help).not.toMatch(/\b(Iron|Faith) \1\b|\bHorses? Horses?\b|\[ICON_/);

    const browse = await client.call({});
    expect(browse.Items.find((item: Summary) => item.Type === 'TECH_POTTERY')).toMatchObject({ Help: 'Unlocks granary' });
  });

  it.each([true, false])('handles a missing game function when registration recovery is %s', async recovers => {
    let registered = false;
    let attempts = 0;
    vi.mocked(bridgeManager.executeLuaScript).mockImplementation(async () => {
      registered = true;
      return { success: true, result: true };
    });
    vi.mocked(bridgeManager.callLuaFunction).mockImplementation(async () => {
      // An extra retry would find the function, so the failure case checks the retry limit.
      if (++attempts > 2 || (recovers && registered)) {
        return { success: true, result: { TECH_ARCHERY: 'Live Archery help' } };
      }
      return { success: false, error: { code: 'INVALID_FUNCTION', message: 'Function unavailable' } };
    });
    const result = await client.call({ Search: 'Archery', Detailed: true });
    if (recovers) {
      expect(result.Items).toMatchObject([{ Type: 'TECH_ARCHERY', Help: 'Live Archery help', UnitsUnlocked: ['Archer'] }]);
    } else {
      expectQueryError(result);
    }
  });

  it('rejects a non-string Search argument', async () => {
    await expect(client.call({ Search: 123 })).rejects.toThrow();
  });
});
