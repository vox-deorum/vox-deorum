/**
 * Central orchestrator for all knowledge-related operations.
 * Monitors game state changes and manages persistence.
 */

import { createLogger } from '../utils/logger.js';
import { bridgeManager, gameDatabase, MCPServer } from '../server.js';
import { enumMappingTables, type TableChecksum } from '../database/manager.js';
import { GameIdentity, syncGameIdentity } from './getters/game-identity.js';
import { KnowledgeStore, storeScope, type RetainedVictory } from './store.js';
import { defaultTelemetryRoot } from './helpers/archive.js';
import { isCurrentArchiveAttempt } from './helpers/database-files.js';
import path from 'path';
import { MaxMajorCivs } from './schema/base.js';
import { LuaFunction } from '../bridge/lua-function.js';
import type { GameEvent as BridgeGameEvent } from '../bridge/manager.js';
import {
  buildNewspaperGameCatalog, needsNewspaperGameCatalog, newspaperGameCatalogKey, newspaperGameCatalogVersion,
} from '../newspaper/evidence/game-catalog.js';

const logger = createLogger('KnowledgeManager');
const RENDER_PREFIX = 'Render:';

export function extractRenderEventForStorage(
  data: Pick<BridgeGameEvent, 'type' | 'payload'>
) {
  if (typeof data.type !== 'string' || !data.type.startsWith(RENDER_PREFIX)) {
    return null;
  }

  const event = data.type.slice(RENDER_PREFIX.length);
  const { time, turn, ...payload } = data.payload;

  return {
    time: time as number,
    turn: turn as number,
    event,
    payload,
  };
}

export class KnowledgeManager {
  private gameIdentity?: GameIdentity;
  private knowledgeStore?: KnowledgeStore;
  private autoSaveTimer: NodeJS.Timeout | null = null;
  private dllConnected: boolean = false;
  private mappingsReady?: Promise<boolean>;
  private gameLanguage?: string;
  private tableChecksums?: LuaFunction;
  /** Game context checks, switches and shutdown run one at a time, in arrival order. */
  private transitions: Promise<void> = Promise.resolve();
  private shuttingDown = false;

  private config = {
    databasePath: 'data/',
    autoSaveInterval: 30000,
  };

  /**
   * Setup event listeners for SSE and Bridge Service events
   */
  async initialize() {
    bridgeManager.on('connected', () => {
      logger.info('Bridge Service connected');
      this.checkGameContext();
    });
    bridgeManager.on('gameEvent', async (data) => {
      logger.debug(`Game event received: ${data.id ?? "unknown"} of ${data.type}`, data);
      if (data.type == "dll_status") {
        if (data.payload.connected === true) {
          // Change the status
          this.dllConnected = true;
          await this.checkGameContext();
          // A check started before the DLL was up may have failed for lack of a game; try once more now that it is
          if (this.mappingsReady === undefined) await this.checkGameContext();
          // Hold everything back when the mappings don't match the live game
          if (!(await this.mappingsReady)) return;
          // Register analytical functions
          const eventVisibility = await LuaFunction.fromFile(
            'event-visibility.lua',
            '!PostProcessGameEvent',
            ['eventType', 'payload'],
            { '${MaxMajorCivs}': String(MaxMajorCivs) }
          ).register();
          if (!eventVisibility) logger.error("Failed to register the event visibility analysis function!");
          // Send the notification
          MCPServer.getInstance().sendNotification("DLLConnected", -1, -1, -1);
        } else if (this.dllConnected) {
          this.dllConnected = false;
          // A reload or a different game may change the tables, so rebuild the mappings on the next connection
          this.mappingsReady = undefined;
          this.knowledgeStore?.setResyncing();
          MCPServer.getInstance().sendNotification("DLLDisconnected", -1, -1, -1);
        }
      } else if (this.knowledgeStore) {
        // The event belongs to the store current on arrival, even if a switch begins while it waits
        const store = this.knowledgeStore;
        if (store.isClosing()) return;
        const renderEvent = extractRenderEventForStorage(data);
        if (renderEvent) {
          await store.admit(async () => {
            await store.insertRenderEvent(
              renderEvent.time,
              renderEvent.turn,
              renderEvent.event,
              renderEvent.payload
            );
            // Forward render events as MCP notifications for downstream consumers (e.g., OBS segment recording)
            MCPServer.getInstance().sendNotification(
              renderEvent.event,
              typeof renderEvent.payload.playerID === "number" ? renderEvent.payload.playerID : -1,
              renderEvent.turn,
              -1,
              renderEvent.payload
            );
          });
        } else {
          // Stored events are named through the enum mappings: wait while they load, drop events after a mismatch
          if (!(await this.mappingsReady)) return;
          // The context check itself may close this store, so wait before admitting the event.
          await this.transitions;
          if (!this.isActiveStore(store)) return;
          const victory = await store.handleGameEvent(data.id, data.type, data.payload, data.visibility, data.extraPayload);
          if (victory) await this.finishRetainedVictory(store, victory);
        }
      }
    });
    this.startAutoSave();
  }

