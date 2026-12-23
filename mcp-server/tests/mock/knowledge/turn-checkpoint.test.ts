/**
 * Record turn checkpoints from captured snapshots with a real in-memory SQLite store: the same
 * processing as live reads, the checkpoint's own turn, link and visibility, and no live reads.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import Database from 'better-sqlite3';
import { Kysely, ParseJSONResultsPlugin, SqliteDialect, sql } from 'kysely';
import { seedPlayer, setupStore } from '../helpers.js';
import { connectNotificationClient } from '../tool-client.js';
import { gameDatabase } from '../../../src/server.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { logger } from '../../../src/utils/logger.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import { recordTurnCheckpoint } from '../../../src/knowledge/turn-checkpoint-capture.js';
import { getPlayerOpinions } from '../../../src/knowledge/getters/player-opinions.js';
import { getPlayerStrategy } from '../../../src/knowledge/getters/player-strategy.js';
import { getPlayerPersona } from '../../../src/knowledge/getters/player-persona.js';
import { getMilitaryReport } from '../../../src/knowledge/getters/military-report.js';
import { getPlayerSummaries } from '../../../src/knowledge/getters/player-summary.js';
import { getCityInformations } from '../../../src/knowledge/getters/city-information.js';
import { getPlayerOptions } from '../../../src/knowledge/getters/player-options.js';
import { getVictoryProgress } from '../../../src/knowledge/getters/victory-progress.js';
import { readMutableKnowledgeHistory, readSnapshotsAtCutoff } from '../../../src/knowledge/history.js';
import { stripMutableKnowledgeMetadata, stripTimedKnowledgeMetadata } from '../../../src/knowledge/helpers/strip-metadata.js';
import { detectChanges } from '../../../src/knowledge/helpers/changes.js';
import { setupKnowledgeDatabase } from '../../../src/knowledge/schema/setup.js';
import { checkpointTables, type KnowledgeDatabase } from '../../../src/knowledge/schema/base.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';

let store: KnowledgeStore;
const stores: KnowledgeStore[] = [];
const injectedEnums = ['GrandStrategy', 'EconomicStrategy', 'MilitaryStrategy', 'TechID', 'PolicyID', 'BranchType', 'UnitType', 'AIType'];

/** Open a fresh store whose manager turn is the given live turn. */
async function openStore(turn: number): Promise<KnowledgeStore> {
  const opened = await setupStore(turn);
  stores.push(opened);
  return opened;
}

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

/** A complete city row, with Lua's visibility for players 1 and 2. */
function city(key: number, population = 5, visibleTo2 = 1) {
  return {
    Key: key, Owner: 'Augustus', Name: `City${key}`, X: 1, Y: 2, Population: population, MajorityReligion: null,
    DefenseStrength: 10, HitPoints: 100, MaxHitPoints: 100, IsCapital: 0, IsPuppet: 0, IsOccupied: 0, IsCoastal: 0,
    FoodStored: 0, FoodPerTurn: 1, ProductionStored: 0, ProductionPerTurn: 1, GoldPerTurn: 1, SciencePerTurn: 1,
    CulturePerTurn: 1, FaithPerTurn: 0, TourismPerTurn: 0, HappinessDelta: 0, RazingTurns: 0, ResistanceTurns: 0,
    BuildingCount: 0, Wonders: [], ImportantBuildings: [], GreatWorkCount: 0, CurrentProduction: null, ProductionTurnsLeft: 0,
    Player1: 2, Player2: visibleTo2,
  };
}

/** The raw sections of a civilization's turn end, as Lua returns them, including empty Lua tables. */
function majorSections() {
  return {
    PlayerOpinions: { 2: [['Likes your culture'], ['You distrust them']], 3: [{}, ['Wary']] },
    PlayerStrategy: { GrandStrategy: 1, EconomicStrategies: [10], MilitaryStrategies: {} },
    PlayerPersona: persona(),
    MilitaryReport: [{ 3: { 5: 2 } }, {
      0: { ZoneID: 0, Territory: 'None', Dominance: 'None', Domain: 'None', Units: { Rome: { 5: 2 } } },
      7: {
        ZoneID: 7, Territory: 'Friendly', Dominance: 'Friendly', Domain: 'Land', Posture: 'Hold', AreaID: 3, City: 'Rome',
        CenterX: 1, CenterY: 2, Plots: 9, Value: 4, FriendlyStrength: 10, EnemyStrength: 0, NeutralStrength: 0,
        Neighbors: [0], Units: {},
      },
    }],
  };
}

