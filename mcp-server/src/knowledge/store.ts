/**
 * KnowledgeStore - Foundation for storing and managing AI player knowledge
 * Provides type-safe CRUD operations using Kysely query builder
 */

import { Kysely, ParseJSONResultsPlugin, SqliteDialect, Selectable, Updateable, Insertable, Transaction } from 'kysely';
import Database from 'better-sqlite3';
import { createLogger } from '../utils/logger.js';
import { JsonSerializePlugin } from '../database/helpers/json-serialize-plugin.js';
import { 
  MaxMajorCivs,
  type KnowledgeDatabase,
  type MutableKnowledge,
} from './schema/base.js';
import { setupKnowledgeDatabase } from './schema/setup.js';
import { readMutableKnowledge, readMutableKnowledgeHistory } from "./history.js";
import fs from 'fs/promises';
import path from 'path';
import { bridgeManager, gameDatabase, knowledgeManager } from '../server.js';
import { EventName, eventSchemas } from './schema/events/index.js';
import { applyVisibility } from './helpers/visibility.js';
import { explainEnums } from './helpers/enum.js';
import { detectChanges } from './helpers/changes.js';
import { MCPServer } from '../server.js';
import { getPlayerInformations } from './getters/player-information.js';
import { archiveGameData } from './helpers/archive.js';
import { getPlayerStrategy } from './getters/player-strategy.js';
import { getPlayerPersona } from './getters/player-persona.js';
import { getPlayerOpinions } from './getters/player-opinions.js';
import { getPlayerSummaries } from './getters/player-summary.js';
import { getCityInformations } from './getters/city-information.js';
import { getVictoryProgress } from './getters/victory-progress.js';
import { getPlayerOptions } from './getters/player-options.js';
import { getMilitaryReport } from './getters/military-report.js';
import { getRandomSeeds } from './getters/random-seeds.js';
import { setTimeout } from 'node:timers/promises';
import PQueue from 'p-queue';
import { readVpVersionMetadata } from '../utils/vp-version.js';
import { LiveNewspaperStore } from '../newspaper/archive/live-store.js';

const logger = createLogger('KnowledgeStore');

// List of event types renamed for better understanding
const renamedEventTypes: Record<string, string> = {
  "PlayerBuilt": "UnitBuildCompleted",
  "PlayerBuilding": "UnitBuildStart",
  "UnitSetXY": "UnitMoved",
  "EspionageNotificationData": "EspionageResult",
  "CityExtendsWLTKD": "CityExtendsWeLoveKingDay",
  // IdeologyAdopted fires on every branch unlock; the DLL skips the game's own PlayerAdoptPolicyBranch
  "IdeologyAdopted": "PlayerAdoptPolicyBranch"
}

/**
 * Settles turn-end reads keyed by getter name and logs each rejection, so a failure is visible without blocking the event.
 */
async function settleReads(playerId: number, reads: Record<string, Promise<unknown>>): Promise<void> {
  const entries = Object.entries(reads);
  const results = await Promise.allSettled(entries.map(([, read]) => read));
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      logger.error(`${entries[index][0]} failed for player ${playerId}: ${String(result.reason)}`);
    }
  });
}

/**
 * Foundation for storing and managing AI player knowledge with SQLite persistence
 */
export class KnowledgeStore {
  private db?: Kysely<KnowledgeDatabase>;
  private sqliteDb?: Database.Database;
  private newspaperStore?: LiveNewspaperStore;
  private resyncing: boolean = true;

  // Database operation bottleneck
  private writeQueue = new PQueue({ concurrency: 1, timeout: 1000 });

