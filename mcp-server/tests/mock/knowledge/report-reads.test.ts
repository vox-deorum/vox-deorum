/**
 * Recorded report reads over a real SQLite store and MCP clients: repeatable reads that never
 * observe the game, section selection and fallback, viewer access, and reload and reopen rules.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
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
import { getTool } from '../../../src/tools/index.js';
import createGetPlayersTool from '../../../src/tools/knowledge/get-players.js';
import createGetCitiesTool from '../../../src/tools/knowledge/get-cities.js';
import createGetOptionsTool from '../../../src/tools/knowledge/get-options.js';
import createGetMilitaryReportTool from '../../../src/tools/knowledge/get-military-report.js';
import createGetVictoryProgressTool from '../../../src/tools/knowledge/get-victory-progress.js';
import createGetEventsTool from '../../../src/tools/knowledge/get-events.js';
import createGetDiplomaticEventsTool from '../../../src/tools/knowledge/get-diplomatic-events.js';
import createGetOpinionsTool from '../../../src/tools/knowledge/get-opinions.js';
import createGetReportContextTool from '../../../src/tools/knowledge/get-report-context.js';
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

/** Every state report, the context and both event tools, at a bound or the newest. */
async function readAll(AsOf?: number, PlayerID = 0, Mode = 'Strategy') {
  const bound = AsOf === undefined ? {} : { AsOf, Timeline: testTimeline };
  return {
    context: await call('get-report-context'),
    players: await call('get-players', { PlayerID, ...bound }),
    cities: await call('get-cities', { PlayerID, ...bound }),
    options: await call('get-options', { PlayerID, Mode, ...bound }),
    military: await call('get-military-report', { PlayerID, ...bound }),
    victory: await call('get-victory-progress', { PlayerID, ...bound }),
    events: await call('get-events', { PlayerID, Original: true, ...bound }),
    diplomacy: await call('get-diplomatic-events', { PlayerID, Formatted: true, ...bound }),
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
  vi.spyOn(strategyLoader, 'loadFlavorDescriptions').mockResolvedValue({ Offense: 'Attack', HoldCity: 'Defend' });
  client = await connectToolClient(createGetPlayersTool(), createGetCitiesTool(), createGetOptionsTool(),
    createGetMilitaryReportTool(), createGetVictoryProgressTool(), createGetEventsTool(), createGetDiplomaticEventsTool(),
    createGetOpinionsTool(), createGetReportContextTool());
  vi.mocked(LuaFunction.prototype.execute).mockClear();
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  for (const key of injectedEnums) delete (enumMappings as any)[key];
  await base.close();
  for (const extra of opened.splice(0)) await extra.close();
});

describe('repeatable', () => {
  it('reads the same picture three times, bound and newest, without observing the game or writing', async () => {
    await recordGame();
    const before = await storeRows();
    const first = { newest: await readAll(), bound: await readAll(romeSteered) };
    for (let repeat = 0; repeat < 2; repeat++) {
      expect({ newest: await readAll(), bound: await readAll(romeSteered) }).toEqual(first);
    }
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
    expect(await storeRows()).toEqual(before);
    expect(first.newest.context).toEqual({ GameID: 'test', Timeline: testTimeline, CheckpointID: round100, EventID: round100 });
  });

  it.each([false, true])('reads Flavor reports without Lua or writes (tactical flavors %s)', async enabled => {
    useTimeline(store, testTimeline, enabled);
    await recordGame();
    const before = await storeRows();
    const first = { newest: await readAll(undefined, 0, 'Flavor'), bound: await readAll(romeSteered, 0, 'Flavor') };
    expect(first.bound.options.Options.Flavors).toEqual(enabled ? { Offense: 'Attack', HoldCity: 'Defend' } : { Offense: 'Attack' });
    for (let repeat = 0; repeat < 2; repeat++) {
      expect({ newest: await readAll(undefined, 0, 'Flavor'), bound: await readAll(romeSteered, 0, 'Flavor') }).toEqual(first);
    }
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
    expect(await storeRows()).toEqual(before);
  });

  it('keeps Rome\'s bound fixed while round 100 is being written and afterwards', async () => {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(false), ...world([], 60) });
    await recordTurnEnd(store, greeceUnmarked, 1, own());
    // The context always names the newest heads, so only the bound reports must stay fixed
    const atRome = async () => {
      const { context: _context, ...reports } = await readAll(romeSteered);
      return reports;
    };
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
});

