/** Verify the cache handshake and the event reports that consume its mappings. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { DatabaseManager, enumMappingTables, MappingMismatchError, tableChecksum } from '../../../src/database/manager.js';
import { enumMappings, retrieveEnumName, retrieveEnumValue } from '../../../src/knowledge/helpers/enum.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { gameDatabase } from '../../../src/server.js';
import createGetEventsTool from '../../../src/tools/knowledge/get-events.js';
import { logger } from '../../../src/utils/logger.js';
import { publishStoredEvents, setupStore } from '../helpers.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';

const documents = vi.hoisted(() => ({ path: '' }));
vi.mock('../../../src/utils/config.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/utils/config.js')>(),
  getDocumentsPath: async () => documents.path,
}));

// Live checksum transcript folded from the literal ID:Type; strings using the Lua protocol.
const checksums = {
  ...Object.fromEntries(enumMappingTables.map(([table]) => [table, { Count: 0, Checksum: 0 }])),
  Units: { Count: 2, Checksum: 1395812862 },
  Eras: { Count: 1, Checksum: 546057196 },
  Religions: { Count: 1, Checksum: 951668533 },
  Beliefs: { Count: 2, Checksum: 178207452 },
  GoodyHuts: tableChecksum([{ ID: 4, Type: 'GOODY_MAP' }]),
};
const swapped = { ...checksums, Units: { Count: 2, Checksum: 1122639766 } };

it('should match the Lua checksum of out-of-order rows with a null Type', () => {
  // Lua sorts these rows and hashes "5:;9:A;".
  expect(tableChecksum([{ ID: 9, Type: 'A' }, { ID: 5, Type: null }])).toEqual({ Count: 2, Checksum: 1509789255 });
});

/** Build one immutable generation of the two Civilization V cache files. */
function seedCache(root: string, swapIds = false, legalism = 'Ceremony') {
  const cache = path.join(root, 'My Games', "Sid Meier's Civilization 5", 'cache');
  fs.mkdirSync(cache, { recursive: true });
  new Database(path.join(cache, 'Civ5DebugDatabase.db')).exec(`
    ${enumMappingTables.map(([table]) => `CREATE TABLE ${table} (ID INTEGER, Type TEXT, Description TEXT);`).join('\n')}
    INSERT INTO Units VALUES (${swapIds ? 6 : 5}, 'UNIT_GREAT_SCIENTIST', 'TXT_KEY_SCIENTIST'),
      (${swapIds ? 5 : 6}, 'UNIT_GREAT_GENERAL', 'Great General');
    INSERT INTO Eras VALUES (3, 'ERA_RENAISSANCE', 'Renaissance Era');
    INSERT INTO Religions VALUES (2, 'RELIGION_BUDDHISM', 'Buddhism');
    INSERT INTO GoodyHuts VALUES (4, 'GOODY_MAP', 'TXT_KEY_GOODY_MAP');
    ALTER TABLE Beliefs ADD ShortDescription TEXT;
    INSERT INTO Beliefs VALUES
      (7, 'BELIEF_GOD_OF_WAR', '+2 Faith from Barracks.', 'God of War'),
      (8, 'BELIEF_EXAMPLE', '+1 Faith from Shrines.', 'Example Belief');
  `).close();
  new Database(path.join(cache, 'Localization-Merged.db')).exec(`
    CREATE TABLE LocalizedText (Language TEXT, Tag TEXT, Text TEXT);
    INSERT INTO LocalizedText VALUES ('en_US', 'TXT_KEY_POLICY_LEGALISM', '${legalism}'),
      ('en_US', 'TXT_KEY_SCIENTIST', 'Great Scientist'),
      ('de_DE', 'TXT_KEY_GOODY_MAP', 'Ihr entdeckt eine Karte!'),
      ('de_DE', 'TXT_KEY_SCIENTIST', 'Großer Wissenschaftler');
  `).close();
  return root;
}