  /**
   * Initialize or switch to a game-specific database
   */
  async initialize(dbPath: string, gameId: string): Promise<void> {
    // Close existing connection if any
    if (this.db) {
      await this.close();
    }

    // Ensure the directory for the database file exists
    const dbDir = path.dirname(dbPath);
    await fs.mkdir(dbDir, { recursive: true });

    logger.info(`Initializing KnowledgeStore for game: ${gameId} at path: ${dbPath}`);

    // Create Kysely instance with Better-SQLite3
    this.sqliteDb = new Database(dbPath);
    this.sqliteDb.pragma('journal_mode = WAL');
    
    this.db = new Kysely<KnowledgeDatabase>({
      dialect: new SqliteDialect({
        database: this.sqliteDb,
      }),
      plugins: [new JsonSerializePlugin(), new ParseJSONResultsPlugin()],
    });

    // Setup database schema if needed
    await setupKnowledgeDatabase(this.db);
    this.newspaperStore = LiveNewspaperStore.forGame(this.sqliteDb);
    
    // Store game ID in metadata
    await this.setMetadata('gameId', gameId);
    await this.setMetadata('lastSync', Date.now().toString());

    try {
      const versionMetadata = await readVpVersionMetadata();
      if (versionMetadata.vpVersion) {
        await this.setMetadata('vpVersion', versionMetadata.vpVersion);
      } else {
        logger.warn('VP version metadata not found in scripts/.dll-cache/version.txt');
      }
      if (versionMetadata.vpDllVersion) {
        await this.setMetadata('vpDllVersion', versionMetadata.vpDllVersion);
      } else {
        logger.warn('VP DLL version metadata not found in scripts/.dll-cache/release-tag.txt');
      }
    } catch (error) {
      logger.warn('Failed to retrieve or store VP version metadata:', error);
    }

    // Store Civ's authoritative pregame seed values for reproducibility audits.
    // These are captured before strategist autoplay begins and are later used by
    // vox-agents to verify that config.ini seed locking actually took effect.
    try {
      const seeds = await getRandomSeeds();
      if (seeds) {
        await this.setMetadata('syncRandSeed', seeds.SyncRandSeed.toString());
        await this.setMetadata('mapRandSeed', seeds.MapRandSeed.toString());
      }
    } catch (error) {
      logger.warn('Failed to retrieve or store random seed metadata:', error);
      // Continue initialization; unseeded sessions should still be observable.
    }

    // Retrieve and store player information as public knowledge
    try {
      await getPlayerInformations();
    } catch (error) {
      logger.error('Failed to retrieve or store player information:', error);
      // Continue initialization even if player info fails - it can be retrieved later
    }
    
    logger.info(`KnowledgeStore initialized successfully for game: ${gameId}`);
  }

  /**
   * Get database instance for direct queries
   */
  getDatabase(): Kysely<KnowledgeDatabase> {
    if (!this.db) {
      throw new Error('KnowledgeStore not initialized. Call initialize() first.');
    }
    return this.db;
  }

  /**
   * Set metadata value
   */
  async setMetadata(key: string, value: string): Promise<void> {
    await this.writeQueue.add(() => this.getDatabase()
      .insertInto('GameMetadata')
      .values({ Key: key, Value: value })
      .onConflict((oc) => oc.column('Key').doUpdateSet({ Value: value }))
      .execute());
  }

  /**
   * Get metadata value
   */
  async getMetadata(key: string): Promise<string | undefined> {
    const result = await this.getDatabase()
      .selectFrom('GameMetadata')
      .select('Value')
      .where('Key', '=', key)
      .executeTakeFirst();

    return result?.Value;
  }

  /**
   * Drop all game events with ID greater than the specified ID
   * Returns the number of events dropped
   */
  private async dropEventsAfterId(id: number): Promise<number> {
    const db = this.getDatabase();

    try {
      const result = await this.writeQueue.add(() => db
        .deleteFrom('GameEvents')
        .where('ID', '>=', id)
        .executeTakeFirst());

      return Number(result.numDeletedRows) || 0;
    } catch (error) {
      logger.error(`Error dropping events after ID ${id}:`, error);
      return 0;
    }
  }

  /**
   * Set the knowledge store in resyncing mode (dropping all events with an ID later than the first incoming event)
   */
  setResyncing() {
    this.resyncing = true;
  }

  /**
   * Save the knowledge database
   */
  async saveKnowledge() {
    if (this.db) {
      await this.writeQueue.add(() => this.sqliteDb?.pragma('wal_checkpoint(RESTART)'));
    }
  }