  /**
   * Run a game context change after the ones already started, so only one store is ever opened or
   * closed at a time.
   */
  private serialize(task: () => Promise<void>): Promise<void> {
    const run = this.transitions.then(task);
    this.transitions = run.catch(() => undefined);
    return run;
  }

  /**
   * Close the exact store that archived the retained game, after the event leaves admitted work.
   * A context switch that has already closed or replaced it cannot give the session permission
   * to remove working databases. Report failure as well as success to start session teardown.
   */
  private finishRetainedVictory(store: KnowledgeStore, victory: RetainedVictory): Promise<void> {
    return this.serialize(async () => {
      let finalized = false;
      const matchingStore = this.isActiveStore(store) && store.getGameId() === victory.gameId;
      if (matchingStore) {
        try {
          MCPServer.getInstance().sendHeartbeat();
          await this.closeGameContext();
          finalized = store.wasArchiveFinalized();
        } catch (error) {
          logger.error(`Could not finish the retained archive of game ${victory.gameId}:`, error);
        }
      }
      const { archive } = victory;
      const currentAttempt = matchingStore && !!archive.attemptId &&
        isCurrentArchiveAttempt(defaultTelemetryRoot(), victory.gameId, archive.attemptId);
      MCPServer.getInstance().sendNotification("PlayerVictory", victory.playerId, victory.turn, victory.eventId, {
        gameID: victory.gameId,
        hostPrefix: victory.hostPrefix,
        victoryType: victory.victoryType,
        archiveSucceeded: currentAttempt && archive.complete && finalized,
        archiveFolder: archive.folder ?? null,
        databasePath: archive.database?.archive ?? null,
        savePath: archive.save ?? null,
        recordingPath: archive.recording ?? null,
        attemptId: currentAttempt ? archive.attemptId : null,
        archivedTelemetry: currentAttempt ? archive.telemetry : [],
      });
    });
  }

  /**
   * Check game context and detect changes
   */
  private checkGameContext(): Promise<void> {
    return this.serialize(async () => {
      if (!this.shuttingDown) await this.checkGameContextNow();
    });
  }

  /** The body of {@link checkGameContext}, run inside a serialized transition. */
  private async checkGameContextNow(): Promise<void> {
    // Never switch to a game (and start agents) before the mappings match it
    if (!(await this.ensureEnumMappings())) return;
    try {
      const gameIdentity = await syncGameIdentity();
      if (gameIdentity && gameIdentity.gameId !== this.gameIdentity?.gameId) {
        logger.info(`Game context change detected: ${this.gameIdentity?.gameId ?? "(empty)"} -> ${gameIdentity.gameId}`);
        await this.switchGameContext(gameIdentity);
        return;
      }
      if (gameIdentity && this.knowledgeStore) await this.refreshNewspaperGameCatalog();
    } catch (error) {
      logger.error('Error checking game context:', error);
    }
  }

  /**
   * Build the enum mappings once per DLL connection, now that a live game exists to check them against
   * @returns true when the mappings match the live game
   */
  private ensureEnumMappings(): Promise<boolean> {
    this.mappingsReady ??= this.loadEnumMappings();
    return this.mappingsReady;
  }

  /**
   * Reload the enum mappings and verify them with the live game's table checksums.
   * Without a game to ask, it gives up quietly and retries on the next connection.
   * A mismatch pauses the game and stays failed until the DLL reconnects.
   */
  private async loadEnumMappings(): Promise<boolean> {
    try {
      this.tableChecksums ??= LuaFunction.fromFile('get-table-checksums.lua', 'getTableChecksums', ['tableNames']);
      const response = await this.tableChecksums.execute(enumMappingTables.map(([tableName]) => tableName).join(','));
      if (!response.success) {
        logger.warn('Could not read table checksums from the game, retrying on the next connection', response.error);
        this.mappingsReady = undefined;
        return false;
      }

      const envelope = response.result as { language?: unknown; tables?: unknown } | undefined;
      if (!envelope || typeof envelope.tables !== 'object' || envelope.tables === null || Array.isArray(envelope.tables)) {
        logger.warn('Could not read table checksum envelope from the game, retrying on the next connection');
        this.mappingsReady = undefined;
        return false;
      }
      const tables = envelope.tables as Record<string, TableChecksum>;
      if (!enumMappingTables.every(([table]) => Number.isFinite(tables[table]?.Count) && Number.isFinite(tables[table]?.Checksum))) {
        logger.warn('Game returned incomplete table checksums, retrying on the next connection');
        this.mappingsReady = undefined;
        return false;
      }
      const language = typeof envelope.language === 'string' && envelope.language.trim() && envelope.language !== 'auto'
        ? envelope.language : undefined;
      await gameDatabase.reloadMappings(tables, language);
      this.gameLanguage = language;
      return true;
    } catch (error) {
      logger.error(`Enum mappings do not match the live game, pausing the game: ${error instanceof Error ? error.message : String(error)}`);
      // Stop advertising the previous game: its store would be read with mappings that don't fit the live game
      await this.closeGameContext();
      await bridgeManager.pauseGame();
      return false;
    }
  }

