/**
 * Recorded report reads over a real SQLite store and MCP clients: repeatable reads that never
 * observe the game, section selection and fallback, viewer access, and reload and reopen rules.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'kysely';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs/promises';
import { recordTurnEnd, seedPlayer, setupStore, testTimeline, useTimeline } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { gameDatabase, knowledgeManager } from '../../../src/server.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import { composeVisibility } from '../../../src/knowledge/helpers/visibility.js';
import { checkpointTables } from '../../../src/knowledge/schema/base.js';
import { KnowledgeStore } from '../../../src/knowledge/store.js';
import * as strategyLoader from '../../../src/utils/strategies/loader.js';
import { getTool, readArchivedDecisionReports } from '../../../src/tools/index.js';
import createGetPlayersTool from '../../../src/tools/knowledge/get-players.js';
import createGetCitiesTool from '../../../src/tools/knowledge/get-cities.js';
import createGetOptionsTool from '../../../src/tools/knowledge/get-options.js';
import createGetMilitaryReportTool from '../../../src/tools/knowledge/get-military-report.js';
import createGetVictoryProgressTool from '../../../src/tools/knowledge/get-victory-progress.js';
import createGetEventsTool from '../../../src/tools/knowledge/get-events.js';
import createGetDiplomaticEventsTool from '../../../src/tools/knowledge/get-diplomatic-events.js';
import createGetOpinionsTool from '../../../src/tools/knowledge/get-opinions.js';
import createGetReportContextTool from '../../../src/tools/knowledge/get-report-context.js';
import createGetDecisionReportsTool from '../../../src/tools/knowledge/get-decision-reports.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';

const injectedEnums = ['GrandStrategy', 'EconomicStrategy', 'MilitaryStrategy', 'TechID', 'PolicyID', 'BranchType', 'UnitType', 'AIType'];
const round99 = 99_000_050;
const romeSteered = 100_000_010;
const greeceUnmarked = 100_000_020;
const round100 = 100_000_050;
/** The in-memory store each test starts with. */
let base: KnowledgeStore;
/** The store reports currently read, which a test may replace with one on disk. */
let store: KnowledgeStore;
let client: ToolClient;
const opened: KnowledgeStore[] = [];

/** Every persona column with one value. */
function persona(value = 5): Record<string, number> {
  return Object.fromEntries([
    'VictoryCompetitiveness', 'WonderCompetitiveness', 'MinorCivCompetitiveness', 'Boldness',
    'WarBias', 'HostileBias', 'WarmongerHate', 'NeutralBias', 'FriendlyBias', 'GuardedBias', 'AfraidBias',
    'DiplomaticBalance', 'Friendliness', 'WorkWithWillingness', 'WorkAgainstWillingness', 'Loyalty',
    'MinorCivFriendlyBias', 'MinorCivNeutralBias', 'MinorCivHostileBias', 'MinorCivWarBias',
    'DenounceWillingness', 'Forgiveness', 'Meanness', 'Neediness', 'Chattiness', 'DeceptiveBias',
  ].map(field => [field, value]));
}

/** A complete city row: Rome's own, which Greece sees from outside and Egypt never saw. */
function city(key: number, population = 5) {
  return {
    Key: key, Owner: 'Augustus', Name: `City${key}`, X: key, Y: 2, Population: population, MajorityReligion: null,
    DefenseStrength: 10, HitPoints: 100, MaxHitPoints: 100, IsCapital: 0, IsPuppet: 0, IsOccupied: 0, IsCoastal: 0,
    FoodStored: 7, FoodPerTurn: 1, ProductionStored: 0, ProductionPerTurn: 1, GoldPerTurn: 1, SciencePerTurn: 1,
    CulturePerTurn: 1, FaithPerTurn: 0, TourismPerTurn: 0, HappinessDelta: 0, RazingTurns: 0, ResistanceTurns: 0,
    BuildingCount: 0, Wonders: [], ImportantBuildings: [], GreatWorkCount: 0, CurrentProduction: null, ProductionTurnsLeft: 0,
    Player0: 2, Player1: 1, Player2: 0,
  };
}

