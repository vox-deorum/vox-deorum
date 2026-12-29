/**
 * KnowledgeStore - Foundation for storing and managing AI player knowledge
 * Provides type-safe CRUD operations using Kysely query builder
 */

import { Kysely, ParseJSONResultsPlugin, SqliteDialect, Selectable, Updateable, Insertable, Transaction, sql } from 'kysely';
import Database from 'better-sqlite3';
import { createLogger } from '../utils/logger.js';
import { JsonSerializePlugin } from '../database/helpers/json-serialize-plugin.js';
import {
  checkpointTables,
  MaxMajorCivs,
  syntheticEventOffset,
  type CheckpointKind,
  type KnowledgeDatabase,
  type MutableKnowledge,
} from './schema/base.js';
import { setupKnowledgeDatabase } from './schema/setup.js';
import { readMutableKnowledge, readMutableKnowledgeHistory } from "./history.js";
import fs from 'fs/promises';
import path from 'path';
import { bridgeManager, gameDatabase, knowledgeManager } from '../server.js';
import { EventName, eventSchemas } from './schema/events/index.js';
import { applyVisibility, visibilityFields } from './helpers/visibility.js';
import { explainEnums } from './helpers/enum.js';
import { detectChanges } from './helpers/changes.js';
import { MCPServer } from '../server.js';
import { getPlayerInformations } from './getters/player-information.js';
import {
  archiveGameData, archiveRetainedGameData, defaultTelemetryRoot,
  type ArchiveResult, type HostRetention, type RetainedArchiveResult,
} from './helpers/archive.js';
import {
  acquireArchiveGuard, isCurrentArchiveAttempt, supersedeArchiveAttempt,
  pathKey, refreshArchiveAndRemove, type ArchivedDatabase,
} from './helpers/database-files.js';
import { syncGameIdentity } from './getters/game-identity.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import { getRandomSeeds } from './getters/random-seeds.js';
import { recordTurnCheckpoint, type CheckpointCapture } from './turn-checkpoint-capture.js';
import { setTimeout } from 'node:timers/promises';
import PQueue from 'p-queue';
import { readVpVersionMetadata } from '../utils/vp-version.js';
import { LiveNewspaperStore } from '../newspaper/archive/live-store.js';

const logger = createLogger('KnowledgeStore');

/** A completed archive attempt to be finalized by KnowledgeManager outside admitted work. */
export interface RetainedVictory {
  gameId: string;
  hostPrefix: string;
  playerId: number;
  victoryType: number;
  turn: number;
  eventId: number;
  archive: RetainedArchiveResult;
}

/** Read the standalone host's live launch policy, never a value stored in a loaded save. */
async function readHostRetention(): Promise<HostRetention | undefined> {
  try {
    const response = await bridgeManager.executeLuaScript(
      'if VoxDeorumRetention == nil then return false end ' +
      'return { prefix = VoxDeorumHost, saves = VoxDeorumRetention.saves, rlRecording = VoxDeorumRetention.rlRecording }',
      'client',
    );
    const value = response.result as Partial<HostRetention> | undefined;
    if (response.success && typeof value?.prefix === 'string' && /^VD-[a-zA-Z0-9-]+$/.test(value.prefix) &&
        (value.saves === 'final' || value.saves === 'none') && typeof value.rlRecording === 'boolean') {
      return { prefix: value.prefix, saves: value.saves, rlRecording: value.rlRecording };
    }
    if (!response.success || (response.result !== false && response.result !== undefined)) {
      logger.warn('Could not read the live standalone retention policy', response.error ?? response.result);
    }
  } catch (error) {
    logger.warn('Could not read the live standalone retention policy:', error);
  }
  return undefined;
}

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

/** The turn encoded in a game event ID, such as 81 for event 81000123. */
export function eventTurn(id: number): number {
  return Math.floor(id / 1000000);
}

/**
 * The turn checkpoint an observation came from: its `PlayerDoneTurn` event's turn and ID.
 * Storage writes it as the row's `Turn` and `CheckpointEventID`.
 */
export interface CheckpointAttribution {
  turn: number;
  eventId: number;
}

/** The result of one admitted game event. A victory's archive continues outside the event. */
export interface GameEventOutcome {
  /** The victory archive admitted on the store, which settles after its notification or with a retained result. */
  victory?: Promise<RetainedVictory | undefined>;
}

/**
 * Give a new row its explicit checkpoint link and nothing else, so a write based on a copied
 * row never inherits that row's link.
 */
function linkCheckpoint(entry: Record<string, unknown>, checkpoint?: CheckpointAttribution): void {
  delete entry.CheckpointEventID;
  if (checkpoint) entry.CheckpointEventID = checkpoint.eventId;
}

/**
 * Game databases being closed and cleaned up, by path key. A store opening the same file waits for
 * that to finish, so cleanup never deletes a database this process has just reopened.
 */
const releasingFiles = new Map<string, Promise<void>>();
/** Store connections known to be open, including a connection whose close failed. */
const openFiles = new Map<string, Set<Database.Database>>();