  /**
   * Close database connection
   */
  async close(): Promise<void> {
    if (this.db) {
      await this.db.destroy();
      this.db = undefined;
      this.newspaperStore = undefined;
      logger.info('KnowledgeStore closed');
    }
  }

  /**
   * Check if store is initialized
   */
  isInitialized(): boolean {
    return !!this.db;
  }

  /**
   * Handle incoming game events by validating against schemas
   */
  async handleGameEvent(id: number, type: string, payload: Record<string, any>, visibilityFlags?: number[], extraPayload?: Record<string, any>): Promise<void> {
    try {
      // Check if we have a schema for this event type
      if (!(type in eventSchemas)) {
        logger.warn(`Unknown event type: ${type}`);
        return;
      }

      // Update the turn
      knowledgeManager.updateTurn(Math.floor(id / 1000000));

      // Drop events after the id
      if (this.resyncing) {
        const droppedCount = await this.dropEventsAfterId(id);
        if (droppedCount > 0) {
          logger.warn(`Detected repeated events after resyncing. Dropped ${droppedCount} events after ID ${id}`);
        }
        this.resyncing = false;
      }

      // Get the corresponding schema
      const schema = eventSchemas[type as EventName];

      // Other blocking reasons
      if (type == "TileRevealed" && payload["PlayerID"] >= MaxMajorCivs)
        return;
      if (payload["PlotX"] == -2147483647 || payload["PlotY"] == -2147483647) 
        return;
      if (payload["OldPopulation"] && payload["OldPopulation"] == payload["NewPopulation"])
        return;
      if (type == "IdeologyAdopted" && extraPayload?.["BranchLocked"])
        return;

      // Validate the event object against the schema
      const result = schema.passthrough().safeParse(payload);

      if (result.success) {
        const data: any = result.data;
        const mappedType = renamedEventTypes[type] ?? type;
        // Postprocess the event
        if (extraPayload)
          Object.assign(data, extraPayload);
        
        // Store the event
        await this.storeGameEvent(id, mappedType, data, visibilityFlags);
        await this.setMetadata("lastID", id.toString());

        // Handle special events for notification
        if (typeof data.PlayerID === "number") {
          // Special: Victory. The PlayerVictory notification is held until
          // after the full archive flow completes — that way receipt of
          // PlayerVictory is itself the archive-completion signal on the
          // client side (no separate GameArchived needed). A standalone
          // heartbeat is sent first to reset undici's bodyTimeout on the
          // SSE channel before the (potentially 5+ minute) replay save.
          if (type == "PlayerVictory") {
            MCPServer.getInstance().sendHeartbeat();
            await this.setMetadata("victoryPlayerID", data.PlayerID);
            await this.setMetadata("victoryType", data.VictoryType);
            await this.saveKnowledge();
            MCPServer.getInstance().sendHeartbeat();

            // Save replay before archiving
            logger.info('Victory detected - saving replay and archiving game data');
            try {
              const replayResponse = await bridgeManager.executeLuaScript('Game.SaveReplay()');
              if (replayResponse.success) {
                logger.info('Replay saved successfully');
              } else {
                logger.warn('Failed to save replay:', replayResponse.error);
              }
            } catch (error) {
              logger.error('Error during victory archiving:', error);
            }

            // Wait for downstream to send last bit of things
            await setTimeout(5000);
            // Try saving again
            await this.saveKnowledge();
            MCPServer.getInstance().sendHeartbeat();
            // Try waiting again
            await setTimeout(10000);
            MCPServer.getInstance().sendHeartbeat();
            await archiveGameData();

            // Send PlayerVictory only now that the archive is on disk; clients
            // can treat this notification as "victory observed AND archived".
            MCPServer.getInstance().sendNotification(type, data.PlayerID, knowledgeManager.getTurn(), id);
            return;
          }
          // Track active player on turn events
          if (type === "PlayerDoTurn") {
            knowledgeManager.updateActivePlayer(data.PlayerID);
          } else if (type === "PlayerDoneTurn") {
            // Store all players' summary info, options and victory progress, so they are kept without any seat
            // Settle every read so one failure can't drop the notification below
            if (data.PlayerID === 63) {
              await settleReads(data.PlayerID, {
                getPlayerSummaries: getPlayerSummaries(),
                getCityInformations: getCityInformations(),
                getPlayerOptions: getPlayerOptions(),
                getVictoryProgress: getVictoryProgress()
              });
            }
            // Store game data for examination
            if (data.PlayerID < MaxMajorCivs) {
              await settleReads(data.PlayerID, {
                getPlayerOpinions: getPlayerOpinions(data.PlayerID),
                getPlayerStrategy: getPlayerStrategy(data.PlayerID),
                getPlayerPersona: getPlayerPersona(data.PlayerID),
                getMilitaryReport: getMilitaryReport(data.PlayerID)
              });
            }
            knowledgeManager.updateActivePlayer(data.NextPlayerID);
          }
          MCPServer.getInstance().sendNotification(type, data.PlayerID, knowledgeManager.getTurn(), id, data);
        }
      } else {
        logger.warn(`Invalid ${type} event:`, {
          errors: result.error,
          payload
        });
      }
    } catch (error) {
      logger.error('Error handling game event: ' + String(error), payload);
    }
  }