/** Summaries of Rome, Greece and Egypt: Rome and Greece met, Egypt met nobody. */
function summaries(romeGold = 50) {
  return [
    { Key: 0, Era: 'ERA_ANCIENT', Cities: 1, Population: 5, Gold: romeGold, GoldPerTurn: 3, Technologies: 4,
      Resources: { Iron: '2 / 2' }, Player0: 2, Player1: 1, Player2: 0 },
    { Key: 1, Era: 'ERA_ANCIENT', Cities: 1, Population: 4, Gold: 40, GoldPerTurn: 2, Technologies: 3, Player0: 1, Player1: 2, Player2: 0 },
    { Key: 2, Era: 'ERA_ANCIENT', Cities: 1, Population: 4, Gold: 30, GoldPerTurn: 2, Technologies: 3, Player0: 0, Player1: 0, Player2: 2 },
  ];
}

/** Raw options of one major. */
function options(playerID: number, overrides: Record<string, unknown> = {}) {
  return {
    PlayerID: playerID, EconomicStrategies: [10], MilitaryStrategies: [20], Technologies: [100], NextResearch: 100,
    Policies: {}, PolicyBranches: [1], NextPolicy: null, NextBranch: null, FirstTenets: {}, FirstTenet: -1, Ideology: -1,
    Waiting: ['Research'], FirstTenetWindowOpen: false, ...overrides,
  };
}

/** The world sections of a round end or a steered turn end. */
function world(cities: unknown[], romeGold = 50): Record<string, unknown> {
  return {
    PlayerSummaries: summaries(romeGold),
    CityInformations: cities,
    VictoryProgress: [{ DominationVictory: {}, ScienceVictory: { Rome: romeGold }, CulturalVictory: {}, DiplomaticVictory: {} }],
    PlayerOptions: [options(0), options(1), options(2)],
  };
}

/** A major's own sections, with one zone unless empty. */
function own(zones = true): Record<string, unknown> {
  return {
    PlayerOpinions: { 1: [['Likes your culture'], ['You trust them']] },
    PlayerStrategy: { GrandStrategy: 1, EconomicStrategies: [10], MilitaryStrategies: [20] },
    PlayerPersona: persona(),
    MilitaryReport: [{ 3: { 5: 2 } }, zones ? {
      7: {
        ZoneID: 7, Territory: 'Friendly', Dominance: 'Friendly', Domain: 'Land', Posture: 'Hold', AreaID: 3, City: 'City10',
        CenterX: 1, CenterY: 2, Plots: 9, Value: 4, FriendlyStrength: 1000, EnemyStrength: 0, NeutralStrength: 0, Neighbors: [], Units: {},
      },
    } : {}],
  };
}

/** Round 99, Rome's steered turn end 100 with valid empty cities and zones, Greece's unmarked one, then round 100. */
async function recordGame(): Promise<void> {
  await recordTurnEnd(store, round99, 63, world([city(10)]));
  await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(false), ...world([], 60) });
  await recordTurnEnd(store, greeceUnmarked, 1, own());
  await recordTurnEnd(store, round100, 63, world([city(10, 6), city(11)], 70));
}

/** Every row of every table a picture lives in, to prove reads change nothing. */
async function storeRows(target = store) {
  const rows: Record<string, unknown[]> = {};
  for (const table of [...checkpointTables, 'TurnCheckpoints', 'CheckpointSections', 'GameEvents', 'PlayerInformations'] as const) {
    rows[table] = await (target.getDatabase().selectFrom(table as any).selectAll() as any).execute();
  }
  return rows;
}

/** Call one tool through the shared client. */
function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
  return client.call(args, name);
}

/** Every ordinary report at the newest safe head. */
async function readAll(PlayerID = 0, Mode = 'Strategy') {
  return {
    context: await call('get-report-context'),
    players: await call('get-players', { PlayerID }),
    cities: await call('get-cities', { PlayerID }),
    options: await call('get-options', { PlayerID, Mode }),
    military: await call('get-military-report', { PlayerID }),
    victory: await call('get-victory-progress', { PlayerID }),
    events: await call('get-events', { PlayerID, Original: true }),
    diplomacy: await call('get-diplomatic-events', { PlayerID, Formatted: true }),
  };
}

