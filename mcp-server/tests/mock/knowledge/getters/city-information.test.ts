/** Exercise city collection at the Lua boundary with a real in-memory knowledge store. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { configureGameDatabase } from '../../../fixtures/game-database.js';
import { gameDatabase } from '../../../../src/server.js';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { getCityInformations } from '../../../../src/knowledge/getters/city-information.js';
import { setupKnowledgeDatabase } from '../../../../src/knowledge/schema/setup.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';

let store: KnowledgeStore;

beforeEach(async () => {
  store = await setupStore(10);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

/** Stub the Lua boundary to return a canned cities array. */
function mockLua(result: unknown, success = true) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success, result } as any);
}

/** A complete CityInformations row (all notNull columns) keyed by Key. */
function city(key: number, over: Record<string, unknown> = {}) {
  return {
    Key: key,
    Owner: `Leader${key}`,
    Name: `City${key}`,
    X: 1, Y: 2,
    Population: 5,
    MajorityReligion: null,
    DefenseStrength: 10,
    HitPoints: 100, MaxHitPoints: 100,
    IsCapital: 0, IsPuppet: 0, IsOccupied: 0, IsCoastal: 0,
    FoodStored: 0, FoodPerTurn: 1,
    ProductionStored: 0, ProductionPerTurn: 1,
    GoldPerTurn: 1, SciencePerTurn: 1, CulturePerTurn: 1, FaithPerTurn: 0,
    TourismPerTurn: 0, HappinessDelta: 0,
    RazingTurns: 0, ResistanceTurns: 0,
    BuildingCount: 3,
    Wonders: [],
    ImportantBuildings: [],
    GreatWorkCount: 0,
    CurrentProduction: null,
    ProductionTurnsLeft: 0,
    ...over,
  };
}

describe('getCityInformations', () => {
  it('should return no snapshots and save nothing after a failed or empty Lua read', async () => {
    mockLua([city(10)], false);
    expect(await getCityInformations()).toEqual([]);

    mockLua({});
    expect(await getCityInformations()).toEqual([]);
    expect(await store.getMutableKnowledgeHistory('CityInformations', 10)).toEqual([]);
  });

  it('should keep separate visible city rows and retain history for a changed city', async () => {
    mockLua([city(10, { Player0: 2, Player1: 0 }), city(11, { Player0: 2, Player1: 0 })]);
    expect(await getCityInformations()).toMatchObject([
      { Key: 10, Name: 'City10', Population: 5, HitPoints: 100 },
      { Key: 11, Name: 'City11', Population: 5, HitPoints: 100 },
    ]);
    expect(await store.getMutableKnowledge('CityInformations', 11, 0))
      .toMatchObject({ Key: 11, Name: 'City11', Population: 5 });
    expect(await store.getMutableKnowledge('CityInformations', 11, 1)).toBeUndefined();

    mockLua([city(10, { Population: 6, Player0: 2, Player1: 0 })]);
    await getCityInformations();
    expect(await store.getMutableKnowledge('CityInformations', 10, 0))
      .toMatchObject({ Key: 10, Population: 6 });
    expect(await store.getMutableKnowledgeHistory('CityInformations', 10, 0)).toMatchObject([
      { Population: 6 },
      { Population: 5 },
    ]);
  });

  it('keeps Chinese and Korean buildings after each verified generation change', async () => {
    const cleanup = await configureGameDatabase(gameDatabase, 'en_US');
    let generation = gameDatabase.getGeneration();
    vi.spyOn(gameDatabase, 'getGeneration').mockImplementation(() => generation);
    try {
      mockLua([city(10, { ImportantBuildings: ['Library'] })]);
      expect((await getCityInformations())[0].ImportantBuildings).toEqual(['Library']);
      for (const [language, library] of [['zh_CN', '\u56fe\u4e66\u9986'], ['ko_KR', '\ub3c4\uc11c\uad00']]) {
        gameDatabase.setLanguage(language);
        generation++;
        mockLua([city(10, { ImportantBuildings: [library] })]);
        expect((await getCityInformations())[0].ImportantBuildings).toEqual([library]);
      }
    } finally {
      await cleanup();
    }
  });

  it('round-trips recorded unhappiness causes, including an all-zero reading', async () => {
    mockLua([
      city(10, { UnhappinessSources: { Culture: 3, Distress: 1 } }),
      city(11, { UnhappinessSources: {} }),
      city(12),
    ]);

    await getCityInformations();

    expect((await store.getMutableKnowledge('CityInformations', 10))?.UnhappinessSources)
      .toEqual({ Culture: 3, Distress: 1 });
    expect((await store.getMutableKnowledge('CityInformations', 11))?.UnhappinessSources).toEqual({});
    expect((await store.getMutableKnowledge('CityInformations', 12))?.UnhappinessSources).toBeNull();
  });

  it('keeps old city history and resumes recording owner fields when writable setup upgrades the schema', async () => {
    const db = store.getDatabase();
    await db.schema.alterTable('CityInformations').dropColumn('UnhappinessSources').execute();
    for (const field of ['MajorOwnerID', 'CapitalLink', 'FullBlockade'])
      await db.schema.alterTable('CityInformations').dropColumn(field).execute();
    mockLua([city(10)]);
    await getCityInformations();
    await setupKnowledgeDatabase(db);

    mockLua([city(10, { UnhappinessSources: { Culture: 2 }, MajorOwnerID: 0, CapitalLink: 'Connected', FullBlockade: 0 })]);
    await getCityInformations();
    expect(await store.getMutableKnowledgeHistory('CityInformations', 10)).toMatchObject([
      { Version: 2, UnhappinessSources: { Culture: 2 }, MajorOwnerID: 0, CapitalLink: 'Connected', FullBlockade: 0 },
      { Version: 1, UnhappinessSources: null, MajorOwnerID: null, CapitalLink: null, FullBlockade: null },
    ]);
  });
});