/** The raw sections of a round end, as Lua returns them, including empty Lua tables. */
function roundSections(population = 5, visibleTo2 = 1) {
  return {
    PlayerSummaries: [{
      Key: 1, Era: 'ERA_MEDIEVAL', Cities: 1, Population: population, Gold: 65, GoldPerTurn: 8, Technologies: 4,
      DiplomaticDeals: { Egypt: [{ TurnsRemaining: -1 }] }, Player1: 2, Player2: visibleTo2,
    }],
    CityInformations: [city(10, population, visibleTo2)],
    PlayerOptions: [{
      PlayerID: 1, IsStrategist: true, Waiting: ['Research'], FirstTenetWindowOpen: true,
      EconomicStrategies: [10], MilitaryStrategies: {}, Technologies: [100], NextResearch: 100,
      Policies: {}, PolicyBranches: [300], NextPolicy: null, NextBranch: null, FirstTenets: {}, FirstTenet: -1, Ideology: -1,
    }],
    VictoryProgress: [{ DominationVictory: {}, ScienceVictory: { Contender: population }, CulturalVictory: {}, DiplomaticVictory: {} }],
  };
}

/** Answer each live getter's Lua call with its raw section, copied so the getter can change it. */
function answerLiveReads(major: Record<string, unknown>, round: Record<string, unknown>) {
  const byFunction: Record<string, unknown> = {
    getAllPlayerOpinions: major.PlayerOpinions, readPlayerStrategies: major.PlayerStrategy,
    readPlayerPersona: major.PlayerPersona, getMilitaryReport: major.MilitaryReport,
    getPlayerSummary: round.PlayerSummaries, getCityInformation: round.CityInformations,
    getPlayerOptions: round.PlayerOptions, getVictoryProgress: round.VictoryProgress,
  };
  vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
    return this.name in byFunction ? { success: true, result: structuredClone(byFunction[this.name]) } : { success: false };
  });
}

/** Read every row a checkpoint can write, in insertion order, without row IDs or timestamps. */
async function observations(target: KnowledgeStore) {
  const rows: Record<string, unknown[]> = {};
  for (const table of checkpointTables) {
    const all = await (target.getDatabase().selectFrom(table).selectAll() as any).orderBy('ID').execute();
    rows[table] = all.map(({ ID: _id, CreatedAt: _created, ...row }: any) => row);
  }
  return rows;
}

/** The Lua functions the game was asked to run, in order. */
function luaRequests(): string[] {
  return vi.mocked(LuaFunction.prototype.execute).mock.contexts.map(context => (context as LuaFunction).name);
}

/** Log lines from one component, by level and message. */
function logLines(write: ReturnType<typeof vi.spyOn>, context: string) {
  return write.mock.calls.map(([info]: any[]) => info).filter((info: any) => info.context === context)
    .map((info: any) => ({ level: info.level, message: String(info.message) }));
}

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  store = await openStore(10);
  vi.mocked(LuaFunction.prototype.execute).mockClear();
  Object.assign(enumMappings, {
    GrandStrategy: { 1: 'Conquest', 2: 'Culture' },
    EconomicStrategy: { 10: 'Growth', 11: 'Trade' },
    MilitaryStrategy: { 20: 'War' },
    TechID: { 100: 'Pottery' },
    PolicyID: { 200: 'Tradition' },
    BranchType: { 300: 'Honor' },
    UnitType: { 5: 'Warrior' },
    AIType: { 3: 'Melee' },
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const key of injectedEnums) delete (enumMappings as any)[key];
  for (const opened of stores.splice(0)) await opened.close();
});

