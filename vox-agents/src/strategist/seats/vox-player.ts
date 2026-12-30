/**
 * @module strategist/seats/vox-player
 *
 * Individual player management for strategist sessions.
 * Each VoxPlayer manages one player's agent execution, context, and telemetry.
 * Handles turn notifications, agent execution loop, and token usage tracking.
 */

import { VoxContext } from "../../agents/runtime/vox-context.js";
import type { VoxSession } from "../../agents/runtime/vox-session.js";
import { trace, SpanStatusCode, context, type Span } from '@opentelemetry/api';
import { createLogger } from "../../utils/logger.js";
import { setTimeout } from 'node:timers/promises';
import { sqliteExporter, spanProcessor } from "../../instrumentation.js";
import { config } from "../../agents/config/load.js";
import { ensureGameState, mergeCachedEvents, resolveReportContext, turnEventWindow, withEventWindowFallback, type GameState, StrategistParameters } from "../strategy-parameters.js";
import { agentRegistry } from "../../agents/runtime/agent-registry.js";
import { runUsesFiles } from "../../knowledge/directions.js";
import { resolveRunTools } from "../../agents/runtime/vox-execute.js";
import type { ResolvedRunTools } from "../../agents/runtime/vox-run.js";
import { VoxSpanExporter } from "../../agents/telemetry/vox-exporter.js";
import { Strategist } from "../strategist.js";
import type { FilesSetting, ModelSize, PlayerConfig, PromptsSetting, TriageSetting } from "../../types/config.js";
import type { HumanDecisionBus } from "./human-decision-bus.js";
import { resolveSeatFiles, resolveSeatPrompts, resolveSeatTriage } from "./seat-config.js";
import { isScheduledDecision, normalizePacing, resolvePacingVerdict, shouldInterruptDecision, type NormalizedPacingConfig } from "../pacing/policy.js";
import { runStrategistTriage } from "../pacing/triage.js";
import { countTokens } from "../../agents/models/token-counter.js";
import { jsonToMarkdown } from "../../agents/tools/json-to-markdown.js";
import { errorMessage } from "../../utils/errors.js";
import { setMetadata } from "../../game/metadata.js";
import { WorkspaceStore } from "../../agents/workspace/workspace-store.js";
import { mcpClient } from "../../agents/mcp/mcp-client.js";
import { isReportError, normalizeMCPToolResult } from "../../agents/tools/mcp-tools.js";
import { timelineMismatchErrorCode } from "../../../../mcp-server/dist/tools/knowledge/report-wire.js";
import path from "node:path";
import { cleanUpSeatDatabase, isFileOpen, pathKey, type ArchivedDatabase } from "../../agents/telemetry/archive-cleanup.js";

/** Permission from one archive attempt to delete a seat's telemetry database after it closes. */
interface ArchivePermission {
  attemptId: string;
  database: ArchivedDatabase;
}

/** Where a turn notification came from: a real `PlayerDoneTurn`, or the session's proactive human startup turn. */
export type TurnSource = 'done' | 'startup';

/** The recorded turn end that triggered a decision or a passive pass. */
export interface TurnCheckpoint {
  checkpointID: number;
  timeline: string;
  steered: boolean;
}

interface QueuedTurn {
  turn: number;
  source: TurnSource;
  checkpoint?: TurnCheckpoint;
}
/** Construction inputs for one seat's {@link VoxPlayer}. */
export interface VoxPlayerOptions {
  /** The actual in-game player index this seat controls. */
  playerID: number;
  /** The seat's key in the session's `llmPlayers`, named in configuration errors. */
  slot: string;
  playerConfig: PlayerConfig;
  gameID: string;
  initialTurn: number;
  humanDecisionBus: HumanDecisionBus;
  syncSeed?: number;
  /** The owning session, reachable from the seat context. */
  session?: VoxSession;
  /** The session config's top-level triage setting, which the seat's own setting overrides. */
  triage?: TriageSetting;
  /** The session config's top-level files setting, which the seat's own setting overrides. */
  files?: FilesSetting;
  /** The session config's top-level prompts setting, which the seat's own setting overrides. */
  prompts?: PromptsSetting;
}

/**
 * Open a seat's workspace store inside its telemetry file, bringing it to the seat's newest store in
 * a sibling telemetry file: a file without a store copies it whole, and an earlier copy takes its
 * newer commits.
 *
 * @throws when the exporter gives no file path or the store cannot open
 */
function openSeatStore(dbPath: string | undefined): WorkspaceStore {
  if (!dbPath) throw new Error('The telemetry exporter has no database file for the workspace store.');
  return WorkspaceStore.open(dbPath, { seedFrom: WorkspaceStore.findSeed(dbPath) });
}

/**
 * Manages a single player's strategist execution within a game session.
 * Each player gets its own VoxContext, observation span, and execution loop.
 * Tracks token usage and reports telemetry via OpenTelemetry.
 *
 * @class
 */
export class VoxPlayer {
  /** How long a closing seat waits for its runs, including detached ones, to unwind. */
  static rootDrainTimeoutMs = 30000;
  public readonly context: VoxContext<StrategistParameters>;
  private parameters: StrategistParameters & { _decisionEventWindow: { fromTurn: number } };
  private logger;
  private pendingTurn?: QueuedTurn;
  private interruptedTurn?: QueuedTurn;
  /** Turns announced to a passive seat and not yet passed, oldest first. */
  private readonly passiveTurns: QueuedTurn[] = [];
  private aborted = false;
  /** Order writes so a shutdown clear follows any set already in flight. */
  private strategistMarkWrite = Promise.resolve();
  private running = false;
  private successful = false;
  private readonly pacing: NormalizedPacingConfig;
  /**
   * Persistent event cursor: the highest event ID fetched so far. Each turn's root reads events
   * `after` this value and the cursor advances to the turn's `before` only after a successful
   * refresh, so a failed refresh leaves it put and the next turn re-fetches the gap. Lives on the
   * player (not the shared parameters) so concurrent chat/analyst runs can't disturb it.
   */
  private eventCursor = 0;
  private latestTurnNotice?: number;
  /** Cancels the active turn root without cancelling concurrent chat messages. */
  private abortActiveTurn?: () => void;
  private reportTimeline?: string;
  private connectionGeneration = 0;
  /** A cancelled turn's hold still needs releasing once the connection is verified. */
  private resumeOwed = false;
  /** The release in flight, which the next turn waits for so its own hold is not undone. */
  private owedResume = Promise.resolve();
  /** The last turn the loop accepted, or N - 1 after a timeline start at N. Undefined until a start succeeds. */
  private lastProcessedTurn?: number;
  /** The lowest turn a reload must cut at, kept until a timeline start succeeds. */
  private pendingReload?: number;
  /** The session's proactive startup turn whose first real notification is still expected. */
  private startupTurn?: number;
  /** Consecutive turns whose game-state refresh failed. Reset by any successful refresh. */
  private refreshFailures = 0;