  /**
   * Store a game event with automatic visibility determination
   */
  async storeGameEvent<T extends object>(id: number, type: string, payload: T, visibilityFlags?: number[]): Promise<void> {
    if (type === 'PantheonFounded' && 'BeliefType' in payload && typeof payload.BeliefType === 'number') {
      payload = { ...payload, BeliefName: payload.BeliefType };
    }
    // Explain the enums for LLM readability
    payload = await gameDatabase.localizeObject(explainEnums(payload));
    
    // Create event object with visibility markers
    const eventWithVisibility = applyVisibility(
      {
        ID: id,
        Turn: knowledgeManager.getTurn(),
        Type: type,
        Payload: payload,
      } as any,
      visibilityFlags
    );

    try {
      await this.writeQueue.add(() => this.getDatabase()
        .insertInto('GameEvents')
        .values(eventWithVisibility)
        .execute());
      logger.debug(`Storing event: ${id} / ${type} at turn ${knowledgeManager.getTurn()}, visibility: [${visibilityFlags}]`, payload);
    } catch (error) {
      logger.warn(`Failed to store event: ${id} / ${type} at turn ${knowledgeManager.getTurn()}, ${String(error)}`);
    }
  }

  /**
   * Batch store multiple TimedKnowledge entries in a single transaction
   * Used for events and other time-based knowledge that doesn't track versions
   *
   * @param tableName - The table name in the database (must be a key of KnowledgeDatabase)
   * @param items - Array of items to store, each containing key, data, and optional visibility flags
   * @returns Promise that resolves when all items are stored
   */
  async storeTimedKnowledgeBatch<
    TTable extends keyof KnowledgeDatabase,
    TData extends Partial<Selectable<KnowledgeDatabase[TTable]> | Insertable<KnowledgeDatabase[TTable]>>
  >(
    tableName: TTable,
    items: Array<{
      extra?: Record<string, any>;
      data: TData;
      visibilityFlags?: number[];
      turn?: number;
    }>
  ): Promise<void> {
    const db = this.getDatabase();
    const defaultTurn = knowledgeManager.getTurn();

    try {
      // Process all items in a single transaction for efficiency
      await this.writeQueue.add(() => db.transaction().execute(async (trx) => {
        for (const item of items) {
          const { extra, data, visibilityFlags, turn: itemTurn } = item;
          const turn = itemTurn !== undefined && itemTurn >= 0 ? itemTurn : defaultTurn;

          // Prepare the new entry with TimedKnowledge fields
          const newEntry: any = {
            ...data,
            ...extra,
            Turn: turn
          };
          newEntry.Payload ??= {};

          // Apply visibility flags if provided
          applyVisibility(newEntry, visibilityFlags);

          // Insert the entry
          await trx.insertInto(tableName)
            .values(newEntry)
            .execute();
        }
      }));
      logger.debug(
        `Stored ${tableName} entries x ${items.length} - Turn: ${defaultTurn}`
      );
    } catch (error) {
      logger.error(`Error storing TimedKnowledge batch in ${tableName}:`, error);
      throw error;
    }
  }

