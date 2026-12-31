/**
 * @module web/routes/session
 *
 * API routes for game session management.
 * Provides endpoints for starting, stopping, and monitoring game sessions.
 */

import { hasReportErrorCode, noPictureErrorCode, splitReportTurn } from "../../../../mcp-server/dist/tools/knowledge/report-wire.js";
import { Router, Request, Response } from 'express';
import { processManager } from '../../agents/runtime/process-manager.js';
import { contextRegistry } from '../../agents/runtime/context-registry.js';
import { sessionRegistry } from '../../agents/runtime/session-registry.js';
import type { VoxSession } from '../../agents/runtime/vox-session.js';
import { readTranscriptPage } from '../../diplomacy/transcript/transcript.js';
import { runStrategistLoop } from '../../strategist/session/loop.js';
import type { StrategistSession } from '../../strategist/session/strategist-session.js';
import { resolveMaxRepetitions } from '../../strategist/session/repetition.js';
import { buildSeatingManagerOptions } from '../../strategist/session/seating-options.js';
import { SeatingStateManager } from '../../game/seating/state.js';
import { retentionProblem } from '../../game/retention.js';
import { tacticalInferenceProblem } from '../../game/game-settings.js';
import { Model, PlayerConfig, SessionConfig, StrategistSessionConfig } from '../../types/config.js';
import { createLogger } from '../../utils/logger.js';
import { errorMessage } from '../../utils/errors.js';
import { sendError } from '../http-utils.js';
import { config } from '../../agents/config/load.js';
import { closeOpenGame, DesktopControlledError, ensureDesktop, launchEndpoints, openGameState } from '../../agents/runtime/services.js';
import { clearPlayerQuit, notePlayerQuit } from '../quit-notice.js';
import { getGameOptionsState } from '../../game/game-options.js';
import { deleteSetup, isSameSetup, loadSetups, openSetup, savedSetups, saveChoices, saveSetup, SetupError } from '../../strategist/session/setups.js';
import type {
  SessionStatusResponse,
  SessionConfigsResponse,
  StartSessionRequest,
  StartSessionResponse,
  StartSessionRefusal,
  SaveSessionConfigRequest,
  SaveSessionConfigResponse,
  SwitchSetupRequest,
  SwitchSetupResponse,
  DeleteSessionConfigResponse,
  StopSessionRequest,
  StopSessionResponse,
  PauseSessionResponse,
  ResumeSessionResponse,
  GameLeader,
  GameLeadersResponse,
  PlayersSummaryResponse,
  ErrorResponse,
  PlayersReport,
  GameOptionsState
} from '../../types/api.js';
import { mcpClient } from '../../agents/mcp/mcp-client.js';
import { unwrapMcpResponse } from '../../agents/mcp/mcp-response.js';

const logger = createLogger('webui:session-routes');

/** Returns global LLM definitions stripped to the fields needed for model display and resolution. */
function sanitizedGlobalLlms(): Record<string, Model | string> {
  return Object.fromEntries(Object.entries(config.llms).map(([name, definition]) => [
    name,
    typeof definition === 'string'
      ? definition
      : { provider: definition.provider, name: definition.name },
  ]));
}

/** Answer a failed setup change with its own status, or as a server error. */
function sendSetupError(res: Response<ErrorResponse>, error: unknown, action: string): void {
  if (error instanceof SetupError) {
    sendError(res, error.status, error.message);
    return;
  }
  logger.error(`Failed to ${action}`, { error });
  sendError(res, 500, `Failed to ${action}: ${errorMessage(error)}`);
}

/** How get-players describes a major civilization the viewer has not met. */
const unmetMajorEntry = 'Unmet Major Civilization';

const router = Router();

/** Why the last started session ended on its own, until the next start. */
let lastFailure: string | undefined;

/**
 * The start in progress or the games being played, including between two of them, with their setup's name.
 * Set before a start first waits for anything, so of two portal tabs only one can start.
 * `stopped` is set when the player stops it, so no further game starts.
 */
let running: { setup?: string; stopped: boolean } | undefined;

/** Refuse to rename or delete a setup in use: its games and seating cycle go on under its name. */
function checkNotInUse(name: string): void {
  const inUse = [running?.setup, sessionRegistry.getActive()?.getStatus().config?.name];
  if (inUse.some(used => used && isSameSetup(used, name))) {
    throw new SetupError(409, 'This setup is being played. Stop the game before you rename or delete the setup.');
  }
}

/**
 * A setup as a session follows the player with it. It plays one game at a time, and leaves out what each
 * player can only get in a new game that the setup starts itself.
 */
