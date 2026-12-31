/**
 * @module strategist/session/strategist-session
 *
 * Strategist session management.
 * Orchestrates game lifecycle, player management, crash recovery, and event handling
 * for a single game session. Manages multiple VoxPlayers and handles game state transitions.
 */

import { createLogger } from "../../utils/logger.js";
import { errorMessage } from "../../utils/errors.js";
import { mcpClient, type GameEventNotification } from "../../agents/mcp/mcp-client.js";
import type { ArchivedDatabase } from "../../agents/telemetry/archive-cleanup.js";
import { VoxPlayer } from "../seats/vox-player.js";
import { HumanDecisionBus, type HumanDecisionSubmission } from "../seats/human-decision-bus.js";
import { IngameBridge } from "../../diplomacy/ingame/ingame-bridge.js";
import { StandaloneHost } from "../../game/standalone-host.js";
import { GameDataError } from "../../gamedata/store.js";
import {
  checkRetainedArchive, discardAttemptFolder, fullArchiveRetention, publishClaimedGame, publishRetainedGame, resolveRetention,
  RecordingPublicationError, type ResolvedRetention, type RetainedArchive,
} from "../../game/retention.js";
import { buildGameSummary, type SeatInput } from "../../game/game-summary.js";
import { packageRoot } from "../../portable/layout.js";
import { Strategist } from "../strategist.js";
import { formatModelReference } from "../../agents/models/model-reference.js";
import path from "node:path";
import { voxCivilization } from "../../game/vox-civilization.js";
import { tacticalInferenceProblem, resolveGameSettings, resolveSearchSettings, type ResolvedGameSettings, type TacticalSettings } from "../../game/game-settings.js";
import { setTimeout } from 'node:timers/promises';
import { VoxSession } from "../../agents/runtime/vox-session.js";
import { sessionRegistry } from "../../agents/runtime/session-registry.js";
import { processManager } from "../../agents/runtime/process-manager.js";
import { StrategistSessionConfig, type PlayerConfig, type ProductionMode, isVisualMode, isObsMode, isHumanControl, modelTiers } from "../../types/config.js";
import { obsManager } from "../../game/recording/obs-manager.js";
import { ProductionController } from "../../game/recording/production-controller.js";
import { config } from "../../agents/config/load.js";
import { SessionStatus, PlayerAssignment, type PlayerLeftReason } from "../../types/api.js";
import { SeatingStateManager } from "../../game/seating/state.js";
import type { ObservedSeating, SeatingClaim } from "../../game/seating/types.js";
import { getMetadata, isGameGone, setMetadata } from "../../game/metadata.js";
import { unwrapMcpResponse } from "../../agents/mcp/mcp-response.js";
import { agentRegistry } from '../../agents/runtime/agent-registry.js';
import { ensureModelsResolved, lacksMainModel, selectEvaluatorReference, selectModelReference } from '../../agents/models/resolution.js';
import { triageEnabled } from '../../agents/runtime/triage.js';
import { seatSetup } from '../seats/seat-setup.js';
import { withoutPersonSeat } from './seating-options.js';
import type { SetupLibrary } from './setups.js';
import { resolveSeatFiles, resolveSeatPrompts, resolveSeatTriage, seatAgents } from '../seats/seat-config.js';
import { reloadPromptSets, rootPrompts } from '../../agents/prompts/prompt-files.js';
import { DEFAULT_NEGOTIATOR } from '../../envoy/agents/resolve-negotiator.js';
import { writeGameReference } from '../../knowledge/reference.js';
import { workspaceNodeSupported } from '../../agents/workspace/player-workspace.js';
import {
  autoPlayTurnLimit,
  buildMajorPlayersLua,
  buildTacticsLua,
  buildNonFreshTransitionLua,
  buildObserverOverrideLua,
  buildStrategicViewLua,
} from "../../game/control-lua.js";

/** Process operations shared by desktop Civ V and a session-owned VP64 child. */
type GameHost = Pick<typeof voxCivilization, 'startGame' | 'onGameExit' | 'killGame' | 'destroy'>;

/** A game switch and what was decided about it when the game arrived, so it can run again unchanged. */
interface GameSwitch {
  params: GameEventNotification & { gameID: string };
  /** The player started or loaded this game inside the running Civ V. */
  playerRestart: boolean;
  /** The relaunch after a crash loaded this game in place of the one that was playing. */
  recovered: boolean;
  /** This game is as old as the crashed game's first autosave, which can predate its ID. */
  firstAutosave: boolean;
  /** The settings of the automated launch that started this game. */
  request?: ResolvedGameSettings;
  /** The tactics of the crashed game, when this one is its first autosave under a new ID. */
  tactics?: TacticalSettings;
}

const logger = createLogger('StrategistSession');
const markClearTimeoutMs = 3000;
/** Strategists that never call a model. */
const strategistsWithoutModel = ['none-strategist', 'null-strategist', 'human-strategist'];
/** How long Civ V gets to finish reconnecting after the DLL drops before the session treats it as hung. */
const reconnectTimeoutMs = 180_000;
/** How long the notice of a lost connection or an ended process can trail the call it broke: more than three process checks. */
const interruptionNoticeMs = 12_000;
/** How long a victory's notice can trail the player quitting Civ V. MCP sends it after the archive attempt, at least 15 seconds after the win. */
const victoryNoticeMs = 30_000;

/**
 * Concrete implementation of VoxSession for Strategist game sessions.
 * Manages AI players and game lifecycle.
 * Handles game startup, player coordination, crash recovery, and graceful shutdown.
 *
 * @class
 */
export class StrategistSession extends VoxSession<StrategistSessionConfig> {
  private readonly host: GameHost;
  private readonly standalone?: StandaloneHost;
  private activePlayers = new Map<number, VoxPlayer>();
  private shutdownPromise?: Promise<void>;
  private switchChain: Promise<void> = Promise.resolve();
  private finishPromise: Promise<void>;
  private victoryResolve?: () => void;
  private lastGameID?: string;
  /** The game of the latest `GameSwitched`, which a switch still in progress may not be for. */
  private newestGameID?: string;
  private crashRecoveryAttempts = 0;
  /** The latest launch of Civ V, which shutdown waits for. */
  private launching?: Promise<boolean>;
  /** The seeds of the game being played, to recognize it after a crash. */
  private gameSeeds?: string;
  private mcpKillCounter = 0;
  private dllConnected = false;
  /** Whether GameSwitched moved the bound game to a new connection whose DLLConnected has not arrived. */
  private connectionReplaced = false;
  /** The pending hang deadline after a DLL disconnect. Only the latest one may kill the game. */
  private reconnectTimer?: ReturnType<typeof globalThis.setTimeout>;
  /**
   * Set when the game process exits and cleared at the next `DLLConnected`, after MCP has
   * checked the game ID. While set, a new game ID comes from crash recovery, not the player.
   */
  private recoveryPending = false;
  /** Whether the last relaunch after a crash loads the newest save, which can be another game's. */
  private recoveryLoadsSave = false;
  /**
   * How the player left the desktop game, from the mod's latest notice, until a game is played again.
   * While set, a lost game or an ended Civ V is the player's choice and starts no deadline or recovery.
   * Only loading a save can fail and leave the player in the game. A turn with an ID above `eventID` then shows it.
   */
  private playerLeft?: { reason: PlayerLeftReason; eventID: number; timeline: unknown };
  private resuming?: Promise<void>;
  /** How the seeds of a player restart differ from the claim's fixed seeds, or empty when they do not. */
  private seedMismatch = '';
  /** Number of different-ID game switches in progress. recoverGame waits for none. */
  private pendingSwitches = 0;
  /** The bound game's switch until its seats are playing. One that failed stays here to run again. */
  private unfinishedSwitch?: GameSwitch;
  /** Lost connections, game exits and kills so far. A switch that fails after one runs again later. */
  private interruptions = 0;
  /**
   * The latest turn per player that arrived while recovery or a switch was unconfirmed.
   * Delivered once play resumes, so no seat or autoplay acts on an unverified game.
   */
  private serviceHold = false;
  private reconnectEpoch = 0;
  private readonly lastDecision = new Map<number, number>();
  private heldTurns: GameEventNotification[] = [];
  private reportTimeline?: string;
  private readonly retiredReportTimelines = new Set<string>();
  private latestReportNotice = -1;
  private production?: ProductionController;
  private removeNotificationListener?: () => void;
  private removeToolErrorListener?: () => void;
  private removeConnectionListener?: () => void;
  private readonly MAX_RECOVERY_ATTEMPTS = 3;

  /**
   * Per-session bridge between the in-game human-control panel and the waiting
   * human-strategist seat (if any). Owned here — not a module global — and
   * threaded into every VoxPlayer; only the human strategist reads it. The
   * `HumanDecision` notification resolves it; shutdown / game-switch cancel it.
   */
  private readonly humanDecisionBus = new HumanDecisionBus();

  /** Per-session transport owner for the in-game diplomacy panel. */
  private readonly ingameBridge = new IngameBridge({
    getCounterpartContext: (playerID) => this.activePlayers.get(playerID)?.context,
    getAssignments: () => this.getPlayerAssignments(),
  });

  /**
   * Single owner of seeding + seed-cycle state, always constructed. In the
   * trivial case (no `randomizeSeating` and a single seed set) it produces an
   * in-memory identity claim without touching the filesystem; otherwise it
   * runs the full persistent cycle.
   */
  private readonly seatingManager: SeatingStateManager;
  /**
   * The current cell claim. Set by the constructor for `start` mode (the loop
   * pre-fetched it via `claimNextCell`). For `load`/`wait` mode it starts
   * `undefined` and is recovered in `handleGameSwitched` by matching the
   * launched game against the cycle (see `recoverSeatingClaimFromGame`).
   */
  private seatingClaim?: SeatingClaim;
  /** The config this session was launched with. `config` becomes a followed game's setup, seated on its players. */
  private readonly baseConfig: StrategistSessionConfig;
  /** The claim this session was launched with, for a restart that stays with the launched config. */
  private readonly baseClaim?: SeatingClaim;
  /** The ID of the setup the player switched the bound game to, while it still plays with `config`. */
  private nextSetup?: string;
  /** Whether the current claim only seats a followed game and owns no cell of the seating cycle. */
  private followedClaim = false;
  /** The seating map to store with a followed game, when it is not the claim's own. */
  private followedSeating?: Record<string, number>;
  /** The production mode OBS was last started for. */
  private obsMode?: ProductionMode;
  /** Tracks whether the active claim has already been released, so shutdown() doesn't double-release. */
  private claimReleased = false;
  private claimRenewal?: ReturnType<typeof globalThis.setInterval>;
  private renewingClaim = false;
  /** True after preflight, unless a later fatal validation or child-stop failure occurs. */
  private retryable = false;
  /** Set on PlayerVictory, including when the archive attempt failed. */
  private victoryObserved = false;
  /** The private archive policy for retained or named headless games. */
  private readonly retention?: ResolvedRetention;
  /** A retained game's complete local archive, accepted from its victory. */
  private retainedArchive?: RetainedArchive;
  /** When the accepted victory arrived, for the summary's elapsed time. */
  private victoryTime = 0;
  /** Set once a retained game's summary and requested files are published; then the game counts as complete. */
  private published = false;
  /** A child still running after shutdown must block the next repetition. */
  private closeError?: Error;
  /** New-game settings, resolved once in start mode. Every automated new-game launch uses this object. */
  private gameSettings?: ResolvedGameSettings;
  /** Tactical settings of the bound game: all of them in a new game from {@link gameSettings}, otherwise only search limits. */
  private tactics?: TacticalSettings;
  /** Whether the loaded game has {@link tactics}. It forgets them when it unloads, even for a reload of the same save. */
  private tacticsApplied = false;
  /** The latest {@link restoreTactics}, so that repeated notices wait for each other. */
  private restoringTactics: Promise<void> = Promise.resolve();
  /**
   * The settings of an automated new-game launch that has not bound a game yet. The first binding
   * records them as `requestedGameSettings`; a load, an attachment or a player restart clears them.
   */
  private pendingGameRequest?: ResolvedGameSettings;
  /**
   * The bound game's first turn, from its GameSwitched notification. A new game in a later era starts
   * past turn 0, so "fresh" means no turns played since this one. 0 when MCP did not report it.
   */
  private startTurn = 0;

  /**
   * Wire the session against the manager that owns the cycle state (so
   * `attachGameID` / `releaseCell` write back to the same on-disk state) and a
   * seating claim. The claim is pre-fetched by the repetition loop
   * ([./loop.ts]) for `start` mode; for `load`/`wait` mode it is `null` and is
   * recovered from the launched game on `GameSwitched`. The loop owns the
   * manager and cycle progression; the session just runs the game.
   *
   * With `setups`, a desktop session follows the player: see {@link followSetup}.
   */
  constructor(
    config: StrategistSessionConfig, seatingManager: SeatingStateManager, seatingClaim: SeatingClaim | null,
    headless = false, private readonly setups?: SetupLibrary,
  ) {
    super(withoutPersonSeat(config));
    this.baseConfig = config;
    this.finishPromise = new Promise((resolve) => {
      this.victoryResolve = resolve;
    });

    this.seatingManager = seatingManager;
    this.seatingClaim = this.baseClaim = seatingClaim ?? undefined;

    if (headless) {
      this.retention = config.retention === undefined
        ? (this.namedClaim ? fullArchiveRetention() : undefined)
        : resolveRetention(config.retention);
      this.standalone = new StandaloneHost(this.retention);
    }
    this.host = this.standalone ?? voxCivilization;
    // An exit error means the game could not be confirmed stopped, so recovery must not start another.
    this.host.onGameExit((code: number | null, error?: Error) => {
      if (error && this.namedClaim) this.closeError = error;
      return (error ? Promise.reject(error) : this.handleGameExit(code)).catch(error => this.failSession(error));
    });
    if (!headless) voxCivilization.onGameBound(this.handleGameBound.bind(this));
  }

