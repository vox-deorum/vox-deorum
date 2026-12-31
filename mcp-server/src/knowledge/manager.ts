/**
 * Central orchestrator for all knowledge-related operations.
 * Monitors game state changes and manages persistence.
 */

import { createLogger } from '../utils/logger.js';
import { bridgeManager, gameDatabase, MCPServer } from '../server.js';
import { enumMappingTables, GameDataUnavailableError, type TableChecksum } from '../database/manager.js';
import { GameIdentity, syncGameIdentity } from './getters/game-identity.js';
import { eventTurn, KnowledgeStore, storeScope, type RetainedVictory } from './store.js';
import { eventSchemas } from './schema/events/index.js';
import { defaultTelemetryRoot } from './helpers/archive.js';
import { resumeCampaign } from './helpers/resume.js';
import { isCurrentArchiveAttempt } from './helpers/database-files.js';
import path from 'path';
import { MaxMajorCivs } from './schema/base.js';
import { LuaFunction } from '../bridge/lua-function.js';
import type { GameEvent as BridgeGameEvent } from '../bridge/manager.js';
import { turnCheckpointCaptureName, turnCheckpointCaptureScript } from './turn-checkpoint-capture.js';
import { recordDirectiveUpdate, type DirectiveUpdates } from './helpers/directives.js';
import type { DirectiveContext } from './schema/timed.js';
import { randomUUID } from 'node:crypto';
import { readTacticalFlavorsSwitch } from '../utils/strategies/tactical-flavors.js';
import {
  buildNewspaperGameCatalog, needsNewspaperGameCatalog, newspaperGameCatalogKey, newspaperGameCatalogVersion,
} from '../newspaper/evidence/game-catalog.js';

const logger = createLogger('KnowledgeManager');
const RENDER_PREFIX = 'Render:';
/** The ways a player can leave a game, as VD's mod reports them in PlayerLeftGame. */
const playerLeftReasons: unknown[] = ['menu', 'load', 'quit'];

/**
 * Registration, verification and context checks belong to one DLL connection. Loading a save
 * starts a new connection. When a later check of the same connection finds a different game, the
 * DLL reloaded without MCP seeing it, for example while the event stream was down, and the
 * connection starts afresh.
 */
interface DllConnection {
  mappingsReady?: Promise<boolean>;
  visibilityRegistered?: boolean;
  checkpointRegistered?: boolean;
  /** The latest context check queued for this connection. Events arriving now are bound to it. */
  check?: ContextCheck;
  /** The game a check found this connection running. */
  gameId?: string;
  /** Missing-capture reasons already warned about on this connection. */
  captureWarnings: Set<string>;
  /**
   * The opaque timeline of the game this connection was verified to run, issued when a check
   * first finds the live game and cleared when the connection restarts for another game.
   */
  timeline?: string;
  /**
   * Whether the game enables the tactical flavors, read once when the connection is first
   * verified. A failed read counts as off for the whole connection, so reports on one timeline
   * never change with a later read.
   */
  tacticalFlavors?: boolean;
  /** The latest instructions recorded by actions on this connection, by player. */
  directives: DirectiveUpdates;
}

/** One context check of a connection, and what it decides for the events received while it is the latest. */
interface ContextCheck {
  /**
   * The store the check opened or confirmed for the connection's game, or undefined when it
   * verified none. An event is recorded only into the store verified by the check that was latest
   * when the event arrived.
   */
  store: Promise<KnowledgeStore | undefined>;
  /**
   * The newest event turn received while this was the latest check and before it confirmed which
   * game the connection runs. Those events may belong to another game, so their turns wait here
   * and count only if the check finds the live game.
   */
  heldTurn: number;
  /** The earliest event turn held the same way, which can lower the read ceiling. */
  heldMinTurn: number;
  /** Whether the check confirmed the connection runs the live game. Turns received after that advance the live turn at once. */
  confirmed: boolean;
  /**
   * The read ceiling the check froze on confirming the game, before folding in held turns: the
   * start of the load turn, lowered to the earliest held turn and to any earlier turn received
   * before the check ends, such as one arriving while the store opens. It applies to the verified store.
   */
  ceiling: number;
  /** Whether the check has finished. Reports are refused while the latest check is pending. */
  settled: boolean;
  /** The store the finished check verified, if any. */
  verified?: KnowledgeStore;
}

