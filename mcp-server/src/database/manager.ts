/**
 * DatabaseManager - Manages connections to Civilization V SQLite databases using Kysely
 * Provides structured access to game rules, units, buildings, technologies, and localized text
 */

import { Kysely, SqliteDialect, sql } from 'kysely';
import Database from 'better-sqlite3';
import { setTimeout } from 'node:timers/promises';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createLogger } from '../utils/logger.js';
import path from 'path';
import fs from 'fs/promises';
import { config, getDocumentsPath } from '../utils/config.js';
import type { DB as MainDB } from './database.js';
import type { DB as LocalizationDB } from './localization.js';
import { enumMappings } from '../knowledge/helpers/enum.js';
import * as changeCase from "change-case";
import { stripTags } from './helpers/localized.js';

const logger = createLogger('DatabaseManager');

// Vox Populi renames Legalism to Ceremony in its en_US text changes. The localization DB is a separate file from the
// main DB, so this rename tells us VP's text changes are in before names are read.
const voxPopuliRenamedTextTag = 'TXT_KEY_POLICY_LEGALISM';
const voxPopuliRenamedTextVanilla = 'Legalism';

// Modulus shared with lua/get-table-checksums.lua
const checksumModulus = 2147483647;

/** Row count and checksum of one game table, as computed by tableChecksum or lua/get-table-checksums.lua. */
export interface TableChecksum {
  Count: number;
  Checksum: number;
}

/** Thrown when the cache database does not match the live game, so its ID-to-name mappings would be wrong. */
export class MappingMismatchError extends Error {
  name = 'MappingMismatchError';
}

/** Thrown when the connected game names no headless host or its game data snapshot cannot be read. */
export class GameDataUnavailableError extends Error {
  name = 'GameDataUnavailableError';
}

/** The `VD-<UUID>` prefix a Windows standalone host gives its game, which names its snapshot folder. */
export const standaloneHostPattern = /^VD-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * Open a read-only Kysely reader. Destroying it waits until the query holding its single
 * connection finishes, so closing a snapshot never cuts off work already running on it.
 */
function openReader<T>(file: string): Kysely<T> {
  const dialect = new SqliteDialect({ database: async () => new Database(file, { readonly: true }) });
  const createDriver = dialect.createDriver.bind(dialect);
  dialect.createDriver = () => {
    const driver = createDriver();
    const destroy = driver.destroy.bind(driver);
    driver.destroy = async () => {
      const connection = await driver.acquireConnection();
      try {
        await destroy();
      } finally {
        await driver.releaseConnection(connection);
      }
    };
    return driver;
  };
  return new Kysely<T>({ dialect });
}

/**
 * Checksum the ID and Type of every row, matching lua/get-table-checksums.lua.
 * Rows are folded in ID order as one sequence, so the input order does not matter but swapped IDs do.
 */
export function tableChecksum(rows: ReadonlyArray<{ ID: unknown; Type: unknown }>): TableChecksum {
  const sorted = [...rows].sort((a, b) => Number(a.ID ?? -1) - Number(b.ID ?? -1));
  let checksum = 0;
  // A missing ID or Type counts as empty text, as it does in Lua
  for (const byte of Buffer.from(sorted.map(row => `${row.ID ?? ''}:${row.Type ?? ''};`).join(''), 'utf8')) {
    checksum = (checksum * 31 + byte) % checksumModulus;
  }
  return { Count: rows.length, Checksum: checksum };
}