  /**
   * Human-control sessions ride the existing visual-mode gating: animations on, no strategic-view
   * toggle, and the DLL AI-turn cooldown. Normalize an unset/'none' production to 'test' so all of
   * that engages from one config. Explicit 'livestream'/'recording' pass through (recording a human
   * session is legitimate).
   */
  private normalizeProduction(): void {
    if (isHumanControl(this.config) && !isVisualMode(this.config.production)) {
      logger.warn(
        `Human-control session: normalizing production mode from '${this.config.production ?? 'none'}' to 'test' ` +
        `(animations on, normal view, no observer UI).`
      );
      this.config.production = 'test';
    }
  }

  /** Start OBS when the config's production mode needs it and it does not already run in that mode. */
  private async startObs(): Promise<void> {
    const mode = this.config.production;
    if (!isObsMode(mode) || (this.production && this.obsMode === mode)) return;
    const obsReady = await this.obsCall('initialize',
      () => obsManager.initialize(mode!, config.obs, voxCivilization.getGameExecutable())
    );
    if (obsReady) {
      this.production = new ProductionController(obsManager, mode!);
      this.obsMode = mode;
      logger.info('OBS initialized successfully for production mode');
    } else {
      // A controller for another mode must not run this one.
      this.production = undefined;
      logger.warn('OBS initialization failed; the session will continue without recording');
    }
  }

  /** Configure desktop rendering, capture and observer settings before launch. */
  private async configureDesktop(): Promise<void> {
    this.normalizeProduction();

    // Configure animation skipping based on mode (skip in full-auto mode)
    if (isVisualMode(this.config.production)) {
      await voxCivilization.updateSkipAnimations(false);   // animations play for viewers
    } else if (!this.isInteractiveMode) {
      await voxCivilization.updateSkipAnimations(true);    // skip animations in full-auto mode
    } else {
      // Interactive non-visual: a human is playing — undo the quick-combat/
      // quick-movement flags a previous observe session wrote. The ini is only
      // read at launch, so a live-takeover keeps old values until Civ restarts.
      await voxCivilization.updateSkipAnimations(false);
    }

    // Launch the DirectX 11 build unless the user turned it off.
    voxCivilization.setUseDX11(config.useDX11 !== false);

    // Initialize OBS for recording/livestreaming (before game launch so scenes
    // are ready). The executable is a first guess; handleGameBound corrects it
    // once a real process is bound.
    await this.startObs();

    // Enable AI Observer mod in non-interactive mode, but never for human
    // control: the human watches the plain client through their civ's fog of
    // war, with no observer overlays.
    voxCivilization.setAiObserver(!this.isInteractiveMode && !isHumanControl(this.config));
  }

  /** Surface asynchronous setup and recovery failures to the repetition loop. */
  private failSession(error: unknown): void {
    if (this.abortController.signal.aborted) return;
    this.onStateChange('error', errorMessage(error));
    this.abortController.abort();
    this.victoryResolve?.();
  }

  /**
   * Starts the session and plays until PlayerVictory.
   * Launches the game, connects to MCP server, and waits for completion.
   */
  async start(): Promise<void> {
    this.startClaimRenewal();
    try {
      // Update state to starting and register with the session registry
      this.onStateChange('starting');
      sessionRegistry.register(this);

      const luaScript = this.config.gameMode === 'start' ? 'StartGame.lua' :
        this.config.gameMode === 'wait' ? 'LoadMods.lua' : 'LoadGame.lua';

      // Check the new-game settings first, so a bad config never starts a game. A loaded save keeps its own.
      if (luaScript === 'StartGame.lua') {
        // The launched config still has the entry for the person's own seat, which counts as a player.
        this.gameSettings = resolveGameSettings(this.baseConfig, this.seatingClaim?.seatingMap, !!this.standalone);
        logger.info(`Resolved game settings for ${this.gameSettings.majors} players`, this.gameSettings);
      } else {
        const problem = tacticalInferenceProblem(this.config);
        if (problem) throw new Error(problem);
      }

      // With the saved setups, a loaded game brings its own leaders. followSetup checks the ones it gets.
      if (!this.setups || this.config.gameMode !== 'wait') await this.checkSeats();
      this.retryable = true;
      if (this.abortController.signal.aborted) return;

      // In `start` mode the loop pre-fetched the claim so we can launch
      // immediately; in `load`/`wait` mode the cell is recovered from the
      // launched game on GameSwitched, so the claim isn't known yet.
      if (this.seatingClaim) {
        logger.info(
          `Starting strategist session ${this.id} in ${this.config.gameMode} mode; ` +
          `seating rotation=${this.seatingClaim.rotation} seedIndex=${this.seatingClaim.seedIndex} ` +
          `seatingMap=${JSON.stringify(this.seatingClaim.seatingMap)}`,
          this.config
        );
      } else {
        logger.info(
          `Starting strategist session ${this.id} in ${this.config.gameMode} mode; ` +
          `seating cell will be recovered from the launched game on GameSwitched`,
          this.config
        );
      }

      if (!this.standalone) await this.configureDesktop();

      // In wait mode, prompt the user to start the game manually
      if (this.config.gameMode === 'wait') {
        logger.warn('WAIT MODE: Please manually start or load your game.');
        logger.warn('The session will automatically continue when the game is loaded.');
      }

      // The seed set comes from the (always-present) seating claim; trivial
      // mode supplies seedSets[0] directly, cycle mode picks per cell.
      const started = await this.launchGame(luaScript, this.gameSettings);
      if (this.abortController.signal.aborted) return;
      if (!started) {
        throw new Error('Failed to start Civilization V');
      }
      // Joining a game the player already has open would give it this setup.
      if (this.setups && luaScript === 'StartGame.lua' && voxCivilization.isAttached()) {
        throw new Error('Civilization V is already open. Close it before you start a new game from a setup.');
      }
      this.armGameRequest(luaScript);

      if (this.standalone) this.armReconnectTimer();

      // A new connection gets GameSwitched even when the game is already loaded.
      if (mcpClient.connected) await mcpClient.disconnect();
      if (this.abortController.signal.aborted) return;

      // Give the listener time to subscribe before connecting. Hold early events until setup finishes.
      const ready = Promise.resolve().then(async () => {
        await mcpClient.connect();
        // Set production mode on the DLL (enables AI turn cooldown for visual modes).
        await mcpClient.callTool('set-production-mode', {
          enabled: isVisualMode(this.config.production)
        });
        if (this.abortController.signal.aborted) return;

        const mcpKillCounter = this.mcpKillCounter;
        // Kill the game on critical MCP tool errors during the session.
        this.removeToolErrorListener = mcpClient.onToolError(async ({ toolName, error }) => {
          if (this.abortController.signal.aborted || mcpKillCounter !== this.mcpKillCounter) return;
          // A call for a game the player left can only fail. Civ V stays open for the next game.
          if (this.playerLeft) return;
          this.mcpKillCounter++;
          this.interruptions++;
          logger.error(`Critical MCP tool error in ${toolName}, killing game process`, error);
          const killed = await this.host.killGame();
          if (this.namedClaim && !killed) this.failSession(new Error('Could not stop the game after a tool error'));
        });
      });

      // A lost MCP transport cancels the seats' work at once. The timeline stays, so a reconnect
      // to the same verified connection carries on.
      this.removeConnectionListener = mcpClient.onConnectionChange({
        lost: () => {
          this.interruptions++;
          // A game the player left does not come back, so nothing waits for it.
          if (process.env.VD_LAUNCH_MODE && this.lastGameID && !this.playerLeft) {
            this.serviceHold = true;
            this.reconnectEpoch++;
            this.clearReconnectTimer();
            // A switch in progress still owes its turns to seats that do not exist yet.
            if (!this.switching) this.heldTurns.length = 0;
            this.ingameBridge.resetForGame(this.lastGameID);
            this.humanDecisionBus.cancelAll(new Error('Game connection lost'));
          }
          for (const player of this.activePlayers.values()) player.handleConnectionLost();
        },
        reconnected: () => {
          void this.confirmReconnect().catch(error => logger.warn('Could not confirm the MCP reconnect', error));
        },
      });

      // Register notification handler for game events
      this.removeNotificationListener = mcpClient.onNotification(async (params) => {
        try {
          await ready;
        } catch {
          return; // start() handles the setup failure.
        }
        if (this.abortController.signal.aborted) return;

        try {
          await this.handleNotification(params);
        } catch (error) {
          // Desktop tool failures already trigger process recovery via onToolError.
          if (this.standalone) this.failSession(error);
          else logger.error(`Failed to handle ${params.event}`, error);
        }
      });

      await ready;

      // Wait for victory, shutdown, or a fatal setup validation failure.
      await this.finishPromise;
      if (this.closeError) throw this.closeError;
      if (this.state === 'error') {
        throw new Error(this.errorMessage ?? 'Strategist session failed');
      }
    } catch (error) {
      if (this.state === 'stopped') throw error;
      this.ingameBridge.dispose();
      this.detachMcpListeners();
      // A game data failure already names its cause and fix, so it is shown once and stops a worker
      // instead of failing every place it could claim.
      if (error instanceof GameDataError) {
        this.retryable = false;
        logger.error(error.message);
      } else {
        logger.error('Session failed with error:', error);
      }
      this.onStateChange('error', errorMessage(error));
      if (!this.standalone) await voxCivilization.restoreLaunchSettings();
      sessionRegistry.unregister(this.id);
      throw error;
    }
  }

  /**
   * Verify every model reference reachable through each configured seat, and reload and validate
   * every prompt folder in use, so template edits apply from here on. A seat whose strategist needs no
   * model also starts without a Main AI, so that a game of built-in AI needs no setup.
   */
  private async checkSeats(): Promise<void> {
    const silent: string[] = [];
    const unavailable = new Set<string>();
    for (const [slot, playerConfig] of Object.entries(this.config.llmPlayers)) {
      let references = this.modelReferencesForPlayer(slot, playerConfig);
      if (strategistsWithoutModel.includes(playerConfig.strategist)) {
        const usable = references.filter(reference => !lacksMainModel(reference, playerConfig.llms));
        if (usable.length < references.length) silent.push(slot);
        references = usable;
      }
      await ensureModelsResolved(references, playerConfig.llms, unavailable);
    }
    if (silent.length) logger.warn(`No Main AI is set, so the diplomats of these seats have no model: ${silent.join(', ')}.`);
    reloadPromptSets(this.promptFolders());
  }

  /** Start Civ V, unless the session has stopped. On a load only the logging request goes to the launcher. */
  private launchGame(script: string, settings?: ResolvedGameSettings): Promise<boolean> {
    if (this.abortController.signal.aborted) return Promise.resolve(false);
    const visual = isVisualMode(this.config.production);
    this.launching = !settings && this.config.game?.dllLogging
      ? this.host.startGame(script, visual, undefined, undefined, true)
      : this.host.startGame(script, visual, this.seatingClaim?.seeds, settings);
    return this.launching;
  }

  /**
   * Give the bound game its tactical settings. A refusal stops the session, so that it cannot play with
   * different tactical rules. Only a new game this session launched must still be in its startup pause,
   * and only Civ V or a server launched for it is closed. The player's own game stays open.
   *
   * @param interrupted - The watch of the switch this belongs to, which also knows about earlier interruptions
   * @returns whether to go on with this game
   * @throws when a lost connection or an ended game broke the call, so that it runs again
   */
  private async applyTactics(gameID: string, reloaded = false, interrupted = this.watchInterruptions()): Promise<boolean> {
    const whilePlaying = reloaded || !this.gameSettings;
    const script = this.tactics && buildTacticsLua(this.tactics, gameID, {
      prefix: this.standalone?.prefix, whilePlaying, reset: !this.standalone && voxCivilization.isAttached(),
    });
    if (!script) return true;
    const timeline = this.reportTimeline;
    try {
      const response = unwrapMcpResponse(await mcpClient.callTool("lua-executor", {
        Script: script, Target: "client",
      }, { retry: false, emitToolError: false }), "lua-executor");
      if (!response.Success || response.Result !== true) {
        throw new Error(response.Error ? JSON.stringify(response.Error) : 'Could not verify the game for tactical settings');
      }
      // An answer that arrives after the game unloaded says nothing about the one loaded now.
      if (this.reportTimeline === timeline) this.tacticsApplied = true;
      return !this.abortController.signal.aborted;
    } catch (error) {
      if (!this.superseded(gameID) && await interrupted(error)) throw error;
      if (this.abortController.signal.aborted || this.superseded(gameID)) return false;
      this.retryable = false;
      this.failSession(error);
      if (!whilePlaying || this.standalone) await this.killLaunchedGame();
      return false;
    }
  }

  /**
   * Send the tactics again to a game that lost them while it kept its seats, as when the player reloads
   * the same save inside Civ V. No switch or recovery covers that. After an interruption the next notice
   * tries again.
   */
  private restoreTactics(): Promise<void> {
    return this.restoringTactics = this.restoringTactics.then(async () => {
      if (this.state !== 'running' || !this.dllConnected || this.switching || this.unfinishedSwitch ||
          this.tacticsApplied || !this.lastGameID) return;
      await this.applyTactics(this.lastGameID, true);
    }).catch(error => { logger.warn(`Could not restore the tactical settings yet: ${errorMessage(error)}`); });
  }

