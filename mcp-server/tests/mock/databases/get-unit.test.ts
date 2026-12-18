/** Civilopedia listings and unit reports as returned to MCP callers. */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import type { DB } from '../../../src/database/database.js';
import { bridgeManager, gameDatabase } from '../../../src/server.js';
import createGetUnitTool from '../../../src/tools/databases/get-unit.js';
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

describe('get-unit', () => {
  let client: ToolClient;

  beforeAll(async () => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE Units (Type TEXT, Description TEXT, Strategy TEXT, Combat INTEGER, RangedCombat INTEGER,
        Moves INTEGER, Cost INTEGER, PrereqTech TEXT, ObsoleteTech TEXT, Class TEXT, DefaultUnitAI TEXT,
        Range INTEGER, ExtraMaintenanceCost INTEGER, ShowInPedia INTEGER);
      CREATE TABLE UnitClasses (Type TEXT, DefaultUnit TEXT);
      CREATE TABLE Technologies (Type TEXT, Description TEXT, Era TEXT);
      CREATE TABLE Eras (Type TEXT);
      CREATE TABLE Civilization_UnitClassOverrides (UnitType TEXT, CivilizationType TEXT);
      CREATE TABLE Civilizations (Type TEXT, ShortDescription TEXT);
      CREATE TABLE Unit_ClassUpgrades (UnitType TEXT, UnitClassType TEXT);
      CREATE TABLE Unit_ResourceQuantityRequirements (UnitType TEXT, ResourceType TEXT, Cost INTEGER);
      CREATE TABLE Unit_FreePromotions (UnitType TEXT, PromotionType TEXT);
      CREATE TABLE UnitPromotions (Type TEXT, Description TEXT);
      CREATE TABLE Yields (ID INTEGER, IconString TEXT, Description TEXT);
      CREATE TABLE Resources (ID INTEGER, Type TEXT, Description TEXT, IconString TEXT);
      CREATE TABLE LocalizedText (Language TEXT, Tag TEXT, Text TEXT);
      INSERT INTO LocalizedText VALUES ('en_US', 'TXT_KEY_WARRIOR_NAME', 'Krieger'), ('en_US', 'TXT_KEY_RESOURCE_IRON', 'Iron');
      INSERT INTO Civilizations VALUES ('CIVILIZATION_AZTEC', 'Aztec'), ('CIVILIZATION_ROME', 'Rom'), ('CIVILIZATION_BARBARIAN', 'Barbaren');
      INSERT INTO UnitClasses VALUES ('CLASS_WARRIOR', 'UNIT_WARRIOR'), ('CLASS_SCOUT', NULL),
        ('CLASS_SPEARMAN', 'UNIT_SPEARMAN'), ('CLASS_PIKEMAN', 'UNIT_PIKEMAN');
      INSERT INTO Units VALUES
        ('UNIT_WARRIOR', 'TXT_KEY_WARRIOR_NAME', NULL, 8, 0, 2, 40, NULL, NULL, 'CLASS_WARRIOR', 'UNITAI_ATTACK', 0, 0, 1),
        ('UNIT_BARBARIAN_WARRIOR', 'TXT_KEY_WARRIOR_NAME', NULL, 8, 0, 2, 40, NULL, NULL, 'CLASS_WARRIOR', 'UNITAI_ATTACK', 0, 0, 1),
        ('UNIT_JAGUAR', 'Jaguar', NULL, 8, 0, 2, 40, NULL, NULL, 'CLASS_WARRIOR', 'UNITAI_ATTACK', 0, 0, 1),
        ('UNIT_LEGION', 'Legion', NULL, 17, 0, 2, 90, NULL, NULL, 'CLASS_WARRIOR', 'UNITAI_ATTACK', 0, 0, 1),
        ('UNIT_PATHFINDER', 'Pathfinder', NULL, 4, 0, 3, 30, NULL, NULL, 'CLASS_SCOUT', 'UNITAI_EXPLORE', 0, 0, 1),
        ('UNIT_HIDDEN_SCOUT', 'Hidden Scout', NULL, 4, 0, 3, 30, NULL, NULL, 'CLASS_SCOUT', 'UNITAI_EXPLORE', 0, 0, 0),
        ('UNIT_SPEARMAN', 'Spearman', NULL, 11, 0, 2, 56, NULL, NULL, 'CLASS_SPEARMAN', 'UNITAI_DEFENSE', 0, 0, 1),
        ('UNIT_LANDSKNECHT', 'Landsknecht', NULL, 16, 0, 2, 90, NULL, NULL, 'CLASS_PIKEMAN', 'UNITAI_DEFENSE', 0, 0, 1),
        ('UNIT_PIKEMAN', 'Pikeman', NULL, 16, 0, 2, 90, NULL, NULL, 'CLASS_PIKEMAN', 'UNITAI_DEFENSE', 0, 2, 1);
      INSERT INTO Civilization_UnitClassOverrides VALUES ('UNIT_JAGUAR', 'CIVILIZATION_AZTEC'),
        ('UNIT_PATHFINDER', 'CIVILIZATION_AZTEC'), ('UNIT_LEGION', 'CIVILIZATION_ROME'), ('UNIT_BARBARIAN_WARRIOR', 'CIVILIZATION_BARBARIAN');
      INSERT INTO Unit_ClassUpgrades VALUES ('UNIT_JAGUAR', 'CLASS_SPEARMAN'), ('UNIT_WARRIOR', 'CLASS_SPEARMAN'), ('UNIT_SPEARMAN', 'CLASS_PIKEMAN');
      INSERT INTO Resources VALUES (1, 'RESOURCE_IRON', 'TXT_KEY_RESOURCE_IRON', '[ICON_RES_IRON]');
      INSERT INTO Unit_ResourceQuantityRequirements VALUES ('UNIT_PIKEMAN', 'RESOURCE_IRON', 1);
      INSERT INTO UnitPromotions VALUES ('PROMOTION_FORMATION', 'Formation I');
      INSERT INTO Unit_FreePromotions VALUES ('UNIT_PIKEMAN', 'PROMOTION_FORMATION');
      PRAGMA query_only = ON;
    `);
    const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
    Object.assign(gameDatabase, { localizationDb: db });
    vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(db);
    vi.mocked(bridgeManager.callLuaFunction).mockResolvedValue({ success: true, result: {
      UNIT_WARRIOR: 'Basic melee unit', UNIT_JAGUAR: 'Aztec melee unit', UNIT_LEGION: 'Roman melee unit',
      UNIT_PATHFINDER: 'Scout', UNIT_SPEARMAN: 'Medieval melee unit',
      UNIT_LANDSKNECHT: 'Mercenary', UNIT_PIKEMAN: 'Anti-mounted unit',
    } });
    client = await connectToolClient(createGetUnitTool());
  });

  afterAll(async () => {
    await client?.close();
    await gameDatabase.close();
    vi.restoreAllMocks();
  });

  it('should list playable Civilopedia units and omit barbarian-only and hidden rows', async () => {
    const result = await client.call({});

    expect(result.Count).toBe(7);
    expect((result.Items as { Type: string }[]).map(item => item.Type).sort()).toEqual([
      'UNIT_JAGUAR', 'UNIT_LANDSKNECHT', 'UNIT_LEGION', 'UNIT_PATHFINDER', 'UNIT_PIKEMAN', 'UNIT_SPEARMAN', 'UNIT_WARRIOR',
    ]);
    expect(result.Items).toContainEqual(expect.objectContaining({ Type: 'UNIT_WARRIOR', Name: 'Krieger', UniqueOf: null }));
    expect(result.Items).toContainEqual(expect.objectContaining({ Type: 'UNIT_LEGION', UniqueOf: 'Rom' }));
  });

  describe('full reports', () => {
    let units: Record<string, { Type: string; RequiredResources: Record<string, number> }>;

    beforeAll(async () => {
      const result = await client.call({ Detailed: true });
      expect(result.Count).toBe(7);
      units = Object.fromEntries((result.Items as (typeof units)[string][]).map(item => [item.Type, item]));
    });

    it('should name the unit replaced by a unique unit when the class has a standard unit', () => {
      expect(units.UNIT_JAGUAR).toMatchObject({ UniqueOf: 'Aztec', Replaces: 'Krieger' });
      expect(units.UNIT_WARRIOR).toMatchObject({ UniqueOf: null, Replaces: null });
      expect(units.UNIT_PATHFINDER).toMatchObject({ UniqueOf: 'Aztec', Replaces: null });
    });

    it('should report standard upgrade paths, combat statistics, promotions and localized resources', () => {
      // Jaguar also upgrades to Spearman, and Landsknecht shares the Pikeman class.
      expect(units.UNIT_WARRIOR).toMatchObject({ UpgradedFrom: null, UpgradesTo: 'Spearman' });
      expect(units.UNIT_SPEARMAN).toMatchObject({ UpgradedFrom: 'Krieger', UpgradesTo: 'Pikeman' });
      expect(units.UNIT_PIKEMAN).toMatchObject({
        UpgradedFrom: 'Spearman', UpgradesTo: null, Combat: 16, Maintenance: 2, FreePromotions: ['Formation I'],
      });
      expect(units.UNIT_PIKEMAN.RequiredResources).toEqual({ Iron: 1 });
    });
  });
});
