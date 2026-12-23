import { hasReportErrorCode, noPictureErrorCode, splitReportTurn } from "../../../../mcp-server/dist/tools/knowledge/report-wire.js";
import { MaxMajorCivs } from '../../../../mcp-server/dist/knowledge/schema/base.js';
import { mcpClient, type GameEventNotification } from '../../agents/mcp/mcp-client.js';
import { unwrapMcpResponse } from '../../agents/mcp/mcp-response.js';
import { DesktopControlledError, publisherAwake } from '../../agents/runtime/services.js';
import { resolveGameSpeedMultiplier } from '../../knowledge/game-speed.js';
import { errorMessage } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import type { NewspaperApplication } from '../application.js';
import { leadHeadline } from '../contracts/issue-text.js';
import { createInitialPublicationState, publicationStateSchema, type PublicationState } from '../contracts/publication.js';
import { resolveEditorialSpan } from '../editorial/config/constants.js';
import { loadEditorialConfig } from '../editorial/config/load.js';
import type { EditorialConfig } from '../editorial/config/schema.js';
import { NewspaperGameDelivery, type NewspaperGameScope } from '../game-delivery.js';
import { replayFactRequest } from '../replay/facts.js';
import { liveSpans } from './check-job.js';
import { createWorkerCheckRunner, type LiveCheckRunner } from './check-runner.js';
import {
  liveCheckpointSchema, liveMapGeometrySchema, livePlayersSchema, liveSaveCheckSchema, liveSettingsSchema, newspaperRequestSchema, savedCheckSchema,
  type LiveGameSettings, type LivePlayer,
} from './contracts.js';
import { callLiveTool, handleNewspaperRequest } from './requests.js';

const logger = createLogger('LiveNewspaper');
const barbarianPlayerId = 63;
const reconnectIntervalMs = 5_000;
const beforeFirstTurn = -1;

interface LiveGame {
  gameId: string;
  checkpoints: Map<number, PublicationState | null>;
  reloading?: Promise<void>;
  settings?: LiveGameSettings;
}

interface PublishedNotice { playerId: number; issueId: string; cutoffTurn: number; title: string }

interface Round {
  cutoffTurn: number;
  players: Map<number, LivePlayer>;
  settings: LiveGameSettings;
  speedMultiplier: number;
  config: EditorialConfig;
}

/** Keep checkpoint reads and checks within the major civilization slots. */
function isMajorReceiver(playerId: number, player: LivePlayer): boolean {
  return player.IsMajor && Number.isInteger(playerId) && playerId >= 0 && playerId < MaxMajorCivs;
}

/** Start fresh editorial memory at the last saved cutoff, if any. */
function initialLiveState(config: EditorialConfig, lastCheckTurn: number | null = null): PublicationState {
  return {
    ...createInitialPublicationState({ frequencyStandardTurns: config.defaults.frequencyStandardTurns, llmEnabled: false }),
    lastCheckTurn,
    reportingThroughTurn: lastCheckTurn,
  };
}

/** Publish newspapers and serve the game reader without creating a strategist session. */
export class LiveNewspaperPublisher {
  private readonly gameDelivery = new NewspaperGameDelivery();
  private unsubscribe?: () => void;
  private reconnectTimer?: ReturnType<typeof setInterval>;
  private connecting = false;
  private game?: LiveGame;
  private reconnectGameId?: string;
  private rounds = Promise.resolve();
  private config?: EditorialConfig;

  /** Share the web application's in-game texture exporter. */
  constructor(
    private readonly app: Pick<NewspaperApplication, 'exportIssue' | 'warm'>,
    private readonly checks: LiveCheckRunner = createWorkerCheckRunner(),
  ) {}

  /** Subscribe before connecting, and let web startup finish even when MCP is unavailable. */
  start(): void {
    if (this.unsubscribe) return;
    const detach = mcpClient.onNotification(notification => this.handleNotification(notification));
    const lost = () => {
      this.reconnectGameId ??= this.game?.gameId;
      this.game = undefined;
      void this.checks.close().catch(error => logger.warn('Could not stop live checks', error));
    };
    const stopWatching = mcpClient.onConnectionChange({ lost, reconnected: () => void this.restoreGame() });
    this.unsubscribe = () => {
      detach();
      stopWatching();
    };
    void this.connect();
    this.reconnectTimer = setInterval(() => void this.connect(), reconnectIntervalMs);
    this.reconnectTimer.unref();
  }

  /** DLLConnected can precede the replacement SDK subscription. Ask for the verified game. */
  private async restoreGame(): Promise<void> {
    const expected = this.reconnectGameId;
    if (!expected) return;
    try {
      const result = await mcpClient.callTool('get-report-context', {}, { retry: false, emitToolError: false });
      if (this.reconnectGameId !== expected || unwrapMcpResponse(result, 'get-report-context').GameID !== expected) return;
      this.reconnectGameId = undefined;
      await this.bindGame(expected);
    } catch (error) {
      logger.debug('Waiting for DLLConnected to restore live newspapers', error);
    }
  }