  /**
   * Whether the enum mappings are verified for the current DLL connection, waiting if a check is in progress.
   * Clients should only be pointed at a game when this is true.
   */
  async isGameVerified(): Promise<boolean> {
    return (await this.mappingsReady) ?? false;
  }

  /**
   * Save and close the current game's store, leaving no active game. The store stays current while
   * its admitted work finishes, and the next game opens only after the close, including any cleanup
   * of an archived database, is done.
   */
  private async closeGameContext(): Promise<void> {
    if (this.autoSaveTimer) {
      clearInterval(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }
    const store = this.knowledgeStore;
    const identity = this.gameIdentity;
    if (store) {
      await store.close(identity ? () => this.writeSave(store, identity) : undefined);
      if (this.knowledgeStore === store) this.knowledgeStore = undefined;
    }
    if (this.gameIdentity === identity) this.gameIdentity = undefined;
  }

  /** Whether a store is the manager's current store. */
  isActiveStore(store: KnowledgeStore): boolean {
    return this.knowledgeStore === store;
  }

  /**
   * Switch to a new game context
   */
  private async switchGameContext(identity: GameIdentity): Promise<void> {
    await this.closeGameContext();
    if (this.shuttingDown) return;
    const live = await syncGameIdentity();
    if (!live || live.gameId !== identity.gameId) {
      logger.warn(`Game ${identity.gameId} changed while its predecessor closed; waiting for the next context check`);
      return;
    }
    identity = live;

    // Load knowledge store
    this.gameIdentity = identity;
    await this.openKnowledge(identity.gameId);
    await this.refreshNewspaperGameCatalog();
    if (this.shuttingDown) return;
    this.startAutoSave();

    // Notify our clients
    MCPServer.getInstance().sendNotification("GameSwitched", -1, this.getTurn(),
        parseInt(await this.getStore().getMetadata("lastID") ?? "-1"), { gameID: identity.gameId, startTurn: identity.startTurn });
  }

  /** Save current rules for offline replay, retrying on reconnect if the last build failed. */
  private async refreshNewspaperGameCatalog(): Promise<void> {
    const store = this.knowledgeStore;
    if (!store) return;
    await store.admit(() => this.writeNewspaperGameCatalog(store));
  }

  /** Read, build and save the newspaper catalog in one admitted operation on a store. */
  private async writeNewspaperGameCatalog(store: KnowledgeStore): Promise<void> {
    try {
      // Read plain text so the database's JSON plugin cannot decode it before validation.
      const row = await store.getDatabase().withoutPlugins().selectFrom('GameMetadata').select('Value')
        .where('Key', '=', newspaperGameCatalogKey).executeTakeFirst();
      if (!needsNewspaperGameCatalog(row?.Value)) return;
      const language = gameDatabase.getLanguage();
      const gameLanguage = this.gameLanguage ?? language;
      const catalog = await buildNewspaperGameCatalog(gameDatabase, gameLanguage);
      await store.setMetadata(newspaperGameCatalogKey, JSON.stringify({
        ...catalog, version: newspaperGameCatalogVersion, language, gameLanguage,
      }));
    } catch (error) {
      logger.warn('Could not save the newspaper game catalog', { error });
    }
  }

  /**
   * Start auto-save timer
   */
  private startAutoSave(): void {
    if (this.autoSaveTimer) {
      clearInterval(this.autoSaveTimer);
    }

    this.autoSaveTimer = setInterval(() => {
      this.saveKnowledge();
    }, this.config.autoSaveInterval);
  }

  /**
   * Save current knowledge to database
   */
  async saveKnowledge(): Promise<void> {
    const store = this.knowledgeStore;
    const identity = this.gameIdentity;
    if (!identity || !store) return;

    try {
      // A closing store refuses the save; its close writes the last one.
      await store.admit(() => this.writeSave(store, identity));
    } catch (error) {
      logger.error('Failed to save knowledge:', error);
    }
  }

  /** Write the save metadata and checkpoint one store. Throws on failure. */
  private async writeSave(store: KnowledgeStore, identity: GameIdentity): Promise<void> {
    logger.debug(`Saving knowledge for game: ${identity.gameId}`);
    await store.setMetadata('turn', identity.turn.toString());
    await store.setMetadata('lastSave', Date.now().toString());
    await store.saveKnowledge();
  }

  /**
   * Load knowledge for a specific game
   */
  async loadKnowledge(gameId: string): Promise<void> {
    await this.serialize(async () => {
      if (this.shuttingDown) return;
      await this.closeGameContext();
      await this.openKnowledge(gameId);
    });
  }

  /** Open one store within a serialized context transition. */
  private async openKnowledge(gameId: string): Promise<void> {
    logger.debug(`Loading knowledge for game: ${gameId}`);
    
    // The store becomes current only once it is fully open
    const store = new KnowledgeStore();
    this.knowledgeStore = undefined;
    try {
      // Build database path based on game ID
      const dbPath = path.join(this.config.databasePath, `${gameId}.db`);
      
      // Initialize the store with the database
      await store.initialize(dbPath, gameId);
      this.knowledgeStore = store;
      
      // Log successful load
      const lastSave = await store.getMetadata('lastSave');
      if (lastSave) {
        logger.info(`Loaded knowledge from save at: ${new Date(parseInt(lastSave)).toISOString()}`);
      }
      
    } catch (error) {
      logger.error('Failed to load knowledge:', error);
      if (this.knowledgeStore === store) this.knowledgeStore = undefined;
      await store.close().catch(() => undefined);
    }
  }

  /**
   * Cleanup and shutdown
   */
  async shutdown(): Promise<void> {
    logger.info('Shutting down KnowledgeManager');

    if (this.autoSaveTimer) {
      clearInterval(this.autoSaveTimer);
      this.autoSaveTimer = null;
    }

    // Wait for a switch in progress, then save and close the store with its admitted work and cleanup
    const transition = this.serialize(() => this.closeGameContext());
    this.shuttingDown = true;
    await transition;
  }
  
  /**
   * Get current knowledge store instance (for testing or direct access)
   */
  getStore(): KnowledgeStore {
    // An admitted operation keeps the store it was admitted to
    const bound = storeScope.getStore();
    if (bound) return bound;
    if (bound === null) throw new Error('No knowledge store was open when the operation began');
    if (!this.knowledgeStore) {
      throw new Error('KnowledgeStore not initialized. Call loadKnowledge() first.');
    }
    if (this.knowledgeStore.isClosing()) {
      throw new Error('The game is closing; try again once the next game is loaded.');
    }
    return this.knowledgeStore;
  }

  /**
   * Run one operation, such as a tool call, as admitted work on the current store, so every store
   * access inside it reaches that store and a closing store waits for it. Throws when the store is
   * closing. Without a store the operation runs unbound.
   */
  async runAdmitted<T>(operation: () => Promise<T>): Promise<T> {
    const store = this.knowledgeStore;
    if (storeScope.getStore() !== undefined) return await operation();
    if (!store) return await storeScope.run(null, operation);
    const result = await store.admit(async () => ({ value: await operation() }));
    if (!result) throw new Error('The game is closing; try again once the next game is loaded.');
    return result.value;
  }

  /**
   * Get current game turn
   */
  getTurn(): number {
    return this.gameIdentity?.turn ?? -1;
  }

  /**
   * Get current active player ID
   */
  getActivePlayerId(): number {
    return this.gameIdentity?.activePlayerId ?? -1;
  }

  /**
   * Get current game ID
   */
  getGameId(): string {
    return this.gameIdentity?.gameId ?? "";
  }

  /** The current game's first turn, when the live game reported it. A later-era start begins past turn 0. */
  getStartTurn(): number | undefined {
    return this.gameIdentity?.startTurn;
  }

  /**
   * Update current game turn
   */
  updateTurn(turn: number) {
    if (this.gameIdentity && turn > this.gameIdentity.turn) {
      this.gameIdentity.turn = turn;
      logger.warn(`Game turn progressed to ${turn}`)
    }
  }

  /**
   * Update the active player (no longer handles pause/unpause)
   */
  updateActivePlayer(newID?: number) {
    if (!this.gameIdentity) return;
    const changed = newID !== undefined && newID !== this.gameIdentity.activePlayerId;
    if (changed) {
      this.gameIdentity.activePlayerId = newID;
      logger.info(`Active player changed to: ${this.getActivePlayerId()}`);
    }
  }
}