/**
 * The store an admitted operation belongs to. Code running inside {@link KnowledgeStore.admit}
 * reaches that store through `knowledgeManager.getStore()`, even while a game switch is closing it,
 * so one operation never splits its reads and writes across two games.
 */
export const storeScope = new AsyncLocalStorage<KnowledgeStore | null>();

/** How long close waits for a write that outlived the queue's timeout to really end. */
const writeSettleTimeoutMs = 30000;

/** Whether a write failed only because its row conflicts with data the file already holds. */
function isConstraintError(error: unknown): boolean {
  return String((error as { code?: unknown })?.code ?? '').startsWith('SQLITE_CONSTRAINT');
}

/** Whether an error came from SQLite itself. */
function isSqliteError(error: unknown): boolean {
  return String((error as { code?: unknown })?.code ?? '').startsWith('SQLITE_');
}

/** Errors a caller raised inside one of its write transactions, which rolled back cleanly. */
const rolledBackRejections = new WeakSet<object>();

/**
 * Run a caller's write and remember a non-SQLite error it raises as a refusal: the caller rejected
 * the request, such as an unknown proposal or a check for another game, and its transaction rolled
 * back, so no write is lost. An error from SQLite itself is a failed write.
 */
async function noteRefusals<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (!isSqliteError(error) && error !== null && typeof error === 'object') rolledBackRejections.add(error);
    throw error;
  }
}

/**
 * Foundation for storing and managing AI player knowledge with SQLite persistence
 */
export class KnowledgeStore {
  private db?: Kysely<KnowledgeDatabase>;
  private sqliteDb?: Database.Database;
  private newspaperStore?: LiveNewspaperStore;
  private resyncing: boolean = true;
  /** The first replacement ID of a resync that failed, retried with the next event. */
  private resyncFrom?: number;
  /**
   * While a resync is pending after an open or reload, reports read only IDs below this, such as
   * 90000000 for a save loaded on turn 90. Lifted once the resync succeeds.
   */
  private readCeiling?: number;
  /** Changes whenever intake lowers the ceiling, including if it lifts it before a report returns. */
  private ceilingRevision = 0;
  /** The newest fully processed and stored ordinary event, published after its processing. */
  private publishedEventId = -1;
  /** The newest fully processed `PlayerDoneTurn`, published after its checkpoint is recorded. */
  private publishedCheckpointId = -1;

  // Database operation bottleneck
  private writeQueue = new PQueue({ concurrency: 1, timeout: 1000 });

  /** The game this store was opened for, and the absolute path of its database. */
  private gameId?: string;
  private databasePath?: string;
  private hostPrefix?: string;
  /** Set once close begins: events, render events and autosaves are no longer admitted. */
  private closing = false;
  /** Set once admitted work has finished during close: no more writes enter the queue. */
  private sealed = false;
  private closePromise?: Promise<void>;
  /** Operations admitted through {@link admit} that have not finished yet. */
  private admitted = 0;
  private idleWaiters: Array<() => void> = [];
  /** Victories on this store run one at a time. */
  private victoryChain: Promise<void> = Promise.resolve();
  /** The game database copy made by this store's last successful archive attempt, consumed on close. */
  private archivedDatabase?: ArchivedDatabase;
  /** The guarded attempt for a retained victory, even if it copied no seats. */
  private retainedAttemptId?: string;
  /** Only one retained victory can initiate close for a given store. */
  private retainedVictoryStarted = false;
  /** Whether close refreshed the game database snapshot and retired its working file. */
  private archiveFinalized = false;
  /** Write tasks that have started and not yet ended, even when the queue already timed them out. */
  private runningWrites = new Set<Promise<unknown>>();
  /** Set when a write failed since the last victory began; the working database is then kept. */
  private writeFailed = false;