it('records each section as the live getter does, without reading the game', async () => {
  answerLiveReads(majorSections(), roundSections());
  await getPlayerOpinions(1);
  await getPlayerStrategy(1);
  await getPlayerPersona(1);
  await getMilitaryReport(1);
  await getPlayerSummaries();
  await getCityInformations();
  await getPlayerOptions();
  await getVictoryProgress();
  const live = await observations(store);

  const captured = await openStore(10);
  vi.mocked(LuaFunction.prototype.execute).mockClear();
  await recordTurnCheckpoint({ turn: 10, eventId: 10_000_100 }, 1, { snapshot: majorSections() });
  await recordTurnCheckpoint({ turn: 10, eventId: 10_000_101 }, 63, { snapshot: roundSections() });
  // Nothing is read live; the new store has no identities, so the summaries start one refresh
  await vi.waitFor(() => expect(luaRequests()).toEqual(['getPlayerInformation']));

  const fromCapture = await observations(captured);
  for (const table of checkpointTables) {
    expect(live[table].length, table).toBeGreaterThan(0);
    const majorTable = ['PlayerOpinions', 'StrategyChanges', 'PersonaChanges', 'TacticalZones', 'MilitaryUnits'].includes(table);
    expect(fromCapture[table], table).toEqual(live[table].map((row: any) => ({
      ...row, CheckpointEventID: majorTable ? 10_000_100 : 10_000_101,
      // A checkpoint's change list names gameplay fields only, never visibility columns.
      ...(row.Changes ? { Changes: row.Changes.filter((field: string) => !/^Player\d+$/.test(field)) } : {}),
    })));
    expect(live[table].every((row: any) => row.CheckpointEventID === null), table).toBe(true);
  }
  expect((live.CityInformations[0] as any).Changes).toContain('Player2');
  // Spot-check the shared processing: empty tables, names, defaults, visibility and live-only fields.
  expect(fromCapture.PlayerOpinions[0]).toMatchObject({ OpinionFrom2: 'Likes your culture', OpinionTo3: 'Wary', Player1: 2, Player2: 0 });
  expect((fromCapture.PlayerOpinions[0] as any).OpinionFrom3).toBeNull();
  expect(fromCapture.StrategyChanges[0]).toMatchObject({ GrandStrategy: 'Conquest', MilitaryStrategies: [] });
  expect(fromCapture.TacticalZones).toMatchObject([{ ZoneID: 0, Posture: 'None', Units: { Rome: { Warrior: 2 } } }, { ZoneID: 7 }]);
  expect(fromCapture.PlayerSummaries[0]).toMatchObject({ Era: 'Medieval', Player2: 1, DiplomaticDeals: { Egypt: [{}] } });
  expect(fromCapture.PlayerOptions[0]).toMatchObject({ Technologies: ['Pottery'], Policies: [], FirstTenet: null });
  expect(fromCapture.PlayerOptions[0]).not.toHaveProperty('IsStrategist');
});

it('asks the game once per store for an identity a summary names without one, never for a known one', async () => {
  await recordTurnCheckpoint({ turn: 10, eventId: 10_000_101 }, 63, { snapshot: roundSections() });
  await recordTurnCheckpoint({ turn: 11, eventId: 11_000_101 }, 63, { snapshot: roundSections(6) });
  await vi.waitFor(() => expect(luaRequests()).toEqual(['getPlayerInformation']));

  const known = await openStore(12);
  await seedPlayer(known, 1);
  vi.mocked(LuaFunction.prototype.execute).mockClear();
  await recordTurnCheckpoint({ turn: 12, eventId: 12_000_101 }, 63, { snapshot: roundSections() });
  // The refresh runs after the checkpoint; give it time to start if it were going to
  await new Promise(resolve => setTimeout(resolve, 50));
  expect(luaRequests()).toEqual([]);
});