describe('sections', () => {
  it('reads valid empty sections as empty at their own turn end', async () => {
    await recordGame();
    expect(await call('get-cities', { PlayerID: 0, AsOf: romeSteered })).toEqual({ _Turn: 100 });
    expect(await call('get-military-report', { PlayerID: 0, AsOf: romeSteered })).toEqual({ 'Unit Stats': { Melee: { Warrior: 2 } }, _Turn: 100 });
    expect((await call('get-cities', { PlayerID: 0, AsOf: round99 }))._Turn).toBe(99);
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
    expect((await call('get-options', { PlayerID: 0, AsOf: romeSteered }))._Turn).toBe(99);
    expect((await call('get-military-report', { PlayerID: 0, AsOf: romeSteered }))._Turn).toBe(99);
    expect(await call('get-cities', { PlayerID: 0, AsOf: romeSteered })).toEqual({ _Turn: 100 });
  });

  it('falls back per section and keeps victory with its summaries', async () => {
    await recordTurnEnd(store, round99, 63, world([city(10)]));
    // Rome's steered turn end without cities: cities fall back to 99, the rest stay at 100
    await recordTurnEnd(store, romeSteered, 0, { Steered: true, ...own(), ...world([], 60), CityInformations: 'malformed' });
    const noCities = await readAll(romeSteered);
    expect(noCities.cities._Turn).toBe(99);
    expect(noCities.players._Turn).toBe(100);
    expect(noCities.victory._Turn).toBe(100);

    // Without summaries, cities stay at 100 while victory and summaries go back together
    await recordTurnEnd(store, 101_000_010, 0, { Steered: true, ...own(), ...world([city(12)], 80), PlayerSummaries: 'malformed' });
    const noSummaries = await readAll(101_000_010);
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
    const report = await readAll(101_000_010);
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
    const read = call('get-report-context');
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
    const capped = { newest: await readAll(), explicit: await readAll(round99) };
    for (const report of [capped.newest, capped.explicit]) {
      expect(report.players._Turn).toBe(89);
      expect(report.players['0'].Gold).toBe(10);
      expect(report.events.events.every((event: any) => event.ID < 90_000_000)).toBe(true);
    }
    expect(capped.newest.context).toMatchObject({ CheckpointID: 89_000_050, EventID: 89_000_050 });
    // An explicit read of a later turn is not exact, so it confers no control
    expect(capped.explicit.options).not.toHaveProperty('Waiting');
    expect(capped.explicit.options.IsStrategist).toBe(false);

    // The first replacement arrives: undone turns are dropped and their rows unlinked
    await recordTurnEnd(store, 90_000_050, 63, world([city(10)], 20));
    const cleaned = await readAll();
    expect(cleaned.context).toMatchObject({ CheckpointID: 90_000_050, EventID: 90_000_050 });
    expect(cleaned.players['0'].Gold).toBe(20);
    expect(await store.getDatabase().selectFrom('PlayerSummaries').select('ID').where('CheckpointEventID', '>', 90_000_050).execute()).toEqual([]);
    // Summaries come from turn 90; Rome's own opinions, from its turn-89 end, date the report
    expect((await readAll(round99)).players).toMatchObject({ _Turn: 89, 0: { Gold: 20 } });

    // The game replays turn 99 on the same IDs: reads see the new capture only
    await recordTurnEnd(store, round99, 63, world([city(10)], 30));
    expect((await call('get-players', { PlayerID: 0, AsOf: round99 }))['0'].Gold).toBe(30);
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
      const before = await readAll(romeSteered);

      useTimeline(onDisk, 'new-timeline');
      await expect(call('get-players', { PlayerID: 0, AsOf: romeSteered, Timeline: testTimeline })).rejects.toThrow(/TIMELINE_MISMATCH/);

      await onDisk.close();
      const reopened = new KnowledgeStore();
      opened.push(reopened);
      await reopened.initialize(file, 'test');
      vi.spyOn(knowledgeManager, 'getStore').mockReturnValue(reopened);
      useTimeline(reopened);
      store = reopened;
      expect(await readAll(romeSteered)).toEqual(before);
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