  /**
   * Store a single TimedKnowledge entry and return its inserted row ID.
   *
   * Like storeTimedKnowledgeBatch but for exactly one row, returning the new ID via
   * RETURNING so the caller does not have to re-query (which would be racy under
   * concurrent appends). The insert runs through the same single-writer queue.
   *
   * @param tableName - The table name in the database (must be a key of KnowledgeDatabase)
   * @param item - The item to store (data, optional extra/visibility/turn)
   * @returns The inserted row's ID
   */
  async storeTimedKnowledge<
    TTable extends keyof KnowledgeDatabase,
    TData extends Partial<Selectable<KnowledgeDatabase[TTable]> | Insertable<KnowledgeDatabase[TTable]>>
  >(
    tableName: TTable,
    item: {
      extra?: Record<string, any>;
      data: TData;
      visibilityFlags?: number[];
      turn?: number;
    }
  ): Promise<number> {
    const db = this.getDatabase();
    const defaultTurn = knowledgeManager.getTurn();
    const { extra, data, visibilityFlags, turn: itemTurn } = item;
    const turn = itemTurn !== undefined && itemTurn >= 0 ? itemTurn : defaultTurn;

    // Prepare the new entry with TimedKnowledge fields
    const newEntry: any = {
      ...data,
      ...extra,
      Turn: turn
    };
    if (!newEntry.Payload)
      newEntry.Payload = {};

    // Apply visibility flags if provided
    applyVisibility(newEntry, visibilityFlags);

    try {
      const inserted = await this.writeQueue.add(() => db
        .insertInto(tableName)
        .values(newEntry)
        .returning('ID' as any)
        .executeTakeFirstOrThrow());

      logger.debug(`Stored ${tableName} entry #${(inserted as any).ID} - Turn: ${turn}`);
      return (inserted as any).ID as number;
    } catch (error) {
      logger.error(`Error storing TimedKnowledge in ${tableName}:`, error);
      throw error;
    }
  }

  /**
   * Run a write operation inside the store's single-writer queue and one SQLite transaction.
   *
   * Callers must use the provided transaction directly rather than invoking another store
   * write method from the callback, which would attempt to re-enter the same queue.
   */
  async runWriteTransaction<TResult>(
    operation: (transaction: Transaction<KnowledgeDatabase>) => Promise<TResult>
  ): Promise<TResult> {
    const db = this.getDatabase();
    const result = await this.writeQueue.add(() => db.transaction().execute(operation));
    return result as TResult;
  }

  /** Read the current game's newspaper tables directly. */
  getNewspaperStore(): LiveNewspaperStore {
    const store = this.newspaperStore;
    if (!store) throw new Error('Newspaper storage is not initialized.');
    return store;
  }

  /** Serialize a newspaper write with other game data writes. */
  async runNewspaperWrite<TResult>(operation: (store: LiveNewspaperStore) => TResult): Promise<TResult> {
    const store = this.getNewspaperStore();
    return await this.writeQueue.add(() => operation(store)) as TResult;
  }