describe('steered turn ends and completion records', () => {
  it('records a steered major\'s world and own options with held choices and frozen instructions, and tells clients', async () => {
    const listener = await connectNotificationClient();
    try {
      const options = roundSections().PlayerOptions[0];
      const research = { Technology: 'Pottery', Rationale: 'Pots first', Turn: 10 };
      /** Deliver one turn end as the manager does, on timeline `t1`. */
      const turnEnd = (id: number, playerID: number, capture: Record<string, unknown>) =>
        store.handleGameEvent(id, 'PlayerDoneTurn', { PlayerID: playerID, NextPlayerID: playerID + 1 }, undefined, undefined,
          { timeline: 't1', ...capture });
      await turnEnd(10_000_010, 1, {
        snapshot: { ...majorSections(), ...roundSections(), Steered: true, PlayerOptions: [options, { ...options, PlayerID: 2 }] },
        directives: new Map([[1, { Research: research }]]),
      });
      await turnEnd(10_000_020, 2, { snapshot: majorSections() });
      await turnEnd(10_000_030, 3, { snapshotError: { code: 'CAPTURE_FAILED', message: 'attempt to index nil' } });
      await turnEnd(10_000_040, 30, {});
      await turnEnd(10_000_050, 63, { snapshot: { ...roundSections(), PlayerOptions: [options] } });

      const db = store.getDatabase();
      expect(await db.selectFrom('TurnCheckpoints').select(['EventID', 'PlayerID', 'Kind']).orderBy('EventID').execute()).toEqual([
        { EventID: 10_000_010, PlayerID: 1, Kind: 'steered' },
        { EventID: 10_000_020, PlayerID: 2, Kind: 'major' },
        { EventID: 10_000_030, PlayerID: 3, Kind: 'failed' },
        { EventID: 10_000_040, PlayerID: 30, Kind: 'other' },
        { EventID: 10_000_050, PlayerID: 63, Kind: 'round' },
      ]);
      const sections = await db.selectFrom('CheckpointSections').select(['Section', 'Subject'])
        .where('EventID', '=', 10_000_010).orderBy('Section').execute();
      expect(sections).toEqual([
        { Section: 'CityInformations', Subject: -1 }, { Section: 'MilitaryReport', Subject: 1 },
        { Section: 'PlayerOpinions', Subject: 1 }, { Section: 'PlayerOptions', Subject: 1 },
        { Section: 'PlayerPersona', Subject: 1 }, { Section: 'PlayerStrategy', Subject: 1 },
        { Section: 'PlayerSummaries', Subject: -1 }, { Section: 'VictoryProgress', Subject: -1 },
      ]);
      // Only the steered major's own options, with what the game held; the round end holds nothing
      const optionRows = await db.selectFrom('PlayerOptions')
        .select(['CheckpointEventID', 'PlayerID', 'Waiting', 'FirstTenetWindowOpen', 'Directives']).orderBy('ID').execute();
      expect(optionRows).toEqual([
        { CheckpointEventID: 10_000_010, PlayerID: 1, Waiting: ['Research'], FirstTenetWindowOpen: 1, Directives: { Research: research } },
        // The round end carries the instruction forward from the steered capture
        { CheckpointEventID: 10_000_050, PlayerID: 1, Waiting: null, FirstTenetWindowOpen: 1, Directives: { Research: research } },
      ]);

      // Each notice names its event's timeline, and only the steered capture says Steered
      await vi.waitFor(() => expect(listener.notifications.filter(notice => notice.event === 'PlayerDoneTurn')).toHaveLength(5));
      expect(listener.notifications.filter(notice => notice.event === 'PlayerDoneTurn')
        .map(notice => [notice.latestID, notice.data.Steered, notice.data.Timeline])).toEqual([
        [10_000_010, true, 't1'], [10_000_020, false, 't1'], [10_000_030, false, 't1'], [10_000_040, false, 't1'], [10_000_050, false, 't1'],
      ]);
    } finally {
      await listener.close();
    }
  });
});