/** Game tables read into enumMappings once a game connects, paired with the enum name each fills. */
export const enumMappingTables: ReadonlyArray<readonly [tableName: string, mappedName: string]> = [
  ['AICityStrategies', 'CityStrategy'],
  ['AIEconomicStrategies', 'EconomicStrategy'],
  ['AIMilitaryStrategies', 'MilitaryStrategy'],
  ['AIGrandStrategies', 'GrandStrategy'],
  ['Improvements', 'ImprovementType'],
  ['Builds', 'BuildType'],
  ['Buildings', 'BuildingType'],
  ['BuildingClasses', 'BuildingClass'],
  ['Projects', 'ProjectType'],
  ['Specialists', 'SpecialistType'],
  ['GreatWorks', 'GreatWorkType'],
  ['Beliefs', 'BeliefType'],
  ['GoodyHuts', 'GoodyType'],
  ['PolicyBranchTypes', 'BranchType'],
  ['Resolutions', 'ResolutionType'],
  ['Units', 'UnitType'],
  ['UnitClasses', 'UnitClass'],
  ['Technologies', 'TechID'],
  ['Eras', 'Era'],
  ['Policies', 'PolicyID'],
  ['Resources', 'ResourceType'],
  ['Religions', 'ReligionID'],
  ['Features', 'FeatureType'],
  ['UnitPromotions', 'PromotionType'],
  ['Victories', 'VictoryType'],
];

// Event fields whose names do not match the mapping they use.
const enumMappingAliases = {
  GreatPersonType: 'UnitType',
  PantheonBelief: 'BeliefName',
  FounderBelief1: 'BeliefName',
  FounderBelief2: 'BeliefName',
  FollowerBelief1: 'BeliefName',
  FollowerBelief2: 'BeliefName',
  FirstEnhancerBelief: 'BeliefName',
  SecondEnhancerBelief: 'BeliefName',
  ReformationBelief: 'BeliefName',
  StateReligion: 'ReligionID',
};

/** Remove database-backed mappings before installing the verified set for the current game. */
function clearDatabaseMappings(): void {
  for (const [, mappedName] of enumMappingTables) delete enumMappings[mappedName];
  for (const alias of Object.keys(enumMappingAliases)) delete enumMappings[alias];
  delete enumMappings.BeliefName;
  delete enumMappings.GoodyKey;
}

/** The gameplay and localization readers of one database folder, always used as a pair. */
interface Readers {
  folder: string;
  main: Kysely<MainDB>;
  text: Kysely<LocalizationDB>;
}

/** Close a reader pair after the queries running on it finish. */
async function closeReaders(readers?: Readers): Promise<void> {
  await readers?.main.destroy();
  await readers?.text.destroy();
}

/**
 * Manages SQLite database connections and queries for Civilization V using Kysely
 */
export class DatabaseManager {
  private mainDb?: Kysely<MainDB>;
  private localizationDb?: Kysely<LocalizationDB>;
  private requestedLanguage: string;
  private language: string;
  private initialized = false;
  // Bumped whenever the mappings are rebuilt for a verified game or a snapshot is released, so caches of database reads know to refresh
  private generation = 0;
  /** Root of headless games' snapshots. Unset, the server reads the desktop cache. */
  private readonly gameDataRoot?: string;
  /** The standalone host whose snapshot is bound, kept across a disconnect so a reconnect reopens it. */
  private host?: string;

  /** Host verified when the current headless snapshot was bound. */
  get hostPrefix(): string | undefined { return this.host; }
  /** A bound snapshot's readers, which serve no reads until the mapping check passes and publishes them. */
  private pending?: Readers;
  /** Bumped on retirement, so a binding or check that a disconnect overtook never publishes. */
  private binding = 0;
  /** External reads stop immediately on disconnect, before the ordered event queue drains. */
  private retiring = true;
  private readonly recordingReader = new AsyncLocalStorage<Kysely<MainDB>>();

  /**
   * Create a new DatabaseManager instance
   */
  constructor() {
    this.requestedLanguage = config.database?.language ?? 'auto';
    this.language = this.requestedLanguage === 'auto' ? 'en_US' : this.requestedLanguage;
    this.gameDataRoot = config.database?.gameDataPath;
  }

  /**
   * Initialize database connections. With game data snapshots, nothing opens until a game connects.
   */
  public async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    logger.info('Initializing DatabaseManager');
    if (this.gameDataRoot) {
      logger.info(`Game data opens when a headless game connects, from its snapshot under ${this.gameDataRoot}`);
      this.initialized = true;
      return;
    }