function followingConfig(setup: StrategistSessionConfig): StrategistSessionConfig {
  const llmPlayers = Object.fromEntries(Object.entries(setup.llmPlayers)
    .map(([seat, { difficulty: _difficulty, tacticalInference: _tactics, ...player }]): [string, PlayerConfig] => [seat, player]));
  const { repetition: _repetition, ...once } = setup;
  return { ...once, llmPlayers };
}

/** Why a setup cannot be played on this computer, or undefined. Models and prompts are checked once it runs. */
function playProblem(setup: StrategistSessionConfig): string | undefined {
  // The portal always starts desktop Civ V.
  const hostProblem = retentionProblem(setup, false) ?? tacticalInferenceProblem(setup);
  if (hostProblem) return hostProblem;
  try {
    const { repetition = 1 } = setup;
    if (repetition !== 'auto' && !(Number.isInteger(repetition) && repetition >= 1)) {
      throw new Error('repetition must be "auto" or a whole number from 1');
    }
    new SeatingStateManager(buildSeatingManagerOptions(setup));
    return undefined;
  } catch (error) {
    return `This setup cannot start: ${errorMessage(error)}`;
  }
}

/**
 * GET /api/session/status
 * Get the current session status.
 */
router.get('/status', (_req: Request, res: Response<SessionStatusResponse | ErrorResponse>) => {
  try {
    const session = sessionRegistry.getActive();

    res.json({
      active: !!session,
      session: session?.getStatus(),
      ...(!session && running ? { starting: true } : {}),
      ...(lastFailure === undefined ? {} : { failure: lastFailure })
    });
  } catch (error) {
    logger.error('Failed to get session status', { error });
    sendError(res, 500, 'Failed to get session status');
  }
});

/**
 * GET /api/session/configs
 * List available configuration files from the configs directory.
 */
router.get('/configs', async (_req: Request, res: Response<SessionConfigsResponse | ErrorResponse>) => {
  try {
    const configs = await loadSetups();
    res.json({ configs, globalLlms: sanitizedGlobalLlms() });
  } catch (error) {
    logger.error('Failed to list configs', { error });
    sendError(res, 500, 'Failed to list configurations');
  }
});

/**
 * GET /api/session/options
 * Report what a new game can use, read from the player's own game, or why that is not known yet.
 */
router.get('/options', async (_req: Request, res: Response<GameOptionsState | ErrorResponse>) => {
  try {
    res.json(await getGameOptionsState());
  } catch (error) {
    logger.error('Failed to read the game options', { error });
    sendError(res, 500, `Failed to read the game options: ${errorMessage(error)}`);
  }
});

/**
 * POST /api/session/start
 * Play a saved setup: start a new game from it, or open Civ V with it and follow the player. When Civ V is
 * already open and the player has to decide what happens to it, answers 409 with a `reason` and starts nothing.
 */
