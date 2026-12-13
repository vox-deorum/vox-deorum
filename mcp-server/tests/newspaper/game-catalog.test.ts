import Database from 'better-sqlite3';
import { Kysely, SqliteDialect } from 'kysely';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LuaFunction } from '../../src/bridge/lua-function.js';
import type { DB } from '../../src/database/database.js';
import { enumMappingTables } from '../../src/database/manager.js';
import { KnowledgeManager } from '../../src/knowledge/manager.js';
import {
  buildNewspaperGameCatalog, needsNewspaperGameCatalog, newspaperGameCatalogKey, newspaperGameCatalogVersion, parseNewspaperGameCatalog,
} from '../../src/newspaper/evidence/game-catalog.js';
import { bridgeManager, gameDatabase } from '../../src/server.js';

/** Rules tables covering every catalog category, with expected outputs written out in the tests below. */
const rulesSql = `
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
  CREATE TABLE Buildings (Type TEXT, Description TEXT, CivilizationRequired TEXT, BuildingClass TEXT, IsCorporation INTEGER,
    IsDummy INTEGER, ShowInPedia INTEGER, Cost INTEGER);
  INSERT INTO Buildings VALUES
    ('BUILDING_MILL', 'Mill', NULL, 'CLASS_MILL', 0, 0, 1, 60),
    ('BUILDING_WINDMILL', 'Windmill', NULL, 'CLASS_MILL', 0, 0, 1, 60),
    ('BUILDING_WEST_POINT', 'West Point', 'CIV_FIXTURE', 'CLASS_WEST_POINT', 0, 0, 1, 400),
    ('BUILDING_ARMORY', 'Armory', 'CIV_SECOND', 'CLASS_ARMORY', 0, 0, 1, 60),
    ('BUILDING_BARRACKS', 'Barracks', NULL, 'CLASS_ARMORY', 0, 0, 1, 60),
    ('BUILDING_PETRA', 'TXT_KEY_PETRA', NULL, 'CLASS_PETRA', NULL, 0, 1, 400),
    ('BUILDING_TRADER_SIDS_HQ', 'Trader Sid''s Headquarters', NULL, 'CLASS_TRADER_SIDS_HQ', 1, 0, 1, 400),
    ('BUILDING_HIDDEN', 'Hidden', NULL, 'CLASS_WEST_POINT', 0, 0, 0, 400),
    ('BUILDING_DUMMY', 'Dummy', NULL, 'CLASS_WEST_POINT', 0, 1, 1, 400),
    ('BUILDING_FREE_HELPER', 'Free helper', NULL, 'CLASS_WEST_POINT', 0, 0, 1, -1),
    ('BUILDING_PALACE', 'Palace', NULL, 'BUILDINGCLASS_PALACE', 0, 0, 1, 400);
  CREATE TABLE BuildingClasses (Type TEXT, DefaultBuilding TEXT, MaxGlobalInstances INTEGER, MaxPlayerInstances INTEGER);
  INSERT INTO BuildingClasses VALUES
    ('CLASS_MILL', 'BUILDING_MILL', -1, -1), ('CLASS_ARMORY', 'BUILDING_BARRACKS', -1, -1),
    ('CLASS_WEST_POINT', 'BUILDING_WEST_POINT', -1, 1), ('CLASS_PETRA', 'BUILDING_PETRA', 1, -1),
    ('CLASS_TRADER_SIDS_HQ', 'BUILDING_TRADER_SIDS_HQ', 1, 1),
    ('BUILDINGCLASS_PALACE', 'BUILDING_PALACE', -1, 1);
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
  CREATE TABLE Beliefs (ID INTEGER, Description TEXT, ShortDescription TEXT);
  INSERT INTO Beliefs VALUES (12, 'Religious building purchase', 'TXT_KEY_PAGODAS');
  CREATE TABLE Eras (ID INTEGER, Description TEXT);
  INSERT INTO Eras VALUES (2, 'TXT_KEY_MEDIEVAL');
  CREATE TABLE Religions (ID INTEGER, Description TEXT);
  INSERT INTO Religions VALUES (5, 'Buddhism');
  CREATE TABLE Resources (ID INTEGER, Description TEXT);
  INSERT INTO Resources VALUES (8, 'Iron');
  CREATE TABLE Technologies (ID INTEGER, Description TEXT);
  INSERT INTO Technologies VALUES (9, 'Writing');
  CREATE TABLE Resolutions (ID INTEGER, Type TEXT, Description TEXT, ProposerDecision TEXT,
    ChangeLeagueHost INTEGER, DiplomaticVictory INTEGER);
  INSERT INTO Resolutions VALUES
    (2, 'RESOLUTION_OPEN_DOOR', 'TXT_KEY_OPEN_DOOR', 'RESOLUTION_DECISION_CITY_CSD', 0, 0),
    (4, 'RESOLUTION_HOST', 'Choose Host', 'RESOLUTION_DECISION_NONE', 1, 0),
    (7, 'RESOLUTION_RELIGION', 'World Religion', 'RESOLUTION_DECISION_RELIGION', 0, 0);
  CREATE TABLE CityEvents (ID INTEGER, Description TEXT);
  CREATE TABLE CityEventChoices (ID INTEGER, Type TEXT, Description TEXT, EventChance INTEGER, IsEspionageMission INTEGER,
    IsCounterSpyMission INTEGER, TriggerPlayerEventChoice TEXT);
  CREATE TABLE CityEventChoice_Notification (CityEventChoiceType TEXT, NotificationType TEXT,
    IsWorldEvent INTEGER, EspionageEvent INTEGER);
  CREATE TABLE Events (ID INTEGER, Description TEXT);
  CREATE TABLE EventChoices (ID INTEGER, Type TEXT, Description TEXT, EventChance INTEGER);
  CREATE TABLE EventChoice_Notification (EventChoiceType TEXT, NotificationType TEXT, IsWorldEvent INTEGER);
  INSERT INTO CityEvents VALUES (2, 'TXT_KEY_FLOOD');
  INSERT INTO CityEventChoices VALUES
    (2, 'REBUILD', 'Rebuild', 0, 0, 0, NULL), (3, 'EVACUATE', 'Evacuate', NULL, NULL, NULL, NULL),
    (4, 'INFILTRATE', 'Infiltrate', 50, 1, 0, 'REPATRIATE'), (5, 'COUNTERSPY', 'Counterspy', 0, 0, 1, NULL),
    (6, 'CLEAR_DEBRIS', 'Clear debris', 33, 0, 0, NULL);
  INSERT INTO CityEventChoice_Notification VALUES
    ('REBUILD', 'NOTIFICATION_EVENT', 0, 0), ('REBUILD', 'NOTIFICATION_EVENT', 1, 1),
    ('EVACUATE', 'NOTIFICATION_EVENT', 1, 0), ('INFILTRATE', 'NOTIFICATION_EVENT', 1, 0),
    ('COUNTERSPY', 'NOTIFICATION_EVENT', 1, 0), ('CLEAR_DEBRIS', 'NOTIFICATION_EVENT', 1, 0);
  INSERT INTO Events VALUES (2, 'Reform');
  INSERT INTO EventChoices VALUES (2, 'REORGANIZE', 'Reorganize', 0), (3, 'FESTIVAL', 'Festival', 0),
    (4, 'REPATRIATE', 'Repatriate', 50), (5, 'REFORM', 'Reform', 50);
  INSERT INTO EventChoice_Notification VALUES
    ('REORGANIZE', 'NOTIFICATION_EVENT', 0), ('FESTIVAL', 'NOTIFICATION_EVENT', 1),
    ('REPATRIATE', 'NOTIFICATION_EVENT', 1), ('REFORM', 'NOTIFICATION_EVENT', 1);
`;