describe('unchanged checkpoints', () => {
  it('appends a dated, linked version after an identical newer live read', async () => {
    const late = await openStore(100);
    answerLiveReads(majorSections(), roundSections());
    await getPlayerOpinions(1);
    await getPlayerSummaries();
    await getCityInformations();

    // The turn 81 capture arrives after the turn 100 read and matches it, except city visibility for player 2.
    await recordTurnCheckpoint({ turn: 81, eventId: 81_000_005 }, 1, { snapshot: majorSections() });
    await recordTurnCheckpoint({ turn: 81, eventId: 81_000_009 }, 63, { snapshot: roundSections(5, 2) });

    const opinions = await late.getMutableKnowledgeHistory('PlayerOpinions', 1);
    expect(opinions).toMatchObject([
      { Turn: 81, Version: 2, IsLatest: 1, Changes: [], CheckpointEventID: 81_000_005, Player1: 2 },
      { Turn: 100, Version: 1, IsLatest: 0, CheckpointEventID: null },
    ]);
    // Visibility is the capture's own, and a visibility change alone is no gameplay change.
    const cities = await late.getMutableKnowledgeHistory('CityInformations', 10);
    expect(cities[0]).toMatchObject({ Turn: 81, Version: 2, IsLatest: 1, Changes: [], CheckpointEventID: 81_000_009, Player2: 2 });
    const summaries = await late.getMutableKnowledgeHistory('PlayerSummaries', 1);
    expect(summaries[0]).toMatchObject({ Turn: 81, Version: 2, IsLatest: 1, Changes: [], CheckpointEventID: 81_000_009, Player2: 2 });

    // A turn 81 cutoff finds the checkpoint; turn 100 still finds the live read.
    const db = late.getDatabase();
    expect(await readSnapshotsAtCutoff(db, 'PlayerSummaries', 81)).toMatchObject([{ Turn: 81, CheckpointEventID: 81_000_009 }]);
    expect(await readSnapshotsAtCutoff(db, 'CityInformations', 81)).toMatchObject([{ Turn: 81, Player2: 2 }]);
    expect(await readSnapshotsAtCutoff(db, 'CityInformations', 99)).toMatchObject([{ Turn: 81 }]);
    expect(await readSnapshotsAtCutoff(db, 'CityInformations', 100)).toMatchObject([{ Turn: 100, Player2: 1 }]);
    // Selecting by checkpoint finds exactly that capture.
    expect(await db.selectFrom('PlayerOpinions').select(['Key', 'Turn']).where('CheckpointEventID', '=', 81_000_005).execute())
      .toEqual([{ Key: 1, Turn: 81 }]);

    // Ordinary writes still skip unchanged data, and still version a visibility change.
    await getPlayerOpinions(1);
    expect(await late.getMutableKnowledgeHistory('PlayerOpinions', 1)).toHaveLength(2);
    await getCityInformations();
    expect((await late.getMutableKnowledgeHistory('CityInformations', 10))[0]).toMatchObject({
      Turn: 100, Version: 3, IsLatest: 1, Changes: ['Player2'], CheckpointEventID: null, Player2: 1,
    });
  });

  it('keeps a strategist rationale while the game follows it and enriches a changed capture', async () => {
    await store.storeMutableKnowledge('StrategyChanges', 1, {
      GrandStrategy: 'Conquest', EconomicStrategies: ['Growth'], MilitaryStrategies: [], Rationale: 'Press the attack',
    }, undefined, undefined, 8);
    await store.storeMutableKnowledge('PersonaChanges', 1, { ...persona(), Rationale: 'Be bold' }, undefined, undefined, 8);

    await recordTurnCheckpoint({ turn: 9, eventId: 9_000_001 }, 1, { snapshot: majorSections() });
    expect(await store.getMutableKnowledge('StrategyChanges', 1)).toMatchObject({
      Turn: 9, Version: 2, Changes: [], Rationale: 'Press the attack', CheckpointEventID: 9_000_001,
    });
    expect(await store.getMutableKnowledge('PersonaChanges', 1)).toMatchObject({
      Turn: 9, Version: 2, Changes: [], Rationale: 'Be bold', CheckpointEventID: 9_000_001,
    });

    const changed = { ...majorSections(), PlayerStrategy: { GrandStrategy: 2, EconomicStrategies: {}, MilitaryStrategies: {} }, PlayerPersona: persona(6) };
    await recordTurnCheckpoint({ turn: 10, eventId: 10_000_001 }, 1, { snapshot: changed });
    expect(await store.getMutableKnowledge('StrategyChanges', 1)).toMatchObject({
      Turn: 10, Version: 3, GrandStrategy: 'Culture', Rationale: 'Tweaked by In-Game AI(Press the attack)',
    });
    expect(await store.getMutableKnowledge('PersonaChanges', 1)).toMatchObject({
      Turn: 10, Version: 3, Boldness: 6, Rationale: 'Tweaked by In-Game AI (Be bold)',
    });
  });

  it('keeps provenance out of later writes, tool projections and change lists', async () => {
    await recordTurnCheckpoint({ turn: 10, eventId: 10_000_001 }, 1, { snapshot: majorSections() });
    const captured = (await store.getMutableKnowledge('StrategyChanges', 1))!;
    expect(captured.CheckpointEventID).toBe(10_000_001);

    // An action that copies the captured row's fields records an ordinary write.
    const { ID: _id, CreatedAt: _created, ...fields } = captured;
    await store.storeMutableKnowledge('StrategyChanges', 1, { ...fields, Rationale: 'Hold course' } as any);
    expect(await store.getMutableKnowledge('StrategyChanges', 1)).toMatchObject({ Version: 2, CheckpointEventID: null });
    const zone = await store.getDatabase().selectFrom('TacticalZones').selectAll().executeTakeFirstOrThrow();
    await store.storeTimedKnowledgeBatch('TacticalZones', [{ data: { ...zone, ID: undefined } as any }]);
    expect((await store.getDatabase().selectFrom('TacticalZones').select('CheckpointEventID').orderBy('ID').execute()).at(-1))
      .toEqual({ CheckpointEventID: null });

    expect(stripMutableKnowledgeMetadata(captured)).not.toHaveProperty('CheckpointEventID');
    expect(stripTimedKnowledgeMetadata(zone)).not.toHaveProperty('CheckpointEventID');
    expect(detectChanges(captured as any, { ...captured, CheckpointEventID: 99 } as any)).toEqual([]);
  });
});