router.post('/start', async (req: Request<object, object, StartSessionRequest>, res: Response<StartSessionResponse | StartSessionRefusal>) => {
  const { name, gameMode = 'start', openGame, openGamePid } = req.body;

  if (!name || typeof name !== 'string') {
    sendError(res, 400, 'The name of a setup is required');
    return;
  }

  if (!['start', 'wait'].includes(gameMode)) {
    sendError(res, 400, 'gameMode must be start or wait');
    return;
  }

  if (openGame !== undefined && !['close', 'join'].includes(openGame)) {
    sendError(res, 400, 'openGame must be close or join');
    return;
  }

  // Joining the open game would replace its setup.
  if (openGame === 'join' && gameMode === 'start') {
    sendError(res, 400, 'A new game from a setup cannot join an open Civilization V');
    return;
  }

  if (running || sessionRegistry.hasActiveSession()) {
    sendError(res, 400, 'A session is already active');
    return;
  }

  const reservation = running = { setup: name, stopped: false };
  let started = false;
  /** Give way to a stop, or to the strategist console, which serves this route too and has sessions of its own. */
  const refused = (): boolean => {
    if (reservation.stopped) sendError(res, 409, 'The start was stopped.');
    else if (sessionRegistry.hasActiveSession()) sendError(res, 400, 'A session is already active');
    else return false;
    return true;
  };
  try {
    const setup = await openSetup(name);
    // A save loaded there could hand the player's own civilization to the AI.
    if (gameMode === 'wait' && setup.autoPlay) {
      sendError(res, 400, 'This setup plays every civilization itself, so it can only start a new game.');
      return;
    }
    const strategistConfig: StrategistSessionConfig = { ...(gameMode === 'wait' ? followingConfig(setup) : setup), gameMode };

    // Find what cannot be played before Civ V is closed for it.
    const problem = playProblem(strategistConfig);
    if (problem) {
      sendError(res, 400, problem);
      return;
    }

    const { maxRepetitions, cycleEnabled, isAutoRepetition } = resolveMaxRepetitions(strategistConfig);

    const { state: open, pid } = await openGameState();
    if (refused()) return;
    // An answer to close counts only for the game it was given about.
    const unanswered = !openGame || (openGame === 'close' && pid !== openGamePid);
    if (unanswered && gameMode === 'start' && open !== 'closed') {
      sendError(res, 409, 'Civilization V is open. Close it before you start a new game from a setup.', { reason: 'open', pid });
      return;
    }
    if (unanswered && open === 'other') {
      sendError(res, 409, 'Civilization V may be open without the mods.', { reason: 'openWithoutMods', pid });
      return;
    }
    // A replaced game that needs no question, for one with the mods, is joined instead of closed.
    const closing = !unanswered && openGame === 'close' && pid !== undefined;
    const closed = !closing || await closeOpenGame(pid, () => reservation.stopped || sessionRegistry.hasActiveSession());
    if (refused()) return;
    if (!closed) {
      sendError(res, 409, 'Civilization V is still open, so nothing was started. Close it yourself, or try again.');
      return;
    }

    if (process.env.VD_LAUNCH_MODE) await ensureDesktop();
    if (refused()) return;

    // Kick off the loop in the background — sessions appear in
    // `sessionRegistry` as the loop creates them (the session lifecycle
    // self-registers/unregisters), so the client polls `/api/session/status`.
    lastFailure = undefined;
    clearPlayerQuit();
    let last: StrategistSession | undefined;
    runStrategistLoop({
      config: strategistConfig,
      maxRepetitions,
      stopAfterCurrentCycle: isAutoRepetition && cycleEnabled,
      setups: savedSetups,
      waitForSeats: false,
      shouldStop: () => reservation.stopped,
      onSession: session => { if (session) last = session; },
    }).catch(error => {
      logger.error('Strategist loop failed', { error });
      if (!reservation.stopped) lastFailure = errorMessage(error);
    }).finally(() => {
      running = undefined;
      if (last?.playerQuit && !processManager.isShuttingDown) void notePlayerQuit(launchEndpoints().portal);
    });
    started = true;

    const joined = open !== 'closed' && !closing;
    res.json({ joined, inGame: joined && open === 'inGame' });
  } catch (error) {
    if (error instanceof DesktopControlledError) {
      sendError(res, 409, error.message);
      return;
    }
    sendSetupError(res, error, 'start session');
  } finally {
    // Once the loop runs, it stays reserved until its last game ends.
    if (!started) running = undefined;
  }
});

/**
 * POST /api/session/setup
 * Give the running game another setup, which it gets the next time it is opened.
 */
router.post('/setup', async (req: Request<object, object, SwitchSetupRequest>, res: Response<SwitchSetupResponse | ErrorResponse>) => {
  const { gameID, name } = req.body;
  if (!gameID || !name) {
    sendError(res, 400, 'gameID and name are required');
    return;
  }
  try {
    const setup = await openSetup(name);
    if (setup.autoPlay) {
      sendError(res, 400, 'This setup plays every civilization itself, so it can only start a new game.');
      return;
    }
    const problem = playProblem(followingConfig(setup));
    if (problem) {
      sendError(res, 400, problem);
      return;
    }
    if (!await sessionRegistry.getActive()?.switchSetup(gameID, setup.id)) {
      sendError(res, 409, 'This game is not being played now, so its setup was not changed.');
      return;
    }
    res.json({ success: true });
  } catch (error) {
    sendSetupError(res, error, 'switch the setup');
  }
});

/**
 * POST /api/session/save
 * Save a session configuration to a local file.
 */
router.post('/save', async (req: Request<object, object, SaveSessionConfigRequest>, res: Response<SaveSessionConfigResponse | ErrorResponse>) => {
  const { filename, config, previousName, automatic } = req.body;

  if (!filename) {
    sendError(res, 400, 'Filename required');
    return;
  }

  if (!config) {
    sendError(res, 400, 'Config object required');
    return;
  }

  const configToSave: SessionConfig = { ...config, type: config.type || 'strategist' };
  if (configToSave.type === 'strategist') {
    const { llmPlayers } = configToSave as StrategistSessionConfig;
    if (!llmPlayers || typeof llmPlayers !== 'object') {
      sendError(res, 400, 'Strategist config must include llmPlayers configuration');
      return;
    }
  }

  try {
    if (previousName !== undefined && !isSameSetup(previousName, filename)) checkNotInUse(previousName);
    const saved = automatic ? await saveChoices(filename, configToSave) : await saveSetup(filename, configToSave, previousName);
    logger.info(`Saved configuration to ${saved.filename}`);
    res.json({ success: true, name: saved.filename.replace(/\.json$/, ''), ...saved });
  } catch (error) {
    sendSetupError(res, error, 'save configuration');
  }
});