  /**
   * Batch store multiple MutableKnowledge entries in a single transaction
   * Handles versioning, change tracking, and visibility automatically for each item
   *
   * @param tableName - The table name in the database (must be a key of KnowledgeDatabase)
   * @param items - Array of items to store, each containing key, data, and optional visibility/ignore fields
   * @returns Promise that resolves when all items are stored
   */
  async storeMutableKnowledgeBatch<
    TTable extends keyof KnowledgeDatabase,
    TData extends Partial<Selectable<KnowledgeDatabase[TTable]> | Insertable<KnowledgeDatabase[TTable]> | Updateable<KnowledgeDatabase[TTable]>>
  >(
    tableName: TTable,
    items: Array<{
      key: number;
      data: TData;
      visibilityFlags?: number[];
      ignoreFields?: string[];
      turn?: number;
    }>
  ): Promise<void> {
    const db = this.getDatabase();
    const defaultTurn = knowledgeManager.getTurn();

    try {
      // Process all items in a single transaction for efficiency
      await this.writeQueue.add(() => db.transaction().execute(async (trx) => {
        for (const item of items) {
          const { key, data, visibilityFlags, ignoreFields, turn: itemTurn } = item;
          const turn = itemTurn !== undefined && itemTurn >= 0 ? itemTurn : defaultTurn;

          // Find the latest version for this key
          const latestEntry = await (trx
            .selectFrom(tableName)
            .selectAll() as any)
            .where('Key' as any, '=', key)
            .where('IsLatest' as any, '=', 1)
            .executeTakeFirst() as MutableKnowledge | null;

          // Calculate version number and detect changes
          const newVersion = latestEntry ? (latestEntry.Version) + 1 : 1;
          const changes = detectChanges(latestEntry, data as any, ignoreFields);

          // Skip if no changes detected (for updates)
          if (latestEntry && changes.length === 0) {
            logger.debug(`No changes detected for ${tableName} key ${key}, skipping update`);
            continue;
          }

          // Mark the previous version as not latest
          if (latestEntry) {
            await (trx
              .updateTable(tableName) as any)
              .set({ IsLatest: 0 } as any)
              .where('Key', '=', key)
              .where('IsLatest', '=', 1)
              .execute();
          }

          // Prepare the new entry with all MutableKnowledge fields
          const newEntry: any = {
            ...data,
            Key: key,
            Turn: turn,
            Version: newVersion,
            IsLatest: 1,
            Changes: changes
          };

          if (!newEntry.payload) newEntry.payload = {};

          // Apply visibility flags if provided
          applyVisibility(newEntry, visibilityFlags);

          // Insert the new version
          await trx
            .insertInto(tableName)
            .values(newEntry)
            .execute();

          logger.debug(
            `Stored ${tableName} entry - Key: ${key}, Version: ${newVersion}, Turn: ${turn}, Changes: ${changes.join(', ') || 'initial'}`
          );
        }
      }));
    } catch (error) {
      logger.error(`Error storing MutableKnowledge batch in ${tableName}:`, error);
      throw error;
    }
  }

  /**
   * Store a single MutableKnowledge entry
   * Convenience method that wraps storeMutableKnowledgeBatch for single items
   *
   * @param tableName - The table name in the database (must be a key of KnowledgeDatabase)
   * @param key - The unique identifier for this knowledge item
   * @param data - The data to store (must extend MutableKnowledge)
   * @param visibilityFlags - Array of player IDs that can see this knowledge
   * @param ignoreFields - Array of field names to ignore when detecting changes
   * @returns Promise that resolves when the item is stored
   */
  async storeMutableKnowledge<
    TTable extends keyof KnowledgeDatabase,
    TData extends Partial<Selectable<KnowledgeDatabase[TTable]> | Insertable<KnowledgeDatabase[TTable]> | Updateable<KnowledgeDatabase[TTable]>>
  >(
    tableName: TTable,
    key: number,
    data: TData,
    visibilityFlags?: number[],
    ignoreFields?: string[],
    turn?: number
  ): Promise<void> {
    await this.storeMutableKnowledgeBatch(tableName, [{
      key,
      data,
      visibilityFlags,
      ignoreFields,
      turn
    }]);
  }

  /**
   * Retrieve the latest version of a MutableKnowledge entry
   * 
   * @param tableName - The table name in the database
   * @param key - The unique identifier for this knowledge item
   * @param playerId - Optional player ID for visibility filtering
   * @returns The latest entry or null if not found/not visible
   */
  async getMutableKnowledge<TTable extends keyof KnowledgeDatabase>(
    tableName: TTable,
    key: number,
    playerId?: number,
    failedCallback?: () => Promise<any>,
  ): Promise<Selectable<KnowledgeDatabase[TTable]> | null> {
    const result = await readMutableKnowledge(this.getDatabase(), tableName, key, playerId);
    if (!result && failedCallback) {
      await failedCallback();
      return this.getMutableKnowledge(tableName, key, playerId);
    } else {
      return result as Selectable<KnowledgeDatabase[TTable]> | null;
    }
  }

