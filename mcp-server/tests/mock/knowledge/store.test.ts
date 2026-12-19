/** Exercise knowledge persistence and ordinary event intake with a fresh SQLite store per case. */

import { setImmediate } from 'node:timers/promises';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { seedPlayer, setupStore } from '../helpers.js';
import { bridgeManager, knowledgeManager, gameDatabase } from '../../../src/server.js';
import { KnowledgeManager } from '../../../src/knowledge/manager.js';
import { enumMappingTables } from '../../../src/database/manager.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { readEvents } from '../../../src/knowledge/history.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { connectNotificationClient } from '../tool-client.js';

let store: KnowledgeStore;

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  store = await setupStore(10);
});

afterEach(async () => {
  await store.close();
  vi.restoreAllMocks();
});

it('returns a public key after insertion and replaces it without adding a second row', async () => {
  expect(await store.getPublicKnowledge('PlayerInformations', 4)).toBeNull();
  await seedPlayer(store, 4, { civilization: 'Rome', leader: 'Caesar' });
  expect(await store.getPublicKnowledge('PlayerInformations', 4)).toMatchObject({ Key: 4, Civilization: 'Rome', Leader: 'Caesar' });
  await seedPlayer(store, 4, { civilization: 'Rome', leader: 'Augustus' });
  expect(await store.getAllPublicKnowledge('PlayerInformations')).toMatchObject([
    { Key: 4, Civilization: 'Rome', Leader: 'Augustus' },
  ]);
});

describe('mutable knowledge versioning', () => {
  it('refreshes a miss without widening the reader’s visibility', async () => {
    const flags = Array<number>(22).fill(0);
    flags[5] = 1;
    // Refresh writes the same key for both readers, but only seat 5 can see it.
    const refresh = () => store.storeMutableKnowledge('StrategyChanges', 9, { GrandStrategy: 'Culture' }, flags);
    expect(await store.getMutableKnowledge('StrategyChanges', 9, 5, refresh)).toMatchObject({ GrandStrategy: 'Culture' });
    expect(await store.getMutableKnowledge('StrategyChanges', 9, 4, refresh)).toBeUndefined();
  });

  it('reads the latest flag for current state and orders visible history by version, not source turn', async () => {
    const fields = { Key: 9, Payload: '{}', Changes: '[]', Rationale: '' };
    await store.getDatabase().insertInto('StrategyChanges').values([
      { ...fields, Turn: 30, Version: 1, IsLatest: 1, Player0: 1, GrandStrategy: 'first' },
      { ...fields, Turn: 10, Version: 7, IsLatest: 0, Player0: 1, GrandStrategy: 'second' },
      { ...fields, Turn: 40, Version: 8, IsLatest: 0, Player0: 0, GrandStrategy: 'hidden' },
    ]).execute();
    expect((await store.getMutableKnowledgeHistory('StrategyChanges', 9, 0)).map(row => row.Version)).toEqual([7, 1]);
    expect(await store.getMutableKnowledge('StrategyChanges', 9, 0)).toMatchObject({ Version: 1, Turn: 30 });
  });

  it('versions a changed snapshot, keeping the original and ignoring equivalent data or rationale', async () => {
    // Vary the nested strategy list and ignored rationale independently.
    const write = (strategies: string[], rationale: string) =>
      store.storeMutableKnowledge('StrategyChanges', 1, { EconomicStrategies: strategies, Rationale: rationale }, undefined, ['Rationale']);
    await write(['Growth'], 'original');
    expect(await store.getMutableKnowledge('StrategyChanges', 1)).toMatchObject({
      Version: 1, IsLatest: 1, EconomicStrategies: ['Growth'], Changes: ['EconomicStrategies'],
    });
    await write(['Growth'], 'original');
    await write(['Growth'], 'ignored revision');
    expect(await store.getMutableKnowledgeHistory('StrategyChanges', 1)).toHaveLength(1);

    await write(['Expansion'], 'new rationale');
    expect(await store.getMutableKnowledge('StrategyChanges', 1)).toMatchObject({ Version: 2, EconomicStrategies: ['Expansion'] });
    expect(await store.getMutableKnowledgeHistory('StrategyChanges', 1)).toMatchObject([
      { Version: 2, IsLatest: 1, EconomicStrategies: ['Expansion'], Changes: ['EconomicStrategies'] },
      { Version: 1, IsLatest: 0, EconomicStrategies: ['Growth'], Rationale: 'original' },
    ]);
  });

  it('stamps an explicit source turn, defaulting to the manager turn otherwise', async () => {
    await store.storeMutableKnowledge('StrategyChanges', 1, { GrandStrategy: 'Conquest' }, undefined, undefined, 7);
    await store.storeMutableKnowledge('StrategyChanges', 2, { GrandStrategy: 'Culture' });
    expect(await store.getMutableKnowledge('StrategyChanges', 1)).toMatchObject({ Turn: 7 });
    expect(await store.getMutableKnowledge('StrategyChanges', 2)).toMatchObject({ Turn: 10 });
  });

  it('honors per-player visibility filtering and allows unscoped reads', async () => {
    for (const [key, level, strategy] of [[1, 1, 'Conquest'], [2, 2, 'Culture'], [3, 0, 'Diplomacy']] as const) {
      const flags = Array<number>(22).fill(0);
      flags[5] = level;
      await store.storeMutableKnowledge('StrategyChanges', key, { GrandStrategy: strategy }, flags);
    }

    expect(await store.getMutableKnowledge('StrategyChanges', 1, 5)).toMatchObject({ GrandStrategy: 'Conquest' });
    expect(await store.getMutableKnowledge('StrategyChanges', 2, 5)).toMatchObject({ GrandStrategy: 'Culture' });
    expect(await store.getMutableKnowledge('StrategyChanges', 3, 5)).toBeUndefined();
    expect(await store.getMutableKnowledge('StrategyChanges', 1, 3)).toBeUndefined();
    expect(await store.getMutableKnowledge('StrategyChanges', 3)).toMatchObject({ GrandStrategy: 'Diplomacy' });
  });
});