    // The owned service must be ready before a desktop game creates its cache.
    if (process.env.VD_OWNED_SERVICE) {
      this.initialized = true;
      return;
    }

    // Open the database files, retrying every 5 seconds until both exist.
    // Enum mappings are built later, once a game connects (see initializeMappings).
    for (;;) {
      try {
        await this.openConnections();
        break;
      } catch (error) {
        logger.error('Failed to load database, retrying in 5 seconds...', error);
        await setTimeout(5000);
      }
    }

    this.initialized = true;
  }

  /**
   * Resolve the paths of the main and localization databases: the bound host's snapshot, or the
   * Civ V cache folder without game data snapshots
   */
  private async getDatabasePaths(): Promise<{ mainDbPath: string; localizationDbPath: string }> {
    let folder: string;
    if (this.gameDataRoot) {
      if (!this.host) throw new GameDataUnavailableError('No headless game has connected yet.');
      folder = path.join(this.gameDataRoot, this.host);
    } else {
      folder = path.join(await getDocumentsPath(), 'My Games', 'Sid Meier\'s Civilization 5', 'cache');
    }
    return {
      mainDbPath: path.join(folder, 'Civ5DebugDatabase.db'),
      localizationDbPath: path.join(folder, 'Localization-Merged.db'),
    };
  }

  /**
   * Open fresh read-only connections to both databases and read from each, so a cache the game is
   * still writing fails here instead of on first use
   */
  private async openReaders(): Promise<Readers> {
    const { mainDbPath, localizationDbPath } = await this.getDatabasePaths();

    // Kysely opens the files through these factories on first use, and only closes handles it opened itself
    const readers = {
      folder: path.dirname(mainDbPath), main: openReader<MainDB>(mainDbPath), text: openReader<LocalizationDB>(localizationDbPath),
    };
    try {
      await sql`SELECT count(*) FROM sqlite_master`.execute(readers.main);
      await sql`SELECT count(*) FROM sqlite_master`.execute(readers.text);
    } catch (error) {
      await closeReaders(readers);
      throw error;
    }
    return readers;
  }

  /**
   * Open fresh read-only connections to both databases, then close any previous ones
   */
  private async openConnections(): Promise<void> {
    await this.publish(await this.openReaders());
  }

  /**
   * Serve reads from a reader pair, replacing the previous pair in one step, so no read sees one
   * folder's rules with another's text. The previous pair closes after its running queries.
   */
  private publish(readers: Readers): Promise<void> {
    const previous = this.published();
    this.mainDb = readers.main;
    this.localizationDb = readers.text;
    this.retiring = false;
    logger.info(`Connected to game databases at ${readers.folder}`);
    return closeReaders(previous);
  }

  /** The reader pair currently serving reads, if any. */
  private published(): Readers | undefined {
    if (!this.mainDb || !this.localizationDb) return undefined;
    return { folder: '', main: this.mainDb, text: this.localizationDb };
  }

  /** Whether the server reads each headless game's snapshot instead of the desktop cache. */
  public usesGameDataSnapshots(): boolean {
    return this.gameDataRoot !== undefined;
  }

  /**
   * Open the snapshot of the connected game's standalone host read-only. Its readers serve no reads
   * until {@link reloadMappings} verifies them against the live game. A different host also clears the
   * previous host, so a reconnect reopens only the snapshot of the game that is actually connected.
   * @param host - The live `VoxDeorumHost` value
   * @throws GameDataUnavailableError when the value is not a standalone host prefix, its snapshot cannot
   * be read, or the game disconnected while it opened
   */
  public async bindGameData(host: unknown): Promise<void> {
    const released = this.releaseGameData();
    const binding = this.binding;
    await released;
    if (binding !== this.binding) throw new GameDataUnavailableError('The game disconnected while its game data opened.');
    const valid = typeof host === 'string' && standaloneHostPattern.test(host);
    this.host = valid ? host : undefined;
    if (!valid) {
      throw new GameDataUnavailableError(`The connected game is not a headless Vox Deorum game (VoxDeorumHost is ${JSON.stringify(host) ?? 'nil'}). ` +
        'This MCP server reads only the game data of games started with --headless.');
    }
    const folder = path.join(this.gameDataRoot!, host);
    let readers: Readers;
    try {
      readers = await this.openReaders();
    } catch (error) {
      throw new GameDataUnavailableError(`Cannot read the game data of ${host} in ${folder}: ` +
        `${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (binding !== this.binding) {
      await closeReaders(readers);
      throw new GameDataUnavailableError(`The game of ${host} disconnected while its game data opened.`);
    }
    this.pending = readers;
  }

  /** Invalidate an in-flight binding and stop external reads, preserving readers for queued events. */
  public retireGameData(): void {
    if (!this.gameDataRoot) return;
    this.binding++;
    if (!this.retiring) this.generation++;
    this.retiring = true;
  }

  /** Let a previously verified event use its snapshot while it drains before the ordered release. */
  public recordWithGameData<T>(record: () => Promise<T>): Promise<T> {
    if (!this.mainDb) throw this.unavailable('Database');
    return this.recordingReader.run(this.mainDb, record);
  }

  /** Refuse new reads (including cached queries) until a headless connection's mapping check passes. */
  public assertGameDataReadable(): void {
    if (!this.gameDataRoot) return;
    const recording = this.recordingReader.getStore();
    if (!this.mainDb || (recording ? recording !== this.mainDb : this.retiring)) throw this.unavailable('Database');
  }

  /**
   * Stop serving the bound snapshot at once, and close its readers once the queries running on them
   * finish, so the host can delete the snapshot. The mappings and cached reads built from it are
   * dropped with it. Reads fail until the next binding passes its check, which may reopen the same host.
   */
  public async releaseGameData(): Promise<void> {
    if (!this.gameDataRoot) return;
    this.retireGameData();
    const published = this.published();
    const pending = this.pending;
    this.mainDb = undefined;
    this.localizationDb = undefined;
    this.pending = undefined;
    if (published) {
      clearDatabaseMappings();
    }
    await closeReaders(published);
    await closeReaders(pending);
  }

  /** Explain why no database is open: before initialize, or before a headless game binds its snapshot. */
  private unavailable(kind: string): Error {
    return this.gameDataRoot && this.initialized
      ? new GameDataUnavailableError(`${kind} is not available until a headless game connects.`)
      : new Error(`${kind} not initialized. Call initialize() first.`);
  }

  /**
   * Get localized text for a given key
   */
  public async localize(key: string, language: string = this.language): Promise<string> {
    this.assertGameDataReadable();
    if (!this.localizationDb) {
      throw this.unavailable('Localization database');
    }

    // Both lookups use the same file, even if a game switch publishes another one meanwhile
    const text = this.localizationDb;
    try {
      for (const current of language === 'en_US' ? [language] : [language, 'en_US']) {
        const result = await text
          .selectFrom('LocalizedText')
          .select('Text')
          .where('Language', '=', current)
          .where('Tag', '=', key)
          .executeTakeFirst();
        if (result?.Text != null) return result.Text;
      }
      return key;
    } catch (error) {
      logger.error('Localization lookup failed:', error);
      return key; // Return key as fallback
    }
  }

  /**
   * Convert TXT_KEY_* strings in results to localized text
   */
  public async localizeObject<T extends Record<any, any>>(result: T, language: string = this.language): Promise<T> {
    return (await this.localizeObjects([result], 0, language))[0];
  }

  /**
   * Convert TXT_KEY_* strings in results to localized text
   */
  public async localizeObjects<T extends Record<any, any>[]>(results: T, depth: number = 0, language: string = this.language): Promise<T> {
    this.assertGameDataReadable();
    if (!this.localizationDb) {
      throw this.unavailable('Localization database');
    }
    return this.localizeWith(this.localizationDb, results, depth, language);
  }

  /** Convert TXT_KEY_* strings in results to localized text from one localization database. */
  private async localizeWith<T extends Record<any, any>[]>(text: Kysely<LocalizationDB>, results: T, depth: number, language: string): Promise<T> {
    // Pattern to match TXT_KEY_* references, including those within strings
    const TXT_KEY_PATTERN = /\{(TXT_KEY_[A-Z_0-9]+)\}|(TXT_KEY_[A-Z_0-9]+)/g;

    // Recursively collect TXT_KEY_* values
    const collectTxtKeys = (obj: any, keys: Set<string>): void => {
      if (obj == null) return;

      for (const value of Array.isArray(obj) ? obj : Object.values(obj)) {
        if (typeof value === 'string') {
          let match;
          while ((match = TXT_KEY_PATTERN.exec(value)) !== null) {
            const txtKey = match[1] || match[0];
            keys.add(txtKey);
          }
        } else if (typeof value === 'object') {
          collectTxtKeys(value, keys);
        }
      }
    };

    // Collect all unique TXT_KEY_* values
    const txtKeys = new Set<string>();
    collectTxtKeys(results, txtKeys);
    if (txtKeys.size === 0) return results;

    // Batch fetch all localizations
    const localizationMap = new Map<string, string>();
    
    try {
      const localizations = await text
        .selectFrom('LocalizedText')
        .select(['Tag', 'Text'])
        .where('Language', '=', language)
        .where('Tag', 'in', Array.from(txtKeys))
        .execute();
      
      // Build localization map with fallbacks
      // An empty text (Vox Populi leaves some help keys empty) localizes to an empty string
      localizations.forEach(({ Tag, Text }) => {
        if (!Tag || Text == null || localizationMap.has(Tag)) return;
        localizationMap.set(Tag, stripTags(Text) ?? '');
      });
      const unresolved = [...txtKeys].filter(key => !localizationMap.has(key));
      if (language !== 'en_US' && unresolved.length > 0) {
        const english = await text.selectFrom('LocalizedText').select(['Tag', 'Text'])
          .where('Language', '=', 'en_US').where('Tag', 'in', unresolved).execute();
        for (const { Tag, Text } of english) {
          if (Tag && Text != null && !localizationMap.has(Tag)) localizationMap.set(Tag, stripTags(Text) ?? '');
        }
      }
    } catch (error) {
      logger.error('Batch localization lookup failed:', error);
      return results;
    }
    if (localizationMap.size === 0) return results;

    // Recursively localize values
    const localizeValue = (obj: any): any => {
      if (obj == null) return obj;
      
      // Handle string values - both exact matches and embedded TXT_KEY patterns
      if (typeof obj === 'string') {
        // First check for exact match
        if (localizationMap.has(obj)) {
          return localizationMap.get(obj);
        }
        // Then check for embedded TXT_KEY patterns and replace them
        return obj.replaceAll(TXT_KEY_PATTERN, (match) => {
          const key = match.startsWith('{') && match.endsWith('}') ? match.slice(1, -1) : match;
          return localizationMap.get(key) ?? match;
        });
      }
      
      if (Array.isArray(obj)) {
        // Handle array of items
        return obj.map(item => localizeValue(item));
      }
      
      if (typeof obj === 'object') {
        return Object.entries(obj).reduce((acc, [key, value]) => {
          acc[key] = localizeValue(value);
          return acc;
        }, {} as Record<any, any>);
      }
      
      return obj;
    };

    results = results.map(localizeValue) as T;
    if (depth >= 10) {
      logger.warn('Maximum localization recursion depth reached', results);
      return results;
    }
    return await this.localizeWith(text, results, depth + 1, language);
  }

  /**
   * Get the main database instance for direct Kysely queries
   */
  public getDatabase(): Kysely<MainDB> {
    this.assertGameDataReadable();
    if (!this.mainDb) {
      throw this.unavailable('Database');
    }
    return this.mainDb;
  }

  /**
   * Select the requested startup/test language, using English until auto is verified
   */
  public setLanguage(language: string): void {
    this.requestedLanguage = language;
    this.language = language === 'auto' ? 'en_US' : language;
    logger.info(`Language set to: ${language}`);
  }

  /**
   * Get current language setting
   */
  public getLanguage(): string {
    return this.language;
  }

  /**
   * Close database connections
   */
  public async close(): Promise<void> {
    logger.info('Closing database connections');
    
    if (this.mainDb) {
      await this.mainDb.destroy();
      this.mainDb = undefined;
    }
    
    if (this.localizationDb) {
      await this.localizationDb.destroy();
      this.localizationDb = undefined;
    }

    const pending = this.pending;
    this.pending = undefined;
    await closeReaders(pending);

    this.initialized = false;
  }

  /**
   * Check if the manager is initialized
   */
  public isInitialized(): boolean {
    return this.initialized;
  }

  /**
   * Rebuild the enum mappings for the connected game.
   * With game data snapshots, check the readers {@link bindGameData} opened and only then serve reads from
   * them; an invalid or mismatched snapshot is closed without ever serving a read.
   * With the desktop cache, if the open connections don't match, the cache may have been rewritten since they were
   * opened, so the files are reopened and checked once more. Reopening only on a mismatch keeps queries running on
   * the current connections safe.
   * Clear the database-backed mappings if the check fails, so IDs from the wrong game cannot be used.
   * @throws MappingMismatchError if the databases do not match the live game
   * @throws GameDataUnavailableError if no snapshot is bound, it cannot be read, or the game disconnected meanwhile
   */
  async reloadMappings(gameChecksums: Record<string, TableChecksum>, gameLanguage?: string): Promise<void> {
    const reportedLanguage = typeof gameLanguage === 'string' && gameLanguage.trim() && gameLanguage !== 'auto'
      ? gameLanguage : undefined;
    const language = this.requestedLanguage === 'auto' ? reportedLanguage ?? 'en_US' : this.requestedLanguage;
    if (this.requestedLanguage === 'auto' && !reportedLanguage) {
      logger.error('Game locale unavailable; using English database translations');
    } else if (reportedLanguage && language !== reportedLanguage) {
      logger.warn('Configured database language differs from game locale', { language, gameLanguage: reportedLanguage });
    }
    if (this.gameDataRoot) return await this.checkSnapshot(gameChecksums, language);
    if (!this.mainDb && process.env.VD_OWNED_SERVICE) await this.openConnections();
    try {
      try {
        await this.initializeMappings(this.publishedOrThrow(), gameChecksums, language);
      } catch (error) {
        if (!(error instanceof MappingMismatchError)) throw error;
        logger.info('Reopening the game database files to check again', { reason: error.message });
        await this.openConnections();
        await this.initializeMappings(this.publishedOrThrow(), gameChecksums, language);
      }
    } catch (error) {
      clearDatabaseMappings();
      throw error;
    }
  }

  /** The reader pair serving reads, or the error that explains why there is none. */
  private publishedOrThrow(): Readers {
    const readers = this.published();
    if (!readers) throw this.unavailable('Database');
    return readers;
  }

  /**
   * Check the bound snapshot against the live game and publish it with its mappings. A release during
   * the check wins: its readers are already closed and nothing is published.
   */
  private async checkSnapshot(gameChecksums: Record<string, TableChecksum>, language: string): Promise<void> {
    const readers = this.pending;
    const binding = this.binding;
    if (!readers) throw new GameDataUnavailableError('No headless game data is open for the connected game.');
    try {
      await this.initializeMappings(readers, gameChecksums, language, () => {
        if (binding !== this.binding) throw new GameDataUnavailableError(`The game of ${this.host} disconnected while its game data was checked.`);
        this.pending = undefined;
        void this.publish(readers);
      });
    } catch (error) {
      if (binding === this.binding) {
        this.pending = undefined;
        await closeReaders(readers);
      }
      if (error instanceof MappingMismatchError || error instanceof GameDataUnavailableError) throw error;
      throw new GameDataUnavailableError(`The game data of ${this.host} in ${readers.folder} is invalid: ` +
        `${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  }

  /**
   * Install database-backed mappings together after every checksum and localization check passes.
   * `publish`, when given, runs in the same step, so the readers start serving reads with their mappings.
   * @throws MappingMismatchError if a table or the Vox Populi text does not match the live game
   */
  private async initializeMappings(readers: Readers, gameChecksums: Record<string, TableChecksum>, language: string,
    publish?: () => void): Promise<void> {
    const mappings: Record<string, Record<number, string>> = {};
    const mismatches: string[] = [];

    for (const [tableName, mappedName] of enumMappingTables) {
      const rows = await readers.main.selectFrom(tableName as any).selectAll().execute() as Record<string, unknown>[];
      const local = tableChecksum(rows as { ID: unknown; Type: unknown }[]);
      const game = gameChecksums[tableName];
      if (local.Count !== game?.Count || local.Checksum !== game.Checksum) {
        mismatches.push(`${tableName} (database ${local.Count} rows, game ${game?.Count ?? 'none'})`);
        continue;
      }
      mappings[mappedName] = await this.buildEnumMapping(readers.text, rows, language);
      if (tableName === 'Beliefs') {
        mappings.BeliefName = await this.buildEnumMapping(readers.text, rows, language, 'ShortDescription');
      } else if (tableName === 'GoodyHuts') {
        mappings.GoodyKey = await this.buildEnumMapping(readers.text, rows, language, 'Type');
      }
    }

    if (mismatches.length) {
      throw new MappingMismatchError(`Game database checksum mismatch: ${mismatches.join(', ')}. ${await this.describeMainDb()}`);
    }

    // The localization DB is a separate file, so also check that Vox Populi's text changes are in
    const renamed = await readers.text
      .selectFrom('LocalizedText')
      .select('Text')
      .where('Language', '=', 'en_US')
      .where('Tag', '=', voxPopuliRenamedTextTag)
      .executeTakeFirst();
    if (!renamed?.Text || renamed.Text === voxPopuliRenamedTextVanilla) {
      throw new MappingMismatchError(`Localization database does not have Vox Populi text yet (${voxPopuliRenamedTextTag} is "${renamed?.Text ?? 'missing'}").`);
    }

    for (const [alias, source] of Object.entries(enumMappingAliases)) mappings[alias] = mappings[source];
    publish?.();
    clearDatabaseMappings();
    Object.assign(enumMappings, mappings);
    this.language = language;
    this.generation++;
    logger.info(`Enum mappings verified against live game (${enumMappingTables.length} tables)`);
  }

  /**
   * Get the database generation, which changes whenever the mappings are rebuilt for a verified game
   * or a headless game's snapshot is released. Caches of database reads compare it to know when to refresh.
   */
  public getGeneration(): number {
    return this.generation;
  }

  /**
   * Turn a table's rows into an ID-to-label mapping using the selected text field or a readable Type.
   */
  private async buildEnumMapping(text: Kysely<LocalizationDB>, rows: Record<string, unknown>[], language: string,
    label = 'Description'): Promise<Record<number, string>> {
    const tableMap: Record<number, string> = { "-1": "None" };
    for (const row of rows) {
      if (!('ID' in row)) continue;
      const id = Number(row.ID);
      if (typeof row[label] === 'string' && row[label]) {
        tableMap[id] = row[label];
      } else if ('Type' in row && !isNaN(id)) {
        const type = String(row.Type);
        tableMap[id] = changeCase.pascalCase(type.includes('_') ? type.split('_').slice(1).join('_') : type);
      }
    }
    return (await this.localizeWith(text, [tableMap], 0, language))[0];
  }

  /**
   * Describe the main database file for mismatch errors, so remote logs show which file was read
   */
  private async describeMainDb(): Promise<string> {
    const { mainDbPath } = await this.getDatabasePaths();
    try {
      const stat = await fs.stat(mainDbPath);
      return `Read ${mainDbPath} (modified ${stat.mtime.toISOString()}).`;
    } catch {
      return `Read ${mainDbPath}.`;
    }
  }
}