  /** Dispatch events after the MCP connection and production mode are ready. */
  private async handleNotification(params: GameEventNotification): Promise<void> {
    if (params.event === 'PlayerLeftGame') {
      if (!this.standalone) this.handlePlayerLeft(params);
      return;
    }
    this.checkPlayerReturned(params);
    if (this.playerLeft && params.event === 'PlayerDoneTurn' && !this.fromEndedGame(params)) return this.identifyNextGame(params);
    if (this.serviceHold) {
      if (params.event === 'PlayerDoneTurn') this.heldTurns.push(params);
      if (params.event === 'GameSwitched' && params.gameID && params.gameID !== this.lastGameID) {
        this.retryable = false;
        this.failSession(new Error('Reconnected to a different game: ' + params.gameID));
      }
      return;
    }
    switch (params.event) {
      case "PlayerDoneTurn":
        await this.handlePlayerDoneTurn(params);
        break;
      case "GameSwitched":
        await this.handleGameSwitched(params);
        break;
      case "PlayerVictory":
        await this.handlePlayerVictory(params);
        break;
      case "HumanDecision":
        this.handleHumanDecision(params);
        break;
      case "DiplomacyPanelOpened":
      case "DiplomacyChatMessage":
      case "DiplomacyDealAction":
      case "DiplomacyTranscriptRequest":
        this.ingameBridge.handleNotification(params);
        break;
      case "DLLConnected":
        // Transition to running state when DLL connects (game is initialized)
        await this.handleDLLConnected(params);
        break;
      case "DLLDisconnected":
        this.handleDLLDisconnected();
        break;
      case "PlayerPanelSwitch":
      case "AnimationStarted":
        await this.obsCall('handleRenderEvent',
          () => this.production!.handleRenderEvent(params.event, params));
        break;
      default:
        logger.info(`Received game event notification: ${params.event}`, params);
        break;
    }
  }

  /**
   * Remember that the player chose to leave the game, and stop waiting for it: neither the hang deadline
   * nor a check after a service restart applies to it. Turns held so far belong to the old game.
   */
  private handlePlayerLeft(params: GameEventNotification): void {
    const reason = params.data?.Reason as PlayerLeftReason;
    // Learn which connection is being left, so that its late turns are not taken for the next game's.
    if (typeof params.data?.Timeline === 'string') this.acceptReportTimeline(params.data.Timeline);
    // The main menu and quitting cannot fail, so a turn that ends meanwhile proves nothing.
    const eventID = reason === 'load' ? params.latestID : Infinity;
    this.playerLeft = { reason, eventID, timeline: params.data?.Timeline };
    logger.info(`The player left the game (${reason})`);
    this.clearReconnectTimer();
    this.heldTurns.length = 0;
    if (this.serviceHold) {
      this.reconnectEpoch++;
      this.serviceHold = false;
    }
  }

  /**
   * Forget that the player left once a game connects, or the same connection plays on because a save
   * failed to load. MCP can still send turns from before the notice, or from a connection that has ended.
   */
  private checkPlayerReturned(params: GameEventNotification): void {
    if (!this.playerLeft || this.retiredReportTimelines.has(params.data?.Timeline as string)) return;
    const timeline = params.data?.Timeline;
    if (params.event === 'PlayerDoneTurn') {
      if (timeline === this.playerLeft.timeline && params.latestID > this.playerLeft.eventID) this.playerLeft = undefined;
    } else if (params.event === 'GameSwitched' || params.event === 'DLLConnected') {
      // MCP can still announce the connection that the player is leaving.
      if (typeof timeline === 'string' && timeline === this.playerLeft.timeline) return;
      this.playerLeft = undefined;
      this.keepHeldTurns(timeline);
    }
  }

  /** Drop held turns of other connections. Delivering one would retire the live connection. */
  private keepHeldTurns(timeline: unknown): void {
    if (typeof timeline === 'string') this.heldTurns = this.heldTurns.filter(turn => turn.data?.Timeline === timeline);
  }

  /** Whether a turn comes from the connection the player left, or from an earlier one. A chat can make a newer one known first. */
  private fromEndedGame(params: GameEventNotification): boolean {
    const timeline = params.data?.Timeline as string;
    return timeline === this.playerLeft?.timeline || this.retiredReportTimelines.has(timeline);
  }

  /**
   * After a service restart, a turn can be the first sign of the next game, and it does not name its game.
   * Hold it and ask MCP. The same game goes on here, because MCP may send no other notice for it. Another
   * game's `GameSwitched` releases the turn. If MCP cannot answer, the next turn asks again.
   */
  private async identifyNextGame(params: GameEventNotification): Promise<void> {
    this.heldTurns.push(params);
    const timeline = params.data?.Timeline;
    const context = await mcpClient.callTool('get-report-context', {}, { retry: false, emitToolError: false })
      .then(result => unwrapMcpResponse(result, 'get-report-context')).catch(() => undefined);
    if (!context || !this.heldTurns.includes(params)) return;
    this.keepHeldTurns(context.Timeline);
    if (context.Timeline !== timeline) return;
    if (context.GameID !== this.lastGameID) {
      params.gameID = context.GameID as string;
    } else if (this.playerLeft) {
      this.playerLeft = undefined;
      await this.handleDLLConnected(params);
    } else {
      this.releaseHeldTurns();
    }
  }

  /**
   * Stop the session gracefully (implements VoxSession abstract method).
   * Calls the existing shutdown() method.
   */
  async stop(): Promise<void> {
    await this.shutdown();
  }

  /**
   * Get current session status for API responses (implements VoxSession abstract method).
   */
  getStatus(): SessionStatus {
    // Get active VoxContext IDs from active players
    const contexts: string[] = [];
    for (const player of this.activePlayers.values()) {
      const contextId = player.getContextId();
      if (contextId) {
        contexts.push(contextId);
      }
    }

    return {
      id: this.id,
      type: this.config.type,
      state: this.state,
      config: this.config,
      startTime: this.startTime,
      contexts,
      gameID: this.gameID,
      turn: this.turn,
      error: this.errorMessage,
      succeeded: this.succeeded,
      paused: this.isPaused(),
      verifyingGame: this.serviceHold,
      playerLeft: this.playerLeft?.reason,
      nextSetup: this.nextSetup,
    };
  }

  /**
   * Give the game being played another setup, which it gets the next time it is opened. The one in use
   * takes an earlier switch back.
   *
   * @returns false when this game is not being played now
   */
  async switchSetup(gameID: string, setupID: string): Promise<boolean> {
    const playing = () => this.state === 'running' && this.gameID === gameID && !this.switching && !this.serviceHold && !this.playerLeft;
    if (!playing()) return false;
    try {
      // A reported tool error would close Civ V.
      await setMetadata('setup', setupID, gameID, { emitToolError: false });
    } catch (error) {
      if (isGameGone(error)) return false;
      throw error;
    }
    if (this.gameID === gameID) this.nextSetup = setupID === this.config.id ? undefined : setupID;
    return true;
  }

  /**
   * Shuts down the session gracefully — idempotent.
   *
   * Called from three places:
   *   - `handlePlayerVictory` (autoplay): victory observed, drive cleanup.
   *   - `handleGameExit`: the player quit, or a crash used up its retries.
   *   - `console.ts` post-`start()` and process-manager hooks: belt-and-braces.
   *
   * The MCP server sends `PlayerVictory` after its archive attempt ends, so no
   * separate wait is needed here. Seats close before the game, MCP or the
   * process goes away, deleting any telemetry database the archive holds.
   */
  shutdown(): Promise<void> {
    return this.shutdownPromise ??= this.shutdownOnce();
  }

  /** Stop the session once and join any unfinished game transition before teardown. */
  private async shutdownOnce(): Promise<void> {
    if (this.state === 'stopped') return;
    logger.info('Shutting down strategist session...');

    const wasVictory = this.victoryObserved;
    // Nothing launches after the abort below.
    const neverLaunched = this.state === 'starting' && !this.launching;
    this.onStateChange('stopping');
    this.clearReconnectTimer();
    this.ingameBridge.dispose();
    this.detachMcpListeners();
    this.abortController.abort();

    // Abort all active players; on victory we mark them successful so their
    // contexts flush as completed rather than aborted. Reject any pending
    // human-decision wait so a blocked human-strategist unwinds cleanly.
    this.humanDecisionBus.cancelAll(new Error("Session shutting down"));
    const players = [...this.activePlayers.values()];
    for (const player of players) {
      logger.debug(`Aborting player ${player.playerID}`);
      player.abort(wasVictory);
    }
    this.activePlayers.clear();

    try {
      if (!this.serviceHold) await this.clearStrategistMarks(players);
      // Each seat flushes its last telemetry, closes its files and deletes an archived telemetry
      // database. Wait for all of them before the game, MCP or the process goes away.
      await this.waitForPlayersClosed(players);
      await this.switchChain;

      // MCP sends PlayerVictory after archiving. Keep the child responsive until then.
      if (this.standalone) {
        const prefix = JSON.stringify(this.standalone.prefix);
        await this.standalone.close(() => mcpClient.callTool("lua-executor", {
          Script: `if VoxDeorumHost == ${prefix} then Events.UserRequestClose() end`, Target: "client",
        }, { retry: false, emitToolError: false })).catch(error => {
          this.closeError = new Error(`Failed to close standalone game: ${errorMessage(error)}`);
          logger.error(this.closeError.message);
        });
        if (this.retention) this.published = await this.finishRetainedGame(players);
      } else if (wasVictory && this.config.autoPlay && !processManager.isShuttingDown && !this.serviceHold) {
        await this.requestVoluntaryGameShutdown();
      }

      await this.obsCall('stopProduction', () => this.production!.stop());
      await mcpClient.disconnect().catch((err) => {
        logger.warn(`mcpClient.disconnect failed (non-fatal): ${errorMessage(err)}`);
      });

      // A launch under way still changes Civ V's settings and binds its process.
      if (!this.standalone) await this.launching?.catch(() => { });
      if (!this.standalone) await voxCivilization.restoreLaunchSettings().catch(() => { });
      this.host.destroy();

      if (this.namedClaim && this.closeError) throw this.closeError;
      if (!this.namedClaim) await this.releaseSeatingClaim(this.succeeded && !this.seedMismatch, neverLaunched);
    } finally {
      // The manager has already completed a published named claim. Otherwise release the
      // attempt once, including when shutdown fails. A different worker may retry it.
      if (this.namedClaim) await this.releaseSeatingClaim(this.succeeded && !this.seedMismatch);
      clearInterval(this.claimRenewal);
      sessionRegistry.unregister(this.id);
      this.victoryResolve?.();
      this.onStateChange('stopped');
      logger.info(`Strategist session shutdown complete (succeeded=${this.succeeded})`);
    }
  }

  /** Wait for stopped seats to finish closing, including any archive cleanup. */
  private async waitForPlayersClosed(players: VoxPlayer[]): Promise<void> {
    await Promise.all(players.map(player => player.whenClosed()));
  }