describe('missing and failed captures', () => {
  it('records nothing without a usable snapshot and warns once per reason', async () => {
    const write = vi.spyOn(logger, 'write');
    const warned = new Set<string>();
    for (const [id, capture] of [
      [10_000_001, { warned }],
      [10_000_002, { warned, snapshot: null }],
      [10_000_003, { warned, snapshotError: { code: 'CAPTURE_FAILED', message: 'attempt to index nil' } }],
      [10_000_004, { warned, snapshotError: { code: 'SNAPSHOT_TOO_LARGE', message: 'over the limit' } }],
      [10_000_005, { warned, snapshotError: { code: 'CAPTURE_FAILED', message: 'attempt to index nil' } }],
      [10_000_006, { warned, snapshot: 'not a table' }],
    ] as const) {
      await recordTurnCheckpoint({ turn: 10, eventId: id }, id === 10_000_004 ? 63 : 1, capture as any);
    }
    // City-state turn ends need no snapshot.
    await recordTurnCheckpoint({ turn: 10, eventId: 10_000_007 }, 30, { warned });

    expect(Object.values(await observations(store)).flat()).toEqual([]);
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
    expect([...warned]).toEqual(['MISSING_SNAPSHOT', 'CAPTURE_FAILED', 'SNAPSHOT_TOO_LARGE']);
    const lines = logLines(write, 'TurnCheckpoint');
    expect(lines.map(line => line.level)).toEqual(['warn', 'debug', 'warn', 'warn', 'debug', 'warn']);
    expect(lines[4].message).toContain('checkpoint 10000005 (turn 10, player 1): CAPTURE_FAILED (attempt to index nil)');
    expect(lines.some(line => line.message.includes('10000007'))).toBe(false);
  });

  it('skips a malformed section with a warning and records the rest', async () => {
    const write = vi.spyOn(logger, 'write');
    const warnings = () => logLines(write, 'TurnCheckpoint').filter(line => line.level === 'warn').map(line => line.message);
    /** The tables holding rows linked to a checkpoint. */
    const linked = async (eventId: number) => {
      const found: string[] = [];
      for (const table of checkpointTables) {
        const row = await (store.getDatabase().selectFrom(table).select('ID') as any).where('CheckpointEventID', '=', eventId).executeTakeFirst();
        if (row) found.push(table);
      }
      return found;
    };
    // The tables each section writes; a military report writes its unit map and its zones
    const majorTables: Record<string, string[]> = {
      PlayerOpinions: ['PlayerOpinions'], PlayerStrategy: ['StrategyChanges'], PlayerPersona: ['PersonaChanges'],
      MilitaryReport: ['TacticalZones', 'MilitaryUnits'],
    };
    const roundTables: Record<string, string[]> = {
      PlayerSummaries: ['PlayerSummaries'], CityInformations: ['CityInformations'], PlayerOptions: ['PlayerOptions'],
      VictoryProgress: ['VictoryProgress'],
    };
    const cases: Array<[number, string, unknown]> = [
      [1, 'PlayerOpinions', 'garbled'],
      [1, 'PlayerOpinions', { 2: 'Likes your culture' }],
      [1, 'PlayerOpinions', { 3: [['Wary'], 'Neutral'] }],
      [1, 'PlayerStrategy', { GrandStrategy: 1 }],
      [1, 'PlayerPersona', {}],
      [1, 'PlayerPersona', { ...persona(), Boldness: 'high' }],
      [1, 'MilitaryReport', [{}]],
      [1, 'MilitaryReport', [{}, null]],
      [1, 'MilitaryReport', [{}, { 7: 'zone' }]],
      [63, 'PlayerSummaries', [{ Cities: 1 }]],
      [63, 'CityInformations', [5]],
      [63, 'PlayerOptions', 'none'],
      [63, 'VictoryProgress', [null]],
    ];
    let eventId = 10_000_000;
    for (const [player, name, raw] of cases) {
      eventId++;
      const tables = player === 63 ? roundTables : majorTables;
      const snapshot = { ...(player === 63 ? roundSections() : majorSections()), [name]: raw };
      await recordTurnCheckpoint({ turn: 10, eventId }, player, { snapshot });
      // The warning names the section and the checkpoint, and the other sections are recorded.
      expect(warnings().at(-1), `${name} ${JSON.stringify(raw)}`).toMatch(new RegExp(`${name}.*${eventId}`));
      expect(await linked(eventId), name).toEqual(checkpointTables.filter(table =>
        Object.values(tables).flat().includes(table) && !tables[name].includes(table)));
    }
    expect(warnings()).toHaveLength(cases.length);

    // Empty containers are genuine: a report with no zones and a round with no cities record nothing for them, without a warning.
    // The unit map is one row even when empty, and the completion record lists the report as a success.
    for (const report of [[{}, {}], [[], []]]) {
      await recordTurnCheckpoint({ turn: 10, eventId: ++eventId }, 1, { snapshot: { ...majorSections(), MilitaryReport: report } });
      expect(await linked(eventId)).toEqual(['PlayerOpinions', 'StrategyChanges', 'PersonaChanges', 'MilitaryUnits']);
      const sections = await store.getDatabase().selectFrom('CheckpointSections').select('Section').where('EventID', '=', eventId).execute();
      expect(sections.map(row => row.Section)).toContain('MilitaryReport');
    }
    await recordTurnCheckpoint({ turn: 10, eventId: ++eventId }, 63, { snapshot: { ...roundSections(), CityInformations: {} } });
    expect(await linked(eventId)).toEqual(['PlayerSummaries', 'PlayerOptions', 'VictoryProgress']);
    expect(warnings()).toHaveLength(cases.length);
  });

  it('records the other sections when one fails to save', async () => {
    const batch = store.storeMutableKnowledgeBatch.bind(store);
    vi.spyOn(store, 'storeMutableKnowledgeBatch').mockImplementation(async (table, items) => {
      if (table === 'PlayerSummaries') throw new Error('disk full');
      return batch(table, items);
    });
    await recordTurnCheckpoint({ turn: 10, eventId: 10_000_002 }, 63, { snapshot: roundSections() });
    const round = await observations(store);
    expect([round.PlayerSummaries.length, round.CityInformations.length, round.PlayerOptions.length, round.VictoryProgress.length])
      .toEqual([0, 1, 1, 1]);
  });
});