/** Read all reports for the seat's own completion. */
async function decision(PlayerID = 0, Mode = 'Strategy', After = 0) {
  const result = await call('get-decision-reports', { PlayerID, Mode, After });
  return {
    checkpoint: result.CheckpointID, timeline: result.Timeline,
    players: result.Reports['get-players'], cities: result.Reports['get-cities'],
    options: result.Reports['get-options'], military: result.Reports['get-military-report'],
    victory: result.Reports['get-victory-progress'], events: result.Reports['get-events'],
  };
}

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  store = base = await setupStore(100);
  await seedPlayer(store, 0, { civilization: 'Rome', leader: 'Augustus' });
  await seedPlayer(store, 1, { civilization: 'Greece', leader: 'Alexander' });
  await seedPlayer(store, 2, { civilization: 'Egypt', leader: 'Ramesses' });
  Object.assign(enumMappings, {
    GrandStrategy: { 0: 'None', 1: 'Capitalist' },
    EconomicStrategy: { 10: 'Growth' },
    MilitaryStrategy: { 20: 'Defense' },
    TechID: { 100: 'Pottery' },
    PolicyID: { 10: 'Aristocracy' },
    BranchType: { 1: 'Liberty' },
    UnitType: { 5: 'Warrior' },
    AIType: { 3: 'Melee' },
  });
  // Rule summaries come from the game database, which the mock tier lacks.
  for (const name of ['getTechnology', 'getPolicy', 'getEconomicStrategy', 'getMilitaryStrategy'] as const) {
    vi.spyOn(getTool(name)!, 'getSummaries').mockResolvedValue([] as any);
  }
  vi.spyOn(strategyLoader, 'loadGrandStrategyDescriptions').mockResolvedValue({ Capitalist: 'Long-term direction' });
  vi.spyOn(strategyLoader, 'loadFlavorDescriptions').mockResolvedValue({ Military: { Offense: 'Attack', HoldCity: 'Defend' } });
  client = await connectToolClient(createGetPlayersTool(), createGetCitiesTool(), createGetOptionsTool(),
    createGetMilitaryReportTool(), createGetVictoryProgressTool(), createGetEventsTool(), createGetDiplomaticEventsTool(),
    createGetOpinionsTool(), createGetReportContextTool(), createGetDecisionReportsTool());
  vi.mocked(LuaFunction.prototype.execute).mockClear();
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  for (const key of injectedEnums) delete (enumMappings as any)[key];
  await base.close();
  for (const extra of opened.splice(0)) await extra.close();
});