  /** Give all mark clears one deadline, including time spent waiting behind earlier writes. */
  private async clearStrategistMarks(players: VoxPlayer[]): Promise<void> {
    const controller = new AbortController();
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    const deadline = new Promise<void>(resolve => {
      timer = globalThis.setTimeout(() => {
        controller.abort();
        logger.warn('Timed out waiting for strategist marks to clear during shutdown');
        resolve();
      }, markClearTimeoutMs);
    });
    try {
      await Promise.race([
        Promise.all(players.map(player => player.setStrategistMark(false, controller.signal))),
        deadline,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Detach this session's handlers from the shared MCP client. */
  private detachMcpListeners(): void {
    this.removeNotificationListener?.();
    this.removeNotificationListener = undefined;
    this.removeToolErrorListener?.();
    this.removeToolErrorListener = undefined;
    this.removeConnectionListener?.();
    this.removeConnectionListener = undefined;
  }

  /**
   * Whether this session completed successfully. Unnamed games without
   * retention still use the victory signal; retained and named games require
   * publication of the complete selected archive.
   * Only meaningful once `state === 'stopped'`.
   */
  get succeeded(): boolean {
    return this.retention ? this.published : this.victoryObserved;
  }

  /** Whether this attempt's error may be retried once shutdown has confirmed the host stopped. */
  get retryableFailure(): boolean {
    return this.retryable && !this.closeError;
  }

  /** Whether the player closed Civ V, so that no further game may open it again. */
  get playerQuit(): boolean {
    return this.playerLeft?.reason === 'quit';
  }

  /** Only a named fresh-start claim has a place number, including place zero. */
  private get namedClaim(): boolean {
    return this.seatingClaim?.place !== undefined;
  }

  /** Keep a shared claim alive from setup through recovery and shutdown, including publication. */
  private startClaimRenewal(): void {
    const claim = this.seatingClaim;
    if (claim?.place === undefined) return;
    this.claimRenewal = globalThis.setInterval(async () => {
      if (this.claimReleased || this.renewingClaim) return;
      this.renewingClaim = true;
      try {
        if (!await this.seatingManager.renewClaim(claim) && !this.claimReleased) {
          clearInterval(this.claimRenewal);
          this.failSession(new Error(`Lost shared claim for place ${claim.place}`));
        }
      } catch (error) {
        logger.warn(`Could not renew place ${claim.place}: ${errorMessage(error)}`);
      } finally {
        this.renewingClaim = false;
      }
    }, 60_000);
  }

  /**
   * Publish a retained game once its seats closed and its host exited: the summary and the
   * requested files go to the config's archive folder, then this game's local archive copies,
   * run folders and saves are removed. Without a complete archive, or after any failure, every
   * local file stays for investigation or `--load`.
   *
   * @returns whether the game was published
   */
  private async finishRetainedGame(players: VoxPlayer[]): Promise<boolean> {
    const standalone = this.standalone!;
    const archive = this.retainedArchive;
    const runDirs = await standalone.retainedRuns();
    const destination = path.join(packageRoot, 'mcp-server', 'archive', this.config.name);
    let published = false;
    if (archive && !this.closeError) {
      try {
        // A victory during a game switch finds no running seats, which must not read as all seats archived.
        const configured = Object.keys(this.config.llmPlayers).length;
        if (players.length !== configured) throw new Error(`${players.length} of ${configured} seats were running at the end`);
        const assignments = this.getPlayerAssignments();
        const seats: Record<number, SeatInput> = {};
        for (const player of players) {
          const snapshot = player.finishedSnapshot;
          if (!snapshot) throw new Error(`seat ${player.playerID} did not finish its telemetry snapshot`);
          const { strategist, configSlot } = assignments[player.playerID]!;
          seats[player.playerID] = { strategist, model: this.seatModel(strategist, this.config.llmPlayers[configSlot]), telemetry: snapshot.archive };
        }
        const summary = this.config.retention === undefined ? undefined : await buildGameSummary({
          archive, config: this.config.name, retention: this.retention!, version: config.versionInfo,
          startTurn: this.startTurn, elapsedSeconds: (this.victoryTime - this.startTime.getTime()) / 1000, seats, runDirs,
        });
        const publication = {
          archive, retention: this.retention!, seats: Object.values(seats).map(seat => seat.telemetry), runDirs, summary,
          // Set by the Linux container launcher when the host keeps recordings in a folder of their own.
          recordingsDir: process.env.VD_RECORDINGS_DIR || undefined,
        };
        if (this.namedClaim) {
          published = await publishClaimedGame(publication, this.seatingManager, this.seatingClaim!);
          if (published) this.claimReleased = true;
        } else {
          await publishRetainedGame({ ...publication, destination });
          published = true;
        }
      } catch (error) {
        logger.error(`Could not publish game ${archive.gameID}: ${errorMessage(error)}`);
        // The worker plays on, then exits with a failure status so a lost recording is noticed.
        if (error instanceof RecordingPublicationError) process.exitCode = 1;
      }
    }
    if (!published) {
      if (!this.gameID && runDirs.length === 0) return false;
      logger.warn(`Game ${this.gameID ?? '(not bound)'} was not published and does not count as complete. ` +
        `Kept its server logs (${runDirs.join(', ') || 'none'}), its saves with prefix ${standalone.prefix}` +
        `${archive ? ` and its archive copies in ${archive.folder}` : ''}.`);
      return false;
    }
    if (!this.namedClaim) logger.info(`Published game ${archive!.gameID} to ${destination}`);
    try {
      await discardAttemptFolder(archive!);
      await standalone.discardGameFiles();
    } catch (error) {
      logger.warn(`Published game ${archive!.gameID}, but could not remove all of its local files: ${errorMessage(error)}`);
    }
    return true;
  }

  /**
   * The model a seat's strategist runs at its own size, as its model steps record it, or null for
   * one that leaves strategy to the built-in AI. The agent's selection applies its reasoning tier
   * and the seat's model overrides.
   */
  private seatModel(strategist: string, playerConfig?: PlayerConfig): string | null {
    const agent = agentRegistry.get(strategist);
    if (!agent || (agent instanceof Strategist && !agent.controlsStrategy)) return null;
    try {
      return formatModelReference(agent.getModel(undefined as never, undefined, playerConfig?.llms ?? {}));
    } catch {
      return null;
    }
  }

  /**
   * The autoplay-victory game-shutdown ritual: stop autoplay → ask Civ to
   * close → kill the process. Extracted from `handlePlayerVictory` so the
   * unified `shutdown` owns the one canonical teardown path.
   */
  private async requestVoluntaryGameShutdown(): Promise<void> {
    mcpClient.callTool("lua-executor", { Script: `Game.SetAIAutoPlay(-1);` }).catch(() => null);
    await setTimeout(5000);
    logger.info(`Requesting voluntary shutdown of the game...`);
    mcpClient.callTool("lua-executor", { Script: `Events.UserRequestClose();`, Target: "client" }).catch(() => null);
    await setTimeout(5000);
    const killed = await this.host.killGame();
    logger.info(`Sent killing signals to the game: ${killed}`);
  }

  /**
   * True when a human is driving the game (no autoplay). Gates which Lua
   * controls the session sends after a fresh launch or crash recovery.
   */
  private get isInteractiveMode(): boolean {
    return !this.config.autoPlay;
  }

  /**
   * The actual game playerID of the human-control seat, or `undefined` when no
   * seat uses the `human-strategist`. Resolves the config slot through the
   * seating map the same way `handleGameSwitched` does when it creates
   * VoxPlayers, so it honors `randomizeSeating`. Used to pin the observer-UI
   * override to the human's civ.
   */
  private get humanPlayerID(): number | undefined {
    const seatingMap = this.seatingClaim?.seatingMap;
    for (const [configSlotStr, playerConfig] of Object.entries(this.config.llmPlayers)) {
      if (playerConfig.strategist === "human-strategist") {
        return seatingMap?.[configSlotStr] ?? parseInt(configSlotStr);
      }
    }
    return undefined;
  }

  /** The person plays the human-strategist seat if there is one, else player 0 unless they only watch. */
  override getPersonSeat(): number | undefined {
    return this.humanPlayerID ?? (this.config.autoPlay ? undefined : 0);
  }

  /**
   * Resolve the two player-seat policies used by transition Lua. A
   * human-strategist seat pins the observer UI and is the natural autoplay
   * return target. Ordinary interactive sessions have no override and reserve
   * player 0 for direct human control.
   */
  private resolveControlSeats(): {
    observerOverridePlayerID: number | undefined;
    autoPlayReturnPlayerID: number;
  } {
    const observerOverridePlayerID = this.humanPlayerID;
    return {
      observerOverridePlayerID,
      autoPlayReturnPlayerID: observerOverridePlayerID ?? 0,
    };
  }

  /**
   * Wrap an OBS-side call so the strategist can stay agnostic of whether OBS
   * is configured. Returns `undefined` (and logs a non-fatal warning) when
   * OBS isn't active or the underlying call throws — the session must keep
   * running regardless of recording/streaming state.
   */
  private async obsCall<T>(operation: string, fn: () => Promise<T>): Promise<T | undefined> {
    if (!isObsMode(this.config.production)) return undefined;
    try {
      return await fn();
    } catch (error) {
      logger.warn(`OBS operation '${operation}' failed (non-fatal):`, error);
      return undefined;
    }
  }

  /**
   * Forward a per-player turn notification to the matching VoxPlayer and
   * update the session's running turn counter. Also opportunistically
   * decays the crash-recovery counter on real progress so transient hangs
   * don't permanently exhaust the recovery budget.
   */
  private async handlePlayerDoneTurn(params: GameEventNotification): Promise<void> {
    // Until readiness confirms a same-ID recovery, or a different-ID switch has
    // verified the seeds and replaced the seats, hold the turn: the game may be
    // one the strict seed check is about to reject.
    if (this.recoveryPending || this.switching) {
      this.heldTurns.push(params);
      return;
    }
    await this.recoverGame();
    this.deliverTurn(params);
  }

  /** Whether a game switch is in progress or has yet to run again, so the seats may not be in place. */
  override get switching(): boolean {
    return this.pendingSwitches > 0 || this.unfinishedSwitch !== undefined;
  }

  /** Deliver turns held during recovery or a switch, once neither is pending and play is running. */
  private releaseHeldTurns(): void {
    if (this.serviceHold || this.recoveryPending || this.switching) return;
    if (this.state !== 'running') return;
    for (const params of this.heldTurns.splice(0)) this.deliverTurn(params);
    this.releaseOwedResumes();
  }

  /**
   * Release holds that turns cancelled by a connection change left behind. Runs only once the
   * new or restored connection is verified and delivering turns, after any held turn is queued,
   * so a seat with a queued turn releases its hold through that turn instead.
   */
  private releaseOwedResumes(): void {
    for (const player of this.activePlayers.values()) void player.releaseOwedResume();
  }

  /**
   * After the MCP transport reconnects, carry on when MCP still serves the same verified timeline.
   * A different timeline waits for its own verified notices, which retire the old one.
   */
  private async confirmReconnect(): Promise<void> {
    if (this.serviceHold) return this.verifyServiceGame(++this.reconnectEpoch);
    const timeline = this.reportTimeline;
    if (!timeline || this.abortController.signal.aborted) return;
    const result = await mcpClient.callTool('get-report-context', {}, { retry: false, emitToolError: false });
    const recorded = unwrapMcpResponse(result, 'get-report-context');
    if (recorded.Timeline !== timeline || this.reportTimeline !== timeline) return;
    // The lost connection can have cut either of these off.
    if (!this.recoveryPending) await this.recoverGame();
    await this.restoreTactics();
    this.releaseHeldTurns();
  }

  /** A service can be ready before the DLL or the verified knowledge store. Only retry reads. */
  private async verifyServiceGame(epoch: number): Promise<void> {
    const expected = this.lastGameID;
    const host = this.standalone?.prefix;
    const deadline = Date.now() + reconnectTimeoutMs;
    const current = () => epoch === this.reconnectEpoch && !this.abortController.signal.aborted;
    while (current() && Date.now() < deadline) {
      const options = { retry: false, emitToolError: false, signal: AbortSignal.timeout(5000) };
      try {
        const context = unwrapMcpResponse(await mcpClient.callTool('get-report-context', {}, options), 'get-report-context');
        if (!current()) return;
        if (context.GameID !== expected) return this.rejectServiceGame(expected);
        const seats = [...this.activePlayers.keys()].join(',');
        const snapshot = unwrapMcpResponse(await mcpClient.callTool('lua-executor', {
          Target: 'client',
          Script: `for row in Modding.OpenSaveData().Query("SELECT Value FROM Deorum WHERE Key='GameID'") do
  if row.Value ~= ${JSON.stringify(expected)}${host ? ' or VoxDeorumHost ~= ' + JSON.stringify(host) : ''} then return false end
  local state = {turn=Game.GetGameTurn(), paused=Game.IsPaused(), alive={}}
  for _, id in ipairs({${seats}}) do
    state.alive[tostring(id)] = Players[id]:IsAlive()
  end
  return state
end`,
        }, options), 'lua-executor');
        if (!current()) return;
        if ([...this.activePlayers.keys()].join(',') !== seats) throw new Error('The seats changed during the check');
        const state = snapshot.Result as { turn: number; paused: boolean; alive: Record<string, boolean> };
        if (!snapshot.Success) throw new Error('Waiting for game state');
        if (!state || !Number.isInteger(state.turn) || (!this.recoveryPending && this.state !== 'recovering' && state.turn < (this.turn ?? 0)) ||
            [...this.activePlayers.keys()].some(id => typeof state.alive?.[id] !== 'boolean') ||
            typeof state.paused !== 'boolean' || typeof context.Timeline !== 'string' ||
            !this.acceptReportTimeline(context.Timeline)) return this.rejectServiceGame(expected);
        if (state.paused) logger.info('Civilization V is paused. Leaving its pause in place.');
        for (const [id, player] of this.activePlayers) {
          player.restoreQueuedTurn(state.turn, context.Timeline, state.alive[id]);
        }
        this.turn = state.turn;
        // A switch in progress has no seats to check yet, so its turns stay held.
        this.heldTurns = this.heldTurns.filter(turn => turn.turn === state.turn &&
          turn.data?.Timeline === context.Timeline && (state.alive[turn.playerID] ?? this.switching) &&
          this.lastDecision.get(turn.playerID) !== turn.turn);
        // Preserve a manual pause. Only release holds the cancelled seats acquired.
        this.dllConnected = true;
        this.serviceHold = false;
        this.clearReconnectTimer();
        this.recoveryPending = false;
        // MCP's own notice for this game was dropped during the hold.
        // A failed transition can already have changed the game. Never retry its writes.
        await this.finishSwitch().then(() => this.recoverGame()).then(() => this.restoreTactics()).catch(error => { if (current()) this.failSession(error); });
        if (current()) {
          logger.info(`Game verified at turn ${state.turn}. ${this.isPaused() ? 'Session remains paused.' : 'Resuming decisions.'}`);
          this.releaseHeldTurns();
        }
        return;
      } catch (error) {
        if (!current()) return;
        logger.debug('Waiting for verified game after service restart', error);
        await setTimeout(500, undefined, { signal: this.abortController.signal });
      }
    }
    if (!current()) return;
    if (Date.now() >= deadline && (this.standalone || this.state === 'running')) {
      // The same hang deadline as a DLL drop. A known identity mismatch never reaches it.
      this.serviceHold = false;
      if (!this.standalone) this.onStateChange('error');
      if (await this.host.killGame()) return;
    }
    this.rejectServiceGame(expected);
  }

  /** Refuse an identity mismatch even when verification crossed the hang deadline. */
  private rejectServiceGame(expected?: string): void {
    this.retryable = false;
    this.failSession(new Error('Could not verify the original game and turn after reconnect: ' + expected));
  }

  /** Release cancelled holds deferred by a session pause once play is verified. */
  override resume(): void {
    super.resume();
    if (!this.serviceHold && !this.recoveryPending && !this.switching && this.state === 'running') {
      this.releaseOwedResumes();
    }
  }

  /** Pass one turn to its seat and track progress. */
  private deliverTurn(params: GameEventNotification): void {
    if (params.gameID && params.gameID !== this.lastGameID) return;
    const timeline = params.data?.Timeline;
    if (typeof timeline !== 'string' || !Number.isInteger(params.latestID)) return;
    if (!this.acceptReportTimeline(timeline)) return;
    if (params.latestID > this.latestReportNotice) {
      this.latestReportNotice = params.latestID;
      if (this.turn !== params.turn) this.crashRecoveryAttempts = Math.max(0, this.crashRecoveryAttempts - 0.5);
      this.turn = params.turn;
    }
    const player = this.activePlayers.get(params.playerID);
    if (player) {
      this.lastDecision.set(params.playerID, params.turn);
      player.notifyTurn(params.turn, 'done', {
        checkpointID: params.latestID,
        timeline,
        steered: params.data?.Steered === true
      });
    }
    // A delivered notice proves the connection is verified and playing.
    this.releaseOwedResumes();
  }

  /** Reject replayed notices from a retired connection and invalidate seats on a new one. */
  public override acceptReportTimeline(timeline: string): boolean {
    if (this.retiredReportTimelines.has(timeline)) return false;
    if (this.reportTimeline !== timeline) {
      if (this.reportTimeline) {
        this.retiredReportTimelines.add(this.reportTimeline);
        this.tacticsApplied = false; // The game can have reloaded in between.
      }
      this.reportTimeline = timeline;
      this.latestReportNotice = -1;
      for (const player of this.activePlayers.values()) player.setReportTimeline(timeline);
    }
    return true;
  }

  /** Stop old runs immediately and discard turn notices still queued from the connection. */
  private invalidateReportTimeline(): void {
    if (this.reportTimeline) this.retiredReportTimelines.add(this.reportTimeline);
    this.reportTimeline = undefined;
    this.connectionReplaced = false;
    this.latestReportNotice = -1;
    this.tacticsApplied = false;
    this.heldTurns.length = 0;
    for (const player of this.activePlayers.values()) player.setReportTimeline();
  }

  /**
   * Reconcile the session with a new game context: bind the gameID to the
   * seating cell, verify seeds, write per-game audit metadata, spin up fresh
   * VoxPlayers using the seating map, and kick off autoplay if configured.
   * Triggered by Civ's `GameSwitched` notification on first launch, after
   * every crash-recovery relaunch that loads a different game, and when the
   * player restarts or starts a new game from inside Civ V.
   */
  private handleGameSwitched(params: GameEventNotification): Promise<void> {
    if (typeof params.data?.Timeline === 'string' && this.retiredReportTimelines.has(params.data.Timeline)) {
      return Promise.resolve();
    }
    if (this.lastGameID && params.gameID !== this.lastGameID) {
      const incoming = this.heldTurns.filter(turn => typeof params.data?.Timeline === 'string'
        ? turn.data?.Timeline === params.data.Timeline
        : turn.gameID === params.gameID);
      this.invalidateReportTimeline();
      this.heldTurns.push(...incoming);
    }
    if (typeof params.data?.Timeline === 'string') {
      // After a missed disconnect, DLLConnected must still see that the connection changed.
      if (this.reportTimeline && this.reportTimeline !== params.data.Timeline) this.connectionReplaced = true;
      this.acceptReportTimeline(params.data.Timeline);
    }
    // Decide the seed policy when the notice arrives, because a relaunch can finish while the switch waits
    // behind another one. Only a player restart inside a running Civ V process may roll different seeds;
    // the first launch, an attachment and crash recovery must reproduce the claim's seeds. The game
    // before may still be waiting to run its switch again, in the starting state.
    const another = !this.standalone && this.newestGameID !== undefined && params.gameID !== this.newestGameID;
    const playerRestart = another && !this.recoveryPending && (this.state === 'running' || this.state === 'starting');
    // A relaunch that starts a new game, or lets the player load one, has no save to check.
    const recovered = another && this.recoveryPending && this.recoveryLoadsSave;
    if (params.gameID) this.newestGameID = params.gameID;
    // Hold turns from the moment the notification arrives, including time queued behind a switch.
    this.pendingSwitches++;
    const run = this.switchChain.then(() => this.handleGameSwitchedOnce(params, { playerRestart, recovered })).finally(() => {
      this.pendingSwitches--;
      this.releaseHeldTurns();
    });
    this.switchChain = run.catch(error => { logger.error('Game switch failed:', error); });
    return run;
  }

  /** Run a switch again that ended before its seats were playing. Its notice may name a connection that is gone. */
  private async finishSwitch(): Promise<void> {
    const params = this.unfinishedSwitch?.params;
    if (params) await this.handleGameSwitched({ ...params, turn: this.turn ?? params.turn, data: { startTurn: params.data?.startTurn } });
  }

  /** Process one switch after all earlier switches have finished. */
  private async handleGameSwitchedOnce(params: GameEventNotification, policy: Pick<GameSwitch, 'playerRestart' | 'recovered'>): Promise<void> {
    // If nothing is changing, ignore this
    const unfinished = params.gameID === this.lastGameID ? this.unfinishedSwitch : undefined;
    if (!params.gameID || (params.gameID === this.lastGameID && !unfinished)) return;
    if (this.abortController.signal.aborted || this.state === 'stopping' || this.state === 'stopped') return;
    if (this.standalone && this.lastGameID) {
      this.retryable = false;
      throw new Error(`Standalone recovery expected game ${this.lastGameID}, received ${params.gameID}`);
    }
    const startTurn = typeof params.data?.startTurn === 'number' ? params.data.startTurn : 0;
    const change: GameSwitch = {
      ...policy,
      firstAutosave: startTurn === this.startTurn && params.turn <= startTurn + 1,
      request: this.pendingGameRequest,
      ...unfinished,
      params: { ...params, gameID: params.gameID },
    };
    if (this.standalone) {
      // MCP can replay a previous client's GameSwitched while our child is still loading.
      try {
        await this.checkStandalone(params.gameID, false);
      } catch (error) {
        logger.warn(`Waiting for the standalone game: ${errorMessage(error)}`);
        return;
      }
      if (this.lastGameID === params.gameID || this.abortController.signal.aborted) return;
      // DLLConnected can arrive during the identity query, before lastGameID is bound.
      this.dllConnected = true;
      this.recoveryPending = false;
    }
    this.unfinishedSwitch = change;
    const interrupted = this.watchInterruptions();
    try {
      await this.switchGame(change, interrupted);
      this.unfinishedSwitch = undefined;
    } catch (error) {
      if (this.standalone) throw error;
      // The player is opening another game. Its own notice follows, so this switch just ends.
      if (isGameGone(error) || this.superseded(params.gameID)) logger.warn(`Left ${params.gameID}: ${errorMessage(error)}`);
      // The switch runs again once the connection or the game is back. Nothing repeats any other failure.
      else if (await interrupted(error)) throw error;
      else this.failSession(error);
    }
  }

  /**
   * Watch a switch for events that cut it off and are followed by a new notice: the player leaves the
   * game, the MCP or DLL connection drops, or the game ends and is relaunched. The returned check says
   * whether an error can come from one of them, so that the switch runs again.
   */
  private watchInterruptions(): (error: unknown) => Promise<boolean> {
    const before = this.interruptions;
    const seen = () => !mcpClient.connected || this.interruptions !== before;
    return async error => {
      if (this.standalone) return false;
      if (isGameGone(error) || seen()) return true;
      await setTimeout(interruptionNoticeMs, undefined, { signal: this.abortController.signal }).catch(() => {});
      return seen();
    };
  }

  /** The body of {@link handleGameSwitched} for a new game ID, with the seed policy already decided. */
  private async switchGame(change: GameSwitch, interrupted: (error: unknown) => Promise<boolean>): Promise<void> {
    const { params, playerRestart } = change;
    /** Whether the session stopped or the player left this game meanwhile. */
    const dropped = () => this.abortController.signal.aborted || this.superseded(params.gameID);
    // Only the first game an automated new-game launch binds was started from these settings.
    const request = playerRestart ? undefined : change.request;
    this.pendingGameRequest = undefined;
    if (!request) this.gameSettings = undefined;
    // Another crash can cut a recovery off, so the crashed game's tactics stay until the new ones are known.
    if (change.recovered) change.tactics ??= this.tactics;
    else this.tactics = undefined;
    // Invalidate queued diplomacy work before any await can yield into the new
    // MCP database. Existing tasks re-check this generation after every await.
    this.lastDecision.clear();
    this.ingameBridge.resetForGame(params.gameID);
    // Stop existing production before switching game context
    await this.obsCall('stopProduction', () => this.production!.stop());

    this.lastGameID = params.gameID;
    this.gameID = params.gameID;  // Update current game ID
    this.turn = params.turn;  // Update current turn
    this.nextSetup = undefined;
    const startTurn = params.data?.startTurn;
    this.startTurn = typeof startTurn === 'number' ? startTurn : 0;
    // No turn played yet: a new game, or a save made on its first turn.
    const freshGame = params.turn === this.startTurn;
    this.seedMismatch = '';  // Scoped to the bound game; recomputed below.
    logger.warn(`Game context switching to ${params.gameID} at turn ${params.turn}${playerRestart ? ' (started from inside Civ V)' : ''}`);

    // Civ has read config.ini by the time a game is in, so put the user's
    // settings back now rather than at session end. A later crash or a killed
    // session then cannot leave the launch overrides behind.
    if (!this.standalone) await voxCivilization.restoreLaunchSettings();

    // Abort all existing players. Cancel any pending human-decision wait so the
    // old strategist run rejects cleanly instead of awaiting a bus the new
    // VoxPlayers no longer drive — the fresh human-strategist re-presents the
    // decision after recovery.
    this.humanDecisionBus.cancelAll(new Error("Game context switched; players recreated"));
    const previousPlayers = [...this.activePlayers.values()];
    for (const player of previousPlayers) {
      player.abort(false);
    }
    this.activePlayers.clear();
    // The new seats may open the same telemetry files, so the old ones must close first.
    await this.waitForPlayersClosed(previousPlayers);
    if (this.abortController.signal.aborted) return;

    // Recovery decides by the seeds, so it must not take a failed read for a game without them. Otherwise they
    // only help a later recovery.
    const seeds = this.standalone || this.baseConfig.gameMode === 'wait' ? undefined : await this.readGameSeeds(change.recovered).catch(error => {
      if (change.recovered) throw error;
      return undefined;
    });
    // The relaunch loads the newest save on disk, which can be another game's, even one played without Vox
    // Deorum. Only the crashed game's first autosave can predate its ID, so only a game that old, with the
    // same seeds and without a record counts as the crashed one. Any other keeps what it has.
    if (change.recovered) {
      if (!change.firstAutosave || !seeds || seeds !== this.gameSeeds ||
          await getMetadata('experiment') || await getMetadata('setup')) {
        if (this.superseded(params.gameID)) return;
        this.retryable = false;
        this.failSession(new Error('Civilization V came back from a crash with a different saved game. ' +
          'Vox Deorum stopped and did not change that game. Load the game you want to continue.'));
        await this.killLaunchedGame();
        return;
      }
      change.recovered = false;
    }
    this.gameSeeds = seeds;

    // A session with the saved setups follows the player to this game's own setup.
    const following = this.setups !== undefined && !this.standalone &&
      (this.baseConfig.gameMode === 'wait' || (playerRestart && !this.seatingManager.hasCycle));
    if (following) {
      try {
        await this.followSetup(this.setups!, params.gameID);
      } catch (error) {
        if (!dropped() && await interrupted(error)) throw error;
        if (dropped()) return;
        // The game is the player's own, so it stays open without Vox Deorum.
        this.failSession(new Error(`Could not use the setup "${this.config.name}" for this game: ${errorMessage(error)}`));
        return;
      }
      if (this.abortController.signal.aborted || this.superseded(params.gameID)) return;
    }

    // Load/wait mode binds to a game launched outside our control (typically a
    // resumed controlled save). Its seeds + seating are already baked in, so
    // instead of the loop assigning a fresh cell we recover the matching cell
    // from the launched game now — its per-game metadata is addressable once
    // GameSwitched fires. A failed match is fatal; route it through the error
    // path rather than throwing out of this (swallowed) notification handler.
    if (!this.seatingClaim) {
      try {
        this.seatingClaim = await this.recoverSeatingClaimFromGame();
      } catch (err) {
        if (!dropped() && await interrupted(err)) throw err;
        if (dropped()) return;
        const message = `Failed to match the launched game to the seating cycle: ${errorMessage(err)}`;
        logger.error(message);
        this.onStateChange('error', message);
        this.abortController.abort();
        await this.killLaunchedGame();
        this.victoryResolve?.();
        return;
      }
    }

    // followSetup has already read them from the game's own setup.
    if (!following) this.tactics = request ?? change.tactics ?? resolveSearchSettings(this.config, this.seatingClaim.seatingMap);

    // Bind the gameID to the current seating-cycle attempt so operators can
    // correlate cells to archive files. Idempotent across crash-recoveries:
    // each relaunch overwrites with the new gameID. No-op in trivial mode.
    if (this.seatingClaim && !this.followedClaim) {
      await this.seatingManager.attachGameID(this.seatingClaim, params.gameID);
    }

    // Set OBS game ID for recording directory organization
    await this.obsCall('setGameID', () => obsManager.setGameID(params.gameID!));
    // A recovery relaunch that loaded a different game finishes here rather
    // than in recoverGame: this switch sends the transition after verification.
    if (this.state === 'starting' || this.state === 'recovering') this.onStateChange('running');

    // The MCP store records Civ's authoritative pregame seed values before it
    // emits GameSwitched. Verify before creating players or starting autoplay so
    // a bad experiment never produces usable-looking data.
    if (!await this.verifyRandomSeeds(playerRestart)) return;

    // A switch that runs again may find the game already playing with them.
    if (!this.tacticsApplied && !await this.applyTactics(params.gameID, false, interrupted)) return;
    if (request) await this.recordGameRequest(params.gameID, request);
    await this.observeGameSettings();
    if (this.superseded(params.gameID)) return;

    // Prepare every player using the seating map, write the game reference into the seat stores
    // that lack it, record the setup in the game, and only then start the loops. A setup failure (a store
    // that cannot open, a failed reference write, or any other construction error) stops the session before
    // any loop starts and before the game's record changes. The seating claim is guaranteed to exist here:
    // it was supplied at construction or recovered from the launched game above.
    const seatingMap = this.seatingClaim!.seatingMap;
    const players: VoxPlayer[] = [];
    try {
      for (const [configSlotStr, playerConfig] of Object.entries(this.config.llmPlayers)) {
        if (this.abortController.signal.aborted) break;
        const actualPlayerID = seatingMap[configSlotStr] ?? parseInt(configSlotStr);
        const player = new VoxPlayer({
          playerID: actualPlayerID,
          slot: configSlotStr,
          playerConfig,
          gameID: params.gameID,
          initialTurn: params.turn,
          humanDecisionBus: this.humanDecisionBus,
          syncSeed: this.seatingClaim?.seeds?.sync,
          session: this,
          triage: this.config.triage,
          files: this.config.files,
          prompts: this.config.prompts,
        });
        players.push(player);
        await player.context.registerTools();
      }
      if (!this.abortController.signal.aborted) await writeGameReference(players.flatMap((player) => player.context.store ?? []));
    } catch (err) {
      await this.disposePlayers(players);
      if (!dropped() && await interrupted(err)) throw err;
      if (dropped()) return;
      this.retryable = false;
      const message = `Failed to prepare the players: ${errorMessage(err)}`;
      logger.error(message);
      // A game the player opened stays open without Vox Deorum.
      if (following) {
        this.failSession(new Error(message));
        return;
      }
      this.onStateChange('error', message);
      this.abortController.abort();
      await this.killLaunchedGame();
      this.victoryResolve?.();
      return;
    }
    try {
      if (!dropped()) await this.recordSetup(params.gameID);
    } catch (err) {
      await this.disposePlayers(players);
      throw err;
    }
    // The players of a dropped switch never start.
    if (dropped()) {
      await this.disposePlayers(players);
      return;
    }
    const ready: Promise<void>[] = [];
    for (const player of players) {
      if (this.reportTimeline) player.setReportTimeline(this.reportTimeline);
      this.activePlayers.set(player.playerID, player);
      if (this.standalone) ready.push(player.startUntilReady());
      else void player.execute();
    }
    if (this.standalone) {
      await Promise.all(ready);
      await this.checkStandalone(params.gameID, true);
      return;
    }

    await setTimeout(3000);
    if (this.abortController.signal.aborted || this.superseded(params.gameID)) return;

    // For human control, pin the observer UI to the human's civ. The override is
    // what every observer-aware UI surface keys off (EUI's top panel, the
    // strategist screen bar, city banners, VoxDeorumSeat), so it must be present
    // whenever a human seat is live — not only on a fresh start. With no human
    // seat it is explicitly cleared, since a loaded save may carry one.
    const controlSeats = this.resolveControlSeats();
    const humanID = controlSeats.observerOverridePlayerID;
    const overrideLine = buildObserverOverrideLua(humanID);
    if (this.config.autoPlay && freshGame) {
      // Autoplay. The override must precede SetAIAutoPlay — the team-visibility
      // copy happens only at autoplay activation.
      //
      // Pause the human seat *before* SetAIAutoPlay so its first turn (capital
      // founding + the engine's auto-pick doResearch) is held until the human
      // decides. The seat's execute() init resume-game already ran during player
      // creation, so this proactive pause is the net state. The decision is
      // presented below, once the UI/panel addin is live (post-LoadScreenClose).
      if (humanID !== undefined) await mcpClient.callTool("pause-game", { PlayerID: humanID });
      await this.startPlay(`
Events.LoadScreenClose();
Game.SetPausePlayer(-1);
${overrideLine}Game.SetAIAutoPlay(${autoPlayTurnLimit}, -1);`, interrupted);
    } else {
      // Resumed save, live-game takeover, or non-autoplay. The shared builder
      // orders the override before LoadScreenClose and the autoplay reconcile
      // last — Civ serializes the autoplay counter and slot statuses into
      // saves, so a loaded or taken-over game may still be auto-playing when
      // this session wants a human on seat 0 (or idle when it wants autoplay).
      await this.startPlay(buildNonFreshTransitionLua(
        this.config.autoPlay,
        controlSeats.observerOverridePlayerID,
        controlSeats.autoPlayReturnPlayerID,
      ), interrupted);
    }
    if (this.config.autoPlay && !isVisualMode(this.config.production)) {
      void this.tryEnterStrategicView(this.config.gameMode === 'start' && freshGame);
    }

    // Start production controller (recording waits for render events)
    await this.obsCall('startProduction', () => this.production!.start());

    // Present the human's first-turn decision now that the load screen is closed and
    // autoplay is running — so the VoxDeorumHumanDecision panel listener exists.
    // The seat was paused above, so its first turn stays held until the human submits;
    // the execute() loop then enacts the decision and issues the first resume-game.
    if (freshGame && this.humanPlayerID !== undefined) {
      this.activePlayers.get(this.humanPlayerID)?.notifyTurn(params.turn, 'startup');
    }
  }

  /**
   * Run the script that lets a newly seated game play.
   *
   * @throws when a lost connection or an ended game kept it from running, so that the switch runs again
   */
  private async startPlay(script: string, interrupted: (error: unknown) => Promise<boolean>): Promise<void> {
    const result = await mcpClient.callTool('lua-executor', { Script: script, Target: 'client' }) as
      { isError?: boolean; structuredContent?: { Success?: boolean } } | undefined;
    if (!result?.isError && result?.structuredContent?.Success !== false) return;
    const error = new Error('Civilization V did not run the script that starts play');
    if (await interrupted(error)) throw error;
    logger.error(error.message, { result });
  }

  /**
   * Record in the game how it is played: its seeds, seating, archive group and setup. MCP refuses
   * each write once it serves another game.
   */
  private async recordSetup(gameID: string): Promise<void> {
    if (this.seedMismatch) await setMetadata("seedMismatch", this.seedMismatch, gameID);
    await this.writeConfiguredSeedMetadata(gameID);
    await this.writeSeatingMetadata(gameID);
    // `experiment` key: MCP archives the game under `archive/<experiment>` and
    // the archivist groups runs by it. A player restart with different seeds is
    // not part of the configured experiment, so it goes to MCP's ungrouped
    // `none` folder. Always written so a loaded store never keeps old grouping.
    await setMetadata("experiment", this.seedMismatch ? "none" : this.config.name || "none", gameID);
    // `setup` key: the ID of the setup to bring back when the player loads this game again. Unlike
    // `experiment` it is kept after a seed mismatch.
    await setMetadata("setup", this.config.id ?? "", gameID);
    // `autoPlay` key: whether the person only watches, so that a changed setup cannot take over their civilization.
    await setMetadata("autoPlay", String(this.config.autoPlay ?? false), gameID);
    if (this.config.name && !this.superseded(gameID)) await this.setups?.recordPlayed(this.config.name);
  }

  /**
   * Whether the player opened another desktop game while the switch to this one was in progress. MCP
   * serves that game now and its own switch is queued, so this one must not act on it.
   */
  private superseded(gameID: string): boolean {
    return !this.standalone && this.newestGameID !== gameID;
  }

  /**
   * Give the game the player opened the setup it was last played with, in its current version. A
   * new game, a game from before Vox Deorum or one whose setup was deleted gets the launched
   * config, and remembers that one. The seats go to the players the game has, so `config` becomes
   * a seated copy.
   *
   * A followed setup did not start this game, so its seeds, AI bonuses and learned tactics do not
   * apply. Its tactical search limits do. A restart that stays with the launched config keeps its
   * claim's seeds, and with them the seed check.
   *
   * @throws when the setup cannot run, or the game's players cannot be read to seat it
   */
  private async followSetup(setups: SetupLibrary, gameID: string): Promise<void> {
    const id = await getMetadata('setup');
    const found = id ? await setups.find(id) : undefined;
    const setup = structuredClone(found ?? this.baseConfig);
    // How many games are played is up to the launch.
    this.config = { ...setup, gameMode: this.baseConfig.gameMode, repetition: this.baseConfig.repetition };
    // A setup that only watches would take over the civilization of a person who played this game. The game's
    // own setup may have become one since, and a save from before the record may be anyone's.
    if (setup.autoPlay) {
      const watched = await getMetadata('autoPlay');
      if (watched === 'false' || (!watched && !found && this.turn !== this.startTurn)) {
        throw new Error('it plays every civilization itself, and you may play one in this game. ' +
          (found ? 'Edit it so that player 1 is you.' : 'Open Civ V with a setup in which you play.'));
      }
    }
    // A game that left its experiment over other seeds stays out of it.
    this.seedMismatch = found ? await getMetadata('seedMismatch') : '';

    const launched = found ? undefined : this.baseClaim;
    // A seating map from another setup says nothing about these seats.
    const recorded = launched ?? (found && await getMetadata('seatingSetup') === found.id ? await this.readRecordedSeating() : undefined);
    const { llmPlayers, seatingMap } = seatSetup(setup, await this.readMajors(gameID), recorded?.seatingMap);
    this.config.llmPlayers = llmPlayers;
    this.seatingClaim = launched ? { ...launched, seatingMap } : {
      rotation: recorded?.rotation ?? 0, seedIndex: recorded?.seedIndex ?? 0, seatingMap, seeds: undefined, claimedAt: 'followed',
    };
    this.followedClaim = !launched;
    // Store only the setup's own seats, with the person's as player 0. A rotating setup can then still
    // match the game to its cycle with --load.
    const seated: Record<string, number> = withoutPersonSeat(setup) === setup ? seatingMap : { ...seatingMap, 0: 0 };
    this.followedSeating = Object.fromEntries(Object.keys(setup.llmPlayers).filter(slot => slot in seated).map(slot => [slot, seated[slot]]));
    this.tactics = resolveSearchSettings(this.config, seatingMap);
    await this.checkSeats();
    logger.info(`Using the setup "${this.config.name}" for ${gameID}`, this.seatingClaim.seatingMap);

    // Skipped animations and the observer mod are fixed when Civ V launches. The rest can change now.
    this.normalizeProduction();
    await mcpClient.callTool('set-production-mode', { enabled: isVisualMode(this.config.production) }, { emitToolError: false })
      .catch(error => logger.warn(`Could not set the production mode: ${errorMessage(error)}`));
    await this.startObs();
  }

  /** The seating a followed game was last played with. Missing or damaged values are left out. */
  private async readRecordedSeating(): Promise<{ seatingMap?: Record<string, unknown>; rotation?: number; seedIndex?: number }> {
    const [map, rotation, seedIndex] = await Promise.all(['seatingMap', 'seatingRotation', 'seatingSeedIndex'].map(key => getMetadata(key)));
    let seatingMap: Record<string, unknown> | undefined;
    try {
      const parsed: unknown = JSON.parse(map);
      if (parsed && typeof parsed === 'object') seatingMap = parsed as Record<string, unknown>;
    } catch {
      // A game without a readable map is seated from scratch.
    }
    return { seatingMap, rotation: Number(rotation) || 0, seedIndex: Number(seedIndex) || 0 };
  }

  /** The IDs of every major player the game started with, once the live game is the expected one. */
  private async readMajors(gameID: string): Promise<number[]> {
    for (let attempt = 0; attempt < 10; attempt++) {
      if (attempt) await setTimeout(500);
      if (this.abortController.signal.aborted) break;
      const response = unwrapMcpResponse(await mcpClient.callTool('lua-executor', {
        Target: 'client', Script: buildMajorPlayersLua(gameID),
      }, { emitToolError: false }), 'lua-executor');
      const players = response.Success ? response.Result as unknown : undefined;
      if (Array.isArray(players) && players.length > 0 && players.every(Number.isInteger)) return players as number[];
    }
    throw new Error('the game did not report its players');
  }

  /** Check both the child's launch token and MCP's persisted game ID in the same call that releases the pause. */
  private async checkStandalone(gameID: string, resume: boolean): Promise<void> {
    if (!this.standalone || this.abortController.signal.aborted) return;
    const response = unwrapMcpResponse(await mcpClient.callTool("lua-executor", {
      Target: "client",
      Script: `if VoxDeorumHost ~= ${JSON.stringify(this.standalone.prefix)} then return false end
for row in Modding.OpenSaveData().Query("SELECT Value FROM Deorum WHERE Key='GameID'") do
  if row.Value ~= ${JSON.stringify(gameID)} then return false end
  ${resume ? 'Game.SetPausePlayer(-1)' : ''}
  return true
end
return false`,
    }, { retry: false, emitToolError: false }), "lua-executor");
    if (!response.Success || response.Result !== true) {
      throw new Error(`Could not verify standalone host and game ${gameID}`);
    }
    this.clearReconnectTimer();
  }

  /** Release prepared players whose loops never started. A failed release is logged and skipped. */
  private async disposePlayers(players: VoxPlayer[]): Promise<void> {
    for (const player of players) {
      try {
        await player.dispose();
      } catch (err) {
        logger.warn(`Failed to release prepared player ${player.playerID}: ${errorMessage(err)}`);
      }
    }
  }

  /**
   * Reapply marks once per DLL connection and check for crash recovery on every notification.
   */
  private async handleDLLConnected(_params: GameEventNotification): Promise<void> {
    const changed = typeof _params.data?.Timeline === 'string' &&
      this.reportTimeline !== undefined && this.reportTimeline !== _params.data.Timeline;
    if (typeof _params.data?.Timeline === 'string' && !this.acceptReportTimeline(_params.data.Timeline)) return;
    if (changed || this.connectionReplaced) this.dllConnected = false;
    this.connectionReplaced = false;
    // The game finished setup: retire the hang deadline before any await. MCP
    // checks the game ID before this notification, so any recovery switch has
    // already captured its policy and later switches come from the player.
    if (this.standalone && !this.lastGameID) return; // GameSwitched verifies the first binding.
    this.clearReconnectTimer();
    if (this.standalone && this.dllConnected) return;
    if (!this.dllConnected) {
      this.dllConnected = true;
      if (this.standalone && this.recoveryPending && this.lastGameID) {
        await this.checkStandalone(this.lastGameID, false);
      }
      // A reconnected DLL restores its event IDs from the save. Pipe and SSE can report the same
      // connection, so reset deduplication once per transition.
      this.ingameBridge.resetEventDedup();
      const players = [...this.activePlayers.values()];
      // After a crash, the first turn counts as a reload and the refresh failure count starts over.
      for (const player of players) {
        player.clearStartupAcknowledgement();
        player.resetRefreshFailures();
      }
      const marks = players.map(player => player.setStrategistMark(true));
      if (this.standalone) await Promise.all(marks);
    }
    this.recoveryPending = false;
    // MCP repeats the switch only for a new client, so a relaunch or reconnect to the same game runs it here.
    // The one it cut off can still be ending. A connection lost meanwhile brings its own notice.
    await this.switchChain;
    if (!this.dllConnected || this.recoveryPending || this.serviceHold || this.abortController.signal.aborted) return;
    if (!this.pendingSwitches) await this.finishSwitch();
    await this.recoverGame();
    await this.restoreTactics();
    this.releaseHeldTurns();
  }

  /**
   * Start the hang deadline after the DLL drops. A reload or in-game restart
   * reconnects within it; a game still not ready when the latest deadline ends
   * is killed once, and the process-exit handler relaunches it. A player who
   * left the game gets as long as they like to open the next one.
   */
  private handleDLLDisconnected(): void {
    this.interruptions++;
    this.invalidateReportTimeline();
    this.dllConnected = false;
    if (this.playerLeft) {
      logger.info('The DLL disconnected after the player left the game. Waiting for the next game.');
      return;
    }
    logger.warn('The DLL disconnected');
    this.armReconnectTimer();
  }

  /** Also bound the initial and replacement child's wait for a verified MCP game. */
  private armReconnectTimer(): void {
    this.clearReconnectTimer();
    logger.info(`Waiting up to ${reconnectTimeoutMs / 1000} seconds for the DLL to connect...`);
    const timer = globalThis.setTimeout(() => {
      if (this.reconnectTimer !== timer) return;
      this.reconnectTimer = undefined;
      if (this.abortController.signal.aborted || this.dllConnected) return;
      if (!this.standalone && this.state !== 'running') return;
      if (!this.standalone) this.onStateChange('error');
      logger.warn(`The DLL did not reconnect within ${reconnectTimeoutMs / 1000} seconds. Trying to restart the game...`);
      const killing = this.host.killGame();
      if (this.namedClaim) {
        void killing.then(killed => {
          if (!killed) this.failSession(new Error('Could not stop the unresponsive game'));
        }, error => this.failSession(error));
      }
    }, reconnectTimeoutMs);
    this.reconnectTimer = timer;
  }

  /** Cancel the pending hang deadline, if any. */
  private clearReconnectTimer(): void {
    if (this.reconnectTimer === undefined) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
  }

  /**
   * The custom prompt folders this session uses: each seat's resolved setting and the root
   * setting, which runs outside a seat use.
   *
   * @throws if a prompts setting is invalid (see {@link resolveSeatPrompts})
   */
  private promptFolders(): Set<string | undefined> {
    const settings = [
      rootPrompts(),
      ...Object.entries(this.config.llmPlayers).map(([slot, playerConfig]) => resolveSeatPrompts(playerConfig, this.config.prompts, slot)),
    ];
    return new Set(settings.map(setting => setting === false ? undefined : setting));
  }

  /**
   * Resolve the model references for the configured seat agents and their declared child agents.
   * Agents that triage on this seat also preflight their evaluator reference, so a misspelled
   * evaluator assignment surfaces at session start rather than on the first triaged call. Only
   * agents with a triage hook count, plus the seat's strategist, which pacing triages. A triaged
   * agent without any evaluator logs a warning because its triage would otherwise skip silently.
   * Arbitrary override-map entries are
   * deliberately excluded because they cannot run in this session.
   *
   * @throws if a seat role is not an agent name (see {@link seatAgents}) or a files setting is invalid (see {@link resolveSeatFiles}) or needs a newer Node
   */
  private modelReferencesForPlayer(slot: string, playerConfig: PlayerConfig): string[] {
    const seat = seatAgents(playerConfig, slot);
    const triage = resolveSeatTriage(playerConfig, this.config.triage, slot);
    // Preflight the seat's files setting so an invalid one, or one this Node cannot run, throws at session start.
    if (resolveSeatFiles(playerConfig, this.config.files, slot) && !workspaceNodeSupported()) {
      throw new Error(`llmPlayers.${slot} turns files on, which needs Node.js 22.17.0 or newer, but this process runs Node.js ${process.versions.node}.`);
    }
    const agentNames = new Set<string>();
    /** Add one agent and recursively include its fixed model dependencies. */
    const visit = (name: string): void => {
      if (agentNames.has(name)) return;
      agentNames.add(name);
      const agent = agentRegistry.get(name);
      for (const dependency of agent?.modelDependencies ?? []) visit(dependency);
    };

    visit(seat.strategist);
    visit(seat.diplomat);
    if (agentRegistry.get(seat.diplomat)?.usesSeatNegotiator) {
      visit(seat.negotiator && agentRegistry.has(seat.negotiator) ? seat.negotiator : DEFAULT_NEGOTIATOR);
    }

    const references = new Set<string>();
    for (const name of agentNames) {
      // Caller-selected tiers can bypass triage, so every reachable agent must have all
      // three configured aliases resolvable before the game starts.
      for (const tier of modelTiers) {
        references.add(selectModelReference(name, tier, playerConfig.llms));
      }
      const triages = Boolean(agentRegistry.get(name)?.triage) || name === seat.strategist;
      if (!triageEnabled(name, triage) || !triages) continue;
      const evaluator = selectEvaluatorReference(name, playerConfig.llms);
      if (evaluator !== undefined) references.add(evaluator);
      else logger.warn(`Triage is on for ${name} on seat ${slot}, but neither \`${name}.evaluator\` nor \`evaluator\` is configured; it will run without triage.`);
    }
    return [...references];
  }

  /**
   * Persist the requested seeds beside the observed seeds for auditability.
   *
   * Only explicitly fixed seeds are written. If a seed was omitted, Civ was
   * allowed to choose it and the observed `*RandSeed` metadata is enough.
   */
  private async writeConfiguredSeedMetadata(gameID: string): Promise<void> {
    const seeds = this.seatingClaim?.seeds;
    if (seeds?.sync !== undefined) {
      await setMetadata("configuredSyncRandSeed", seeds.sync, gameID);
    }
    if (seeds?.map !== undefined) {
      await setMetadata("configuredMapRandSeed", seeds.map, gameID);
    }
  }

  /**
   * Arm the launch request after a successful start. Only an automated new game that this
   * session launched counts; a desktop start that attached to a running game does not.
   */
  private armGameRequest(luaScript: string): void {
    const launched = luaScript === 'StartGame.lua' && (this.standalone !== undefined || !voxCivilization.isAttached());
    this.pendingGameRequest = launched ? this.gameSettings : undefined;
  }

  /**
   * Record the settings an automated launch asked for in the game it bound. The write names that game,
   * so MCP refuses it once it serves another one, such as a restart that arrived during this switch.
   * A refused or failed write only loses the record, so it is logged and play continues.
   */
  private async recordGameRequest(gameID: string, request: ResolvedGameSettings): Promise<void> {
    try {
      const result = await mcpClient.callTool("set-metadata", {
        Key: "requestedGameSettings",
        Value: JSON.stringify({ host: this.standalone ? 'headless' : 'desktop', ...request }),
        ExpectedGameID: gameID,
      }, { retry: false, emitToolError: false }) as { isError?: boolean; content?: { text?: string }[] };
      if (result?.isError) throw new Error(result.content?.[0]?.text ?? 'set-metadata failed');
    } catch (error) {
      logger.warn(`Did not record the requested game settings for ${gameID}: ${errorMessage(error)}`);
    }
  }

  /**
   * Ask MCP for the bound game's settings before play resumes. MCP records the settings and,
   * once per game, the observed setup (climate, sea level, city-states and civilizations).
   * A failure only loses that record, so it is logged and play continues.
   */
  private async observeGameSettings(): Promise<void> {
    try {
      await mcpClient.callTool("get-game-settings", {}, { retry: false, emitToolError: false });
    } catch (error) {
      logger.warn(`Could not record the game's observed settings: ${errorMessage(error)}`);
    }
  }

  /** Kill a game that cannot be played, unless the player had opened its Civ V before the launch. */
  private async killLaunchedGame(): Promise<void> {
    if (this.standalone || !voxCivilization.isAttached()) await this.host.killGame();
  }

  /**
   * Read the seeds the open game was made with, or undefined when MCP has none. A failed read ends the
   * game, so that recovery tries again, only when the seeds are required and this session launched Civ V.
   */
  private async readGameSeeds(required?: boolean): Promise<string | undefined> {
    const options = { emitToolError: required === true && !voxCivilization.isAttached() };
    const seeds = [await getMetadata('syncRandSeed', options), await getMetadata('mapRandSeed', options)];
    return seeds.every(Boolean) ? seeds.join(':') : undefined;
  }

  /**
   * Compare configured fixed seeds with Civ's observed pregame seeds.
   *
   * This intentionally reads `syncRandSeed`/`mapRandSeed` metadata rather than
   * live RNG state. The live map/game RNGs can advance during setup, while the
   * pregame values are the stable reproducibility contract.
   *
   * With `allowMismatch` (a player restart inside Civ V), a mismatch warns and
   * sets `seedMismatch` so the game is archived ungrouped and the cell is
   * released incomplete. Otherwise a mismatch fails the session. Returns
   * whether the session should continue with this game.
   */
  private async verifyRandomSeeds(allowMismatch = false): Promise<boolean> {
    const expected = this.seatingClaim?.seeds;
    if (expected?.sync === undefined && expected?.map === undefined) return true;

    // `syncRandSeed`/`mapRandSeed` are written by the MCP store from Civ's
    // pregame seed values before `GameSwitched` fires; they're the stable
    // reproducibility contract across runs.
    const [observedSyncText, observedMapText] = await Promise.all([
      getMetadata("syncRandSeed"),
      getMetadata("mapRandSeed")
    ]);
    const observedSync = Number(observedSyncText);
    const observedMap = Number(observedMapText);

    const mismatches: string[] = [];
    if (expected.sync !== undefined && observedSync !== expected.sync) {
      mismatches.push(`sync expected ${expected.sync}, observed ${observedSyncText || "(missing)"}`);
    }
    if (expected.map !== undefined && observedMap !== expected.map) {
      mismatches.push(`map expected ${expected.map}, observed ${observedMapText || "(missing)"}`);
    }

    if (mismatches.length === 0) {
      logger.info('Verified Civ V random seeds', {
        expected,
        observed: { sync: observedSyncText, map: observedMapText }
      });
      return true;
    }

    if (allowMismatch) {
      this.seedMismatch = mismatches.join('; ');
      logger.warn(
        `The game started from inside Civ V uses different random seeds (${this.seedMismatch}). ` +
        `Continuing; it will be archived outside the experiment and the scheduled run stays incomplete.`
      );
      return true;
    }

    const message = `Civ V random seed verification failed: ${mismatches.join('; ')}`;
    this.retryable = false;
    logger.error(message);
    this.onStateChange('error', message);
    this.abortController.abort();
    await this.killLaunchedGame();
    this.victoryResolve?.();
    return false;
  }

  /**
   * Recover the seating claim for a game launched outside the fresh-start path
   * (`load`/`wait` mode). The Civ V gameID persists across save→load, so the
   * per-game metadata written by the original run is readable here: read back
   * the seating map, cycle coordinates, and Civ's observed pregame seeds, then
   * ask the manager for the cycle cell that reproduces them.
   *
   * Throws (surfaced as a session error by the caller) when nothing matches —
   * an unknown / fresh game with no seating metadata, or a cycle that drifted
   * since this save started.
   */
  private async recoverSeatingClaimFromGame(): Promise<SeatingClaim> {
    const [mapText, rotationText, seedIndexText, syncText, mapSeedText] = await Promise.all([
      getMetadata("seatingMap"),
      getMetadata("seatingRotation"),
      getMetadata("seatingSeedIndex"),
      getMetadata("syncRandSeed"),
      getMetadata("mapRandSeed"),
    ]);

    let seatingMap: Record<string, number> | undefined;
    if (mapText) {
      try {
        seatingMap = JSON.parse(mapText) as Record<string, number>;
      } catch {
        throw new Error(`launched game's seatingMap metadata is not valid JSON: "${mapText}"`);
      }
    }

    // Empty/missing metadata → undefined; a present-but-non-numeric value is
    // malformed and fails recovery early with a key-specific message.
    const parseNum = (text: string, key: string): number | undefined => {
      if (!text) return undefined;
      const n = Number(text);
      if (!Number.isFinite(n)) {
        throw new Error(`launched game's ${key} metadata is not a number: "${text}"`);
      }
      return n;
    };

    const observed: ObservedSeating = {
      seatingMap,
      rotation: parseNum(rotationText, "seatingRotation"),
      seedIndex: parseNum(seedIndexText, "seatingSeedIndex"),
      seeds: {
        sync: parseNum(syncText, "syncRandSeed"),
        map: parseNum(mapSeedText, "mapRandSeed"),
      },
    };
    return this.seatingManager.claimMatchingCell(observed);
  }

  /**
   * Finalize crash recovery once the relaunched game has reconnected: flip
   * state back to `running`, resume any paused OBS production, reset model
   * identity on existing VoxPlayers so they re-send it to the fresh game,
   * re-pin (or clear) the observer UI override, and reconcile the reloaded
   * save's autoplay state with the config. No-op when not in `recovering`
   * state, or while a switch to a different game ID is in progress: that
   * switch verifies the seeds and then sends the transition itself.
   */
  private recoverGame(): Promise<void> {
    if (this.resuming) return this.resuming;
    if (this.state !== 'recovering' || this.switching) return Promise.resolve();
    this.resuming = this.resumeRecoveredGame().finally(() => { this.resuming = undefined; });
    return this.resuming;
  }

  /** A duplicate DLLConnected must wait for the same settings check and unpause. */
  private async resumeRecoveredGame(): Promise<void> {
    if (this.state === 'recovering' && this.pendingSwitches === 0) {
      if (!this.standalone) await voxCivilization.restoreLaunchSettings();
      if (this.lastGameID && !await this.applyTactics(this.lastGameID)) return;
      logger.warn(`Game successfully recovered from crash, resuming play... (autoplay: ${this.config.autoPlay})`);
      this.onStateChange('running');
      await this.obsCall('resumeProduction', () => this.production!.resume());
      // Reset model identity on all players so it gets re-sent to the fresh game
      for (const player of this.activePlayers.values()) {
        player.context.resetModelIdentity();
      }
      if (this.standalone) {
        if (!this.lastGameID) throw new Error("Standalone recovery has no game ID");
        await this.checkStandalone(this.lastGameID, true);
        return;
      }
      // Recovery relaunches with LoadGame.lua, which reloads the most recent
      // save — and that save can predate this session's control decisions
      // (e.g. an autosave written while a previous autoplay run was driving).
      // Enforce the config with the same composed script handleGameSwitched
      // uses, so the ordering invariant (override before LoadScreenClose,
      // reconcile last) cannot drift; it is an idempotent no-op when the save
      // already matches.
      const controlSeats = this.resolveControlSeats();
      await mcpClient.callTool("lua-executor", {
        Script: buildNonFreshTransitionLua(
          this.config.autoPlay,
          controlSeats.observerOverridePlayerID,
          controlSeats.autoPlayReturnPlayerID,
        ),
        Target: "client"
      });
      if (this.config.autoPlay && !isVisualMode(this.config.production)) {
        void this.tryEnterStrategicView(false);
      }
    }
  }

  /**
   * Best-effort switch to strategic view for non-visual autoplay, where it only
   * saves rendering work. Callers start it without awaiting: if the game fails
   * or never answers, play simply continues in the normal view, and nothing
   * downstream (production start, the human's first-turn decision) waits on it.
   */
  private async tryEnterStrategicView(isFreshGame: boolean): Promise<void> {
    try {
      await setTimeout(3000);
      const result = unwrapMcpResponse(
        await mcpClient.callTool("lua-executor", { Script: buildStrategicViewLua(isFreshGame), Target: "client" }),
        "lua-executor"
      );
      if (result.Success === false) throw new Error(JSON.stringify(result.Error ?? {}));
    } catch (error) {
      logger.warn('Could not enter strategic view; continuing in normal view', error);
    }
  }

  /**
   * Handle Civ's `PlayerVictory` notification. MCP sends this after the archive
   * attempt, even if copying failed. Retained and named games verify the
   * archive before publishing. In autoplay mode this drives the whole
   * shutdown ritual; in interactive mode it just unblocks `start()` and lets
   * the caller (or process manager) drive teardown.
   */
  private async handlePlayerVictory(params: GameEventNotification): Promise<void> {
    logger.warn(`Player ${params.playerID} has won the game on turn ${params.turn}!`);

    this.victoryObserved = true;
    const seatsArchived = this.grantArchivePermissions(params);
    if (this.retention) this.acceptRetainedArchive(params, seatsArchived);

    if (this.config.autoPlay) {
      // Unified shutdown handles voluntary game close, MCP disconnect,
      // seating release, and state→stopped. Idempotent, so the
      // post-`start()` shutdown call from console.ts is a no-op.
      await this.shutdown();
    } else {
      // Non-autoplay: caller (or process manager) drives the actual shutdown.
      // We just let start() return.
      logger.info(`Finishing the run...`);
      this.victoryResolve?.();
    }
  }

  /** After the player quit a game that was just won, wait for MCP to announce the victory, so that the game still counts. */
  private async waitForVictoryNotice(): Promise<void> {
    const options = { retry: false, emitToolError: false, signal: AbortSignal.timeout(5000) };
    // MCP records the winner before it starts the archive.
    if (!await getMetadata('victoryPlayerID', options).catch(() => '')) return;
    let timer: ReturnType<typeof globalThis.setTimeout> | undefined;
    const deadline = new Promise<void>(resolve => { timer = globalThis.setTimeout(resolve, victoryNoticeMs); });
    await Promise.race([this.finishPromise, deadline]);
    clearTimeout(timer);
  }

  /**
   * Pass the archive result in a PlayerVictory notification to the seats. MCP lists the telemetry
   * databases whose archive copies succeeded and the attempt that made them; each seat keeps only
   * its own entry, and a seat missing from the list loses any earlier permission. A notification
   * for another game, or for a retained game another host played, grants nothing.
   *
   * @returns whether every seat received permission for its own database
   */
  private grantArchivePermissions(params: GameEventNotification): boolean {
    const data = (params.data ?? {}) as { gameID?: unknown; hostPrefix?: unknown; attemptId?: unknown; archivedTelemetry?: unknown };
    if (data.gameID !== this.gameID || (this.retention && data.hostPrefix !== this.standalone!.prefix)) {
      logger.warn(`PlayerVictory names game ${String(data.gameID)}${this.retention ? ` on host ${String(data.hostPrefix)}` : ''}, ` +
        `not ${this.gameID}${this.retention ? ` on host ${this.standalone!.prefix}` : ''}; telemetry databases are kept.`);
      for (const player of this.activePlayers.values()) player.revokeArchivePermission();
      return false;
    }
    const attemptId = typeof data.attemptId === 'string' ? data.attemptId : undefined;
    const databases = Array.isArray(data.archivedTelemetry)
      ? data.archivedTelemetry.filter((entry): entry is ArchivedDatabase =>
        typeof entry?.source === 'string' && typeof entry?.archive === 'string')
      : [];
    let all = true;
    for (const player of this.activePlayers.values()) all = player.setArchivePermission(attemptId, databases) && all;
    return all;
  }

  /**
   * Accept a retained game's archive for publication only when MCP reports it complete for this
   * game and host, with every requested copy and every seat's telemetry. Otherwise the game
   * stops as usual but cannot count as complete.
   */
  private acceptRetainedArchive(params: GameEventNotification, seatsArchived: boolean): void {
    const archive = checkRetainedArchive(params, { gameID: this.gameID, prefix: this.standalone!.prefix, retention: this.retention! });
    const problem = typeof archive === 'string' ? archive : seatsArchived ? undefined : 'MCP did not archive every seat\'s telemetry';
    if (problem) {
      logger.error(`Game ${this.gameID} cannot be published: ${problem}`);
      return;
    }
    this.retainedArchive = archive as RetainedArchive;
    this.victoryTime = Date.now();
  }

  /**
   * Route an inbound `HumanDecision` event to the waiting human-strategist by
   * resolving the per-session decision bus for the notifying player. The event
   * payload (the human's choices) rides in the notification's top-level `data`
   * object (mcp-server forwards whitelisted event data there). A decision with
   * no pending request — e.g. one that races a crash-recovery cancel — is a
   * harmless no-op; the re-presented request will await the next submission.
   */
  private handleHumanDecision(params: GameEventNotification): void {
    const playerID = params.playerID;
    const submission = (params.data ?? {}) as HumanDecisionSubmission;
    const resolved = this.humanDecisionBus.resolve(playerID, submission);
    if (resolved) {
      logger.warn(`Human decision submitted for player ${playerID} on turn ${params.turn}`, params.data);
    } else {
      logger.warn(`Received a HumanDecision for player ${playerID} with no pending request; ignoring.`);
    }
  }

  /**
   * Persist the resolved seating map and cycle coordinates into the per-game
   * telemetry metadata for audit. Replaces the legacy `resolveSeatingMap`
   * write that doubled as scheduling state.
   */
  private async writeSeatingMetadata(gameID: string): Promise<void> {
    const claim = this.seatingClaim;
    if (!claim) return;
    await setMetadata("seatingMap", JSON.stringify(this.followedSeating ?? claim.seatingMap), gameID);
    await setMetadata("seatingRotation", claim.rotation, gameID);
    await setMetadata("seatingSeedIndex", claim.seedIndex, gameID);
    // The setup whose seats these are. A game switched to another setup is seated anew.
    await setMetadata("seatingSetup", this.config.id ?? "", gameID);
  }

  /**
   * Release an unsettled claim exactly once. Named claims are completed only
   * by the publication rename; release checks for its final folder before
   * charging a failure. The unnamed cycle uses its existing success flag.
   * Idempotent (the `claimReleased` guard prevents double-release between the
   * victory and shutdown paths).
   */
  private async releaseSeatingClaim(success: boolean, neverLaunched = false): Promise<void> {
    if (!this.seatingClaim || this.followedClaim || this.claimReleased) return;
    this.claimReleased = true;
    try {
      if (neverLaunched) await this.seatingManager.cancelClaim(this.seatingClaim);
      else await this.seatingManager.releaseCell(this.seatingClaim, success);
    } catch (err) {
      logger.warn(`Failed to release seating claim: ${errorMessage(err)}`);
    }
  }

  /**
   * Get the current player assignments mapping actual player IDs to their strategist config.
   * Used by the API to expose which AI controls which player.
   */
  getPlayerAssignments(): Record<number, PlayerAssignment> {
    /** Short model name for an agent's per-agent override, if any. */
    const modelOf = (playerConfig: typeof this.config.llmPlayers[number], agent?: string): string | undefined => {
      if (!agent) return undefined;
      const m = playerConfig.llms?.[agent];
      return typeof m === 'string' ? m : m?.name;
    };

    const result: Record<number, PlayerAssignment> = {};
    for (const [configSlotStr, playerConfig] of Object.entries(this.config.llmPlayers)) {
      const configSlot = parseInt(configSlotStr);
      const actualPlayerID = this.seatingClaim?.seatingMap[configSlotStr] ?? configSlot;
      // The diplomat is always defaulted so the conversation route has a voice to resolve.
      const { strategist, diplomat, negotiator } = seatAgents(playerConfig, configSlotStr);
      result[actualPlayerID] = {
        strategist,
        model: modelOf(playerConfig, strategist),
        diplomat,
        diplomatModel: modelOf(playerConfig, diplomat),
        negotiator,
        negotiatorModel: modelOf(playerConfig, negotiator),
        configSlot
      };
    }
    return result;
  }

  /**
   * Points OBS at every game process VoxCivilization binds: the first launch,
   * an attached game, or a crash-recovery relaunch. The bound image name is
   * the real build, whatever the DX11 setting asked for.
   *
   * @private
   * @param imageName - Image name the bound process runs under
   */
  private handleGameBound(imageName: string): void {
    void this.obsCall('retargetGame', () => obsManager.retargetGame(imageName));
  }

  /**
   * Handles game process exit events (crashes or normal exits).
   * Implements bounded crash recovery with automatic game restart.
   * After the player left the game, an exit ends the session instead.
   *
   * @private
   * @param exitCode - Exit code from the game process
   */
  private async handleGameExit(exitCode: number | null): Promise<void> {
    // The old process's hang deadline must not kill the replacement.
    this.clearReconnectTimer();
    // Don't attempt recovery if we're shutting down or victory was achieved
    if (this.abortController.signal.aborted || this.state === 'stopping' || this.state === 'stopped') {
      logger.info('Game exited normally during shutdown or after victory');
      return;
    }
    if (this.playerLeft) {
      logger.info(`The player closed Civilization V (exit code ${exitCode}). Ending the session.`);
      this.playerLeft.reason = 'quit';
      await this.waitForVictoryNotice();
      await this.shutdown();
      return;
    }
    this.interruptions++;
    // The next game bound comes from the relaunch, so its seeds are checked strictly.
    this.recoveryPending = true;
    this.invalidateReportTimeline();
    // Only a fresh new-game retry re-arms the launch request.
    this.pendingGameRequest = undefined;
    if (this.standalone) {
      this.dllConnected = false;
      this.heldTurns.length = 0;
    }

    // VP64 first publishes a checkpoint after the game's first turn. Only a fresh
    // launch that never reached it may retry with the same seeds and a new game
    // identity. Turns count from the start turn, which a later start era moves past 0.
    const turnsPlayed = (this.turn ?? this.startTurn) - this.startTurn;
    const retryFresh = this.config.gameMode === 'start' && (this.standalone
      ? turnsPlayed <= 1 && !await this.standalone.hasCheckpoint()
      : this.state === 'starting');
    if (this.abortController.signal.aborted) return;
    if (retryFresh && this.standalone) {
      this.lastGameID = this.gameID = undefined;
      const players = [...this.activePlayers.values()];
      for (const player of players) player.abort(false);
      await this.waitForPlayersClosed(players);
      this.activePlayers.clear();
    }
    const luaScript = retryFresh ? 'StartGame.lua' :
      this.config.gameMode === 'wait' ? 'LoadMods.lua' : 'LoadGame.lua';
    this.recoveryLoadsSave = luaScript === 'LoadGame.lua';

    // Game crashed unexpectedly
    logger.error(`Game process crashed with exit code: ${exitCode}`);
    await this.obsCall('suspendProduction', () => this.production!.suspend());
    this.onStateChange('error');

    // Bounded retries — shutdown() handles stopProduction internally.
    if (this.crashRecoveryAttempts >= this.MAX_RECOVERY_ATTEMPTS) {
      logger.error(`Maximum recovery attempts (${this.MAX_RECOVERY_ATTEMPTS}) exceeded. Shutting down session.`);
      if (this.standalone) throw new Error('Standalone recovery attempts exhausted');
      await this.shutdown();
      return;
    }

    // Attempt to recover the game
    this.crashRecoveryAttempts++;
    logger.info(`Attempting game recovery (attempt ${Math.ceil(this.crashRecoveryAttempts)}/${this.MAX_RECOVERY_ATTEMPTS})...`);

    // Update state to recovering
    this.onStateChange('recovering');

    // Restart the game using the appropriate script to recover from crash
    if (this.config.gameMode === 'wait') {
      logger.warn('RECOVERY: Please load your game manually.');
      logger.warn('The session will automatically continue when the game is loaded.');
    } else {
      logger.info(`Starting Civilization V with ${luaScript} to recover from crash...`);
    }
    // The active claim's seeds stay valid across the crash/recovery boundary,
    // so the recovered run stays on the same cycle cell. A fresh retry passes
    // the same settings object as the first launch, so it starts the same game.
    const started = await this.launchGame(luaScript, retryFresh ? this.gameSettings : undefined);
    // A retried new game never ran when the player opened Civ V first, so whatever they play is not this session's.
    if (started && retryFresh && !this.standalone && voxCivilization.isAttached()) {
      this.retryable = false;
      this.failSession(new Error('Civilization V was opened again before Vox Deorum could restart the game. ' +
        'Close it before you start a new game from a setup.'));
      return;
    }
    if (started) this.armGameRequest(luaScript);
    if (this.standalone && started) this.armReconnectTimer();

    if (!started) {
      logger.error('Failed to restart the game');
      await this.shutdown();
      return;
    }
  }
}