  /** The seat's telemetry database, resolved while its strategist folder is registered. */
  private readonly databasePath?: string;
  /** Set by the session when the game's archive holds this seat's database. */
  private archivePermission?: ArchivePermission;
  /** The archive copy this seat refreshed with its final telemetry before deleting its database. */
  private finalSnapshot?: ArchivedDatabase;
  private closePromise?: Promise<void>;
  private cleanupRevoked = false;
  private resolveClosing!: () => void;
  private readonly closingStarted = new Promise<void>(resolve => { this.resolveClosing = resolve; });
  private resolveClosed!: () => void;
  /** Settles once the seat has closed its telemetry and store, and any cleanup has ended. */
  private readonly closed = new Promise<void>((resolve) => { this.resolveClosed = resolve; });

  public readonly playerID: number;
  private readonly playerConfig: PlayerConfig;
  /** Whether the configured strategist controls strategy. Unknown agents keep the deciding path. */
  private readonly controlsStrategy: boolean;

  constructor({ playerID, slot, playerConfig, gameID, initialTurn, humanDecisionBus, syncSeed, session, triage, files, prompts }: VoxPlayerOptions) {
    this.playerID = playerID;
    this.playerConfig = playerConfig;
    const strategist = agentRegistry.get<StrategistParameters>(playerConfig.strategist);
    this.controlsStrategy = strategist instanceof Strategist ? strategist.controlsStrategy : true;
    this.logger = createLogger(`VoxPlayer-${playerID}`);
    // Throws on an unknown interruption name so misconfiguration fails fast.
    this.pacing = normalizePacing(playerConfig.pacing);
    // Resolve the seat settings first so an invalid one throws before anything is opened.
    const seatTriage = resolveSeatTriage(playerConfig, triage, slot);
    const seatFiles = resolveSeatFiles(playerConfig, files, slot);
    const seatPrompts = resolveSeatPrompts(playerConfig, prompts, slot);
    const id = `${gameID}-player-${playerID}`;
    const exporter = VoxSpanExporter.getInstance();
    exporter.createContext(id, this.playerConfig.strategist);
    const databasePath = exporter.getDatabasePath?.(id);
    this.databasePath = databasePath && path.resolve(databasePath);
    // A file-enabled seat opens its store now, because its first timeline start may rewind it. The
    // store lives in the seat's telemetry file and follows the seat's newest store in another
    // strategist's folder. An open failure throws, which the session treats as a setup failure.
    const store = seatFiles ? openSeatStore(databasePath) : undefined;

    try {
      // Pass model overrides to VoxContext
      // Agents are now registered globally in agent-registry.ts
      this.context = new VoxContext(playerConfig.llms || {}, id);
    } catch (error) {
      store?.close();
      throw error;
    }
    // Let the context reach its owning session for authoritative state (e.g. the live turn).
    this.context.session = session;
    // Set before the constructor returns: chats can reach the context by id as soon as it exists.
    this.context.triage = seatTriage;
    this.context.files = seatFiles;
    this.context.prompts = seatPrompts;
    this.context.store = store;

    // The timeline fields (event window and cursor, cached states, memory) are set by beginTimeline.
    this.parameters = {
      playerID,
      gameID,
      turn: -1,
      after: 0,
      before: 0,
      workingMemory: {},
      gameStates: {},
      _decisionEventWindow: { fromTurn: initialTurn },
      mode: this.controlsStrategy ? (playerConfig.mode ?? "Flavor") : "Strategy",
      syncSeed,
      // Populated for every seat; only the human strategist reads it (to block
      // on and receive the in-game panel's submission).
      _humanDecisionBus: humanDecisionBus
    };

    // Install these as the context's stable base parameters. Each strategist turn composes a
    // run-local view over this object (overriding turn/before/after via withRun), so the base is
    // never mutated per turn — a diplomat conversation opened before the first strategist turn
    // still reads valid seat state (gameStates, metadata, …) through it, and concurrent runs keep
    // their own turn cursor. Shared seat state (gameStates, workingMemory, metadata) lives here.
    this.context.setBaseParameters(this.parameters);

    // A rewind that fails here is retried by the first processed turn.
    try {
      this.beginTimeline(initialTurn);
    } catch (error) {
      this.logger.error(`Player ${playerID} (${gameID}) failed to start its timeline at turn ${initialTurn}; the first turn retries it.`, error);
      this.pendingReload = initialTurn;
    }
  }

  /**
   * Start the seat's timeline at a turn, for a new session or after a reload. Cancels the seat's
   * active runs, resets its live state in place (runs hold references to the base parameters),
   * and rewinds the seat store so records and notes from turn N on leave the seat's view. Game
   * metadata stays, because the game is the same. Runs synchronously.
   *
   * @param turn - The first turn of the new timeline
   * @throws when the store rewind fails; the reload then stays pending
   */
  private beginTimeline(turn: number, invalidateRuns = true): void {
    if (invalidateRuns) {
      this.context.abort();
    }

    const parameters = this.parameters;
    for (const key of Object.keys(parameters.gameStates)) delete parameters.gameStates[Number(key)];
    for (const key of Object.keys(parameters.workingMemory)) delete parameters.workingMemory[key];
    delete parameters.lastDecisionTurn;
    parameters._decisionEventWindow.fromTurn = turn;
    parameters.after = turnEventWindow(turn).after;
    this.eventCursor = turnEventWindow(turn).after;
    this.startupTurn = undefined;
    this.refreshFailures = 0;

    // Only file-enabled seats have a store; the others make no store calls.
    this.context.store?.rewind(turn);

    this.lastProcessedTurn = turn - 1;
    this.pendingReload = undefined;
  }