  /**
   * Initialize or switch to a game-specific database
   */
  async initialize(dbPath: string, gameId: string): Promise<void> {
    // Close existing connection if any
    if (this.db) {
      await this.close();
    }
    this.closing = false;
    this.sealed = false;
    this.closePromise = undefined;
    this.retainedAttemptId = undefined;
    this.retainedVictoryStarted = false;
    this.archiveFinalized = false;

    // Ensure the directory for the database file exists
    const dbDir = path.dirname(dbPath);
    await fs.mkdir(dbDir, { recursive: true });

    // Wait for an earlier store of the same file to finish closing and cleaning up
    await releasingFiles.get(pathKey(dbPath));
    this.gameId = gameId;
    this.databasePath = path.resolve(dbPath);
    this.hostPrefix = gameDatabase.hostPrefix;

    logger.info(`Initializing KnowledgeStore for game: ${gameId} at path: ${dbPath}`);

    // Create Kysely instance with Better-SQLite3
    this.sqliteDb = new Database(dbPath);
    const key = pathKey(dbPath);
    if (!openFiles.has(key)) openFiles.set(key, new Set());
    openFiles.get(key)!.add(this.sqliteDb);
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
    this.resyncing = true;
    this.resyncFrom = undefined;
    this.readCeiling = undefined;
    this.publishHeads(await this.retainedHeads());
    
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

    // Retrieve and store player information as public knowledge, in this store even before it is current
    try {
      await storeScope.run(this, () => getPlayerInformations());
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
    await this.enqueueWrite(() => this.getDatabase()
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

  /** Keep the same reported settings as the game summary, even when the database is discarded. */
  private async recordingSettings(): Promise<Record<string, string> | undefined> {
    try {
      const rows = await this.getDatabase().selectFrom('GameMetadata').select(['Key', 'Value'])
        .where('Key', 'in', ['gameSpeed', 'mapType', 'mapSize', 'difficulty', 'startEra', 'maxTurns', 'victoryTypes'])
        .execute();
      return rows.length ? Object.fromEntries(rows.map(row => [row.Key, row.Value])) : undefined;
    } catch (error) {
      logger.warn('Could not read game settings for the recording', error);
      return undefined;
    }
  }

  /**
   * Drop all game events from the specified ID on, with the completion records of the
   * checkpoints among them, and unlink their observations, in one transaction. The observations
   * and their versions stay in history.
   * @returns the number of events dropped
   * @throws when the transaction fails, leaving everything as it was
   */
  private async dropEventsAfterId(id: number): Promise<number> {
    const db = this.getDatabase();
    const result = await this.enqueueWrite(() => db.transaction().execute(async (trx) => {
      const deleted = await trx.deleteFrom('GameEvents').where('ID', '>=', id).executeTakeFirst();
      await trx.deleteFrom('TurnCheckpoints').where('EventID', '>=', id).execute();
      await trx.deleteFrom('CheckpointSections').where('EventID', '>=', id).execute();
      await trx.updateTable('PlayerInformations').set({ ReportFromEventID: null })
        .where('ReportFromEventID', '>=', id).execute();
      for (const table of checkpointTables) {
        await (trx.updateTable(table) as any)
          .set({ CheckpointEventID: null })
          .where('CheckpointEventID', '>=', id)
          .execute();
      }
      return deleted;
    }));
    return Number(result.numDeletedRows) || 0;
  }

  /**
   * Set the knowledge store in resyncing mode (dropping all events with an ID later than the first incoming event)
   */
  setResyncing() {
    this.resyncing = true;
  }

  /**
   * Cap report reads below an event ID until the pending resync succeeds, such as 90000000 when a
   * save of turn 90 loads. Lowers an existing cap, never raises it, and does nothing outside a resync.
   */
  limitReads(ceiling: number): void {
    if (!this.resyncing || !Number.isFinite(ceiling)) return;
    if (ceiling < this.readLimit()) {
      this.readCeiling = ceiling;
      this.ceilingRevision++;
    }
  }

  /** The revision of the lowered ceiling at a report's entry or return. */
  readLimitRevision(): number {
    return this.ceilingRevision;
  }

  /**
   * The exclusive ceiling reports read below right now, or Infinity when uncapped. A report
   * compares it with the ceiling it started under, so one cannot return above a newly lowered cap.
   */
  readLimit(): number {
    return this.readCeiling ?? Infinity;
  }

  /** The newest retained turn end and ordinary event, as after opening or a resync. */
  private async retainedHeads(): Promise<{ checkpointId: number; eventId: number }> {
    const db = this.getDatabase();
    const event = await db.selectFrom('GameEvents').select(eb => eb.fn.max('ID').as('ID'))
      .where(sql<boolean>`ID % 1000000 < ${syntheticEventOffset}`).executeTakeFirst();
    const checkpoint = await db.selectFrom('TurnCheckpoints').select(eb => eb.fn.max('EventID').as('ID')).executeTakeFirst();
    return { checkpointId: Number(checkpoint?.ID ?? -1), eventId: Number(event?.ID ?? -1) };
  }

  /** Set both published heads at once. */
  private publishHeads(heads: { checkpointId: number; eventId: number }): void {
    this.publishedEventId = heads.eventId;
    this.publishedCheckpointId = heads.checkpointId;
  }

  /**
   * The newest recorded heads a report may read: the newest fully processed `PlayerDoneTurn` and
   * ordinary event, each -1 when there is none. While a resync is pending, both stay below the
   * reload ceiling, so turns a reload undid never show.
   */
  async readHeads(): Promise<{ checkpointId: number; eventId: number; ceiling: number }> {
    const ceiling = this.readCeiling;
    if (ceiling === undefined) {
      return { checkpointId: this.publishedCheckpointId, eventId: this.publishedEventId, ceiling: Infinity };
    }
    const db = this.getDatabase();
    const [checkpoint, event] = await Promise.all([
      db.selectFrom('TurnCheckpoints').select(eb => eb.fn.max('EventID').as('ID'))
        .where('EventID', '<', ceiling).where('EventID', '<=', this.publishedCheckpointId).executeTakeFirst(),
      db.selectFrom('GameEvents').select(eb => eb.fn.max('ID').as('ID'))
        .where('ID', '<', ceiling).where('ID', '<=', this.publishedEventId)
        .where(sql<boolean>`ID % 1000000 < ${syntheticEventOffset}`).executeTakeFirst(),
    ]);
    return { checkpointId: Number(checkpoint?.ID ?? -1), eventId: Number(event?.ID ?? -1), ceiling };
  }

  /**
   * Publish a turn checkpoint's completion record: its kind and the sections it recorded
   * successfully, written together once all its processors finished.
   */
  async recordCheckpointCompletion(
    checkpoint: CheckpointAttribution, playerID: number, kind: CheckpointKind, sections: Array<[string, number]>
  ): Promise<void> {
    await this.enqueueWrite(() => this.getDatabase().transaction().execute(async (trx) => {
      await trx.insertInto('TurnCheckpoints')
        .values({ EventID: checkpoint.eventId, Turn: checkpoint.turn, PlayerID: playerID, Kind: kind })
        .onConflict(oc => oc.column('EventID').doUpdateSet({ Turn: checkpoint.turn, PlayerID: playerID, Kind: kind }))
        .execute();
      await trx.deleteFrom('CheckpointSections').where('EventID', '=', checkpoint.eventId).execute();
      for (const [section, subject] of sections) {
        await trx.insertInto('CheckpointSections')
          .values({ EventID: checkpoint.eventId, Section: section, Subject: subject })
          .onConflict(oc => oc.doNothing())
          .execute();
      }
    }));
  }

  /**
   * Save the knowledge database
   */
  async saveKnowledge() {
    if (this.db) {
      await this.enqueueWrite(() => this.sqliteDb?.pragma('wal_checkpoint(RESTART)'));
    }
  }

  /**
   * Run one operation on this store unless it is closing. Close waits for every admitted operation
   * to finish before it stops writes. An operation that fails does not by itself block cleanup:
   * only its failed writes do, which the write queue records.
   *
   * @returns the operation's result, or undefined when the store no longer admits work
   */
  async admit<T>(operation: () => Promise<T>): Promise<T | undefined> {
    // Work nested in an operation already admitted here belongs to that operation.
    if (storeScope.getStore() === this) return await operation();
    if (this.closing || !this.db) return undefined;
    this.admitted++;
    try {
      return await storeScope.run(this, operation);
    } finally {
      if (--this.admitted === 0) for (const resolve of this.idleWaiters.splice(0)) resolve();
    }
  }

  /** Whether close has begun on this store. */
  isClosing(): boolean {
    return this.closing;
  }

  /** The game this store belongs to, once initialized. */
  getGameId(): string | undefined {
    return this.gameId;
  }

  /**
   * Add a write to the single-writer queue, refusing it once close has sealed the store. The task is
   * tracked until it really ends, since the queue's timeout only stops waiting for it. A failed or
   * timed-out write marks the store, so a working database missing that write is not deleted. A
   * constraint error or a caller's own rejection inside a rolled-back transaction loses nothing.
   */
  private enqueueWrite<T>(task: () => T | Promise<T>): Promise<T> {
    if (this.sealed || !this.db || (this.closing && storeScope.getStore() !== this)) {
      return Promise.reject(new Error('KnowledgeStore is closed to writes'));
    }
    const queued = this.writeQueue.add(() => {
      const running = Promise.resolve().then(task);
      this.runningWrites.add(running);
      running.then(() => this.runningWrites.delete(running), () => this.runningWrites.delete(running));
      return running;
    }) as Promise<T>;
    return queued.catch((error: unknown) => {
      if (!isConstraintError(error) && !rolledBackRejections.has(error as object)) this.writeFailed = true;
      throw error;
    });
  }

  /** Wait until every started write has ended. Returns false when one is still running at the deadline. */
  private async settleWrites(): Promise<boolean> {
    await this.writeQueue.onIdle();
    if (this.runningWrites.size === 0) return true;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<false>(resolve => { timer = globalThis.setTimeout(() => resolve(false), writeSettleTimeoutMs); });
    try {
      return await Promise.race([Promise.allSettled([...this.runningWrites]).then(() => true), deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Close the store. Stops admitting work at once, waits for admitted work to finish, runs
   * `finalWrites`, drains the write queue and closes the connection. When this store's last archive
   * attempt copied the game database and everything closed cleanly, the archive copy is refreshed
   * and the working database deleted. Every caller shares one close.
   */
  close(finalWrites?: () => Promise<void>): Promise<void> {
    this.closing = true;
    this.closePromise ??= this.closeOnce(finalWrites);
    return this.closePromise;
  }

  /** The body of {@link close}, run once. */
  private async closeOnce(finalWrites?: () => Promise<void>): Promise<void> {
    if (!this.db) return;
    const key = this.databasePath ? pathKey(this.databasePath) : undefined;
    const done = this.closeAndClean(finalWrites);
    if (key) releasingFiles.set(key, done.catch(() => undefined));
    try {
      await done;
    } finally {
      if (key && releasingFiles.get(key)) releasingFiles.delete(key);
    }
  }

  /** Drain, close and, when permitted, clean up the database. */
  private async closeAndClean(finalWrites?: () => Promise<void>): Promise<void> {
    if (this.admitted > 0) await new Promise<void>((resolve) => this.idleWaiters.push(resolve));

    let clean = true;
    try {
      if (finalWrites) await storeScope.run(this, finalWrites);
    } catch (error) {
      clean = false;
      logger.error('Final knowledge writes failed during close:', error);
    }
    this.sealed = true;
    try {
      if (!await this.settleWrites()) {
        clean = false;
        logger.error('A knowledge write was still running when the store closed');
      }
      await this.db!.destroy();
    } catch (error) {
      clean = false;
      logger.error('KnowledgeStore did not close cleanly:', error);
    }
    if (this.sqliteDb && !this.sqliteDb.open && this.databasePath) {
      const key = pathKey(this.databasePath);
      openFiles.get(key)?.delete(this.sqliteDb);
      if (!openFiles.get(key)?.size) openFiles.delete(key);
    }
    this.db = undefined;
    this.sqliteDb = undefined;
    this.newspaperStore = undefined;
    logger.info('KnowledgeStore closed');

    const archived = this.archivedDatabase;
    this.archivedDatabase = undefined;
    if (!archived) return;
    if (!clean || this.writeFailed) {
      logger.warn(`Keeping ${archived.source}: ${clean ? 'a write failed after the archive began' : 'the store did not close cleanly'}`);
      return;
    }
    if (openFiles.has(pathKey(archived.source))) {
      logger.warn(`Keeping ${archived.source}: another store still has it open`);
      return;
    }
    const attemptId = this.retainedAttemptId;
    const gameId = this.gameId!;
    const telemetryRoot = defaultTelemetryRoot();
    const check = () => {
      if (openFiles.has(pathKey(archived.source))) return 'another store reopened it';
      if (attemptId && (!this.isCurrent(gameId) || !isCurrentArchiveAttempt(telemetryRoot, gameId, attemptId))) {
        return 'the retained archive attempt is no longer current';
      }
      return undefined;
    };
    // Ordinary archives already have their store's permission. A retained archive also needs
    // its attempt to be current during final refresh and removal.
    let release: (() => Promise<void>) | undefined;
    try {
      if (attemptId) {
        release = await acquireArchiveGuard(telemetryRoot, gameId);
        if (!release) return;
      }
      const reason = check();
      if (reason) {
        logger.warn(`Keeping ${archived.source}: ${reason}`);
        return;
      }
      this.archiveFinalized = await refreshArchiveAndRemove(archived, check);
    } catch (error) {
      logger.warn(`Could not finish archive cleanup of ${archived.source}:`, error);
    } finally {
      await release?.();
    }
  }

  /** Whether the last archive was refreshed successfully during this store's close. */
  wasArchiveFinalized(): boolean {
    return this.archiveFinalized;
  }

  /**
   * Check if store is initialized
   */
  isInitialized(): boolean {
    return !!this.db;
  }

  /**
   * Validate, store and announce one game event under the turn in its ID. A `PlayerDoneTurn`
   * also records its checkpoint snapshot first. Callers deliver events one at a time in game
   * order; a victory returns its archive, which runs on as separately admitted work.
   */
  async handleGameEvent(
    id: number, type: string, payload: Record<string, any>, visibilityFlags?: number[],
    extraPayload?: Record<string, any>, capture?: CheckpointCapture,
  ): Promise<GameEventOutcome | undefined> {
    const admitted = await this.admit(() => this.processGameEvent(id, type, payload, visibilityFlags, extraPayload, capture));
    if (!admitted) logger.debug(`Dropped ${type} event ${id}: the knowledge store is closing`);
    return admitted;
  }

  /** Validate, store and forward one admitted game event. */
  private async processGameEvent(
    id: number, type: string, payload: Record<string, any>, visibilityFlags?: number[],
    extraPayload?: Record<string, any>, capture?: CheckpointCapture,
  ): Promise<GameEventOutcome> {
    try {
      // Check if we have a schema for this event type
      if (!(type in eventSchemas)) {
        logger.warn(`Unknown event type: ${type}`);
        return {};
      }

      // The event's own turn labels its row, its checkpoint and its notification
      const turn = eventTurn(id);

      // Drop events from the first replacement on. A failed resync, including a failed read of the
      // retained heads, keeps reads capped and is retried from the same ID with the next event.
      if (this.resyncing) {
        const from = this.resyncFrom ?? id;
        try {
          const droppedCount = await this.dropEventsAfterId(from);
          if (droppedCount > 0) {
            logger.warn(`Detected repeated events after resyncing. Dropped ${droppedCount} events after ID ${from}`);
          }
          const heads = await this.retainedHeads();
          // Publish the retained heads and lift the cap together, so no read sees one without the other
          this.publishHeads(heads);
          this.resyncing = false;
          this.resyncFrom = undefined;
          this.readCeiling = undefined;
        } catch (error) {
          // Recording and notifications go on; the retry removes this event too, which reports never showed.
          this.resyncFrom = from;
          logger.error(`Error dropping events after ID ${from}; reports stay capped until a resync succeeds:`, error);
        }
      }

      // Get the corresponding schema
      const schema = eventSchemas[type as EventName];

      // Other blocking reasons
      if (type == "TileRevealed" && payload["PlayerID"] >= MaxMajorCivs)
        return {};
      if (payload["PlotX"] == -2147483647 || payload["PlotY"] == -2147483647) 
        return {};
      if (payload["OldPopulation"] && payload["OldPopulation"] == payload["NewPopulation"])
        return {};
      if (type == "IdeologyAdopted" && extraPayload?.["BranchLocked"])
        return {};

      // Validate the event object against the schema
      const result = schema.passthrough().safeParse(payload);

      if (result.success) {
        const data: any = result.data;
        const mappedType = renamedEventTypes[type] ?? type;
        // Postprocess the event
        if (extraPayload)
          Object.assign(data, extraPayload);
        // The archive report and summary use the numeric victory type; storeGameEvent explains
        // VictoryType to its name in data for the stored event and metadata.
        const victoryType = type == "PlayerVictory" ? data.VictoryType : undefined;
        
        // Store the event. Even a failed victory write must let an opted-in session receive
        // a failed archive result and tear down instead of waiting indefinitely.
        let eventWriteFailed = false;
        let stored = false;
        try {
          stored = await this.storeGameEvent(id, mappedType, data, visibilityFlags, turn);
          await this.setMetadata("lastID", id.toString());
        } catch (error) {
          if (type !== "PlayerVictory" || typeof data.PlayerID !== "number") throw error;
          eventWriteFailed = true;
          logger.error('Could not record the victory event:', error);
        }
        // Reports see a stored event once it is fully processed; a turn end waits for its checkpoint.
        const publish = () => {
          if (stored && id > this.publishedEventId) this.publishedEventId = id;
        };
        if (type !== "PlayerDoneTurn") publish();

        // Handle special events for notification
        if (typeof data.PlayerID === "number") {
          // Special: Victory. The PlayerVictory notification is held until
          // after the archive attempt completes. For retained games the
          // manager also closes the store before sending the notification.
          // The archive is admitted as its own work, so later events go on
          // while it saves the replay and waits, and close still waits for it.
          if (type == "PlayerVictory") {
            const victory = storeScope.exit(() => this.admit(() => {
              const attempt = this.victoryChain.then(() => this.handleVictory(id, data, eventWriteFailed, victoryType));
              this.victoryChain = attempt.then(() => undefined, () => undefined);
              return attempt;
            }));
            return { victory };
          }
          // Track active player on turn events
          if (type === "PlayerDoTurn") {
            knowledgeManager.updateActivePlayer(data.PlayerID);
          } else if (type === "PlayerDoneTurn") {
            // Record what the game captured at this turn end, so it is kept without any seat
            const outcome = await recordTurnCheckpoint({ turn, eventId: id }, data.PlayerID, capture);
            if (id > this.publishedCheckpointId) this.publishedCheckpointId = id;
            publish();
            knowledgeManager.updateActivePlayer(data.NextPlayerID);
            // A seat learns its own capture and timeline from the notice, even when sections failed
            MCPServer.getInstance().sendNotification(type, data.PlayerID, turn, id, {
              ...data, Timeline: capture?.timeline ?? null, Steered: outcome.steered,
            });
            return {};
          }
          // Every notice names the timeline its event arrived on, not the one current when it is sent
          MCPServer.getInstance().sendNotification(type, data.PlayerID, turn, id, { ...data, Timeline: capture?.timeline ?? null });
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
    return {};
  }

  /** Whether this store is still the manager's store for `gameId`. */
  private isCurrent(gameId: string): boolean {
    return knowledgeManager.isActiveStore(this) && this.gameId === gameId;
  }

  /**
   * Victory: save the replay, wait for the last writes, archive this store's game and only then
   * send PlayerVictory, so clients receive it after the archive attempt ends, even a failed one.
   * The attempt belongs to this store: it archives this store's own database and grants cleanup
   * only to this store. It holds the game's archive guard from the moment it supersedes the earlier
   * attempt until it publishes its own, so no seat can act on old permission in between. A
   * standalone heartbeat resets undici's bodyTimeout on the SSE channel before the (potentially
   * 5+ minute) replay save.
   */
  private async handleVictory(id: number, data: any, eventWriteFailed: boolean, victoryType: number): Promise<RetainedVictory | undefined> {
    if (this.retainedVictoryStarted) return;
    const gameId = this.gameId!;
    const databasePath = this.databasePath!;
    const telemetryRoot = defaultTelemetryRoot();
    MCPServer.getInstance().sendHeartbeat();
    // Preserve the ordinary event intake behavior when recording the event threw.
    let retention = eventWriteFailed ? await readHostRetention() : undefined;
    if (eventWriteFailed && !retention) return;
    // An earlier attempt's permission ends here, here and in Vox Agents.
    this.archivedDatabase = undefined;
    if (eventWriteFailed) this.writeFailed = true;
    const guard = await supersedeArchiveAttempt(telemetryRoot, gameId);
    retention ??= await readHostRetention();
    if (retention) this.retainedVictoryStarted = true;

    let result: ArchiveResult | null = null;
    let retainedResult: RetainedArchiveResult = { complete: false, telemetry: [] };
    try {
      MCPServer.getInstance().sendHeartbeat();
      await this.setMetadata("victoryPlayerID", data.PlayerID);
      await this.setMetadata("victoryType", data.VictoryType);
      await this.saveKnowledge();
      MCPServer.getInstance().sendHeartbeat();

      // Save replay before archiving
      logger.info('Victory detected - saving replay and archiving game data');
      try {
        if ((await syncGameIdentity())?.gameId !== gameId) throw new Error('The completed game is no longer loaded');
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

      if (!this.isCurrent(gameId)) {
        logger.warn(`Skipping the archive of game ${gameId}: its knowledge store was replaced`);
      } else if (retention) {
        if (this.hostPrefix && retention.prefix !== this.hostPrefix) throw new Error('Standalone host changed');
        retainedResult = await archiveRetainedGameData({
          gameId, databasePath, telemetryRoot, guardHeld: guard.held,
          recordingSettings: retention.rlRecording ? await this.recordingSettings() : undefined,
          isLiveGame: async () => {
            if ((await syncGameIdentity())?.gameId !== gameId) return false;
            return (await readHostRetention())?.prefix === retention.prefix;
          },
        }, retention);
      } else {
        const experiment = await this.getMetadata('experiment') ?? "none";
        result = await archiveGameData({
          gameId, experiment, databasePath, telemetryRoot, hostPrefix: this.hostPrefix,
          recordingSettings: await this.recordingSettings(),
          guardHeld: guard.held,
          // Civ V may have loaded another game during the waits; its autosave must not stand in for this one.
          isLiveGame: async () => (await syncGameIdentity())?.gameId === gameId &&
            (!this.hostPrefix || (await bridgeManager.executeLuaScript('return VoxDeorumHost', 'client')).result === this.hostPrefix),
        });
      }
    } catch (error) {
      logger.error(`Victory archive of game ${gameId} failed:`, error);
      result = null;
    } finally {
      await guard.release();
    }

    if (retention) {
      if (this.isCurrent(gameId) && retainedResult.attemptId) {
        this.retainedAttemptId = retainedResult.attemptId;
        this.archivedDatabase = retainedResult.database;
      }
      // Do not close inside this admitted event; close waits for it to leave.
      return {
        gameId, hostPrefix: retention.prefix, playerId: data.PlayerID, victoryType,
        turn: eventTurn(id), eventId: id, archive: retainedResult,
      };
    }

    if (!this.isCurrent(gameId)) {
      logger.warn(`Not sending PlayerVictory for game ${gameId}: its knowledge store was replaced`);
      return;
    }
    this.archivedDatabase = result?.database;

    MCPServer.getInstance().sendNotification("PlayerVictory", data.PlayerID, eventTurn(id), id, {
      gameID: gameId,
      attemptId: result?.attemptId ?? null,
      archivedTelemetry: result?.telemetry ?? [],
    });
    return undefined;
  }

  /**
   * Store a game event with automatic visibility determination. A game event passes its own
   * turn; a synthetic event defaults to the newest turn received.
   */
  async storeGameEvent<T extends object>(
    id: number, type: string, payload: T, visibilityFlags?: number[], turn: number = knowledgeManager.getTurn()
  ): Promise<boolean> {
    if (type === 'PantheonFounded' && 'BeliefType' in payload && typeof payload.BeliefType === 'number') {
      payload = { ...payload, BeliefName: payload.BeliefType };
    }
    // GoodyType becomes a localized notification. Keep the reward key alongside it for the newspaper.
    if (type === 'GoodyHutReceivedBonus' && 'GoodyType' in payload && typeof payload.GoodyType === 'number') {
      payload = { ...payload, GoodyKey: payload.GoodyType };
    }
    // Explain the enums for LLM readability
    payload = await gameDatabase.localizeObject(explainEnums(payload));
    
    // Create event object with visibility markers
    const eventWithVisibility = applyVisibility(
      {
        ID: id,
        Turn: turn,
        Type: type,
        Payload: payload,
      } as any,
      visibilityFlags
    );

    try {
      await this.enqueueWrite(() => this.getDatabase()
        .insertInto('GameEvents')
        .values(eventWithVisibility)
        .execute());
      logger.debug(`Storing event: ${id} / ${type} at turn ${turn}, visibility: [${visibilityFlags}]`, payload);
      return true;
    } catch (error) {
      logger.warn(`Failed to store event: ${id} / ${type} at turn ${turn}, ${String(error)}`);
      return false;
    }
  }

  /**
   * Batch store multiple TimedKnowledge entries in a single transaction
   * Used for events and other time-based knowledge that doesn't track versions
   *
   * @param tableName - The table name in the database (must be a key of KnowledgeDatabase)
   * @param items - Array of items to store, each containing key, data, and optional visibility flags.
   *   An item from a turn checkpoint takes that checkpoint's turn and link.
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
      checkpoint?: CheckpointAttribution;
    }>
  ): Promise<void> {
    const db = this.getDatabase();
    const defaultTurn = knowledgeManager.getTurn();

    try {
      // Process all items in a single transaction for efficiency
      await this.enqueueWrite(() => db.transaction().execute(async (trx) => {
        for (const item of items) {
          const { extra, data, visibilityFlags, turn: itemTurn, checkpoint } = item;
          const turn = checkpoint?.turn ?? (itemTurn !== undefined && itemTurn >= 0 ? itemTurn : defaultTurn);

          // Prepare the new entry with TimedKnowledge fields
          const newEntry: any = {
            ...data,
            ...extra,
            Turn: turn
          };
          newEntry.Payload ??= {};
          linkCheckpoint(newEntry, checkpoint);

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
      const inserted = await this.enqueueWrite(() => db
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
    const result = await this.enqueueWrite(() => db.transaction().execute(transaction => noteRefusals(() => operation(transaction))));
    return result as TResult;
  }

  /** Read the current game's newspaper tables directly. */
  getNewspaperStore(): LiveNewspaperStore {
    const store = this.newspaperStore;
    if (!store) throw new Error('Newspaper storage is not initialized.');
    return store;
  }

  /**
   * Serialize a newspaper write with other game data writes. The operation writes inside one SQLite
   * transaction, as the live newspaper store does, so a refusal it raises, such as a check for
   * another game or an already saved cutoff, rolls back and does not count as a failed write.
   */
  async runNewspaperWrite<TResult>(operation: (store: LiveNewspaperStore) => TResult): Promise<TResult> {
    const store = this.getNewspaperStore();
    return await this.enqueueWrite(() => noteRefusals(() => operation(store))) as TResult;
  }

  /**
   * Batch store multiple MutableKnowledge entries in a single transaction
   * Handles versioning, change tracking, and visibility automatically for each item
   *
   * An ordinary write is skipped when nothing changed. An item from a turn checkpoint always
   * appends a version, with that checkpoint's turn, link and visibility, so the checkpoint can be
   * found by turn or event ID even when it matches the previous row. Its `Changes` lists gameplay
   * fields only, leaving out visibility columns, so it is empty when the gameplay is unchanged, and
   * its `carryForward` fields, such as a rationale, are then copied from that previous row.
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
      checkpoint?: CheckpointAttribution;
      carryForward?: string[];
    }>
  ): Promise<void> {
    const db = this.getDatabase();
    const defaultTurn = knowledgeManager.getTurn();

    try {
      // Process all items in a single transaction for efficiency
      await this.enqueueWrite(() => db.transaction().execute(async (trx) => {
        for (const item of items) {
          const { key, data, visibilityFlags, ignoreFields, turn: itemTurn, checkpoint, carryForward } = item;
          const turn = checkpoint?.turn ?? (itemTurn !== undefined && itemTurn >= 0 ? itemTurn : defaultTurn);

          // Find the latest version for this key
          const latestEntry = await (trx
            .selectFrom(tableName)
            .selectAll() as any)
            .where('Key' as any, '=', key)
            .where('IsLatest' as any, '=', 1)
            .executeTakeFirst() as MutableKnowledge | null;

          // Calculate version number and detect changes. A checkpoint stores its own visibility,
          // but who can see a row is not a change to the row's gameplay fields.
          const newVersion = latestEntry ? (latestEntry.Version) + 1 : 1;
          const ignored = checkpoint ? [...(ignoreFields ?? []), ...visibilityFields] : ignoreFields;
          const changes = detectChanges(latestEntry, data as any, ignored);

          // Skip if no changes detected (for updates), unless a checkpoint must be recorded
          const unchanged = !!latestEntry && changes.length === 0;
          if (unchanged && !checkpoint) {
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
          if (unchanged) {
            for (const field of carryForward ?? []) newEntry[field] = (latestEntry as any)[field];
          }
          linkCheckpoint(newEntry, checkpoint);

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
      await this.enqueueWrite(() => db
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
    await this.admit(() => this.enqueueWrite(() => this.getDatabase()
      .insertInto('RenderEvents')
      .values({
        Time: time,
        Turn: turn,
        Event: event,
        Payload: JSON.stringify(payload),
      })
      .execute()));
  }
}