/**
 * DELETE /api/session/config/:filename
 * Delete a saved configuration file.
 */
router.delete('/config/:filename', async (req: Request<{ filename: string }>, res: Response<DeleteSessionConfigResponse | ErrorResponse>) => {
  try {
    checkNotInUse(req.params.filename);
    const filename = await deleteSetup(req.params.filename);
    logger.info(`Deleted configuration file: ${filename}`);
    res.json({
      success: true,
      message: `Configuration ${filename} deleted successfully`
    });
  } catch (error) {
    sendSetupError(res, error, 'delete configuration');
  }
});

/**
 * POST /api/session/stop
 * Stop the currently active session and the games that would follow it. Also stops a start in progress,
 * and the next game between two of them. With a `gameID`, it stops only that game.
 */
router.post('/stop', async (req: Request<object, object, StopSessionRequest | undefined>, res: Response<StopSessionResponse | ErrorResponse>) => {
  const session = sessionRegistry.getActive();
  const gameID = req.body?.gameID;

  if (gameID && session?.getStatus().gameID !== gameID) {
    sendError(res, 409, 'Another game is being played now, so nothing was stopped.');
    return;
  }

  if (!session && !running) {
    sendError(res, 404, 'No active session');
    return;
  }

  if (running) running.stopped = true;
  try {
    logger.info(session ? `Stopping session ${session.id}` : 'Stopping before the next game starts');

    await session?.stop();

    res.json({
      success: true,
      message: 'Session stopped successfully'
    });
  } catch (error) {
    logger.error('Failed to stop session', { error });
    sendError(res, 500, `Failed to stop session: ${errorMessage(error)}`);
  }
});

/**
 * POST /api/session/pause
 * Pause the currently active session: no new LLM runs start and the game
 * stalls in place. In-flight runs finish; nothing is aborted.
 *
 * POST /api/session/resume
 * Resume a paused session; agent loops pick their held turns back up.
 */
const pauseActions = [
  { path: '/pause', method: 'pause', doing: 'Pausing', done: 'paused' },
  { path: '/resume', method: 'resume', doing: 'Resuming', done: 'resumed' }
] as const;

for (const action of pauseActions) {
  router.post(action.path, (_req: Request, res: Response<PauseSessionResponse | ResumeSessionResponse | ErrorResponse>) => {
    const session = sessionRegistry.getActive();

    if (!session) {
      sendError(res, 404, 'No active session');
      return;
    }

    try {
      logger.info(`${action.doing} session ${session.id}`);
      session[action.method]();

      res.json({
        success: true,
        message: `Session ${action.done} successfully`,
        paused: session.isPaused()
      });
    } catch (error) {
      logger.error(`Failed to ${action.method} session`, { error });
      sendError(res, 500, `Failed to ${action.method} session: ${errorMessage(error)}`);
    }
  });
}

/** Read the recorded players report, as one player sees it or without fog of war. */
async function readPlayers(viewerID?: number): Promise<PlayersReport> {
  const result = await mcpClient.callTool('get-players', viewerID === undefined ? {} : { PlayerID: viewerID });
  return splitReportTurn(unwrapMcpResponse(result, 'get-players')).report as PlayersReport;
}

/** Return the active session and its game once that is loaded, or answer 404 or 409 and return undefined. */
function requireLoadedGame(res: Response<ErrorResponse>): { session: VoxSession, gameID: string, turn: number } | undefined {
  const session = sessionRegistry.getActive();
  if (!session) {
    sendError(res, 404, 'No active session');
    return undefined;
  }
  // The turn is only known once the MCP server has loaded a game, so skip its tools until then
  const { gameID, turn } = session.getStatus();
  if (gameID === undefined || turn === undefined || session.switching) {
    sendError(res, 409, 'Game not loaded yet');
    return undefined;
  }
  return { session, gameID, turn };
}

/** Whether the session left this game, so that what was read meanwhile can belong to another one. */
function leftGame(session: VoxSession, gameID: string): boolean {
  return session.switching || session.getStatus().gameID !== gameID;
}