  /**
   * Queue a turn notification for processing. A notification that arrives while the agent is
   * still processing the previous turn is dropped, and the seat is held until that turn finishes.
   * A passive seat never holds the game, so MCP can announce turns faster than it passes them: it
   * keeps every real notification, in order, and checks each for a reload when it takes it.
   *
   * The first real notification for the session's startup turn is consumed without processing that
   * turn again. Any other real notification at or below the last processed turn is a reload: the
   * lowest such turn stays pending, even while busy, and the next accepted turn starts a new
   * timeline from there.
   *
   * @param turn - The turn number
   * @param source - `startup` for the session's proactive human turn, `done` for a real `PlayerDoneTurn`
   * @returns True if this is a new turn notification, false if duplicate or consumed
   */
  notifyTurn(turn: number, source: TurnSource = 'done', checkpoint?: TurnCheckpoint): boolean {
    if (source === 'done' && !checkpoint) throw new Error("A turn-end notice requires its recorded checkpoint.");
    if (checkpoint) {
      if (this.reportTimeline !== checkpoint.timeline) this.setReportTimeline(checkpoint.timeline);
      if (this.latestTurnNotice !== undefined && checkpoint.checkpointID <= this.latestTurnNotice) return false;
      this.latestTurnNotice = checkpoint.checkpointID;
    }
    const queued = { turn, source, checkpoint };
    if (source === 'startup') {
      this.startupTurn = turn;
    } else if (this.startupTurn === turn) {
      // The real notification for the startup turn, whether that turn is queued, running, or finished.
      // An unsteered capture still means the mark is missing, so set it now, without a second
      // decision or any change to the event cursor.
      this.startupTurn = undefined;
      if (checkpoint && !checkpoint.steered) void this.setStrategistMark(true);
      if (this.running) this.holdWhileBusy(turn);
      return false;
    } else {
      if (this.startupTurn !== undefined && turn > this.startupTurn) this.startupTurn = undefined;
      if (!this.controlsStrategy) {
        this.passiveTurns.push(queued);
        return true;
      }
      this.noteReload(turn);
    }

    if (this.running) {
      if (checkpoint) {
        // A newer own completion supersedes the decision, even within the same game turn.
        this.abortActiveTurn?.();
        if (!checkpoint.steered) void this.setStrategistMark(true);
      }
      this.holdWhileBusy(turn);
      return this.pendingTurn?.turn !== turn;
    }

    const result = this.pendingTurn?.turn !== turn;
    this.pendingTurn = queued;
    return result;
  }

  /**
   * Invalidate queued work and cached pictures from a superseded connection. Cached event slices
   * and the event cursor stay: going forward, the new connection keeps the same history, so the
   * next refresh fetches only newer events and no recorded slice is fetched again. A reload to an
   * earlier turn resets them through {@link beginTimeline} when its notice is processed.
   */
  setReportTimeline(timeline?: string): void {
    if (timeline !== undefined && this.reportTimeline === timeline) return;
    const hadTimeline = this.reportTimeline !== undefined;
    this.reportTimeline = timeline;
    this.latestTurnNotice = undefined;
    if (!hadTimeline && timeline !== undefined) {
      this.context.abortStaleReportRuns(timeline);
      return;
    }
    this.invalidateConnection();
    if (timeline === undefined) this.context.abort();
    else this.context.abortStaleReportRuns(timeline, true);
    this.pendingTurn = undefined;
    this.passiveTurns.length = 0;
    this.startupTurn = undefined;
    this.refreshFailures = 0;
  }

  /**
   * Cancel the seat's work when the MCP transport drops. The timeline is kept, so notices from
   * the same verified connection are still accepted after the transport reconnects.
   */
  handleConnectionLost(): void {
    if (process.env.VD_LAUNCH_MODE) {
      // Keep unstarted work outside the loop until the live game and seat are verified.
      this.interruptedTurn ??= this.pendingTurn;
      if (this.pendingTurn && this.controlsStrategy) this.resumeOwed = true;
      this.pendingTurn = undefined;
      this.passiveTurns.length = 0;
    }
    this.invalidateConnection();
    this.context.abort();
  }

  /** Stop work started on the old connection from resuming the new one. */
  private invalidateConnection(): void {
    this.connectionGeneration++;
    if (this.running) this.resumeOwed = true;
    this.running = false;
  }

  /** Requeue only an unstarted notice for the verified turn, using the new report timeline. */
  restoreQueuedTurn(turn: number, timeline: string, alive: boolean): void {
    const queued = this.interruptedTurn;
    this.interruptedTurn = undefined;
    if (!alive || queued?.turn !== turn || this.pendingTurn || this.aborted) return;
    this.pendingTurn = queued.checkpoint
      ? { ...queued, checkpoint: { ...queued.checkpoint, timeline } }
      : queued;
  }

  /**
   * Release a hold left by a turn the connection change cancelled. The session calls this once the
   * new or restored connection is verified. A queued or running turn releases its own hold.
   */
  releaseOwedResume(): Promise<void> {
    if (!this.resumeOwed || this.running || this.pendingTurn || this.context.session?.isPaused() || this.aborted || this.cleanupRevoked) {
      return this.owedResume;
    }
    this.resumeOwed = false;
    this.owedResume = this.context.callTool("resume-game", { PlayerID: this.playerID }, this.parameters).then(resumed => {
      if (resumed !== true && !this.running && !this.pendingTurn) this.resumeOwed = true;
    });
    return this.owedResume;
  }