describe('verified database mappings', () => {
  let directory: string, verified: string, stale: string, vanilla: string;
  let previousMappings: typeof enumMappings;

  beforeAll(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-db-mappings-'));
    verified = seedCache(path.join(directory, 'verified'));
    stale = seedCache(path.join(directory, 'swapped'), true, 'Legalism');
    vanilla = seedCache(path.join(directory, 'vanilla'), false, 'Legalism');
  });
  beforeEach(() => {
    documents.path = verified;
    previousMappings = { ...enumMappings };
  });
  afterEach(() => {
    for (const name of Object.keys(enumMappings)) delete enumMappings[name];
    Object.assign(enumMappings, previousMappings);
  });
  afterAll(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }));

  describe('database manager', () => {
    let manager: DatabaseManager;
    beforeEach(() => {
      manager = new DatabaseManager();
      manager.setLanguage('auto');
    });
    afterEach(() => manager.close());

    it('should recover when both cache files are replaced after opening', async () => {
      documents.path = stale;
      await manager.initialize();
      const oldRules = manager.getDatabase();
      const generation = manager.getGeneration();
      documents.path = verified;

      await manager.reloadMappings(checksums, 'de_DE');
      await expect(oldRules.selectFrom('Units').select('ID').execute()).rejects.toThrow();
      expect(await manager.localize('TXT_KEY_POLICY_LEGALISM')).toBe('Ceremony');
      expect([manager.getLanguage(), manager.getGeneration()]).toEqual(['de_DE', generation + 1]);
      expect(retrieveEnumName('UnitType', 5)).toBe('Großer Wissenschaftler');
      expect(retrieveEnumValue('UnitType', 'Großer Wissenschaftler')).toBe(5);
      expect(retrieveEnumValue('UnitType', 'None')).toBe(-1);
    });

    it('should reject a same-count ID swap when the replacement cache is still stale', async () => {
      // Consumers look up these names independently of the cache table configuration.
      const mappingNames = [
        'CityStrategy', 'EconomicStrategy', 'MilitaryStrategy', 'GrandStrategy', 'ImprovementType',
        'BuildType', 'BuildingType', 'BuildingClass', 'ProjectType', 'SpecialistType', 'GreatWorkType',
        'BeliefType', 'GoodyType', 'BranchType', 'ResolutionType', 'UnitType', 'UnitClass', 'TechID',
        'Era', 'PolicyID', 'ResourceType', 'ReligionID', 'FeatureType', 'PromotionType', 'VictoryType',
        'GreatPersonType', 'BeliefName', 'ReformationBelief', 'GoodyKey',
      ];
      await manager.initialize();
      await manager.reloadMappings(checksums, 'de_DE');
      for (const name of mappingNames) expect(enumMappings).toHaveProperty(name);
      const generation = manager.getGeneration();
      const oldRules = manager.getDatabase();
      documents.path = vanilla; // The replacement still has the old unit IDs.
      await expect(manager.reloadMappings(swapped, 'en_US')).rejects.toBeInstanceOf(MappingMismatchError);

      await expect(oldRules.selectFrom('Units').select('ID').execute()).rejects.toThrow();
      expect(await manager.localize('TXT_KEY_POLICY_LEGALISM')).toBe('Legalism');
      expect([manager.getLanguage(), manager.getGeneration()]).toEqual(['de_DE', generation]);
      for (const name of mappingNames) expect(enumMappings).not.toHaveProperty(name);
      expect(retrieveEnumName('CaptureType', 0)).toBe('Combat');
    });

    it('should publish an automatic locale only after verifying the English cache text', async () => {
      await manager.initialize();
      const generation = manager.getGeneration();
      await manager.reloadMappings(checksums, 'de_DE');
      expect([manager.getLanguage(), manager.getGeneration()]).toEqual(['de_DE', generation + 1]);
      expect(retrieveEnumName('GreatPersonType', 5)).toBe('Großer Wissenschaftler');

      await manager.close();
      documents.path = vanilla;
      await manager.initialize();
      await expect(manager.reloadMappings(checksums, 'en_US')).rejects.toBeInstanceOf(MappingMismatchError);
      expect([manager.getLanguage(), manager.getGeneration()]).toEqual(['de_DE', generation + 1]);
      expect(enumMappings).not.toHaveProperty('GreatPersonType');

      documents.path = verified;
      await manager.reloadMappings(checksums);
      expect([manager.getLanguage(), manager.getGeneration()]).toEqual(['en_US', generation + 2]);
      expect(retrieveEnumName('GreatPersonType', 5)).toBe('Great Scientist');
    });

    it('should retain an explicit language for differing and absent game locales', async () => {
      const records = vi.spyOn(logger, 'write');
      try {
        manager.setLanguage('de_DE');
        await manager.initialize();
        await manager.reloadMappings(checksums, 'en_US');
        expect(records).toHaveBeenCalledWith(expect.objectContaining({
          level: 'warn', context: 'DatabaseManager', language: 'de_DE', gameLanguage: 'en_US',
        }));
        expect(manager.getLanguage()).toBe('de_DE');
        await manager.reloadMappings(checksums);
        expect(retrieveEnumName('UnitType', 5)).toBe('Großer Wissenschaftler');
        expect(manager.getLanguage()).toBe('de_DE');
      } finally {
        records.mockRestore();
      }
    });
  });

  describe('MCP event reports', () => {
    let store: KnowledgeStore;
    let client: ToolClient;
    beforeEach(async () => {
      gameDatabase.setLanguage('auto');
      await gameDatabase.initialize();
      // The store asks for player data on startup; no live game is needed for these reports.
      vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
      store = await setupStore();
      publishStoredEvents(store);
      client = await connectToolClient(createGetEventsTool());
    });
    afterEach(async () => {
      await client?.close();
      await store?.close();
      await gameDatabase.close();
      vi.restoreAllMocks();
    });

    it('should report a Great Person and an era using their verified names', async () => {
      await gameDatabase.reloadMappings(checksums, 'de_DE');
      await store.storeGameEvent(1, 'GreatPersonExpended', { PlayerID: 1, UnitID: 8, GreatPersonType: 5 });
      await store.storeGameEvent(2, 'TeamSetEra', { TeamID: 1, NewEra: 3 });
      expect((await client.call({ Original: true })).events).toMatchObject([
        { Type: 'GreatPersonExpended', GreatPersonType: 'Großer Wissenschaftler', UnitID: 8 },
        { Type: 'TeamSetEra', NewEra: 'Renaissance Era' },
      ]);
    });

    it('keeps the ruins reward key alongside the localized notification', async () => {
      await gameDatabase.reloadMappings(checksums, 'de_DE');
      await store.storeGameEvent(1, 'GoodyHutReceivedBonus', { PlayerID: 1, UnitID: 8, GoodyType: 4, PlotX: 0, PlotY: 7 });
      expect((await client.call({ Original: true })).events).toMatchObject([
        { Type: 'GoodyHutReceivedBonus', GoodyType: 'Ihr entdeckt eine Karte!', GoodyKey: 'GOODY_MAP' },
      ]);
    });

    it('should report the different names and effects used by religion events', async () => {
      await gameDatabase.reloadMappings(checksums, 'en_US');
      await store.storeGameEvent(1, 'PantheonFounded', { PlayerID: 1, CityID: 8, ReligionType: 0, BeliefType: 7 });
      await store.storeGameEvent(2, 'ReligionFounded', {
        PlayerID: 1, HolyCityID: 6, ReligionID: 2,
        PantheonBelief: 7, FounderBelief1: 8, FounderBelief2: -1, FollowerBelief1: 7, FollowerBelief2: 8,
      });
      await store.storeGameEvent(3, 'ReligionEnhanced', { PlayerID: 1, ReligionID: 2, FirstEnhancerBelief: 8, SecondEnhancerBelief: 7 });
      await store.storeGameEvent(4, 'ReligionReformed', { PlayerID: 1, ReligionID: 2, ReformationBelief: 8 });
      await store.storeGameEvent(5, 'PlayerSecularizes', { PlayerID: 1, StateReligion: 2, IsSecularizing: true });
      expect((await client.call({ Original: true })).events).toMatchObject([
        { Type: 'PantheonFounded', BeliefName: 'God of War', BeliefType: '+2 Faith from Barracks.' },
        { Type: 'ReligionFounded', PantheonBelief: 'God of War', FounderBelief1: 'Example Belief', FounderBelief2: 'None',
          FollowerBelief1: 'God of War', FollowerBelief2: 'Example Belief' },
        { Type: 'ReligionEnhanced', FirstEnhancerBelief: 'Example Belief', SecondEnhancerBelief: 'God of War' },
        { Type: 'ReligionReformed', ReligionID: 'Buddhism', ReformationBelief: 'Example Belief' },
        { Type: 'PlayerSecularizes', StateReligion: 'Buddhism' },
      ]);
    });

    it('should report native trade domains without verifying game mappings', async () => {
      // Civ V DomainTypes assigns LAND = 2 and SEA = 0.
      await store.storeGameEvent(1, 'PlayerTradeRouteCompleted', { Domain: 2 });
      await store.storeGameEvent(2, 'PlayerPlunderedTradeRoute', { Domain: 0 });
      expect((await client.call({ Original: true })).events).toMatchObject([
        { Type: 'PlayerTradeRouteCompleted', Domain: 'Land' },
        { Type: 'PlayerPlunderedTradeRoute', Domain: 'Sea' },
      ]);
    });
  });
});