  /**
   * Get the history of a MutableKnowledge entry
   * 
   * @param tableName - The table name in the database
   * @param key - The unique identifier for this knowledge item
   * @param playerId - Optional player ID for visibility filtering
   * @returns Array of all versions, ordered by version descending
   */
  async getMutableKnowledgeHistory<TTable extends keyof KnowledgeDatabase>(
    tableName: TTable,
    key: number,
    playerId?: number
  ): Promise<Selectable<KnowledgeDatabase[TTable]>[]> {
    return readMutableKnowledgeHistory(this.getDatabase(), tableName, key, playerId);
  }

  /**
   * Generic function to store PublicKnowledge entries
   * Handles insert or update operations for public knowledge tables
   * Public knowledge is visible to all players by default
   * 
   * @param tableName - The table name in the database (must be a key of KnowledgeDatabase)
   * @param key - The unique identifier for this knowledge item
   * @param data - The data to store
   * @returns Promise that resolves when the operation is complete
   */
  async storePublicKnowledge<
    TTable extends keyof KnowledgeDatabase,
    TData extends Omit<Partial<Selectable<KnowledgeDatabase[TTable]>>, "ID" | "Data">
  >(
    tableName: TTable,
    key: number,
    data: TData
  ): Promise<void> {
    const db = this.getDatabase();
    
    try {
      // Prepare the entry with standard fields
      const entry: any = {
        ...data,
        Key: key
      };
      
      // Insert or update the entry
      await this.writeQueue.add(() => db
        .insertInto(tableName)
        .values(entry)
        .onConflict((oc) => oc
          .column('Key' as any)
          .doUpdateSet(entry)
        )
        .execute());
      
      logger.debug(
        `Stored ${tableName} public knowledge - Key: ${key}`
      );
    } catch (error) {
      logger.error(`Error storing PublicKnowledge in ${tableName}:`, error);
      throw error;
    }
  }

  /**
   * Retrieve a PublicKnowledge entry
   * Public knowledge is visible to all players
   *
   * @param tableName - The table name in the database
   * @param key - The unique identifier for this knowledge item
   * @returns The entry or null if not found
   */
  async getPublicKnowledge<TTable extends keyof KnowledgeDatabase>(
    tableName: TTable,
    key: string | number
  ): Promise<Selectable<KnowledgeDatabase[TTable]> | null> {
    const db = this.getDatabase();
    key = String(key);
    
    const result = await (db
      .selectFrom(tableName)
      .selectAll() as any)
      .where('Key', '=', key)
      .executeTakeFirst();
    
    return result as Selectable<KnowledgeDatabase[TTable]> | undefined || null;
  }

  /**
   * Retrieve all PublicKnowledge entries from a table
   * Public knowledge is visible to all players
   * 
   * @param tableName - The table name in the database
   * @returns Array of all entries
   */
  async getAllPublicKnowledge<TTable extends keyof KnowledgeDatabase>(
    tableName: TTable
  ): Promise<Selectable<KnowledgeDatabase[TTable]>[]> {
    const db = this.getDatabase();
    
    const results = await (db
      .selectFrom(tableName)
      .selectAll() as any)
      .execute();
    
    return results as Selectable<KnowledgeDatabase[TTable]>[];
  }

  /**
   * Insert a render-time event (e.g. PlayerPanelSwitch, AnimationStarted).
   * `payload` should contain only event-specific fields after canonical metadata
   * like time/turn has been extracted into the top-level columns.
   */
  async insertRenderEvent(time: number, turn: number, event: string, payload: Record<string, unknown>): Promise<void> {
    await this.writeQueue.add(() => this.getDatabase()
      .insertInto('RenderEvents')
      .values({
        Time: time,
        Turn: turn,
        Event: event,
        Payload: JSON.stringify(payload),
      })
      .execute());
  }
}