/** Persisted catalog the fixture rules produce with untranslated labels, written out from the rules tables above. */
function expectRulesCatalog(catalog: Record<string, any>) {
  expect(catalog).toMatchObject({
    version: newspaperGameCatalogVersion, language: 'en_US', gameLanguage: 'en_US',
    units: { 'Atomic Bomb': { category: 'nuclear' }, 'Guided Missile': { category: 'missile' }, Trireme: { category: 'naval' } },
    buildings: { Windmill: ['TXT_KEY_CIV_FIXTURE'], Armory: ['TXT_KEY_CIV_SECOND'] },
    improvements: { 'Terrace Farm': ['TXT_KEY_CIV_FIXTURE'] },
    religions: { 5: 'Buddhism' }, resources: { 8: 'Iron' }, technologies: { 9: 'Writing' },
  });
}

/** Read the stored catalog text as saved, without the store's JSON decoding. */
async function savedCatalog(manager: KnowledgeManager): Promise<string> {
  const row = await manager.getStore().getDatabase().withoutPlugins().selectFrom('GameMetadata').select('Value')
    .where('Key', '=', newspaperGameCatalogKey).executeTakeFirstOrThrow();
  return row.Value;
}

const managers: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of managers.splice(0)) await cleanup();
  vi.restoreAllMocks();
});