  /** Drop pending work and release this subscription without disconnecting other MCP consumers. */
  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearInterval(this.reconnectTimer);
    this.game = undefined;
    this.reconnectGameId = undefined;
    await this.checks.close();
  }

  /** Use the shared client's readiness and reconnect logic, retrying if a connection ends. */
  private async connect(): Promise<void> {
    if (mcpClient.connected || this.connecting) return;
    this.connecting = true;
    try {
      if (process.env.VD_LAUNCH_MODE) {
        if (!await publisherAwake() || !this.unsubscribe) return;
      }
      await mcpClient.connect();
    } catch (error) {
      if (this.unsubscribe && !(error instanceof DesktopControlledError)) {
        logger.warn('Could not connect the live newspaper to MCP', { error: errorMessage(error) });
      }
    } finally {
      this.connecting = false;
    }
  }

  /** Invalidate work on switch immediately and keep reader requests independent of editorial checks. */
  private async handleNotification(notification: GameEventNotification): Promise<void> {
    const subscription = this.unsubscribe;
    if (!subscription) return;
    const { event, playerID, turn, gameID, data } = notification;
    try {
      if (event === 'GameSwitched') {
        this.reconnectGameId = undefined;
        this.game = undefined;
        await Promise.all([this.checks.close(), gameID ? this.bindGame(gameID) : undefined]);
        return;
      }
      if (event === 'DLLDisconnected') {
        this.reconnectGameId ??= this.game?.gameId;
        this.game = undefined;
        await this.checks.close();
        return;
      }
      if (event === 'DLLConnected' && this.reconnectGameId) {
        const reconnectGameId = this.reconnectGameId;
        this.reconnectGameId = undefined;
        await this.bindGame(reconnectGameId);
        return;
      }
      const game = this.game;
      const scope: NewspaperGameScope = {
        gameId: game?.gameId,
        isCurrent: () => this.unsubscribe === subscription && this.game === game,
      };
      if (gameID && game && gameID !== game.gameId) return;
      if (event === 'NewspaperRequest') {
        await handleNewspaperRequest(newspaperRequestSchema.parse(data), scope, this.gameDelivery, this.app);
      } else if (event === 'PlayerDoneTurn' && playerID === barbarianPlayerId && game && turn > 0) {
        const round = this.rounds.then(() => this.publishRound(game, turn - 1, scope));
        this.rounds = round.catch(() => undefined);
        await round;
      }
    } catch (error) {
      logger.warn('Could not handle live newspaper notification', { event, error: errorMessage(error) });
    }
  }

  /** Read checkpoints for the new game immediately, even if an old editorial check is still finishing. */
  private bindGame(gameId: string): Promise<void> {
    const game: LiveGame = { gameId, checkpoints: new Map() };
    this.game = game;
    game.reloading = this.readPlayers().then(async players => {
      for (const [playerId, player] of players) {
        if (this.game !== game) return;
        if (!isMajorReceiver(playerId, player)) continue;
        try {
          await this.readCheckpoint(game, playerId);
        } catch (error) {
          logger.warn('Could not reload a newspaper checkpoint', { playerId, error: errorMessage(error) });
        }
      }
    }).catch(error => {
      if (!hasReportErrorCode(errorMessage(error), noPictureErrorCode)) {
        logger.warn('Could not reload live newspaper checkpoints', { gameId, error: errorMessage(error) });
      }
    });
    return game.reloading;
  }

  /** Read the current roster: defeated, unmet, and barbarian entries are text, not player records. */
  private async readPlayers(): Promise<Map<number, LivePlayer>> {
    const wire = await callLiveTool('get-players', {});
    const report = livePlayersSchema.parse(splitReportTurn(wire).report);
    return new Map(Object.entries(report).flatMap(([id, player]) =>
      typeof player === 'string' ? [] : [[Number(id), player] as const]));
  }

  /** Reload the durable schedule and editorial memory together, including skipped checks. */
  private async readCheckpoint(game: LiveGame, playerId: number): Promise<PublicationState | null> {
    const { Checkpoint, LastCheckTurn } = liveCheckpointSchema.parse(
      await callLiveTool('get-newspaper-checkpoint', { PlayerID: playerId }),
    );
    const parsed = publicationStateSchema.nullable().safeParse(Checkpoint);
    let state: PublicationState | null;
    if (parsed.success) {
      state = parsed.data;
      if ((state?.lastCheckTurn ?? null) !== LastCheckTurn) {
        throw new Error('The newspaper checkpoint and its last check turn disagree.');
      }
    } else {
      logger.warn('Could not read the stored newspaper checkpoint; restarting editorial memory', {
        gameId: game.gameId, playerId, lastCheckTurn: LastCheckTurn, error: errorMessage(parsed.error),
      });
      const config = this.config ??= await loadEditorialConfig();
      state = initialLiveState(config, LastCheckTurn);
    }
    game.checkpoints.set(playerId, state);
    return state;
  }

  /** Read game settings and cache them once the map geometry is available. */
  private async readSettings(game: LiveGame, scope: NewspaperGameScope): Promise<LiveGameSettings> {
    const { Result: settings } = liveSettingsSchema.parse(await callLiveTool('get-game-settings', {}));
    if (!scope.isCurrent()) return settings;
    try {
      const { Result: geometry } = liveMapGeometrySchema.parse(await callLiveTool('lua-executor', {
        Script: 'local width, height = Map.GetGridSize(); return { mapWidth = width, mapHeight = height, mapWrapX = Map.IsWrapX(), mapWrapY = Map.IsWrapY() }',
        Description: 'Read the map geometry for live newspaper distances',
      }));
      const complete = { ...settings, ...geometry };
      if (scope.isCurrent()) game.settings = complete;
      return complete;
    } catch (error) {
      logger.warn('Could not read map geometry for the live newspaper', { error: errorMessage(error) });
      return settings;
    }
  }

  /** Run due receivers in order and announce only issues confirmed saved during this round. */
  private async publishRound(game: LiveGame, cutoffTurn: number, scope: NewspaperGameScope): Promise<void> {
    await game.reloading;
    if (!scope.isCurrent()) return;
    let players: Map<number, LivePlayer>;
    try {
      players = await this.readPlayers();
    } catch (error) {
      if (hasReportErrorCode(errorMessage(error), noPictureErrorCode)) return;
      throw error;
    }
    if (!scope.isCurrent()) return;
    const settings = game.settings ?? await this.readSettings(game, scope);
    if (!scope.isCurrent()) return;
    const speedMultiplier = resolveGameSpeedMultiplier(settings) ?? 1;
    const config = this.config ??= await loadEditorialConfig();
    const round = { cutoffTurn, players, settings, speedMultiplier, config };
    const notices: PublishedNotice[] = [];
    for (const [playerId, player] of players) {
      if (!scope.isCurrent()) return;
      if (!isMajorReceiver(playerId, player)) continue;
      try {
        const checkpoint = game.checkpoints.has(playerId) ? game.checkpoints.get(playerId) : await this.readCheckpoint(game, playerId);
        const state = checkpoint ?? initialLiveState(config);
        const interval = resolveEditorialSpan(state.preferences.frequencyStandardTurns, config.constants, speedMultiplier);
        const lastCheckTurn = state.lastCheckTurn ?? beforeFirstTurn;
        if (!scope.isCurrent() || cutoffTurn - lastCheckTurn < interval) continue;
        const notice = await this.check(game, playerId, player, state, round, scope);
        if (notice) notices.push(notice);
      } catch (error) {
        if (!scope.isCurrent()) return;
        logger.warn('Could not check a live newspaper', { playerId, cutoffTurn, error: errorMessage(error) });
      }
    }
    if (notices.length && scope.isCurrent()) await this.gameDelivery.notify('VoxDeorumNewspaperPublished', [notices], scope);
  }

  /** Fetch permitted evidence, run the check in the background, then save before updating its schedule. */
  private async check(
    game: LiveGame, playerId: number, receiver: LivePlayer, checkpoint: PublicationState, round: Round, scope: NewspaperGameScope,
  ): Promise<PublishedNotice | undefined> {
    const { cutoffTurn, players, speedMultiplier, config, settings } = round;
    const { receiverPlayerID: PlayerID, ...query } = replayFactRequest({
      receiverPlayerID: playerId, cutoffTurn, previousCheckTurn: checkpoint.reportingThroughTurn ?? beforeFirstTurn,
    }, liveSpans(config, speedMultiplier));
    const evidence = await callLiveTool('get-newspaper-evidence', { PlayerID, ...query });
    if (!scope.isCurrent()) return;
    const { state, issue } = await this.checks.run({
      gameId: game.gameId, playerId, receiver, state: checkpoint, cutoffTurn, players, settings, speedMultiplier, evidence,
    }, config);
    if (!scope.isCurrent()) return;
    const save = liveSaveCheckSchema.parse({
      ExpectedGameID: game.gameId, PlayerID, CutoffTurn: cutoffTurn, Checkpoint: state,
      ...(issue && { Issue: {
        IssueID: issue.issueId, Title: issue.publication.title, ItemCount: issue.items.length, LeadHeadline: leadHeadline(issue), Document: issue,
      } }),
    });
    // If the reply is lost, read the stored checkpoint again before the next check.
    game.checkpoints.delete(playerId);
    savedCheckSchema.parse(await callLiveTool('save-newspaper-check', save));
    game.checkpoints.set(playerId, state);
    if (issue) return { playerId, issueId: issue.issueId, cutoffTurn, title: issue.publication.title };
    return undefined;
  }
}