it('reads archived reports without starting MCP logging or requiring live database paths', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'archive-import-'));
  try {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(), ...world([], 60) });
    const archive = path.join(dir, 'archive.db');
    const cwd = path.join(dir, 'isolated');
    await fs.mkdir(cwd);
    await sql`VACUUM INTO ${archive}`.execute(store.getDatabase());
    execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import Database from 'better-sqlite3';
      import { Kysely, ParseJSONResultsPlugin, SqliteDialect } from 'kysely';
      const entry = import.meta.resolve('./src/tools/index.ts');
      process.chdir(process.env.VD_ISOLATED_RUN_DIR);
      delete process.env.DB_DOCUMENTS_PATH;
      delete process.env.DB_GAME_DATA_PATH;
      const handlers = () => [process.listeners('uncaughtException'), process.listeners('unhandledRejection')];
      const before = handlers();
      const { readArchivedDecisionReports } = await import(entry);
      const db = new Kysely({
        dialect: new SqliteDialect({ database: new Database(process.argv[1], { readonly: true }) }),
        plugins: [new ParseJSONResultsPlugin()],
      });
      try {
        const { Reports } = await readArchivedDecisionReports(db, 100,
          { PlayerID: 0, Mode: 'Strategy', After: 100_000_001 },
          { GameID: 'test', Timeline: 'archive', CheckpointID: ${romeSteered} });
        assert.equal(Reports['get-players']['0'].Gold, 60);
        assert.deepEqual(Reports['get-options'].Options.Technologies, ['Pottery']);
      } finally {
        await db.destroy();
      }
      assert.deepEqual(handlers(), before);
    `, archive], { env: { ...process.env, VD_ISOLATED_RUN_DIR: cwd } });
    expect(await fs.readdir(cwd)).toEqual([]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

describe('repeatable', () => {
  it('reads the same picture three times, bound and newest, without observing the game or writing', async () => {
    await recordGame();
    const before = await storeRows();
    const first = { newest: await readAll(), bound: await decision() };
    for (let repeat = 0; repeat < 2; repeat++) {
      expect({ newest: await readAll(), bound: await decision() }).toEqual(first);
    }
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
    expect(await storeRows()).toEqual(before);
    expect(first.newest.context).toEqual({ GameID: 'test', Timeline: testTimeline, CheckpointID: round100, EventID: round100 });
    expect(first.newest.players['0'].Gold).toBe(70);
    expect(first.bound.players['0'].Gold).toBe(60);
    expect(first.bound.checkpoint).toBe(romeSteered);
    expect(first.bound.options).toMatchObject({ IsStrategist: true, Waiting: ['Research'] });
    expect(first.newest.options).not.toHaveProperty('IsStrategist');
    expect(first.newest.options).not.toHaveProperty('Waiting');
    const greece = await decision(1);
    expect(greece.checkpoint).toBe(greeceUnmarked);
    expect(greece.options.IsStrategist).toBe(false);
    expect(greece.options).not.toHaveProperty('Waiting');
  });

  it.each([false, true])('reads Flavor reports without Lua or writes (tactical flavors %s)', async enabled => {
    useTimeline(store, testTimeline, enabled);
    await recordGame();
    const before = await storeRows();
    const first = { newest: await readAll(0, 'Flavor'), bound: await decision(0, 'Flavor') };
    expect(first.bound.options.Options.Flavors).toEqual({ Military: enabled ? { Offense: 'Attack', HoldCity: 'Defend' } : { Offense: 'Attack' } });
    for (let repeat = 0; repeat < 2; repeat++) {
      expect({ newest: await readAll(0, 'Flavor'), bound: await decision(0, 'Flavor') }).toEqual(first);
    }
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
    expect(await storeRows()).toEqual(before);
  });

  it('keeps Rome\'s bound fixed while round 100 is being written and afterwards', async () => {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(false), ...world([], 60) });
    await recordTurnEnd(store, greeceUnmarked, 1, own());
    // The context always names the newest heads, so only the bound reports must stay fixed
    const atRome = () => decision();
    const bound = await atRome();

    // Hold round 100 in the middle of its writes
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const write = store.storeTimedKnowledgeBatch.bind(store);
    // Options are written last, after the summaries, cities and victory of round 100
    vi.spyOn(store, 'storeTimedKnowledgeBatch').mockImplementation(async (table: any, items: any) => {
      if (table === 'PlayerOptions') await held;
      return write(table, items);
    });
    const writing = recordTurnEnd(store, round100, 63, world([city(10, 6), city(11)], 70));
    await vi.waitFor(async () => {
      const rows = await store.getDatabase().selectFrom('CityInformations').select('ID').where('CheckpointEventID', '=', round100).execute();
      expect(rows.length).toBeGreaterThan(0);
    });
    expect(await atRome()).toEqual(bound);
    // The newest read still ends at Greece's turn end
    expect((await call('get-report-context')).CheckpointID).toBe(greeceUnmarked);
    expect((await call('get-cities', { PlayerID: 0 }))._Turn).toBe(100);
    expect(Object.keys(await call('get-cities', { PlayerID: 0 }))).toEqual(['_Turn']);

    release();
    await writing;
    expect(await atRome()).toEqual(bound);
    expect((await call('get-report-context')).CheckpointID).toBe(round100);
  });

  it('reads only visible events after the cursor through the own completion', async () => {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    await store.storeGameEvent(100_000_001, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 1 }, composeVisibility([0]), 100);
    await store.storeGameEvent(100_000_002, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 2 }, composeVisibility([0]), 100);
    await store.storeGameEvent(100_000_003, 'TeamMeet', { CurrentTeamID: 1, OtherTeamID: 2 }, composeVisibility([1]), 100);
    await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(), ...world([], 60) });
    await store.storeGameEvent(100_000_011, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 3 }, composeVisibility([0]), 100);
    await recordTurnEnd(store, round100, 63, world([city(10)], 70));
    await store.storeGameEvent(100_900_001, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 4 }, composeVisibility([0]), 100);
    const report = await decision(0, 'Strategy', 100_000_001);
    expect(report.events['100'].filter((event: any) => event.Type === 'TeamMeet')).toHaveLength(1);
    const latest = await call('get-events', { PlayerID: 0, After: 100_000_001, Original: true });
    expect(latest.events.filter((event: any) => event.Type === 'TeamMeet').map((event: any) => event.ID))
      .toEqual([100_000_002, 100_000_011, 100_900_001]);
    // A newer failed own completion must be selected, rather than the older successful one.
    await recordTurnEnd(store, 101_000_010, 0, 'malformed');
    const failed = await decision();
    expect(failed.checkpoint).toBe(101_000_010);
    expect(failed.options).not.toHaveProperty('Waiting');
    expect(failed.players['0'].Gold).toBe(70);

    const db = store.getDatabase();
    const input = { PlayerID: 0, Mode: 'Strategy', After: 100_000_001 };
    const output = { GameID: 'test', Timeline: testTimeline, CheckpointID: romeSteered };
    vi.mocked(strategyLoader.loadGrandStrategyDescriptions).mockRestore();
    vi.mocked(strategyLoader.loadFlavorDescriptions).mockRestore();
    await db.updateTable('PlayerOptions').set({
      EconomicStrategies: ['CitiesNeedNavalGrowth', 'UnknownEconomic'],
      MilitaryStrategies: ['AtWar', 'UnknownMilitary'],
    }).where('CheckpointEventID', '=', romeSteered).execute();
    const { Reports } = await readArchivedDecisionReports(db, 100, input, output);
    expect(Reports['get-events']).toEqual(report.events);
    expect(Reports['get-players']['0'].Gold).toBe(60);
    expect(Reports['get-options']).toMatchObject({ Waiting: ['Research'], Options: { Technologies: ['Pottery'] } });
    const choices = Reports['get-options'].Options;
    expect(choices.GrandStrategies.Conquest).toBeTruthy();
    expect(choices.EconomicStrategies).toEqual({ CitiesNeedNavalGrowth: expect.any(String), UnknownEconomic: 'UnknownEconomic' });
    expect(choices.MilitaryStrategies).toEqual({ AtWar: expect.any(String), UnknownMilitary: 'UnknownMilitary' });
    const flavor = await readArchivedDecisionReports(db, 100, { ...input, Mode: 'Flavor' }, output);
    const names = Object.values(flavor.Reports['get-options'].Options.Flavors!).flatMap(group => Object.keys(group));
    expect(names).toContain('Growth');
    expect(names).not.toContain('HoldCity');
    await expect(readArchivedDecisionReports(db, 101, input, output)).rejects.toThrow();
    await expect(readArchivedDecisionReports(db, 100, input, { ...output, Timeline: '' })).rejects.toThrow();
    await expect(readArchivedDecisionReports(db, 100, { ...input, PlayerID: 1 }, output)).rejects.toThrow();
    await expect(readArchivedDecisionReports(db, 100, input, { ...output, GameID: 'other' })).rejects.toThrow();
    await db.deleteFrom('GameMetadata').where('Key', '=', 'gameId').execute();
    await expect(readArchivedDecisionReports(db, 100, input, output)).rejects.toThrow();
  });
});

describe('sections', () => {
  it('reads valid empty sections as empty at their own turn end', async () => {
    await recordGame();
    expect((await decision()).cities).toEqual({ _Turn: 100 });
    expect((await decision()).military).toEqual({ 'Unit Stats': { Melee: { Warrior: 2 } }, _Turn: 100 });
    await recordTurnEnd(store, 101_000_050, 63, { ...world([]), PlayerSummaries: {} });
    expect(await call('get-players', { PlayerID: 0 })).toEqual({ _Turn: 101 });
  });

  it('falls back rather than converting malformed option lists or unit role maps to empty data', async () => {
    await recordTurnEnd(store, 99_000_010, 0, { Steered: true, ...own(), ...world([city(10)]) });
    await recordTurnEnd(store, romeSteered, 0, {
      Steered: true, ...own(), ...world([]),
      PlayerOptions: [options(0, { Technologies: 'broken' })],
      MilitaryReport: [{ 3: 123 }, {}],
    });
    const report = await decision();
    expect(report.checkpoint).toBe(romeSteered);
    expect(report.options).toMatchObject({ _Turn: 99, IsStrategist: true });
    expect(report.options).not.toHaveProperty('Waiting');
    expect(report.military._Turn).toBe(99);
    expect(report.cities).toEqual({ _Turn: 100 });
  });

  it('falls back per section and keeps victory with its summaries', async () => {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    // Rome's steered turn end without cities: cities fall back to 99, the rest stay at 100
    await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(), ...world([], 60), CityInformations: 'malformed' });
    const noCities = await decision();
    expect(noCities.cities._Turn).toBe(99);
    expect(noCities.players._Turn).toBe(100);
    expect(noCities.victory._Turn).toBe(100);

    // Without summaries, cities stay at 100 while victory and summaries go back together
    await recordTurnEnd(store, 101_000_010, 0, { Steered: true, ...own(), ...world([city(12)], 80), PlayerSummaries: 'malformed' });
    const noSummaries = await decision();
    expect(noSummaries.cities._Turn).toBe(101);
    expect(noSummaries.players._Turn).toBe(100);
    expect(noSummaries.victory._Turn).toBe(100);
    expect(noSummaries.players['0'].Gold).toBe(60);
  });

  it('skips a military report whose zones failed to write, and absent players and cities', async () => {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(), ...world([city(10)]) });
    const write = store.storeTimedKnowledgeBatch.bind(store);
    vi.spyOn(store, 'storeTimedKnowledgeBatch').mockImplementation(async (table: any, items: any) => {
      if (table === 'TacticalZones') throw new Error('disk full');
      return write(table, items);
    });
    // Greece is absent from the summaries, and city 10 from the city list
    await recordTurnEnd(store, 101_000_010, 0, {
      Steered: true, ...own(), ...world([city(11)]),
      PlayerSummaries: summaries().filter(summary => summary.Key !== 1),
    });
    const report = await decision();
    expect(report.military._Turn).toBe(100);
    expect(report.players._Turn).toBe(101);
    // The game summarizes living players only, so Greece reads as defeated, never as its turn-100 row
    expect(report.players['1']).toBe('Defeated Major Civilization Greece');
    const [owner] = Object.keys(report.cities).filter(key => key !== '_Turn');
    expect(Object.keys(report.cities[owner])).toEqual(['City11']);
    const sections = await store.getDatabase().selectFrom('CheckpointSections').select(['Section', 'Subject'])
      .where('EventID', '=', 101_000_010).orderBy('Section').execute();
    expect(sections.map(section => section.Section)).not.toContain('MilitaryReport');
  });
});

describe('access', () => {
  it('limits every report to what the viewer could see at the bound', async () => {
    await recordGame();
    // Greece sees Rome's cities from outside; Egypt sees none
    const greece = await call('get-cities', { PlayerID: 1 });
    const [owner] = Object.keys(greece).filter(key => key !== '_Turn');
    expect(greece[owner].City10).not.toHaveProperty('FoodStored');
    expect(Object.keys(await call('get-cities', { PlayerID: 2 }))).toEqual(['_Turn']);
    expect((await call('get-cities', { PlayerID: 0 }))[owner].City10).toHaveProperty('FoodStored', 7);
    // Rome never met Egypt
    expect((await call('get-players', { PlayerID: 0 }))['2']).toBe('Unmet Major Civilization');
    // Live opinions, with the meeting known from the recorded summaries
    vi.mocked(LuaFunction.prototype.execute).mockResolvedValue({
      success: true, result: { 1: [['Likes your culture'], ['You trust them']], 2: [['Fears you'], ['Hates you']] },
    });
    const opinions = await call('get-opinions', { PlayerID: 0 });
    expect(opinions['2']).toBe('Unmet Major Civilization');
    expect(opinions['1']).toMatchObject({ Civilization: 'Greece' });
    expect(await store.getDatabase().selectFrom('PlayerOpinions').select('ID').where('CheckpointEventID', 'is', null).execute()).toEqual([]);
  });

  it('redacts resources and city names in events by the viewer\'s picture at the bound', async () => {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    await store.storeGameEvent(99_000_060, 'ImprovementBuilt', { PlayerID: 1, ResourceType: 'Iron' }, composeVisibility([0, 1, 2]), 99);
    await store.storeGameEvent(99_000_061, 'CityCaptureComplete',
      { NewOwnerID: 1, OldOwnerID: 0, CityX: 10, CityY: 2, Population: 4, IsConquest: true }, composeVisibility([0, 1, 2]), 99);
    await recordTurnEnd(store, round100, 63, world([city(10)]));

    // Rome lists Iron; Greece has no inventory, so Iron stays hidden
    const resource = async (PlayerID: number) =>
      (await call('get-events', { PlayerID, Original: true })).events.find((event: any) => event.ID === 99_000_060).ResourceType;
    expect(await resource(0)).toBe('Iron');
    expect(await resource(1)).toBe('None');

    // Greece saw City10; Egypt never did, so its name stays unknown
    expect((await call('get-diplomatic-events', { PlayerID: 1, Formatted: true }))['99'][0]).toContain('City10');
    expect((await call('get-diplomatic-events', { PlayerID: 2, Formatted: true }))['99'][0]).toContain('a city');
  });

  it('answers NO_PICTURE for state reports while events still read', async () => {
    await store.storeGameEvent(99_000_001, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 1 }, composeVisibility([0, 1]), 99);
    await recordTurnEnd(store, round99, 63, 'not a table');
    for (const name of ['get-players', 'get-cities', 'get-options', 'get-military-report', 'get-victory-progress']) {
      await expect(call(name, { PlayerID: 0 }), name).rejects.toThrow(/NO_PICTURE/);
    }
    // The round end itself is visible to nobody
    expect((await call('get-events', { PlayerID: 0, Original: true })).events.map((event: any) => event.ID)).toEqual([99_000_001]);
    expect(await call('get-report-context')).toMatchObject({ CheckpointID: round99, EventID: round99 });
  });
});

describe('reload and restart', () => {
  it('rejects a context read if the reload ceiling lowers after it reads the heads', async () => {
    await recordTurnEnd(store, 89_000_050, 63, world([city(10)]));
    await recordGame();
    store.setResyncing();
    store.limitReads(101_000_000);
    const readHeads = store.readHeads.bind(store);
    let started!: () => void;
    let release!: () => void;
    const captured = new Promise<void>(resolve => { started = resolve; });
    const delayed = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(store, 'readHeads').mockImplementationOnce(async () => {
      const heads = await readHeads();
      started();
      await delayed;
      return heads;
    });
    const read = call('get-decision-reports', { PlayerID: 0, Mode: 'Strategy', After: 0 });
    const rejected = expect(read).rejects.toThrow(/TIMELINE_MISMATCH/);
    try {
      await captured;
      store.limitReads(90_000_000);
      // Resync can finish and remove the cap before the report returns.
      await recordTurnEnd(store, 90_000_050, 63, world([city(10)]));
    } finally {
      release();
      await rejected;
    }
    expect(await call('get-report-context')).toMatchObject({ CheckpointID: 90_000_050, EventID: 90_000_050 });
  });

  it('hides undone turns before and after cleanup, then records again on the reused IDs', async () => {
    await recordTurnEnd(store, 89_000_010, 0, own());
    await recordTurnEnd(store, 89_000_050, 63, world([city(10)], 10));
    await recordGame();

    // A reconnect reports turn 90: reads stop below it until the replacement events arrive
    store.setResyncing();
    store.limitReads(90_000_000);
    const capped = await readAll();
    expect(capped.players._Turn).toBe(89);
    expect(capped.players['0'].Gold).toBe(10);
    expect(capped.events.events.every((event: any) => event.ID < 90_000_000)).toBe(true);
    expect(capped.context).toMatchObject({ CheckpointID: 89_000_050, EventID: 89_000_050 });
    // The retained own turn predates the first usable world section.
    await expect(decision()).rejects.toThrow(/NO_PICTURE/);

    // The first replacement arrives: undone turns are dropped and their rows unlinked
    await recordTurnEnd(store, 90_000_050, 63, world([city(10)], 20));
    const cleaned = await readAll();
    expect(cleaned.context).toMatchObject({ CheckpointID: 90_000_050, EventID: 90_000_050 });
    expect(cleaned.players['0'].Gold).toBe(20);
    expect(await store.getDatabase().selectFrom('PlayerSummaries').select('ID').where('CheckpointEventID', '>', 90_000_050).execute()).toEqual([]);
    // Summaries come from turn 90; Rome's own opinions, from its turn-89 end, date the report
    expect((await readAll()).players).toMatchObject({ _Turn: 89, 0: { Gold: 20 } });

    // The game replays turn 99 on the same IDs: reads see the new capture only
    await recordTurnEnd(store, round99, 63, world([city(10)], 30));
    expect((await call('get-players', { PlayerID: 0 }))['0'].Gold).toBe(30);
  });

  it('rejects the old timeline after a reconnect, and reopens with the same heads without a notification', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'report-reads-'));
    try {
      const file = path.join(directory, 'game.db');
      const onDisk = new KnowledgeStore();
      opened.push(onDisk);
      await onDisk.initialize(file, 'test');
      vi.spyOn(knowledgeManager, 'getStore').mockReturnValue(onDisk);
      useTimeline(onDisk);
      await seedPlayer(onDisk, 0, { civilization: 'Rome' });
      await seedPlayer(onDisk, 1, { civilization: 'Greece' });
      await seedPlayer(onDisk, 2, { civilization: 'Egypt' });
      store = onDisk;
      await recordGame();
      const before = await decision();

      // A connection replaced during the bundle must reject its result.
      vi.spyOn(strategyLoader, 'loadGrandStrategyDescriptions').mockImplementationOnce(async () => {
        useTimeline(onDisk, 'new-timeline');
        return { Capitalist: 'Long-term direction' };
      });
      await expect(decision()).rejects.toThrow(/TIMELINE_MISMATCH/);
      expect((await decision()).timeline).toBe('new-timeline');

      await onDisk.close();
      const reopened = new KnowledgeStore();
      opened.push(reopened);
      await reopened.initialize(file, 'test');
      vi.spyOn(knowledgeManager, 'getStore').mockReturnValue(reopened);
      useTimeline(reopened);
      store = reopened;
      expect(await decision()).toEqual(before);
      expect(await call('get-report-context')).toMatchObject({ CheckpointID: round100, EventID: round100 });

      // Recording goes on after the reopen
      await recordTurnEnd(store, 101_000_050, 63, world([city(10)], 90));
      expect((await call('get-players', { PlayerID: 0 }))['0'].Gold).toBe(90);
    } finally {
      // Windows keeps an open database file locked, so close the stores before removing it
      for (const extra of opened.splice(0)) await extra.close();
      await fs.rm(directory, { recursive: true, force: true });
    }
  });
});