/** Start a knowledge manager on a fixture rules DB and connect it to one game, through the DLL status events it listens for. */
async function connectedManager() {
  const sqlite = new Database(':memory:');
  sqlite.exec(rulesSql);
  const rules = new Kysely<DB>({ dialect: new SqliteDialect({ database: sqlite }) });
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'catalog-test-'));
  const tables = Object.fromEntries(enumMappingTables.map(([table]) => [table, { Count: 1, Checksum: 1 }]));
  vi.spyOn(gameDatabase, 'reloadMappings').mockResolvedValue();
  vi.spyOn(gameDatabase, 'getDatabase').mockReturnValue(rules as any);
  vi.spyOn(gameDatabase, 'getLanguage').mockReturnValue('en_US');
  vi.spyOn(gameDatabase, 'localizeObjects').mockImplementation(async rows => rows);
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  vi.spyOn(LuaFunction.prototype, 'register').mockResolvedValue(true);
  vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') return { success: true, result: { tables } };
    if (this.name === 'syncGameIdentity') return { success: true, result: { gameId: 'catalog-game', turn: 10, activePlayerId: 0 } };
    return { success: false };
  });
  const manager = new KnowledgeManager();
  (manager as any).config.databasePath = directory;
  const before = { connected: bridgeManager.listeners('connected'), events: bridgeManager.listeners('gameEvent') };
  await manager.initialize();
  const listener = bridgeManager.listeners('gameEvent').find(current => !before.events.includes(current))!;
  const dllStatus = (connected: boolean) => listener.call(bridgeManager, {
    timestamp: '2026-01-01T00:00:00Z', type: 'dll_status', payload: { connected } });
  const close = async () => {
    for (const current of bridgeManager.listeners('connected')) {
      if (!before.connected.includes(current)) bridgeManager.off('connected', current);
    }
    bridgeManager.off('gameEvent', listener);
    await manager.shutdown();
    await rules.destroy();
    await fs.rm(directory, { recursive: true, force: true });
  };
  managers.push(close);
  await dllStatus(true);
  return Object.assign(manager, {
    async reconnect() { await dllStatus(false); await dllStatus(true); },
    async close() { managers.splice(managers.indexOf(close), 1); await close(); },
  });
}

describe('newspaper game catalog', () => {
  const legacy = { units: {}, buildings: {}, improvements: {} };
  const saved = { ...legacy, version: newspaperGameCatalogVersion, language: 'en_US', gameLanguage: 'it_IT' };

  it.each([
    ['missing', undefined, true],
    ['unreadable', '{bad JSON', true],
    ['unversioned', JSON.stringify(legacy), true],
    ['older', JSON.stringify({ ...saved, version: saved.version - 1 }), true],
    ['malformed', JSON.stringify({ ...saved, units: null }), true],
    ['current', JSON.stringify(saved), false],
    ['other label language', JSON.stringify({ ...saved, language: 'de_DE' }), false],
    ['other game language', JSON.stringify({ ...saved, gameLanguage: 'fr_FR' }), false],
    ['newer', JSON.stringify({ ...saved, version: saved.version + 1 }), false],
  ])('on reconnect, rebuilds a %s saved catalog from the rules only when it is stale', async (_label, value, rebuilt) => {
    const manager = await connectedManager();
    try {
      const store = manager.getStore();
      if (value === undefined) await store.getDatabase().deleteFrom('GameMetadata').where('Key', '=', newspaperGameCatalogKey).execute();
      else await store.setMetadata(newspaperGameCatalogKey, value);
      await manager.reconnect();
      const persisted = await savedCatalog(manager);
      if (rebuilt) expectRulesCatalog(JSON.parse(persisted));
      else expect(persisted).toBe(value);
    } finally {
      await manager.close();
    }
  });

  it('saves a catalog built from the rules when a game loads', async () => {
    const manager = await connectedManager();
    try {
      expectRulesCatalog(JSON.parse(await savedCatalog(manager)));
    } finally {
      await manager.close();
    }
  });

  it('still reads an unversioned catalog it would rebuild', () => {
    expect(parseNewspaperGameCatalog(JSON.stringify(legacy))).toEqual(legacy);
  });

  it('withholds unscreened choices from a version 6 catalog when the rules DB cannot rebuild it', () => {
    const catalog = parseNewspaperGameCatalog(JSON.stringify({
      ...legacy, version: 6, cityEvents: { 2: 'Hurricane' }, cityEventChoices: { 6: 'Clear debris' },
      playerEventChoices: { 5: 'Reform' }, worldCityEventChoices: [6], worldPlayerEventChoices: [5]
    }));
    expect(catalog).toEqual({ ...legacy, version: 6, cityEvents: { 2: 'Hurricane' } });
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
      sqlite.exec(rulesSql);
      const labels: Record<string, string> = {
        TXT_KEY_BOWMAN: 'Bowman', TXT_KEY_PAGODAS: 'Pagodas', TXT_KEY_MEDIEVAL: 'Medieval',
        TXT_KEY_PETRA: 'Petra', TXT_KEY_OPEN_DOOR: 'Open Door', TXT_KEY_FLOOD: 'Flood'
      };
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
      expect(catalog).toMatchObject({
        beliefs: { 12: 'Pagodas' }, eras: { 2: 'Medieval' }, religions: { 5: 'Buddhism' },
        resources: { 8: 'Iron' }, technologies: { 9: 'Writing' }, wonders: ['Petra'], nationalWonders: ['West Point'],
        cityEvents: { 2: 'Flood' }, playerEvents: { 2: 'Reform' },
        worldCityEventChoices: [3], worldPlayerEventChoices: [3],
        chanceCityEventChoices: [6], chancePlayerEventChoices: [5],
        resolutionChoices: { 2: 'player', 'Open Door': 'player', 'Choose Host': 'enactPlayer', 'World Religion': 'other' }
      });
      expect(catalog.cityEventChoices).toEqual({ 2: 'Rebuild', 3: 'Evacuate', 6: 'Clear debris' });
      expect(catalog.playerEventChoices).toEqual({ 2: 'Reorganize', 3: 'Festival', 5: 'Reform' });
    } finally {
      await db.destroy();
    }
  });
});
