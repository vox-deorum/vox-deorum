import { MaxMajorCivs } from '../../../../mcp-server/dist/knowledge/schema/base.js';
import { newspaperEvidenceSchema } from '../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { mcpClient, type GameEventNotification } from '../../agents/mcp/mcp-client.js';
import { resolveGameSpeedMultiplier } from '../../knowledge/game-speed.js';
import { errorMessage } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import type { NewspaperApplication } from '../application.js';
import { leadHeadline } from '../contracts/issue-text.js';
import { createInitialPublicationState, publicationStateSchema, type PublicationState } from '../contracts/publication.js';
import { runEditorialCheck } from '../editorial/check.js';
import { resolveEditorialSpan } from '../editorial/config/constants.js';
import { loadEditorialConfig } from '../editorial/config/load.js';
import type { EditorialConfig } from '../editorial/config/schema.js';
import { buildNewspaperFacts } from '../editorial/facts/index.js';
import { ruleHistoryTurns } from '../editorial/rules/evaluate.js';
import { NewspaperGameDelivery, type NewspaperGameScope } from '../game-delivery.js';
import { replayFactRequest } from '../replay/facts.js';
import {
  liveCheckpointSchema, liveMapGeometrySchema, livePlayersSchema, liveSaveCheckSchema, liveSettingsSchema, newspaperRequestSchema, savedCheckSchema,
  type LiveGameSettings, type LivePlayer,
} from './contracts.js';
import { callLiveTool, handleNewspaperRequest } from './requests.js';

const logger = createLogger('LiveNewspaper');
const timelineId = 'live';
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
  players: ReadonlyMap<number, LivePlayer>;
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

/** Use identities from the public roster only to label subjects established by dated evidence. */
function observedIdentities(players: ReadonlyMap<number, LivePlayer>, visible: ReadonlySet<number>) {
  return [...players].filter(([playerId]) => visible.has(playerId));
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
  constructor(private readonly app: Pick<NewspaperApplication, 'exportIssue'>) {}

  /** Subscribe before connecting, and let web startup finish even when MCP is unavailable. */
  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = mcpClient.onNotification(notification => this.handleNotification(notification));
    void this.connect();
    this.reconnectTimer = setInterval(() => void this.connect(), reconnectIntervalMs);
    this.reconnectTimer.unref();
  }

  /** Drop pending work and release this subscription without disconnecting other MCP consumers. */
  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearInterval(this.reconnectTimer);
    this.game = undefined;
    this.reconnectGameId = undefined;
  }

  /** Use the shared client's readiness and reconnect logic, retrying if a connection ends. */
  private async connect(): Promise<void> {
    if (mcpClient.connected || this.connecting) return;
    this.connecting = true;
    try {
      await mcpClient.connect();
    } catch (error) {
      if (this.unsubscribe) logger.warn('Could not connect the live newspaper to MCP', { error: errorMessage(error) });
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
        if (gameID) await this.bindGame(gameID);
        return;
      }
      if (event === 'DLLDisconnected') {
        this.reconnectGameId ??= this.game?.gameId;
        this.game = undefined;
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
      logger.warn('Could not reload live newspaper checkpoints', { gameId, error: errorMessage(error) });
    });
    return game.reloading;
  }

  /** Read the current roster: defeated, unmet, and barbarian entries are text, not player records. */
  private async readPlayers(): Promise<Map<number, LivePlayer>> {
    const report = livePlayersSchema.parse(await callLiveTool('get-players', {}));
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
    const players = await this.readPlayers();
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
        logger.warn('Could not check a live newspaper', { playerId, cutoffTurn, error: errorMessage(error) });
      }
    }
    if (notices.length && scope.isCurrent()) await this.gameDelivery.notify('VoxDeorumNewspaperPublished', [notices], scope);
  }

  /** Build replay-style facts from permitted evidence, then commit the check before updating its schedule. */
  private async check(
    game: LiveGame, playerId: number, receiver: LivePlayer, state: PublicationState, round: Round, scope: NewspaperGameScope,
  ): Promise<PublishedNotice | undefined> {
    const { cutoffTurn, players, speedMultiplier, config, settings } = round;
    const longTurns = resolveEditorialSpan('long', config.constants, speedMultiplier);
    const historyTurns = ruleHistoryTurns(config.triggers, config.constants, speedMultiplier);
    const { receiverPlayerID: PlayerID, ...query } = replayFactRequest({
      receiverPlayerID: playerId, cutoffTurn, previousCheckTurn: state.reportingThroughTurn ?? beforeFirstTurn,
    }, { longTurns, historyTurns });
    const evidence = newspaperEvidenceSchema.parse(await callLiveTool('get-newspaper-evidence', { PlayerID, ...query }));
    if (!scope.isCurrent()) return;
    const currentPlayers = new Set(evidence.players.map(row => row.subjectID));
    currentPlayers.add(playerId);
    const datedPlayers = new Set(currentPlayers);
    for (const row of [...(evidence.history?.baseline.players ?? []), ...(evidence.history?.snapshots.players ?? [])]) {
      datedPlayers.add(row.subjectID);
    }
    const facts = buildNewspaperFacts(evidence, {
      playerIdentities: Object.fromEntries(observedIdentities(players, datedPlayers).map(([id, player]) => [id, {
        name: player.Civilization, leader: player.Leader, teamId: player.TeamID ?? id, major: player.IsMajor,
      }])),
      gameSpeed: settings.GameSpeed, speedMultiplier,
      mapSize: settings.MapSize, startEra: settings.StartEra, maxTurns: settings.MaxTurns,
      mapWidth: settings.mapWidth, mapHeight: settings.mapHeight, mapWrapX: settings.mapWrapX, mapWrapY: settings.mapWrapY,
    }, { longTurns, ideologies: config.constants.types.ideologies, accessScores: config.constants.access });
    const visible = observedIdentities(players, currentPlayers);
    const result = await runEditorialCheck({
      campaignId: game.gameId, timelineId,
      receiver: { playerId, label: receiver.Civilization, civilizationId: receiver.Civilization },
      evidence, facts, speedMultiplier, state, config,
      context: {
        receiverTeamId: receiver.TeamID ?? playerId, receiverOwnerName: receiver.Civilization,
        playerNames: Object.fromEntries(visible.map(([id, player]) => [id, player.Civilization])),
        playerTeamIds: Object.fromEntries(visible.map(([id, player]) => [id, player.TeamID ?? id])),
        majorPlayerIds: visible.filter(([, player]) => player.IsMajor).map(([id]) => id),
        standardTurnsPerGameTurn: 1 / speedMultiplier,
      },
    });
    if (!scope.isCurrent()) return;
    if (result.state.lastCheckTurn !== cutoffTurn || result.decision.cutoffTurn !== cutoffTurn) {
      throw new Error('The editorial check and live cutoff disagree.');
    }
    const issue = result.status === 'published' ? result.issue : undefined;
    const save = liveSaveCheckSchema.parse({
      ExpectedGameID: game.gameId, PlayerID, CutoffTurn: cutoffTurn, Checkpoint: result.state,
      ...(issue && { Issue: {
        IssueID: issue.issueId, Title: issue.publication.title, ItemCount: issue.items.length, LeadHeadline: leadHeadline(issue), Document: issue,
      } }),
    });
    // If the reply is lost, read the stored checkpoint again before the next check.
    game.checkpoints.delete(playerId);
    savedCheckSchema.parse(await callLiveTool('save-newspaper-check', save));
    game.checkpoints.set(playerId, result.state);
    if (issue) return { playerId, issueId: issue.issueId, cutoffTurn, title: issue.publication.title };
    return undefined;
  }
}
