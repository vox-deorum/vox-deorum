import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import { describe, expect, it } from 'vitest';
import type { DB } from '../../src/database/database.js';
import {
  buildNewspaperGameCatalog, needsNewspaperGameCatalog, newspaperGameCatalogVersion, parseNewspaperGameCatalog,
} from '../../src/newspaper/evidence/game-catalog.js';

describe('newspaper game catalog', () => {
  const legacy = { units: {}, buildings: {}, improvements: {} };
  const saved = { ...legacy, version: newspaperGameCatalogVersion, language: 'en_US', gameLanguage: 'it_IT' };

  it('rebuilds missing, unreadable, and older catalogs', () => {
    for (const stale of [
      undefined,
      '{bad JSON',
      JSON.stringify(legacy),
      JSON.stringify({ ...saved, version: saved.version - 1 }),
      JSON.stringify({ ...saved, units: null }),
    ]) expect(needsNewspaperGameCatalog(stale)).toBe(true);
    expect(parseNewspaperGameCatalog(JSON.stringify(legacy))).toEqual(legacy);
  });

  it('keeps current and newer catalogs regardless of label language', () => {
    for (const reusable of [
      saved,
      { ...saved, language: 'de_DE' },
      { ...saved, gameLanguage: 'fr_FR' },
      { ...saved, version: saved.version + 1 },
    ]) expect(needsNewspaperGameCatalog(JSON.stringify(reusable))).toBe(false);
  });

  it('drops unrecognized categories and malformed entries without losing the rest of the catalog', () => {
    const value = JSON.stringify({
      ...saved,
      units: { Scout: { category: 'land' }, Drone: { category: 'unmanned' }, Archer: { category: 'land', civilizations: 'Civ0' } },
      buildings: { 'Coffee House': ['Civ0'], Shrine: null },
      improvements: { Moai: ['Civ1'], Farm: [1] },
    });

    expect(parseNewspaperGameCatalog(value)).toEqual({
      ...saved,
      units: { Scout: { category: 'land' } },
      buildings: { 'Coffee House': ['Civ0'] },
      improvements: { Moai: ['Civ1'] },
    });
    expect(needsNewspaperGameCatalog(value)).toBe(false);
  });

  it('classifies replacements and honors direct civilization requirements', async () => {
    const sqlite = new Database(':memory:');
    const db = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
    try {
      sqlite.exec(`
        CREATE TABLE Units (Type TEXT, Description TEXT, Domain TEXT, Combat INTEGER, RangedCombat INTEGER,
          NukeDamageLevel INTEGER, Trade INTEGER, Found INTEGER, FoundAbroad INTEGER, FoundReligion INTEGER,
          SpreadReligion INTEGER, RemoveHeresy INTEGER, WorkRate INTEGER, DefaultUnitAI TEXT, Special TEXT);
        INSERT INTO Units (Type, Description, Domain, Combat, RangedCombat, NukeDamageLevel, DefaultUnitAI, Special) VALUES
          ('UNIT_ARCHER', 'Archer', 'DOMAIN_LAND', 5, 8, -1, NULL, NULL),
          ('UNIT_BOWMAN', 'TXT_KEY_BOWMAN', 'DOMAIN_LAND', 5, 9, -1, NULL, NULL),
          ('UNIT_NUKE', 'Atomic Bomb', 'DOMAIN_AIR', 0, 0, 1, NULL, 'SPECIALUNIT_MISSILE'),
          ('UNIT_MISSILE', 'Guided Missile', 'DOMAIN_AIR', 0, 65, -1, NULL, 'SPECIALUNIT_MISSILE'),
          ('UNIT_BOAT', 'Work Boat', 'DOMAIN_SEA', 0, 0, -1, 'UNITAI_WORKER_SEA', NULL),
          ('UNIT_AMBIGUOUS', 'Archer', 'DOMAIN_AIR', 0, 10, -1, NULL, NULL),
          ('UNIT_BARBARIAN_ARCHER', 'Barbarian Archer', 'DOMAIN_LAND', 4, 7, -1, NULL, NULL),
          ('UNIT_TRIREME', 'Trireme', 'DOMAIN_SEA', 10, 0, -1, NULL, NULL);
        CREATE TABLE UnitClasses (Type TEXT, DefaultUnit TEXT);
        INSERT INTO UnitClasses VALUES ('CLASS_ARCHER', 'UNIT_ARCHER'), ('CLASS_BOAT', 'UNIT_BOAT');
        CREATE TABLE Civilization_UnitClassOverrides (CivilizationType TEXT, UnitClassType TEXT, UnitType TEXT);
        INSERT INTO Civilization_UnitClassOverrides VALUES
          ('CIV_FIXTURE', 'CLASS_ARCHER', 'UNIT_BOWMAN'), ('CIV_FIXTURE', 'CLASS_BOAT', 'UNIT_BOAT'),
          ('CIVILIZATION_BARBARIAN', 'CLASS_ARCHER', 'UNIT_BARBARIAN_ARCHER'),
          ('CIVILIZATION_MINOR', 'CLASS_BOAT', 'UNIT_TRIREME');
        CREATE TABLE Buildings (Type TEXT, Description TEXT, CivilizationRequired TEXT);
        INSERT INTO Buildings VALUES
          ('BUILDING_MILL', 'Mill', NULL), ('BUILDING_WINDMILL', 'Windmill', NULL),
          ('BUILDING_WEST_POINT', 'West Point', 'CIV_FIXTURE'),
          ('BUILDING_ARMORY', 'Armory', 'CIV_SECOND'), ('BUILDING_BARRACKS', 'Barracks', NULL);
        CREATE TABLE BuildingClasses (Type TEXT, DefaultBuilding TEXT);
        INSERT INTO BuildingClasses VALUES
          ('CLASS_MILL', 'BUILDING_MILL'), ('CLASS_ARMORY', 'BUILDING_BARRACKS'),
          ('CLASS_WEST_POINT', 'BUILDING_WEST_POINT');
        CREATE TABLE Civilization_BuildingClassOverrides (CivilizationType TEXT, BuildingClassType TEXT, BuildingType TEXT);
        INSERT INTO Civilization_BuildingClassOverrides VALUES
          ('CIV_FIXTURE', 'CLASS_MILL', 'BUILDING_WINDMILL'),
          ('CIV_FIXTURE', 'CLASS_ARMORY', 'BUILDING_ARMORY');
        CREATE TABLE Improvements (Type TEXT, Description TEXT, SpecificCivRequired INTEGER, CivilizationType TEXT);
        INSERT INTO Improvements VALUES ('IMPROVEMENT_TERRACE', 'Terrace Farm', 1, 'CIV_FIXTURE'),
          ('IMPROVEMENT_MINE', 'Mine', 0, 'CIV_FIXTURE');
        CREATE TABLE Civilizations (Type TEXT, ShortDescription TEXT);
        INSERT INTO Civilizations VALUES
          ('CIV_FIXTURE', 'TXT_KEY_CIV_FIXTURE'), ('CIV_SECOND', 'TXT_KEY_CIV_SECOND'),
          ('CIVILIZATION_BARBARIAN', 'TXT_KEY_CIV_BARBARIAN'),
          ('CIVILIZATION_MINOR', 'TXT_KEY_CIV_MINOR');
      `);
      const labels: Record<string, string> = { TXT_KEY_BOWMAN: 'Bowman' };
      const gameLabels: Record<string, string> = {
        TXT_KEY_CIV_FIXTURE: 'Fixture Empire', TXT_KEY_CIV_SECOND: 'Second Empire',
        TXT_KEY_CIV_BARBARIAN: 'Barbarians', TXT_KEY_CIV_MINOR: 'City-States',
      };
      const catalog = await buildNewspaperGameCatalog({
        getDatabase: () => db,
        // The database manager replaces text tags with the recorded language's labels.
        localizeObjects: async (rows, _depth, language) => rows.map(row => Object.fromEntries(
          Object.entries(row).map(([key, value]) => [key, (language === 'it_IT' ? gameLabels : labels)[value] ?? value]))) as typeof rows,
      }, 'it_IT');
      expect(catalog.units).toMatchObject({
        Bowman: { category: 'land', civilizations: ['Fixture Empire'] },
        'Atomic Bomb': { category: 'nuclear' },
        'Guided Missile': { category: 'missile' },
        'Work Boat': { category: 'worker' },
      });
      expect(catalog.units['Work Boat']).not.toHaveProperty('civilizations');
      expect(catalog.units['Barbarian Archer']).toEqual({ category: 'land' });
      expect(catalog.units.Trireme).toEqual({ category: 'naval' });
      expect(catalog.units).not.toHaveProperty('Archer');
      expect(catalog.buildings).toEqual({
        Windmill: ['Fixture Empire'],
        'West Point': ['Fixture Empire'],
        Armory: ['Second Empire'],
      });
      expect(catalog.improvements).toEqual({ 'Terrace Farm': ['Fixture Empire'] });
    } finally {
      await db.destroy();
    }
  });
});
