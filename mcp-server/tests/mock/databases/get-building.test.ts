/** Building summaries and requirements as returned to MCP callers. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import type { DB } from '../../../src/database/database.js';
import { bridgeManager, gameDatabase } from '../../../src/server.js';
import createGetBuildingTool from '../../../src/tools/databases/get-building.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';

// Keep the rules and localization code real without starting the Bridge Service client.
vi.mock('../../../src/server.js', async () => {
  const { DatabaseManager } = await import('../../../src/database/manager.js');
  return {
    gameDatabase: new DatabaseManager(),
    bridgeManager: { callLuaFunction: vi.fn() },
    knowledgeManager: { runAdmitted: (run: () => unknown) => run() }
  };
});

describe('get-building', () => {
  let client: ToolClient;

  beforeAll(async () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE Buildings (Type TEXT, Description TEXT, Help TEXT, Strategy TEXT,
        Cost INTEGER, PrereqTech TEXT, BuildingClass TEXT, Happiness INTEGER,
        Defense INTEGER, ExtraCityHitPoints INTEGER, GoldMaintenance INTEGER);
      CREATE TABLE BuildingClasses (Type TEXT, Description TEXT, DefaultBuilding TEXT, MaxPlayerInstances INTEGER, MaxGlobalInstances INTEGER);
      CREATE TABLE Building_ClassesNeededInCity (BuildingType TEXT, BuildingClassType TEXT);
      CREATE TABLE Technologies (Type TEXT, Description TEXT, Era TEXT);
      CREATE TABLE Civilization_BuildingClassOverrides (BuildingType TEXT, CivilizationType TEXT);
      CREATE TABLE Civilizations (Type TEXT, ShortDescription TEXT);
      CREATE TABLE Eras (Type TEXT);
      CREATE TABLE Corporations (Description TEXT, HeadquartersBuildingClass TEXT, OfficeBuildingClass TEXT, FranchiseBuildingClass TEXT);
      CREATE TABLE Belief_BuildingClassFaithPurchase (BeliefType TEXT, BuildingClassType TEXT);
      CREATE TABLE Beliefs (Type TEXT, ShortDescription TEXT);
      CREATE TABLE LocalizedText (Language TEXT, Tag TEXT, Text TEXT);
      INSERT INTO BuildingClasses VALUES
        ('CLASS_TEMPLE', 'Temple', 'BUILDING_TEMPLE', -1, -1),
        ('CLASS_STEEL_HQ', 'Steel Works', 'BUILDING_STEEL_HEADQUARTERS', -1, -1),
        ('CLASS_STEEL_OFFICE', 'Steel Office', 'BUILDING_STEEL_OFFICE', -1, -1),
        ('CLASS_MONUMENT', 'Monument', 'BUILDING_MONUMENT', -1, -1);
      INSERT INTO Buildings VALUES
        ('BUILDING_TEMPLE', 'Temple', 'Existing help', NULL, 100, NULL, 'CLASS_TEMPLE', 0, 0, 0, 2),
        ('BUILDING_MAYA_PYRAMID', 'Pyramid', NULL, NULL, 100, NULL, 'CLASS_TEMPLE', 0, 0, 0, 2),
        ('BUILDING_STEEL_HEADQUARTERS', 'Steel Works', NULL, NULL, 200, NULL, 'CLASS_STEEL_HQ', 0, 0, 0, 4),
        ('BUILDING_STEEL_OFFICE', 'Steel Office', NULL, NULL, 100, NULL, 'CLASS_STEEL_OFFICE', 0, 0, 0, 1),
        ('BUILDING_MONUMENT', 'Monument', NULL, NULL, 65, NULL, 'CLASS_MONUMENT', 1, 0, 0, 0);
      INSERT INTO Building_ClassesNeededInCity VALUES ('BUILDING_TEMPLE', 'CLASS_MONUMENT');
      INSERT INTO Civilizations VALUES ('CIVILIZATION_MAYA', 'Maya');
      INSERT INTO Civilization_BuildingClassOverrides VALUES ('BUILDING_MAYA_PYRAMID', 'CIVILIZATION_MAYA');
      INSERT INTO Corporations VALUES ('Steel', 'CLASS_STEEL_HQ', 'CLASS_STEEL_OFFICE', 'CLASS_STEEL_FRANCHISE');
      INSERT INTO Beliefs VALUES ('BELIEF_SKY_GOD', 'God of the Open Sky'), ('BELIEF_HARVEST_GOD', 'God of the Harvest');
      INSERT INTO Belief_BuildingClassFaithPurchase VALUES
        ('BELIEF_SKY_GOD', 'CLASS_TEMPLE'), ('BELIEF_HARVEST_GOD', 'CLASS_TEMPLE');
      PRAGMA query_only = ON;
    `);
    const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
    // The seed supplies the rules and already localized text.
    Object.assign(gameDatabase, { localizationDb: db });
    vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(db);
    vi.mocked(bridgeManager.callLuaFunction).mockResolvedValue({ success: true, result: {} });
    client = await connectToolClient(createGetBuildingTool());
  });

  afterAll(async () => {
    await client?.close();
    await gameDatabase.close();
    vi.restoreAllMocks();
  });

  /** Read one building's expanded report. */
  async function report(name: string) {
    const result = await client.call({ Search: name });
    expect(result.Count).toBe(1);
    return result.Items[0];
  }

  it('should list buildings with and without help text', async () => {
    const result = await client.call({});

    expect(result.Count).toBe(5);
    expect(result.Items).toEqual(expect.arrayContaining([
      expect.objectContaining({ Type: 'BUILDING_TEMPLE', Help: 'Existing help' }),
      expect.objectContaining({ Type: 'BUILDING_MONUMENT', Help: '' }),
    ]));
  });

  describe('full reports', () => {
    it('should name the standard building only for a unique replacement', async () => {
      expect(await report('Pyramid')).toMatchObject({ UniqueOf: 'Maya', Replaces: 'Temple' });
      expect(await report('Temple')).toMatchObject({
        Replaces: null, Cost: 100, Maintenance: 2, PrereqBuildings: ['Monument'],
      });
    });

    it('should name the same corporation for its headquarters and office', async () => {
      expect(await report('Steel Works')).toMatchObject({ Corporation: 'Steel' });
      expect(await report('Steel Office')).toMatchObject({ Corporation: 'Steel' });
    });

    it('should list faith-purchase beliefs only for eligible buildings', async () => {
      const temple = await report('Temple');
      expect([...temple.UnlockedByBeliefs].sort()).toEqual(['God of the Harvest', 'God of the Open Sky']);
      expect(await report('Monument')).toMatchObject({ Corporation: null, UnlockedByBeliefs: [] });
    });
  });
});