  /**
   * Note a reload when a real turn is at or below the last processed turn: the lowest such turn
   * stays pending, and the next accepted turn starts a new timeline from there.
   */
  private noteReload(turn: number): void {
    if (this.lastProcessedTurn === undefined || turn > this.lastProcessedTurn) return;
    this.pendingReload = Math.min(this.pendingReload ?? turn, turn);
    this.logger.warn(`Turn ${turn} arrived after turn ${this.lastProcessedTurn} was processed; the seat reloads from turn ${this.pendingReload}.`);
  }

  /**
   * Forget the startup acknowledgement. The session calls this when the DLL reconnects after a
   * disconnection, so a recovered startup-turn notification counts as a reload.
   */
  clearStartupAcknowledgement(): void {
    this.startupTurn = undefined;
  }

  /**
   * Forget earlier failed refreshes. The session calls this when the DLL reconnects, because a
   * crash fails the refresh in flight and same-game recovery keeps this player.
   */
  resetRefreshFailures(): void {
    this.refreshFailures = 0;
  }

  /**
   * Close the seat store. The seat's close calls this after its context shuts down. Safe to call
   * more than once.
   */
  closeStore(): void {
    const store = this.context.store;
    if (!store) return;
    this.context.store = undefined;
    store.close();
  }

  /**
   * Release a player whose loop never started: shut down its context, which flushes telemetry
   * and unregisters it, then close the seat store. The loop does the same when it ends.
   */
  async dispose(): Promise<void> {
    this.aborted = true;
    await this.close();
  }

  /**
   * Accept or replace the archive permission from a PlayerVictory notification. The seat keeps a
   * permission only for the archive copy of its own telemetry database; every other entry, or an
   * empty list, clears the earlier one.
   *
   * @returns whether the seat now holds a permission for its own database
   */
  setArchivePermission(attemptId: string | undefined, databases: ArchivedDatabase[]): boolean {
    if (this.cleanupRevoked) return false;
    const own = this.databasePath && pathKey(this.databasePath);
    const database = own ? databases.find((entry) => pathKey(entry.source) === own) : undefined;
    this.archivePermission = attemptId && database ? { attemptId, database } : undefined;
    if (this.archivePermission) {
      this.logger.info(`Player ${this.playerID} may delete ${database!.source} after it closes; the archive holds ${database!.archive}`);
    }
    return !!this.archivePermission;
  }

  /**
   * After {@link whenClosed}: the archive copy this seat refreshed with its final telemetry, or
   * undefined when the seat kept its database instead.
   */
  get finishedSnapshot(): ArchivedDatabase | undefined {
    return this.finalSnapshot;
  }

  /** Drop any archive permission, so this seat's telemetry database is kept. */
  revokeArchivePermission(): void {
    this.archivePermission = undefined;
  }