it('returns distinct IDs for independent timed records on the same turn', async () => {
  const first = await store.storeTimedKnowledge('GameEvents', { data: { Type: 'ScoutReport' } });
  const second = await store.storeTimedKnowledge('GameEvents', { data: { Type: 'SupplyReport' } });

  expect(first).not.toBe(second);
  expect(await store.getDatabase().selectFrom('GameEvents').select(['ID', 'Type', 'Turn'])
    .where('ID', 'in', [first, second]).orderBy('Type').execute()).toEqual([
    { ID: first, Type: 'ScoutReport', Turn: 10 },
    { ID: second, Type: 'SupplyReport', Turn: 10 },
  ]);
});

describe('ordinary event intake', () => {
  let client: Awaited<ReturnType<typeof connectNotificationClient>>;

  beforeEach(async () => {
    vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
    client = await connectNotificationClient();
  });

  afterEach(async () => {
    await client.close();
  });

  it('records a known event with readable enums and visibility, dropping invalid or uninformative input', async () => {
    const camp = { PlotX: 5, PlotY: 6, PlayerID: 1 };
    const flags = Array<number>(22).fill(0);
    flags[1] = 2;
    flags[3] = 1;
    await store.handleGameEvent(10_000_001, 'BarbariansCampCleared', camp, flags, { Plot: { TerrainType: 2 } });
    await store.handleGameEvent(10_000_002, 'NotARealEvent', camp);
    await store.handleGameEvent(10_000_003, 'BarbariansCampCleared', { ...camp, PlotX: 'invalid' });
    await store.handleGameEvent(10_000_004, 'BarbariansCampCleared', { ...camp, PlotY: -2147483647 });
    await store.handleGameEvent(10_000_005, 'TileRevealed', {
      PlotX: 5, PlotY: 6, PlayerID: 24, UnitID: 8, RevealedToTeamID: 24, RevealedByTeamID: 24, IsFirstDiscovery: 1,
    });
    await store.handleGameEvent(10_000_006, 'SetPopulation', { CityX: 5, CityY: 6, OldPopulation: 4, NewPopulation: 4 });

    expect(await readEvents(store.getDatabase())).toMatchObject([
      { ID: 10_000_001, Turn: 10, Type: 'BarbariansCampCleared', Player1: 2, Player3: 1, Player5: 0,
        Payload: { PlayerID: 1, PlotX: 5, PlotY: 6, Plot: { TerrainType: 'Desert' } } },
    ]);
    expect(await store.getMetadata('lastID')).toBe('10000001');
    await setImmediate();
    expect(client.notifications).toEqual([]);
  });

  it('remaps an unlocked ideology and ignores a locked branch', async () => {
    const ideology = { PlayerID: 1, BranchType: 9 };
    await store.handleGameEvent(10_000_004, 'IdeologyAdopted', ideology);
    await store.handleGameEvent(10_000_005, 'IdeologyAdopted', ideology, undefined, { BranchLocked: true });
    expect(await readEvents(store.getDatabase())).toMatchObject([
      { ID: 10_000_004, Type: 'PlayerAdoptPolicyBranch', Payload: { PlayerID: 1, BranchType: 9 } },
    ]);
  });

  it('stores and broadcasts each observer event only for true AsObserver', async () => {
    const events = [
      [10_000_010, 'DiplomacyPanelOpened', { CounterpartID: 3, Turn: 10 }],
      [10_000_012, 'DiplomacyChatMessage', { CounterpartID: 3, Turn: 10, Text: 'Hello.' }],
      [10_000_014, 'DiplomacyDealAction', { CounterpartID: 3, Turn: 10, Action: 'propose', Deal: { Items: [] } }],
      [10_000_016, 'DiplomacyTranscriptRequest', { CounterpartID: 3, Turn: 10, BeforeID: 99 }],
    ] as const;

    for (const [id, type, fields] of events) {
      await store.handleGameEvent(id - 1, type, { ...fields, PlayerID: 27, AsObserver: false });
      await store.handleGameEvent(id, type, { ...fields, PlayerID: 27, AsObserver: true, ExtraTransportField: { preserved: true } });
    }

    expect(await readEvents(store.getDatabase())).toMatchObject(events.map(([id, type, fields]) => ({
      ID: id, Type: type, Payload: { ...fields, PlayerID: 27, AsObserver: true, ExtraTransportField: { preserved: true } },
    })));
    await vi.waitFor(() => expect(client.notifications).toMatchObject(events.map(([id, type, fields]) => ({
      event: type, playerID: 27, turn: 10, latestID: id, data: { ...fields, AsObserver: true, ExtraTransportField: { preserved: true } },
    }))));
  });

  it('drops malformed proposals, counters, accepts, and rejects without notifying', async () => {
    const invalid = [
      { Action: 'propose' },
      { Action: 'counter', ProposalMessageID: 7 },
      { Action: 'counter', Deal: { Items: [] } },
      { Action: 'accept' },
      { Action: 'reject' },
    ];
    for (const [index, fields] of invalid.entries()) {
      await store.handleGameEvent(10_000_012 + index, 'DiplomacyDealAction', {
        PlayerID: 2, CounterpartID: 3, Turn: 10, ...fields,
      });
    }
    expect(await readEvents(store.getDatabase())).toEqual([]);
    await setImmediate();
    expect(client.notifications).toEqual([]);
  });

  it('records separate private military snapshots for human and AI seats at turn end', async () => {
    await seedPlayer(store, 1, { isHuman: 1 });
    await seedPlayer(store, 2, { isHuman: 0 });
    vi.mocked(LuaFunction.prototype.execute).mockClear();
    /** A turn-end capture holding only the military report. */
    const capture = (count: number) => ({ snapshot: { MilitaryReport: [{}, {
      0: { ZoneID: 0, Territory: 'None', Dominance: 'None', Domain: 'None', Units: { Rome: { 1: count } } },
    }] } });

    await store.handleGameEvent(10_000_020, 'PlayerDoneTurn', { PlayerID: 1, NextPlayerID: 2 }, undefined, undefined, capture(4));
    await store.handleGameEvent(10_000_021, 'PlayerDoneTurn', { PlayerID: 2, NextPlayerID: 3 }, undefined, undefined, capture(7));

    const zones = await store.getDatabase().selectFrom('TacticalZones').selectAll().orderBy('PlayerID').execute();
    expect(zones).toMatchObject([
      { ZoneID: 0, PlayerID: 1, Turn: 10, CheckpointEventID: 10_000_020, Player1: 2, Player2: 0 },
      { ZoneID: 0, PlayerID: 2, Turn: 10, CheckpointEventID: 10_000_021, Player1: 0, Player2: 2 },
    ]);
    expect(zones.map(zone => Object.values(zone.Units.Rome))).toEqual([[4], [7]]);
    // The capture replaces the live reads.
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it('tracks the active seat and notifies even when a turn-end read fails', async () => {
    const manager = new KnowledgeManager();
    // Use the in-memory store above and let a real manager track the active seat.
    vi.spyOn(manager, 'loadKnowledge').mockResolvedValue();
    vi.spyOn(manager, 'getStore').mockReturnValue(store);
    vi.spyOn(knowledgeManager, 'updateActivePlayer').mockImplementation(manager.updateActivePlayer.bind(manager));
    vi.spyOn(gameDatabase, 'reloadMappings').mockResolvedValue();
    vi.spyOn(LuaFunction.prototype, 'register').mockResolvedValue(true);
    vi.mocked(LuaFunction.prototype.execute).mockImplementation(async function (this: LuaFunction) {
      if (this.name === 'getTableChecksums') {
        return { success: true, result: { tables: Object.fromEntries(enumMappingTables.map(([name]) => [name, { Count: 1, Checksum: 1 }])) } };
      }
      if (this.name === 'syncGameIdentity') {
        return { success: true, result: { gameId: 'turn-test', turn: 10, activePlayerId: 1 } };
      }
      throw new Error('bridge down');
    });

    const priorConnected = bridgeManager.listeners('connected');
    const priorEvents = bridgeManager.listeners('gameEvent');
    await manager.initialize();
    const listener = bridgeManager.listeners('gameEvent').find(current => !priorEvents.includes(current))!;
    try {
      await listener.call(bridgeManager, { type: 'dll_status', payload: { connected: true }, timestamp: '2026-01-01T00:00:00Z' });
      expect(manager.getActivePlayerId()).toBe(1);
      await store.handleGameEvent(10_000_019, 'PlayerDoTurn', { PlayerID: 5 });
      expect(manager.getActivePlayerId()).toBe(5);
      await store.handleGameEvent(10_000_020, 'PlayerDoneTurn', { PlayerID: 5, NextPlayerID: 2 });
      expect(manager.getActivePlayerId()).toBe(2);
      await vi.waitFor(() => expect(client.notifications.at(-1)).toMatchObject({
        event: 'PlayerDoneTurn', playerID: 5, turn: 10, latestID: 10_000_020,
      }));
    } finally {
      for (const current of bridgeManager.listeners('connected')) {
        if (!priorConnected.includes(current)) bridgeManager.off('connected', current);
      }
      bridgeManager.off('gameEvent', listener);
      await manager.shutdown();
    }
  });

  it('replaces the replayed ID and drops the old tail, keeping earlier events', async () => {
    /** Send a camp-clear event at the given replay position. */
    const clearCamp = (id: number, plotX: number) =>
      store.handleGameEvent(id, 'BarbariansCampCleared', { PlayerID: 1, PlotX: plotX, PlotY: 4 });
    await clearCamp(10_000_001, 5);
    await clearCamp(10_000_002, 6);
    await clearCamp(10_000_003, 7);
    expect((await readEvents(store.getDatabase())).map(row => row.ID)).toEqual([10_000_001, 10_000_002, 10_000_003]);

    store.setResyncing();
    await clearCamp(10_000_002, 8);

    expect(await readEvents(store.getDatabase())).toMatchObject([
      { ID: 10_000_001, Payload: { PlotX: 5 } },
      { ID: 10_000_002, Payload: { PlotX: 8 } },
    ]);
    expect(await store.getMetadata('lastID')).toBe('10000002');
  });

  it('records player, city, option and victory snapshots at barbarian turn end only', async () => {
    // With the summarized player's identity known, recording never asks the game
    await seedPlayer(store, 1);
    vi.mocked(LuaFunction.prototype.execute).mockClear();
    /** A round-end capture with one player, one city, one option set and victory progress. */
    const round = (population: number) => ({ snapshot: {
      PlayerSummaries: [{ Key: 1, Cities: 1, Population: population, Gold: 65, GoldPerTurn: 8, Technologies: 4 }],
      CityInformations: [{
        Key: 10, Owner: 'Augustus', Name: 'Rome', X: 3, Y: 4, Population: population,
        DefenseStrength: 10, HitPoints: 100, MaxHitPoints: 100,
        IsCapital: 1, IsPuppet: 0, IsOccupied: 0, IsCoastal: 0,
        FoodStored: 0, FoodPerTurn: 1, ProductionStored: 0, ProductionPerTurn: 1,
        GoldPerTurn: 1, SciencePerTurn: 1, CulturePerTurn: 1, FaithPerTurn: 0, TourismPerTurn: 0,
        HappinessDelta: 0, RazingTurns: 0, ResistanceTurns: 0, BuildingCount: 0,
        Wonders: [], ImportantBuildings: [], GreatWorkCount: 0, ProductionTurnsLeft: 0,
      }],
      PlayerOptions: [{ PlayerID: 1, Technologies: {}, Policies: {}, PolicyBranches: {}, EconomicStrategies: {},
        MilitaryStrategies: {}, FirstTenets: {}, FirstTenet: -1, Ideology: -1 }],
      VictoryProgress: [{
        DominationVictory: {}, ScienceVictory: { Contender: population }, CulturalVictory: {}, DiplomaticVictory: {},
      }],
    } });

    await store.handleGameEvent(10_000_025, 'PlayerDoneTurn', { PlayerID: 63, NextPlayerID: 1 }, undefined, undefined, round(5));
    expect(await store.getMutableKnowledge('PlayerSummaries', 1)).toMatchObject({ Population: 5, Turn: 10, CheckpointEventID: 10_000_025 });
    expect(await store.getMutableKnowledge('CityInformations', 10)).toMatchObject({ Name: 'Rome', Population: 5 });
    expect(await store.getMutableKnowledge('VictoryProgress', 0)).toMatchObject({ ScienceVictory: { Contender: 5 } });
    const options = () => store.getDatabase().selectFrom('PlayerOptions').select(['PlayerID', 'CheckpointEventID']).execute();
    expect(await options()).toEqual([{ PlayerID: 1, CheckpointEventID: 10_000_025 }]);

    // A civilization's turn end ignores round sections.
    await store.handleGameEvent(10_000_026, 'PlayerDoneTurn', { PlayerID: 1, NextPlayerID: 2 }, undefined, undefined, round(6));
    expect(await store.getMutableKnowledge('PlayerSummaries', 1)).toMatchObject({ Population: 5 });
    expect(await store.getMutableKnowledge('CityInformations', 10)).toMatchObject({ Population: 5 });
    expect(await store.getMutableKnowledge('VictoryProgress', 0)).toMatchObject({ ScienceVictory: { Contender: 5 } });
    expect(await options()).toHaveLength(1);

    await store.handleGameEvent(11_000_027, 'PlayerDoneTurn', { PlayerID: 63, NextPlayerID: 1 }, undefined, undefined, round(6));
    expect(await store.getMutableKnowledge('PlayerSummaries', 1)).toMatchObject({ Population: 6, Turn: 11, CheckpointEventID: 11_000_027 });
    expect(await store.getMutableKnowledge('CityInformations', 10)).toMatchObject({ Population: 6, Turn: 11 });
    expect(await store.getMutableKnowledge('VictoryProgress', 0)).toMatchObject({ ScienceVictory: { Contender: 6 } });
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });
});