/** Answer a failed players read: 409 before the first turn is recorded or after a switch, else a server error. */
function sendPlayersError(res: Response<ErrorResponse>, error: unknown, action: string, left: boolean): void {
  if (left || hasReportErrorCode(errorMessage(error), noPictureErrorCode)) {
    sendError(res, 409, 'Game not loaded yet');
    return;
  }
  logger.error(`Failed to ${action}`, { error });
  sendError(res, 500, `Failed to ${action}: ${errorMessage(error)}`);
}

/**
 * GET /api/session/players-summary
 *
 * Get summary of all major players in the active session. Civilizations the person has not met are only
 * listed by ID, unless `everyone=true` asks for them too. A person who only watches sees every one.
 */
router.get('/players-summary', async (req: Request, res: Response<PlayersSummaryResponse | ErrorResponse>) => {
  const loaded = requireLoadedGame(res);
  if (!loaded) return;
  const { session, gameID } = loaded;

  try {
    const seat = session.getPersonSeat();
    const [everyone, seen] = await Promise.all([readPlayers(), seat === undefined ? undefined : readPlayers(seat)]);
    const majors = Object.entries(everyone)
      .filter(([, data]) => typeof data === 'object' && data !== null && data.IsMajor === true);
    // The seat's own report has a line of text in place of a civilization it has not met.
    const unmet = seen ? majors.map(([id]) => id).filter(id => typeof seen[id] !== 'object') : [];
    const players = Object.fromEntries(req.query.everyone === 'true' ? majors : majors.filter(([id]) => !unmet.includes(id)));
    if (leftGame(session, gameID)) {
      sendError(res, 409, 'Game not loaded yet');
      return;
    }
    res.json({ gameID, players, unmet: unmet.map(Number), assignments: session.getPlayerAssignments() });
  } catch (error) {
    sendPlayersError(res, error, 'get players summary', leftGame(session, gameID));
  }
});

/** The live context that answers for a player, if there is one. */
function contextOf(gameID: string, playerID: number): Pick<GameLeader, 'contextId'> {
  const contextId = `${gameID}-player-${playerID}`;
  return contextRegistry.get(contextId) ? { contextId } : {};
}

/** Turn of the last message between two players, or undefined when there is none or it cannot be read. */
async function readLastTurn(playerAID: number, playerBID: number): Promise<number | undefined> {
  try {
    return (await readTranscriptPage(playerAID, playerBID, { limit: 1 })).messages.at(-1)?.Turn;
  } catch (error) {
    logger.warn(`Failed to read the last message between players ${playerAID} and ${playerBID}`, { error });
    return undefined;
  }
}

/**
 * GET /api/session/leaders
 *
 * List the leaders the person can talk to. A leader they have not met has no name here, so that
 * the portal cannot spoil it by accident. A person who only watches sees every name.
 */
router.get('/leaders', async (_req: Request, res: Response<GameLeadersResponse | ErrorResponse>) => {
  const loaded = requireLoadedGame(res);
  if (!loaded) return;
  const { session, gameID, turn } = loaded;

  try {
    const seat = session.getPersonSeat();
    const players = await readPlayers(seat);

    const leaders: GameLeader[] = [];
    for (const [key, data] of Object.entries(players)) {
      const playerID = Number(key);
      if (playerID === seat) continue;
      const known = typeof data === 'object' && data.IsMajor === true;
      if (!known && data !== unmetMajorEntry) continue;

      leaders.push({
        playerID,
        met: known,
        ...(known ? { name: data.Civilization, leader: data.Leader } : {}),
        ...contextOf(gameID, playerID),
      });
    }

    if (seat !== undefined) {
      await Promise.all(leaders.filter(leader => leader.met && leader.contextId).map(async leader => {
        leader.lastTurn = await readLastTurn(seat, leader.playerID);
      }));
    }

    // Another game's players must not be shown by this seat's view.
    if (leftGame(session, gameID)) {
      sendError(res, 409, 'Game not loaded yet');
      return;
    }

    const own = seat === undefined ? undefined : players[seat];
    res.json({
      gameID,
      turn,
      ...(seat === undefined ? {} : {
        you: {
          playerID: seat,
          met: true,
          ...(typeof own === 'object' ? { name: own.Civilization, leader: own.Leader } : {}),
          ...contextOf(gameID, seat),
        },
      }),
      leaders,
    });
  } catch (error) {
    sendPlayersError(res, error, 'get the leaders', leftGame(session, gameID));
  }
});

export default router;