  /** Settles when the seat has closed its telemetry and store and any cleanup has ended. */
  async whenClosed(): Promise<void> {
    // Bound the wait for the loop to reach its finally block, but never time out an
    // archive refresh already in progress.
    if (!this.closePromise) {
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([this.closingStarted, new Promise<void>(resolve => {
          timer = globalThis.setTimeout(resolve, VoxPlayer.rootDrainTimeoutMs);
        })]);
      } finally {
        clearTimeout(timer);
      }
      if (!this.closePromise) {
        this.logger.warn('Keeping telemetry: the player loop did not stop before its deadline');
        this.cleanupRevoked = true;
        this.revokeArchivePermission();
        sqliteExporter.retainContextRouting(this.context.id);
        await this.close();
      }
    }
    await this.closed;
  }

  /** Close the seat once, for both the loop's end and {@link dispose}. */
  private close(): Promise<void> {
    this.resolveClosing();
    this.closePromise ??= this.closeOnce().finally(() => this.resolveClosed());
    return this.closePromise;
  }

  /**
   * Stop new runs, wait for active runs and detached tool calls to unwind, flush and close the
   * telemetry database and the seat store, then delete the telemetry database if the game's archive
   * holds it. Any failure, or work that does not unwind, keeps the database.
   */
  private async closeOnce(): Promise<void> {
    let clean = false;
    try {
      clean = await this.context.shutdown({ rootTimeoutMs: VoxPlayer.rootDrainTimeoutMs });
    } catch (error) {
      this.logger.error(`Player ${this.playerID} did not close its telemetry cleanly:`, error);
    }
    try {
      if (this.context.store && !this.context.store.isClean()) clean = false;
      this.closeStore();
    } catch (error) {
      clean = false;
      this.logger.error(`Player ${this.playerID} did not close its workspace store cleanly:`, error);
    }

    const permission = this.archivePermission;
    this.archivePermission = undefined;
    if (!permission) return;
    const source = permission.database.source;
    if (!clean || !sqliteExporter.isContextClean(this.context.id)) {
      this.logger.warn(`Keeping ${source}: the seat did not close cleanly`);
      return;
    }
    if (isFileOpen(source)) {
      this.logger.warn(`Keeping ${source}: it is still open in this process`);
      return;
    }
    const removed = await cleanUpSeatDatabase(sqliteExporter.rootDir, this.parameters.gameID, permission.attemptId, permission.database,
      undefined, () => this.cleanupRevoked || !sqliteExporter.isContextClean(this.context.id)
        ? 'seat cleanup was revoked or telemetry did not finish cleanly' : undefined);
    if (removed) this.finalSnapshot = permission.database;
  }

  /**
   * Drop a notification that arrived while busy, holding the seat until the current turn finishes.
   * The pause, and the resume when the turn ended meanwhile, run as detached context work, so the
   * seat's close waits for them and their telemetry. A stopping seat starts neither.
   */
  private holdWhileBusy(turn: number): void {
    this.logger.warn(`The ${this.playerConfig.strategist} is still working on turn ${this.parameters.turn}. Skipping turn ${turn}...`);
    const generation = this.connectionGeneration;
    this.context.runDetached(async () => {
      if (generation !== this.connectionGeneration) return;
      await this.context.callTool("pause-game", { PlayerID: this.playerID }, this.parameters);
      if (!this.running && generation === this.connectionGeneration) await this.context.callTool("resume-game", { PlayerID: this.playerID }, this.parameters);
    });
  }

  /** Set or clear this seat's live mark, reporting failures without stopping play or teardown. */
  async setStrategistMark(active: boolean, signal?: AbortSignal): Promise<void> {
    if (!this.controlsStrategy) return;

    this.strategistMarkWrite = this.strategistMarkWrite.then(async () => {
      // Skip queued sets after the seat stops and queued clears after the shutdown deadline.
      if ((active && this.aborted) || signal?.aborted) return;
      const args = { PlayerID: this.playerID, Active: active };
      try {
        const response = await mcpClient.callTool("set-strategist", args, {
          retry: false,
          emitToolError: false,
          signal,
        });
        if (normalizeMCPToolResult(response) !== true) {
          this.logger.warn("Game did not accept the strategist mark update", { ...args, response });
        }
      } catch (error) {
        this.logger.warn("Failed to update the strategist mark", { ...args, error: errorMessage(error) });
      }
    });
    await this.strategistMarkWrite;
  }

  /** Start the long-running loop and wait only for the seat's initial DLL writes. */
  startUntilReady(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.execute(resolve).then(() => reject(new Error(`Seat ${this.playerID} stopped before startup`)), reject);
    });
  }

  /**
   * Main execution loop with observation span.
   * Processes turn notifications and executes the strategist agent for each turn.
   * Tracks telemetry and token usage throughout the game.
   */
  async execute(onReady?: () => void): Promise<void> {
    const tracer = trace.getTracer('vox-player');
    const span = tracer.startSpan(`player.${this.parameters.gameID}.${this.playerID}`, {
      attributes: {
        'vox.context.id': this.context.id,
        'player.id': this.playerID,
        'game.id': this.parameters.gameID,
        'strategist.type': this.playerConfig.strategist,
        'config.version': config.versionInfo?.version || "unknown"
      }
    });

    return await context.with(trace.setSpan(context.active(), span), async () => {
      try {
        // Set the player's AI type (straight to MCP so the label write stays out of telemetry spans)
        try {
          await setMetadata(`strategist-${this.playerID}`, this.playerConfig.strategist, this.parameters.gameID);
        } catch (error) {
          this.logger.error(`Failed to set strategist label for player ${this.playerID}:`, error);
        }
        await this.setStrategistMark(true);

        // Resume the game in case the vox agent was aborted
        await this.context.callTool("resume-game", { PlayerID: this.playerID }, this.parameters);

        onReady?.();

        while (!this.aborted) {

          const turnData = this.passiveTurns[0] ?? this.pendingTurn;
          if (turnData === undefined) {
            this.running = false;
            await setTimeout(10);
            continue;
          }

          // Pause gate. Stall the game by holding the seat, then wait for the session to resume.
          // A failed hold is retried on each poll; once it succeeds, the seat is not re-paused.
          // The pending turn stays queued, so resumption picks it right up (no PlayerDoneTurn
          // can re-arm it while the seat is held).
          if (this.context.session?.isPaused()) {
            let held = false;
            while (this.context.session.isPaused() && !this.aborted &&
                   (this.passiveTurns[0] ?? this.pendingTurn) === turnData) {
              if (!held) {
                held = await this.context.callTool("pause-game", { PlayerID: this.playerID }, this.parameters) === true;
                if (!held) this.logger.warn(`Failed to hold player ${this.playerID} for the session pause; retrying...`);
              }
              await setTimeout(200);
            }
            // The game stays open after a stop, and maybe nobody plays this seat then.
            if (held && this.aborted && !this.cleanupRevoked) {
              await this.context.callTool("resume-game", { PlayerID: this.playerID }, this.parameters);
            }
            continue;
          }

          // Accept the turn. It counts as processed from here, before any work is awaited, so a
          // repeated notification for it while it runs is detected as a reload. A queued passive
          // turn is checked for a reload now, against the turns passed before it.
          if (this.passiveTurns.length > 0) {
            this.passiveTurns.shift();
            this.noteReload(turnData.turn);
          } else {
            this.pendingTurn = undefined;
          }
          const { turn, source, checkpoint } = turnData;
          const reloadTurn = this.pendingReload === undefined ? undefined : Math.min(this.pendingReload, turn);
          this.lastProcessedTurn = turn;

          // A passive strategist makes no decisions, so the game never waits on it. Its diplomat
          // fetches game state when a chat needs it.
          if (!this.controlsStrategy) {
            await this.passTurn(turn, reloadTurn, checkpoint);
            continue;
          }
          this.running = true;
          // This turn holds and releases the seat itself, including any hold a cancelled turn left.
          this.resumeOwed = false;
          const generation = this.connectionGeneration;
          await this.owedResume;
          let runSignal: AbortSignal | undefined;

          // Start a new trace for each turn (no parent)
          const turnSpan = tracer.startSpan(`strategist.turn.${turn}`, {
            root: true, // This makes it a new trace
            attributes: {
              'vox.context.id': this.context.id,
              'player.id': String(this.playerID),
              'game.turn': String(turn),
              'strategist.type': this.playerConfig.strategist,
              'pacing.every_turns': String(this.pacing.everyTurns),
              'pacing.interruption': this.pacing.interruption,
              'timeline.reload_turn': reloadTurn === undefined ? "" : String(reloadTurn)
            }
          });

          try {
            // Create a new root context for this turn's trace
            await context.with(trace.setSpan(context.active(), turnSpan), async () => {
              // A pending reload starts a new timeline before the turn's root run exists, because
              // its abort would cancel that run too. A failed rewind fails this turn (neither
              // recorded nor decided) and the reload stays pending for the next turn.
              if (reloadTurn !== undefined) {
                this.beginTimeline(reloadTurn, !checkpoint);
                this.lastProcessedTurn = turn;
              }

              // turn/before/after are run-local (passed to withRun as overrides), so the context's
              // base strategist parameters are never mutated per turn — concurrent diplomat chats
              // keep their own live turn. `after` starts at the persistent event cursor; the cursor
              // only advances after a successful refresh and record (below).
              const before = checkpoint?.checkpointID ?? -1;
              const after = this.eventCursor;
              const lastDecisionTurn = this.parameters.lastDecisionTurn;
              turnSpan.setAttributes({
                'event.before': String(before),
                'event.after': String(after),
                'pacing.last_decision_turn': lastDecisionTurn === undefined ? "" : String(lastDecisionTurn)
              });

              // One root run per turn owns this turn's cancellation, token sink, and the run-local
              // turn/before/after. It covers pause, refresh, pacing, the optional LLM decision, and
              // resume — all the work belonging to this strategist turn.
              await this.context.withRun({ overrides: { turn, before, after, checkpointID: checkpoint?.checkpointID, timeline: checkpoint?.timeline } }, async (run) => {
                runSignal = run.signal;
                this.abortActiveTurn = run.abort;
                if (generation !== this.connectionGeneration ||
                    (checkpoint && this.latestTurnNotice !== checkpoint.checkpointID)) run.abort();
                run.signal.throwIfAborted();
                const params = run.parameters;
                await this.context.callTool("pause-game", { PlayerID: this.playerID }, params);
                run.signal.throwIfAborted();
                // Refresh all strategy parameters
                const cullLimit = Math.max(10, this.pacing.everyTurns + 1);
                // Pending decision events never reach back past the normal cache, so repeated
                // failures cannot pin history forever.
                this.releasePendingEventsBefore(turn - cullLimit + 1);
                let state: GameState;
                try {
                  // An absent mark must be restored even when the capture yielded no picture.
                  if (checkpoint && !checkpoint.steered) await this.setStrategistMark(true, run.signal);
                  run.signal.throwIfAborted();
                  if (source === 'startup') {
                    const recorded = await resolveReportContext(this.context, params);
                    params.before = recorded.EventID;
                    params.timeline = recorded.Timeline;
                    if (this.context.session && !this.context.session.acceptReportTimeline(recorded.Timeline)) {
                      throw new Error("Startup context belongs to a retired timeline.");
                    }
                    turnSpan.setAttribute('event.before', String(params.before));
                  }
                  state = await ensureGameState(this.context, params, cullLimit);
                } catch (error) {
                  if (!this.aborted && !run.signal.aborted) this.noteRefreshFailure(turn, error);
                  throw error;
                }
                this.refreshFailures = 0;
                // Record the processed turn before pacing can skip or decide. A failed write or a
                // cancellation before it throws and fails the turn like a failed refresh, and
                // drops the cached slice so the next refresh fetches its events exactly once.
                try {
                  run.signal.throwIfAborted();
                  if (this.context.files) this.context.records()?.recordTurn(params, state);
                } catch (error) {
                  delete params.gameStates[turn];
                  throw error;
                }
                // Advance the event cursor in the same step as the record: we've now fetched
                // events through this turn. The next refresh fetches from here, so a turn dropped
                // before it was processed folds its events into the following fetch (nothing is
                // lost). A failed refresh or record throws above, leaving the cursor put so the
                // next turn re-fetches the gap.
                this.eventCursor = Math.max(this.eventCursor, params.before!);
                run.signal.throwIfAborted();

                const waiting = state.waiting ?? [];
                const mustDecide = waiting.length > 0;
                const scheduled = isScheduledDecision(turn, lastDecisionTurn, this.pacing);
                const interrupted = shouldInterruptDecision(state, this.playerID, this.pacing);
                const eventFromTurn = this.parameters._decisionEventWindow.fromTurn;
                // A choice waiting in the game already calls for a decision on the seat's usual tier.
                const triage = mustDecide ? undefined
                  : await runStrategistTriage(this.context, params, state, this.playerConfig.strategist, eventFromTurn);
                run.signal.throwIfAborted();
                const verdict = resolvePacingVerdict({ scheduled: scheduled || mustDecide, interrupted, triage });
                turnSpan.setAttributes({ 'pacing.triage': triage ?? "", 'pacing.waiting': waiting });

                if (!verdict.decide) {
                  this.logSkip(turn, verdict.reason, {
                    lastDecisionTurn,
                    everyTurns: this.pacing.everyTurns
                  });
                  // Re-apply the current AI settings without recording a decision,
                  // preventing VPAI from retaking control during paced skips. The
                  // "[skipped]" sentinel tells keep-status-quo to refresh without
                  // recording a strategic decision.
                  await this.context.callTool("keep-status-quo", {
                    PlayerID: this.playerID,
                    Mode: params.mode,
                    Rationale: "[skipped]"
                  }, params);

                  this.running = false;
                  await this.context.callTool("resume-game", { PlayerID: this.playerID }, params);

                  turnSpan.setAttributes({
                    'completed': true,
                    'pacing.skipped': true,
                    'pacing.skip_reason': verdict.reason,
                    'pacing.interrupted': false,
                    // Only triage's evaluation, if any, used tokens on a skipped turn.
                    'tokens.input': run.tokens.inputTokens,
                    'tokens.reasoning': run.tokens.reasoningTokens,
                    'tokens.output': run.tokens.outputTokens,
                    // No deliberation on a paced skip (the strategist never ran).
                    'deliberation.ms': 0
                  });
                  turnSpan.setStatus({ code: SpanStatusCode.OK });
                  return;
                }

                this.logger.warn(`Running ${this.playerConfig.strategist} on Turn ${turn}`, {
                  GameID: params.gameID,
                  PlayerID: params.playerID,
                  scheduled,
                  interrupted,
                  tier: verdict.tier
                });

                const decided = await this.executeDecision(params, state, eventFromTurn, turnSpan, verdict.tier);
                run.signal.throwIfAborted();

                // Finalizing (the event cursor was already advanced after the refresh).
                // Only record a decision that was actually made and not cancelled. Otherwise
                // the event floor and lastDecisionTurn stay put, so this turn still counts as
                // scheduled next turn: we retry next turn rather than waiting until the next
                // paced decision point.
                if (decided && !run.signal.aborted) this.recordDecision(turn);

                // Recording the tokens and resume the game
                this.running = false;
                await this.context.callTool("resume-game", { PlayerID: this.playerID }, params);

                // Update the status. Per-turn token usage comes from this run's handle — the
                // strategist plus its nested briefers/negotiators only, never a concurrent chat's
                // tokens (those accrue to their own root).
                turnSpan.setAttributes({
                  'completed': true,
                  'pacing.skipped': false,
                  'pacing.decided': decided,
                  'pacing.interrupted': interrupted,
                  'pacing.tier': verdict.tier ?? "",
                  'tokens.input': run.tokens.inputTokens,
                  'tokens.reasoning': run.tokens.reasoningTokens,
                  'tokens.output': run.tokens.outputTokens,
                  // Human deliberation time for this turn (the human strategist
                  // stashes it in workingMemory; 0/absent for non-human seats).
                  'deliberation.ms': Number(params.workingMemory["deliberationMs"] ?? "0")
                });
                turnSpan.setStatus({ code: SpanStatusCode.OK });
              });
            });
          } catch (error) {
            this.logger.error(`Player ${this.playerID} (${this.parameters.gameID}) execution error:`, error);
            turnSpan.recordException(error as Error);
            turnSpan.setStatus({
              code: SpanStatusCode.ERROR,
              message: errorMessage(error)
            });
            // Still need to resume the game to avoid a total block. The event
            // cursor is left as-is: if the refresh succeeded it already advanced;
            // if it failed the cursor stays put so the next turn re-fetches the gap.
            // A turn cancelled by a connection change or a report from a newer timeline leaves the
            // hold to the session, which releases it once that connection is verified.
            this.running = false;
            if (generation !== this.connectionGeneration || isReportError(runSignal?.reason, timelineMismatchErrorCode)) {
              this.resumeOwed = true;
            } else if (!this.cleanupRevoked) {
              await this.context.callTool("resume-game", { PlayerID: this.playerID }, this.parameters);
            }
          } finally {
            this.abortActiveTurn = undefined;
            turnSpan.end();
            try {
              await spanProcessor.forceFlush();
            } catch (error) {
              sqliteExporter.markContextFailed(this.context.id);
              throw error;
            }
          }
        }

        this.successful = true;
        span.setStatus({ code: SpanStatusCode.OK });
      } catch (error) {
        this.logger.error(`Player ${this.playerID} (${this.parameters.gameID}) initializing error:`, error);
        span.recordException(error as Error);
        span.setStatus({
          code: SpanStatusCode.ERROR,
          message: errorMessage(error)
        });
      } finally {
        this.logger.info(`Player ${this.playerID} (${this.parameters.gameID}) completion: ${this.aborted} (successful: ${this.successful})`);

        span.setAttributes({
          'completed': this.successful,
          'tokens.input': this.context.inputTokens,
          'tokens.reasoning': this.context.reasoningTokens,
          'tokens.output': this.context.outputTokens
        });
        span.end();

        // Best-effort metadata reporting - don't let failures prevent context shutdown.
        // Goes straight to MCP so the token bookkeeping writes stay out of telemetry spans.
        try {
          if (!this.cleanupRevoked) {
            await Promise.all([
              setMetadata(`inputTokens-${this.playerID}`, this.context.inputTokens, this.parameters.gameID),
              setMetadata(`reasoningTokens-${this.playerID}`, this.context.reasoningTokens, this.parameters.gameID),
              setMetadata(`outputTokens-${this.playerID}`, this.context.outputTokens, this.parameters.gameID)
            ]);
          }
        } catch (error) {
          this.logger.warn(`Failed to report final metadata for player ${this.playerID}:`, error);
        }
        try {
          await sqliteExporter.forceFlush();
        } catch (error) {
          sqliteExporter.markContextFailed(this.context.id);
          this.logger.warn('Final telemetry flush failed:', error);
        }

        // Shut down the VoxContext so all telemetry is flushed, then close the seat store, which
        // the context's runs may use until they stop, and clean up an archived database.
        await this.close();
      }
    });
  }

  /**
   * Log a skipped turn in the player-loop format. Paced skips include their pacing values;
   * passive skips name only their reason.
   */
  private logSkip(
    turn: number,
    reason: string,
    pacing?: { lastDecisionTurn: number | undefined; everyTurns: number }
  ): void {
    const pacingText = pacing
      ? `, lastDecisionTurn=${pacing.lastDecisionTurn}, everyTurns=${pacing.everyTurns}`
      : '';
    this.logger.info(
      `Skipping ${this.playerConfig.strategist} on Turn ${turn} (reason=${reason}${pacingText})`,
      { GameID: this.parameters.gameID, PlayerID: this.playerID }
    );
  }

  /**
   * Accept a passive strategist turn without pausing the game, refreshing or deciding. Logs the
   * skipped turn, applies a pending reload and sends the "VPAI" model label once per game identity,
   * which a strategist run would otherwise send.
   */
  private async passTurn(turn: number, reloadTurn: number | undefined, checkpoint?: TurnCheckpoint): Promise<void> {
    this.logSkip(turn, "passive");
    if (reloadTurn !== undefined) {
      try {
        this.beginTimeline(reloadTurn, !checkpoint);
        this.lastProcessedTurn = turn;
      } catch (error) {
        // The reload stays pending, so the next turn retries it.
        this.logger.error(`Player ${this.playerID} (${this.parameters.gameID}) failed to reload from turn ${reloadTurn}:`, error);
      }
    }
    if (this.context.lastModelName === "VPAI") return;
    this.context.lastModelName = "VPAI";
    try {
      await setMetadata(`model-${this.playerID}`, "VPAI", this.parameters.gameID);
    } catch (error) {
      this.logger.error(`Failed to update model label for player ${this.playerID}:`, error);
    }
  }

  /**
   * Abort the player's execution.
   * Sets the abort flag and notifies the context to stop any running generation.
   *
   * @param successful - Whether the abort is due to successful game completion
   */
  abort(successful = false): void {
    this.logger.info(`Aborting player ${this.playerID} (successful: ${successful})`);
    this.aborted = true;
    this.successful = successful;
    this.context.stopRoots(successful);
  }

  /**
   * Get the context ID for this player.
   * Used for telemetry tracking.
   *
   * @returns The VoxContext ID or undefined if not set
   */
  getContextId(): string | undefined {
    return this.context?.id;
  }

  /**
   * Record a completed decision. Pacing counts from this turn, and pending decision events
   * restart after it. lastDecisionTurn is seat-wide base state read by the strategist prompt;
   * only the strategist root writes it (a chat root must never).
   */
  private recordDecision(turn: number): void {
    this.parameters.lastDecisionTurn = turn;
    this.parameters._decisionEventWindow.fromTurn = turn + 1;
  }

  /**
   * Count a failed game-state refresh. On the second consecutive failure, pause the whole
   * session: the seat cannot decide without game state, so letting the game run on would only
   * burn turns (and tokens on other seats). The turn's catch still resumes the game, and the
   * pause gate holds the seat on the next turn until someone resumes the session. Failures
   * caused by a crash don't add up: a DLL reconnect or a reload clears the count.
   */
  private noteRefreshFailure(turn: number, error: unknown): void {
    this.refreshFailures++;
    if (this.refreshFailures < 2) return;
    const session = this.context.session;
    if (!session || session.isPaused()) return;
    this.logger.error(
      `Pausing session: player ${this.playerID} failed to read the game state on ${this.refreshFailures} consecutive turns (latest: turn ${turn}): ${errorMessage(error)}`,
      { GameID: this.parameters.gameID, PlayerID: this.playerID }
    );
    session.pause();
  }

  /** Stop retaining pending decision events before `turn`, logging the turns a seat gives up. */
  private releasePendingEventsBefore(turn: number): void {
    const window = this.parameters._decisionEventWindow;
    if (window.fromTurn >= turn) return;
    this.logger.warn(
      `No decision has covered turns ${window.fromTurn}-${turn - 1}; releasing their pending events.`,
      { GameID: this.parameters.gameID, PlayerID: this.playerID }
    );
    window.fromTurn = turn;
  }

  /**
   * Execute a decision through the strategist's event input path. A strategist that reads events
   * from files runs once; every other strategist gets the inline event fallback. Return false
   * when the decision did not fit, so the caller retains the pending history and retries next turn.
   */
  private async executeDecision(
    parameters: StrategistParameters,
    state: GameState,
    eventFromTurn: number,
    turnSpan: Span,
    tier?: ModelSize
  ): Promise<boolean> {
    // Resolve once and pass the declaration into every attempt, so event handling and prompt
    // preparation use the same tools.
    const agent = agentRegistry.get<StrategistParameters>(this.playerConfig.strategist);
    const runTools = agent && await resolveRunTools(agent, parameters, undefined, this.context);
    const filesInput = runTools !== undefined && runUsesFiles(this.context, runTools.tools);
    turnSpan.setAttribute('event.input', filesInput ? 'files' : 'inline');
    if (!filesInput) return this.executeDecisionWithEventFallback(parameters, state, eventFromTurn, turnSpan, runTools, tier);

    // Briefers of a briefed or staffed strategist still read the pending window inline. On
    // overflow they trim this shared window and retry themselves, so the strategist never reruns.
    state.mergedEvents = mergeCachedEvents(parameters, eventFromTurn, parameters.turn);
    turnSpan.setAttributes({ event_from: eventFromTurn, event_to: parameters.turn, event_dropped_tiers: 0 });
    if (await this.executeStrategist(runTools, tier)) return true;
    this.logger.warn(
      `Context length exceeded on turn ${parameters.turn} with file input; abandoning the decision to retry next turn.`,
      { GameID: parameters.gameID, PlayerID: parameters.playerID }
    );
    return false;
  }

  /**
   * Run the seat's strategist once inside the turn root. Return false when it exceeded the
   * context length. A tier from triage overrides the strategist's own.
   */
  private async executeStrategist(runTools: ResolvedRunTools | undefined, tier?: ModelSize): Promise<boolean> {
    // Nested execution inside the established turn root: execute() uses the root's composed
    // parameters, inherits its cancellation, and accrues its tokens to the run handle.
    let contextLengthExceeded = false;
    await this.context.execute(this.playerConfig.strategist, undefined, undefined, undefined, () => {
      contextLengthExceeded = true;
    }, { throwOnError: true, triage: tier && { tier, note: "pacing" }, runTools });
    return !contextLengthExceeded;
  }

  /**
   * Execute an inline-event decision, dropping lower importance events across the pending window
   * on overflow, then older turns' turning points as a last resort. Return false if nothing fits.
   */
  private async executeDecisionWithEventFallback(
    parameters: StrategistParameters,
    state: GameState,
    eventFromTurn: number,
    turnSpan: Span,
    runTools: ResolvedRunTools | undefined,
    tier?: ModelSize
  ): Promise<boolean> {
    const decided = await withEventWindowFallback(parameters, state, eventFromTurn, async (eventWindow) => {
      if (eventWindow.fromTurn > eventFromTurn) {
        this.logger.warn(
          `Turning points still exceed the context on turn ${parameters.turn}; dropping events from turns ${eventFromTurn}-${eventWindow.fromTurn - 1}.`,
          { GameID: parameters.gameID, PlayerID: parameters.playerID }
        );
      }
      turnSpan.setAttributes({
        event_from: eventWindow.fromTurn,
        event_to: eventWindow.toTurn,
        event_dropped_tiers: eventWindow.droppedTiers ?? 0
      });

      if (await this.executeStrategist(runTools, tier)) return true;

      this.logger.warn(
        `Context length exceeded on turn ${parameters.turn}; retrying with fewer events.`,
        {
          GameID: parameters.gameID,
          PlayerID: parameters.playerID,
          EventFrom: eventWindow.fromTurn,
          EventTo: eventWindow.toTurn,
          DroppedTiers: eventWindow.droppedTiers ?? 0,
          // Size of this try's event window, to compare with the overflowing agent's token split.
          EventTokens: countTokens(jsonToMarkdown(state.mergedEvents ?? {}))
        }
      );
      return false;
    });

    if (!decided) {
      this.logger.warn(
        `Context length exceeded on turn ${parameters.turn}; abandoning the decision to retry next turn.`,
        {
          GameID: parameters.gameID,
          PlayerID: parameters.playerID
        }
      );
    }

    return decided;
  }
}