/** The first event ID of a turn, such as 90000000 for turn 90. */
const turnStartId = (turn: number): number => turn * 1000000;

/** The state of a connection nothing has been verified or registered on yet. */
const newConnection = (): DllConnection => ({ captureWarnings: new Set(), directives: new Map() });

/** Records one action's instruction for a player, or drops it when the connection has changed. */
export type DirectiveRecorder = (playerID: number, update: DirectiveContext) => void;

/** The verified timeline reports read on, with the store it belongs to. */
export interface ReportTimeline {
  timeline: string;
  store: KnowledgeStore;
  /** Whether the game enables the tactical flavors, as read when the connection was verified. */
  tacticalFlavors: boolean;
}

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
  private connection?: DllConnection;
  private gameLanguage?: string;
  private tableChecksums?: LuaFunction;
  /** Game events, context checks, switches and shutdown run one at a time, in arrival order. */
  private transitions: Promise<void> = Promise.resolve();
  private shuttingDown = false;
  /**
   * Whether the event feed dropped since the last feed connect. A game can connect or exit meanwhile
   * with no status reaching MCP, so the bridge's last reported DLL status cannot be trusted.
   */
  private feedDropped = false;
  /** The provisional connection waiting for fresh DLL status after a feed drop. */
  private feedRefresh?: DllConnection;

  private config = {
    databasePath: process.env.VD_INSTANCE_DIR ? path.join(process.env.VD_INSTANCE_DIR, 'data') : 'data/',
    autoSaveInterval: 30000,
  };

  /**
   * Setup event listeners for SSE and Bridge Service events
   */
  async initialize() {
    bridgeManager.on('connected', () => this.onBridgeConnected());
    bridgeManager.on('disconnected', () => this.onBridgeDisconnected());
    bridgeManager.on('gameEvent', (data: BridgeGameEvent) => this.receive(data));
    this.startAutoSave();
  }

  /** End the connection when the event feed drops, since its DLL statuses can no longer reach MCP. */
  private onBridgeDisconnected(): void {
    this.feedDropped = true;
    bridgeManager.resetFunctions();
    this.retireConnection();
  }

  /**
   * Start a new connection: checks and switches in progress are dropped, and the next check verifies
   * the live game afresh. With game data snapshots, the snapshot closes after the events already
   * received, so they still record with its rules and text; its readers close after their running
   * queries, so its host can delete it.
   */
  private retireConnection(): void {
    const store = this.connection ? this.knowledgeStore : undefined;
    this.connection = undefined;
    if (gameDatabase.usesGameDataSnapshots()) {
      gameDatabase.retireGameData();
    }
    void this.serialize(async () => {
      await this.closeGameDataSnapshot();
      // A missed disconnect may have loaded an earlier save. Keep the report
      // ceiling and resync semantics of an observed DLL disconnect.
      await store?.setResyncing();
    });
  }

  /** Close the bound snapshot, logging a failed close. Runs inside a serialized task. */
  private async closeGameDataSnapshot(): Promise<void> {
    if (!gameDatabase.usesGameDataSnapshots()) return;
    try {
      await gameDatabase.releaseGameData();
    } catch (error) {
      logger.warn('Could not close the game data readers', error);
    }
  }

  /**
   * Check a game the DLL is already connected to. The startup health check can find one, and its
   * earlier dll_status is not replayed when MCP subscribes to the event stream. After a feed drop,
   * refresh DLL status before making queued Lua calls, since a game may have connected unseen.
   */
  private async onBridgeConnected(): Promise<void> {
    logger.info('Bridge Service connected');
    if (this.shuttingDown) return;
    if (this.feedDropped) {
      this.feedDropped = false;
      const connection = this.connection = this.feedRefresh = newConnection();
      await this.checkGameContext(connection, this.refreshDllStatus(connection));
    } else {
      // SSE-to-pipe takeover does not invalidate a status refresh already in progress.
      if (!bridgeManager.dllConnected || (this.feedRefresh && this.feedRefresh === this.connection)) return;
      await this.checkGameContext(this.connection ??= newConnection());
    }
    this.announceGame();
  }

  /** Refresh a dropped feed's status, ignoring replies to a connection that has since ended. */
  private async refreshDllStatus(connection: DllConnection): Promise<boolean> {
    try {
      await bridgeManager.checkHealth();
    } catch {
      // The bridge manager logs health failures; wait for the next DLL status or feed reconnect.
    } finally {
      if (this.feedRefresh === connection) this.feedRefresh = undefined;
    }
    if (this.connection !== connection || this.shuttingDown) return false;
    if (bridgeManager.dllConnected) return true;
    this.connection = undefined;
    return false;
  }

  /**
   * Route one bridge event. Game events are recorded one at a time in arrival order, which is the
   * game's order. The promise settles once the event is handled, including a victory's archive.
   */
  private receive(data: BridgeGameEvent): Promise<void> {
    if (this.shuttingDown) return Promise.resolve();
    logger.debug(`Game event received: ${data.id ?? "unknown"} of ${data.type}`);
    if (data.type == "dll_status") {
      return data.payload.connected === true ? this.onDllConnected() : this.onDllDisconnected();
    }
    if (data.type === 'PlayerLeftGame') {
      this.announcePlayerLeft(data);
      return Promise.resolve();
    }
    // A known event's turn counts toward the live turn even when no store can take the event
    const connection = this.connection;
    if (connection && typeof data.id === 'number' && data.type in eventSchemas) this.receiveTurn(connection, eventTurn(data.id));
    // The event belongs to the store current on arrival, even if a switch begins while it waits
    const store = this.knowledgeStore;
    if (!store || store.isClosing()) return Promise.resolve();
    const renderEvent = extractRenderEventForStorage(data);
    if (!renderEvent) return this.enqueueGameEvent(store, connection, data);
    // Render cues skip the ordered intake and keep their own turn
    return store.admit(async () => {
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
    }).then(() => undefined);
  }

  /**
   * Tell clients at once that the player is leaving the game, ahead of the events still queued,
   * since DLLDisconnected skips that queue too. It needs only the connection, because a player can
   * leave during its check, before a store is open. The notice is not stored.
   */
  private announcePlayerLeft(data: BridgeGameEvent): void {
    const { Reason } = data.payload;
    if (!this.connection || !playerLeftReasons.includes(Reason)) {
      logger.warn(`Ignored PlayerLeftGame event ${data.id} with reason ${Reason}`);
      return;
    }
    const id = data.id as number;
    MCPServer.getInstance().sendNotification('PlayerLeftGame', -1, eventTurn(id), id, { Reason, Timeline: this.connection.timeline ?? null });
  }

  /**
   * Name the verified game to the clients that have not been told about it. A switch tells every
   * client, but the same game loading again sends no switch, and a client may have connected in
   * between. Does nothing while a check is pending, because the end of that check calls this again.
   */
  announceGame(): void {
    const connection = this.connection;
    if (this.shuttingDown || !this.gameIdentity || !this.settledStore(connection)) return;
    MCPServer.getInstance().announceGame(this.getTurn(), this.switchNotice(this.gameIdentity, connection));
  }

  /** The data of a GameSwitched notice for a game on a connection. */
  private switchNotice(identity: GameIdentity, connection?: DllConnection) {
    return { gameID: identity.gameId, startTurn: identity.startTurn, Timeline: connection?.timeline ?? null };
  }

  /** Verify a newly connected DLL's game, register the capture hooks and announce the connection. */
  private async onDllConnected(): Promise<void> {
    // Every connection is checked afresh, even when the exit before it was missed
    this.retireConnection();
    const connection = this.connection = newConnection();
    await this.checkGameContext(connection);
    // A check started before the DLL was up may have failed for lack of a game; try once more now that it is
    if (connection.mappingsReady === undefined && this.connection === connection) await this.checkGameContext(connection);
    // Announce only a game the latest check verified, so clients are never pointed at a game that is no longer loaded
    if (!(await this.verifiedStore(connection)) || this.shuttingDown) return;
    this.announceGame();
    MCPServer.getInstance().sendNotification("DLLConnected", -1, -1, -1, { Timeline: connection.timeline ?? null });
  }

  /**
   * Forget the connection and announce it at once. With game data snapshots, the snapshot closes
   * and the store is marked for resync behind the events received before the disconnect, so they
   * are recorded first; the first event of the next connection then decides which stored events to
   * replace.
   */
  private onDllDisconnected(): Promise<void> {
    const wasConnected = this.connection !== undefined;
    this.connection = undefined;
    if (gameDatabase.usesGameDataSnapshots()) gameDatabase.retireGameData();
    const store = this.knowledgeStore;
    if (wasConnected) MCPServer.getInstance().sendNotification("DLLDisconnected", -1, -1, -1);
    return this.serialize(async () => {
      await this.closeGameDataSnapshot();
      await store?.setResyncing();
    });
  }

  /**
   * Queue one game event behind everything received before it. It keeps the store, the connection
   * and the connection's latest context check current on arrival. By its turn, that check is done.
   */
  private enqueueGameEvent(store: KnowledgeStore, connection: DllConnection | undefined, data: BridgeGameEvent): Promise<void> {
    const id = data.id as number;
    const verified = connection?.check?.store;
    // A turn end freezes the instructions known on receipt, so a delayed write cannot import a later action
    const receivedDirectives = connection?.directives;
    const directives = data.type === 'PlayerDoneTurn' && receivedDirectives ? structuredClone(receivedDirectives) : undefined;
    let archive: Promise<void> | undefined;
    const recorded = this.serialize(async () => {
      try {
        // Record only into the store that the check latest on arrival verified for the connection's
        // game. An event that arrived during a check that failed, was cut off or found another game
        // is dropped, so it can never resync or fill the previous game's store. Events that arrived
        // before a later check still drain into the store verified before it.
        if (!connection || !verified || (await verified) !== store || !this.isActiveStore(store)) return;
        // The check latest on arrival has finished, so the connection's timeline is the event's own.
        // Instructions from a game the connection ran before a restart do not carry over.
        const record = () => store.handleGameEvent(id, data.type, data.payload, data.visibility, data.extraPayload, {
          snapshot: data.snapshot, snapshotError: data.snapshotError, warned: connection.captureWarnings,
          timeline: connection.timeline,
          directives: connection.directives === receivedDirectives ? directives : undefined,
          isOriginCurrent: () => this.connection === connection && this.settledStore(connection) === store,
        });
        const outcome = gameDatabase.usesGameDataSnapshots() ? await gameDatabase.recordWithGameData(record) : await record();
        // The archive goes on outside the ordered intake; a retained game then closes in turn
        archive = outcome?.victory?.then(victory => victory ? this.finishRetainedVictory(store, victory) : undefined)
          .catch(error => { logger.error(`Victory event ${id} failed:`, error); });
      } catch (error) {
        logger.error(`Could not record event ${id} of ${data.type}:`, error);
      }
    });
    return recorded.then(() => archive);
  }

  /**
   * Count a received event's turn. Until the connection's latest check confirms which game it runs,
   * the turn waits with that check, which applies it on finding the live game and drops it
   * otherwise. After that, the live turn follows received turns on arrival, never moving back, so
   * tools and actions see the current turn during a backlog. While the store awaits its resync,
   * an earlier received turn lowers the read ceiling. The check keeps the lowest ceiling too, so
   * an arrival while its store is still opening applies once the store is open.
   */
  private receiveTurn(connection: DllConnection, turn: number): void {
    const check = connection.check;
    if (!check) return;
    if (!check.confirmed) {
      check.heldTurn = Math.max(check.heldTurn, turn);
      check.heldMinTurn = Math.min(check.heldMinTurn, turn);
    } else if (connection.gameId === this.gameIdentity?.gameId) {
      check.ceiling = Math.min(check.ceiling, turnStartId(turn));
      this.knowledgeStore?.limitReads(turnStartId(turn));
      this.updateTurn(turn);
    }
  }

  /**
   * Run a game context change, or one game event's recording, after everything already queued, so
   * only one store is ever opened or closed at a time and events keep the game's order. Events and
   * context changes share this one chain, so a check or switch waits for the events received
   * before it and the events received during it wait for its outcome.
   */
  private serialize<T>(task: () => Promise<T>): Promise<T> {
    const run = this.transitions.then(task);
    this.transitions = run.then(() => undefined, () => undefined);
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
   * Check game context and detect changes. The connection's events received from now on wait for
   * this check's outcome.
   */
  private checkGameContext(connection: DllConnection, refreshedStatus?: Promise<boolean>): Promise<void> {
    const check: ContextCheck = {
      store: Promise.resolve(undefined), heldTurn: -1, heldMinTurn: Infinity, confirmed: false, ceiling: Infinity,
      settled: false,
    };
    const run = this.serialize(async () => {
      let verified: KnowledgeStore | undefined;
      try {
        if (refreshedStatus && !await refreshedStatus) return undefined;
        if (!this.shuttingDown && this.connection === connection) verified = await this.checkGameContextNow(connection, check);
      } finally {
        // Settled within the serialized task, so it holds before anything queued after the check runs
        check.verified = verified;
        check.settled = true;
      }
      return verified;
    });
    check.store = run.catch(() => undefined);
    connection.check = check;
    return run.then(() => undefined);
  }

  /**
   * The body of {@link checkGameContext}, run inside a serialized transition.
   * @returns the store verified for the connection's game, or undefined when none was
   */
  private async checkGameContextNow(connection: DllConnection, check: ContextCheck): Promise<KnowledgeStore | undefined> {
    // Never switch to a game (and start agents) before the mappings match it
    if (!(await this.ensureEnumMappings(connection)) || this.connection !== connection) return undefined;
    try {
      const gameIdentity = await syncGameIdentity();
      if (!gameIdentity || this.connection !== connection) return undefined;
      const otherGame = connection.gameId !== undefined && connection.gameId !== gameIdentity.gameId;
      // The same game at an earlier turn than MCP has received is an earlier save of it
      const rewound = connection.gameId !== undefined && connection.gameId === gameIdentity.gameId &&
        this.gameIdentity?.gameId === gameIdentity.gameId && gameIdentity.turn < this.gameIdentity.turn;
      if (otherGame || rewound) {
        // The DLL loaded a save unseen, for example while the event stream was down. Check it as a
        // new connection with a new timeline; the turns held by this check belong to the new load.
        logger.info(otherGame
          ? `The DLL now runs game ${gameIdentity.gameId} instead of ${connection.gameId}; checking it as a new connection`
          : `The DLL reloaded game ${gameIdentity.gameId} at turn ${gameIdentity.turn}, before turn ${this.gameIdentity!.turn}; checking it as a new connection`);
        this.restartConnection(connection);
        // The reloaded game's first event decides which recorded events it replaces
        if (rewound) this.knowledgeStore?.setResyncing();
        if (!(await this.ensureEnumMappings(connection)) || this.connection !== connection) return undefined;
      }
      await this.registerCheckpointHooks(connection);
      if (this.connection !== connection) return undefined;
      // Read once per connection, before any report can read the connection's timeline
      connection.tacticalFlavors ??= await readTacticalFlavorsSwitch() ?? false;
      if (this.connection !== connection) return undefined;
      if (gameIdentity.gameId !== this.gameIdentity?.gameId) {
        logger.info(`Game context change detected: ${this.gameIdentity?.gameId ?? "(empty)"} -> ${gameIdentity.gameId}`);
        await this.switchGameContext(gameIdentity, connection, check);
      } else {
        // A new connection to the same game, possibly an earlier save of it, starts from the game's
        // turn and player. A later check of the same connection only adds the turns it held.
        this.confirmGame(connection, check, this.gameIdentity, connection.gameId === undefined ? gameIdentity : undefined);
        if (this.knowledgeStore) await this.refreshNewspaperGameCatalog();
      }
      // The connection's events now belong to the store this check opened or confirmed. A store
      // awaiting its resync reads below the ceiling frozen on confirmation.
      if (this.connection === connection && connection.gameId === gameIdentity.gameId && this.gameIdentity?.gameId === gameIdentity.gameId) {
        this.knowledgeStore?.limitReads(check.ceiling);
        return this.knowledgeStore;
      }
    } catch (error) {
      logger.error('Error checking game context:', error);
    }
    return undefined;
  }

  /**
   * Forget what a connection verified and registered for its previous game, including its
   * warnings, so the next steps check and register for the game it now runs.
   */
  private restartConnection(connection: DllConnection): void {
    if (gameDatabase.usesGameDataSnapshots()) gameDatabase.retireGameData();
    connection.mappingsReady = undefined;
    connection.visibilityRegistered = undefined;
    connection.checkpointRegistered = undefined;
    connection.gameId = undefined;
    connection.captureWarnings = new Set();
    connection.timeline = undefined;
    connection.tacticalFlavors = undefined;
    connection.directives = new Map();
  }

  /**
   * Record that a check found the connection running the live game. With a reported identity, as
   * on a new connection, the live game starts from the turn and active player the game reported.
   * Without one, as on a later check of the same connection, both stay. Either way the turns the
   * check held count now if newer, and later received turns advance the live turn on arrival.
   * Before any held turn is folded in, the check freezes its read ceiling: the start of the
   * reported load turn, lowered to the earliest held turn. The connection gets its timeline here.
   */
  private confirmGame(connection: DllConnection, check: ContextCheck, live: GameIdentity, reported?: GameIdentity): void {
    check.ceiling = turnStartId(Math.min(reported?.turn ?? Infinity, check.heldMinTurn));
    if (reported) {
      live.turn = reported.turn;
      live.activePlayerId = reported.activePlayerId;
      connection.gameId = reported.gameId;
    }
    live.turn = Math.max(live.turn, check.heldTurn);
    check.confirmed = true;
    connection.timeline ??= randomUUID();
  }

  /**
   * The store that a connection's latest context check verified, waiting for checks in progress,
   * or undefined when that check verified none, the store has closed or the connection has ended.
   */
  private async verifiedStore(connection: DllConnection | undefined): Promise<KnowledgeStore | undefined> {
    while (connection?.check && this.connection === connection) {
      const check = connection.check;
      const store = await check.store;
      // A check queued meanwhile decides instead
      if (connection.check !== check) continue;
      return this.connection === connection && store && this.isActiveStore(store) ? store : undefined;
    }
    return undefined;
  }

  /** Register both gameplay hooks once per connection, retrying failures independently. */
  private async registerCheckpointHooks(connection: DllConnection): Promise<void> {
    if (!connection.visibilityRegistered) {
      try {
        connection.visibilityRegistered = await LuaFunction.fromFile(
          'event-visibility.lua', '!PostProcessGameEvent', ['eventType', 'payload'],
          { '${MaxMajorCivs}': String(MaxMajorCivs) }
        ).register();
        if (!connection.visibilityRegistered) logger.error('Failed to register event visibility postprocessor');
      } catch (error) {
        logger.error('Failed to register event visibility postprocessor:', error);
      }
    }
    if (this.connection !== connection || connection.checkpointRegistered) return;
    try {
      const response = await bridgeManager.executeLuaScript(turnCheckpointCaptureScript(), 'gameplay');
      connection.checkpointRegistered = response.success;
      if (response.success) logger.info('Registered PlayerDoneTurn checkpoint capture');
      else logger.error('Failed to register PlayerDoneTurn checkpoint capture:', response.error);
    } catch (error) {
      logger.error('Failed to register PlayerDoneTurn checkpoint capture:', error);
    }
  }

  /**
   * Build the enum mappings once per DLL connection, now that a live game exists to check them against
   * @returns true when the mappings match the live game
   */
  private ensureEnumMappings(connection: DllConnection): Promise<boolean> {
    connection.mappingsReady ??= this.loadEnumMappings(connection);
    return connection.mappingsReady;
  }

  /**
   * Reload the enum mappings and verify them with the live game's table checksums. With game data
   * snapshots, first open the snapshot of the host this same connection names.
   * Without a game to ask, it gives up quietly and retries on the next connection, and a check the
   * DLL disconnected from is dropped. A mismatch or missing game data pauses the game and stays
   * failed until the DLL reconnects.
   */
  private async loadEnumMappings(connection: DllConnection): Promise<boolean> {
    try {
      if (gameDatabase.usesGameDataSnapshots()) {
        // The client context runs the host's lua_probe, as StrategistSession's own identity checks do.
        const host = await bridgeManager.executeLuaScript('return VoxDeorumHost', 'client');
        if (this.connection !== connection) return false;
        if (!host.success) {
          logger.warn('Could not read the headless host from the game, retrying on the next connection', host.error);
          connection.mappingsReady = undefined;
          return false;
        }
        await gameDatabase.bindGameData(host.result);
        if (this.connection !== connection) return false;
      }
      this.tableChecksums ??= LuaFunction.fromFile('get-table-checksums.lua', 'getTableChecksums', ['tableNames']);
      const response = await this.tableChecksums.execute(enumMappingTables.map(([tableName]) => tableName).join(','));
      if (this.connection !== connection) return false;
      if (!response.success) {
        logger.warn('Could not read table checksums from the game, retrying on the next connection', response.error);
        connection.mappingsReady = undefined;
        return false;
      }

      const envelope = response.result as { language?: unknown; tables?: unknown } | undefined;
      if (!envelope || typeof envelope.tables !== 'object' || envelope.tables === null || Array.isArray(envelope.tables)) {
        logger.warn('Could not read table checksum envelope from the game, retrying on the next connection');
        connection.mappingsReady = undefined;
        return false;
      }
      const tables = envelope.tables as Record<string, TableChecksum>;
      if (!enumMappingTables.every(([table]) => Number.isFinite(tables[table]?.Count) && Number.isFinite(tables[table]?.Checksum))) {
        logger.warn('Game returned incomplete table checksums, retrying on the next connection');
        connection.mappingsReady = undefined;
        return false;
      }
      const language = typeof envelope.language === 'string' && envelope.language.trim() && envelope.language !== 'auto'
        ? envelope.language : undefined;
      await gameDatabase.reloadMappings(tables, language);
      if (this.connection !== connection) return false;
      this.gameLanguage = language;
      return true;
    } catch (error) {
      if (this.connection !== connection) return false;
      const problem = error instanceof GameDataUnavailableError ? 'Game data is unavailable' : 'Enum mappings do not match the live game';
      logger.error(`${problem}, pausing the game: ${error instanceof Error ? error.message : String(error)}`);
      // Stop advertising the previous game: its store would be read with mappings that don't fit the live game
      await this.closeGameContext();
      // Never pause a game that connected while the store closed
      if (this.connection === connection) await bridgeManager.pauseGame();
      return false;
    }
  }

  /**
   * Whether the current DLL connection's latest context check verified its game and the store is
   * still open, waiting for checks in progress. Clients should only be pointed at a game when this is true.
   */
  async isGameVerified(): Promise<boolean> {
    return !!(await this.verifiedStore(this.connection));
  }

  /**
   * The store the connection's latest check verified, once that check has finished, while it is
   * still current and open. Undefined while a check is pending, so nothing that a pending check
   * may close is ever served, and nothing here waits for a check.
   */
  private settledStore(connection: DllConnection | undefined): KnowledgeStore | undefined {
    const check = connection?.check;
    if (!check?.settled || this.connection !== connection) return undefined;
    const store = check.verified;
    return store && this.isActiveStore(store) && !store.isClosing() ? store : undefined;
  }

  /**
   * The timeline reports read on: the current connection's, once its latest check has finished
   * and verified the open store. Undefined while the connection or store is unverified or a check
   * is pending, so no picture is served then. It never waits for a check, so a report admitted to
   * a store cannot hold up the check that closes it; callers wait with {@link isGameVerified}
   * before they are admitted.
   */
  async reportTimeline(): Promise<ReportTimeline | undefined> {
    const connection = this.connection;
    const store = this.settledStore(connection);
    if (!store || !connection?.timeline) return undefined;
    return { timeline: connection.timeline, store, tacticalFlavors: connection.tacticalFlavors ?? false };
  }

  /**
   * Whether a report's timeline and store are still current, checked again before a report
   * returns so a reconnect cannot splice two games into one result. A later check that is
   * pending or verified nothing also makes the read stale.
   */
  isCurrentTimeline({ timeline, store }: Pick<ReportTimeline, 'timeline' | 'store'>): boolean {
    const connection = this.connection;
    return !!connection && connection.timeline === timeline && this.settledStore(connection) === store;
  }

  /**
   * A recorder for the instructions of one action, bound to the connection current when the
   * action starts. A completion that arrives after the connection changed or restarted for
   * another game is dropped.
   */
  directiveRecorder(): DirectiveRecorder {
    const connection = this.connection;
    const directives = connection?.directives;
    return (playerID, update) => {
      if (!connection || !directives || this.connection !== connection || connection.directives !== directives) {
        logger.debug(`Dropped an instruction for player ${playerID}: its connection has changed`);
        return;
      }
      recordDirectiveUpdate(directives, playerID, update);
    };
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
   * Switch to a new game context. When the DLL connection changes during the switch, nothing is
   * announced and the game is left unidentified, so the next check switches again and announces
   * the game it finds.
   */
  private async switchGameContext(identity: GameIdentity, connection: DllConnection, check: ContextCheck): Promise<void> {
    await this.closeGameContext();
    if (this.shuttingDown || this.connection !== connection) return;
    const live = await syncGameIdentity();
    if (this.connection !== connection) return;
    if (!live || live.gameId !== identity.gameId) {
      logger.warn(`Game ${identity.gameId} changed while its predecessor closed; waiting for the next context check`);
      return;
    }
    identity = live;

    // Load knowledge store
    if (process.env.VD_INSTANCE_DIR) {
      await resumeCampaign(process.env.VD_INSTANCE_DIR, identity.gameId);
      if (this.shuttingDown || this.connection !== connection) return;
    }
    this.gameIdentity = identity;
    this.confirmGame(connection, check, identity, live);
    await this.openKnowledge(identity.gameId);
    await this.refreshNewspaperGameCatalog();
    if (this.shuttingDown) return;
    const lastId = parseInt(await this.getStore().getMetadata("lastID") ?? "-1");
    if (this.connection !== connection) {
      if (this.gameIdentity === identity) this.gameIdentity = undefined;
      return;
    }
    this.startAutoSave();

    // Notify our clients
    MCPServer.getInstance().sendNotification("GameSwitched", -1, this.getTurn(), lastId, this.switchNotice(identity, connection));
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
      throw error;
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
    this.shuttingDown = true;
    await this.serialize(async () => {
      if (this.connection) {
        try {
          const response = await bridgeManager.executeLuaScript(`Game.UnregisterFunction("${turnCheckpointCaptureName}"); return true`, 'gameplay');
          if (!response.success) logger.warn('Failed to unregister PlayerDoneTurn checkpoint capture:', response.error);
        } catch (error) {
          logger.warn('Failed to unregister PlayerDoneTurn checkpoint capture:', error);
        }
      }
      await this.closeGameContext();
    });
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