describe('checkpoint links in storage', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vd-checkpoint-'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('adds the column to existing databases without losing rows, and old recordings open unchanged', async () => {
    // Build a database as an earlier version left it: no checkpoint column, one recorded city.
    const file = path.join(dir, 'old.db');
    const sqlite = new Database(file);
    const db = new Kysely<KnowledgeDatabase>({ dialect: new SqliteDialect({ database: sqlite }), plugins: [new ParseJSONResultsPlugin()] });
    await setupKnowledgeDatabase(db);
    sqlite.exec('DROP INDEX idx_playeroptions_directives; ALTER TABLE PlayerOptions DROP COLUMN Directives');
    for (const table of checkpointTables) {
      sqlite.exec(`DROP INDEX idx_${table.toLowerCase()}_checkpoint; ALTER TABLE ${table} DROP COLUMN CheckpointEventID`);
    }
    sqlite.prepare(`INSERT INTO CityInformations (Key, Owner, Name, X, Y, Population, DefenseStrength, HitPoints, MaxHitPoints,
      IsCapital, IsPuppet, IsOccupied, IsCoastal, FoodStored, FoodPerTurn, ProductionStored, ProductionPerTurn, GoldPerTurn,
      SciencePerTurn, CulturePerTurn, FaithPerTurn, TourismPerTurn, HappinessDelta, RazingTurns, ResistanceTurns, BuildingCount,
      Wonders, ImportantBuildings, GreatWorkCount, ProductionTurnsLeft, Turn, Payload, Player1)
      VALUES (10, 'Augustus', 'Rome', 1, 2, 5, 10, 100, 100, 0, 0, 0, 0, 0, 1, 0, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0,
      '[]', '[]', 0, 0, 7, '{}', 2)`).run();
    await db.destroy();

    // A read-only recording without the column still reads, projects and leaves its schema alone.
    const recording = new Database(file, { readonly: true });
    const readOnly = new Kysely<KnowledgeDatabase>({ dialect: new SqliteDialect({ database: recording }), plugins: [new ParseJSONResultsPlugin()] });
    const [recorded] = await readMutableKnowledgeHistory(readOnly, 'CityInformations', 10, 1);
    expect(recorded).toMatchObject({ Name: 'Rome', Turn: 7 });
    expect(recorded).not.toHaveProperty('CheckpointEventID');
    expect(stripMutableKnowledgeMetadata(recorded)).toMatchObject({ Name: 'Rome' });
    expect(await readSnapshotsAtCutoff(readOnly, 'CityInformations', 7)).toHaveLength(1);
    await readOnly.destroy();
    const columns = new Database(file, { readonly: true });
    expect((columns.prepare('PRAGMA table_info(CityInformations)').all() as any[]).some(column => column.name === 'CheckpointEventID')).toBe(false);
    columns.close();

    // Resuming the game adds the column; the old row has unknown provenance.
    const resumed = new Database(file);
    const writable = new Kysely<KnowledgeDatabase>({ dialect: new SqliteDialect({ database: resumed }), plugins: [new ParseJSONResultsPlugin()] });
    await setupKnowledgeDatabase(writable);
    for (const table of checkpointTables) {
      expect((resumed.prepare(`PRAGMA table_info(${table})`).all() as any[]).some(column => column.name === 'CheckpointEventID'), table).toBe(true);
    }
    expect(await writable.selectFrom('CityInformations').select(['Name', 'CheckpointEventID']).execute())
      .toEqual([{ Name: 'Rome', CheckpointEventID: null }]);
    await writable.destroy();
  });

  it('recognizes only provable sections of checkpoints recorded before completion records, once', async () => {
    const doneTurn = (id: number, playerID: number, capture?: object) =>
      store.handleGameEvent(id, 'PlayerDoneTurn', { PlayerID: playerID, NextPlayerID: playerID + 1 }, undefined, undefined, capture);
    await doneTurn(10_000_001, 1, { snapshot: majorSections() });
    await doneTurn(10_000_002, 30);
    await doneTurn(10_000_003, 2);
    await doneTurn(10_000_050, 63, { snapshot: { ...roundSections(), CityInformations: {} } });
    // An earlier version left the linked rows but had no completion tables
    const db = store.getDatabase();
    await sql`drop table TurnCheckpoints`.execute(db);
    await sql`drop table CheckpointSections`.execute(db);

    await setupKnowledgeDatabase(db);
    const recognized = async () => ({
      checkpoints: await db.selectFrom('TurnCheckpoints').select(['EventID', 'PlayerID', 'Kind']).orderBy('EventID').execute(),
      sections: await db.selectFrom('CheckpointSections').select(['EventID', 'Section', 'Subject'])
        .orderBy('EventID').orderBy('Section').execute(),
    });
    const first = await recognized();
    expect(first.checkpoints).toEqual([
      { EventID: 10_000_001, PlayerID: 1, Kind: 'major' },
      { EventID: 10_000_002, PlayerID: 30, Kind: 'other' },
      { EventID: 10_000_003, PlayerID: 2, Kind: 'failed' },
      { EventID: 10_000_050, PlayerID: 63, Kind: 'round' },
    ]);
    // No military report (its unit map was never stored) and no empty city list are inferred
    expect(first.sections).toEqual([
      { EventID: 10_000_001, Section: 'PlayerOpinions', Subject: 1 },
      { EventID: 10_000_001, Section: 'PlayerPersona', Subject: 1 },
      { EventID: 10_000_001, Section: 'PlayerStrategy', Subject: 1 },
      { EventID: 10_000_050, Section: 'PlayerOptions', Subject: 1 },
      { EventID: 10_000_050, Section: 'PlayerSummaries', Subject: -1 },
      { EventID: 10_000_050, Section: 'VictoryProgress', Subject: -1 },
    ]);
    // Later setups leave the records alone
    await setupKnowledgeDatabase(db);
    expect(await recognized()).toEqual(first);
  });

  it('unlinks replaced checkpoints on resync while keeping their observations', async () => {
    const doneTurn = (id: number, capture?: object) =>
      store.handleGameEvent(id, 'PlayerDoneTurn', { PlayerID: 1, NextPlayerID: 2 }, undefined, undefined, capture);
    const linked = async () => (await store.getDatabase().selectFrom('StrategyChanges')
      .select(['Version', 'CheckpointEventID']).orderBy('Version').execute());

    await doneTurn(10_000_005, { snapshot: majorSections() });
    await doneTurn(11_000_009, { snapshot: majorSections() });
    expect(await linked()).toEqual([
      { Version: 1, CheckpointEventID: 10_000_005 }, { Version: 2, CheckpointEventID: 11_000_009 },
    ]);

    // An earlier save replays event 11000009 with no snapshot: its old link goes, the rows stay.
    store.setResyncing();
    await doneTurn(11_000_009);
    expect(await linked()).toEqual([
      { Version: 1, CheckpointEventID: 10_000_005 }, { Version: 2, CheckpointEventID: null },
    ]);
    expect(await store.getDatabase().selectFrom('TacticalZones').select('ID').where('CheckpointEventID', '=', 11_000_009).execute()).toEqual([]);
    expect((await store.getDatabase().selectFrom('GameEvents').select('ID').orderBy('ID').execute()).map(row => row.ID))
      .toEqual([10_000_005, 11_000_009]);

    // Replayed again with a capture: only its new items carry the ID.
    store.setResyncing();
    await doneTurn(11_000_009, { snapshot: majorSections() });
    expect(await linked()).toEqual([
      { Version: 1, CheckpointEventID: 10_000_005 }, { Version: 2, CheckpointEventID: null }, { Version: 3, CheckpointEventID: 11_000_009 },
    ]);
  });
});
