/**
 * @module web/routes/session
 *
 * API routes for game session management.
 * Provides endpoints for starting, stopping, and monitoring game sessions.
 */

import { hasReportErrorCode, noPictureErrorCode, splitReportTurn } from "../../../../mcp-server/dist/tools/knowledge/report-wire.js";
import { Router, Request, Response } from 'express';
import { sessionRegistry } from '../../agents/runtime/session-registry.js';
import { runStrategistLoop } from '../../strategist/session/loop.js';
import { resolveMaxRepetitions } from '../../strategist/session/repetition.js';
import { retentionProblem } from '../../game/retention.js';
import { tacticalInferenceProblem } from '../../game/game-settings.js';
import { Model, SessionConfig, StrategistSessionConfig } from '../../types/config.js';
import { createLogger } from '../../utils/logger.js';
import { errorMessage } from '../../utils/errors.js';
import { sendError } from '../http-utils.js';
import { config } from '../../agents/config/load.js';
import { voxCivilization } from '../../game/vox-civilization.js';
import { listMaps } from '../../game/map-options.js';
import { cleanSessionConfig, deleteSetup, isSameSetup, loadSetups, savedSetups, saveSetup, SetupError } from '../../strategist/session/setups.js';
import type {
  SessionStatusResponse,
  SessionConfigsResponse,
  StartSessionRequest,
  StartSessionResponse,
  SaveSessionConfigRequest,
  SaveSessionConfigResponse,
  DeleteSessionConfigResponse,
  StopSessionResponse,
  PauseSessionResponse,
  ResumeSessionResponse,
  PlayersSummaryResponse,
  ErrorResponse,
  PlayersReport,
  MapOptionsResponse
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

const router = Router();

/** Why the last started session ended on its own, until the next start. */
let lastFailure: string | undefined;

/** The setup whose games are being played, including between two of them. */
let runningSetup: string | undefined;

/** Refuse to rename or delete a setup in use: its games and seating cycle go on under its name. */
function checkNotInUse(name: string): void {
  const inUse = [runningSetup, sessionRegistry.getActive()?.getStatus().config?.name];
  if (inUse.some(used => used && isSameSetup(used, name))) {
    throw new SetupError(409, 'This setup is being played. Stop the game before you rename or delete the setup.');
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
 * GET /api/session/maps
 * List the map scripts a new game can use.
 */
router.get('/maps', async (_req: Request, res: Response<MapOptionsResponse | ErrorResponse>) => {
  try {
    res.json({ maps: await listMaps() });
  } catch (error) {
    logger.error('Failed to list maps', { error });
    sendError(res, 500, 'Failed to list maps');
  }
});

/**
 * POST /api/session/start
 * Start a new game session with the specified configuration.
 */
router.post('/start', async (req: Request<object, object, StartSessionRequest>, res: Response<StartSessionResponse | ErrorResponse>) => {
  const { config: requestedConfig, gameMode = 'start' } = req.body;

  if (!requestedConfig) {
    sendError(res, 400, 'Config object required');
    return;
  }

  if (!['start', 'load', 'wait'].includes(gameMode)) {
    sendError(res, 400, 'gameMode must be start, load, or wait');
    return;
  }

  if (sessionRegistry.hasActiveSession()) {
    sendError(res, 400, 'A session is already active');
    return;
  }

  try {
    const config = { ...cleanSessionConfig(requestedConfig), gameMode };

    if (!config.type) {
      config.type = 'strategist';
    }

    const strategistConfig = config as StrategistSessionConfig;

    if (!strategistConfig.llmPlayers || typeof strategistConfig.llmPlayers !== 'object') {
      sendError(res, 400, 'Config must include llmPlayers configuration');
      return;
    }

    // The dashboard always starts desktop Civ V.
    const hostError = retentionProblem(strategistConfig, false) ?? tacticalInferenceProblem(strategistConfig);
    if (hostError) {
      sendError(res, 400, hostError);
      return;
    }

    // A new game cannot start in an open Civ V, and joining the game there would replace its setup.
    if (gameMode === 'start' && await voxCivilization.isOpen()) {
      sendError(res, 409, 'Civilization V is already open. Close it before you start a new game from a setup.');
      return;
    }

    const { maxRepetitions, cycleEnabled, isAutoRepetition } = resolveMaxRepetitions(strategistConfig);

    if (process.env.VD_LAUNCH_MODE) {
      const { ensureDesktop } = await import('../../agents/runtime/services.js');
      await ensureDesktop();
      if (sessionRegistry.hasActiveSession()) {
        sendError(res, 400, 'A session is already active');
        return;
      }
    }

    // Kick off the loop in the background — sessions appear in
    // `sessionRegistry` as the loop creates them (the session lifecycle
    // self-registers/unregisters), so the client polls `/api/session/status`.
    lastFailure = undefined;
    runningSetup = strategistConfig.name;
    runStrategistLoop({
      config: strategistConfig,
      maxRepetitions,
      stopAfterCurrentCycle: isAutoRepetition && cycleEnabled,
      setups: savedSetups,
    }).catch(error => {
      logger.error('Strategist loop failed', { error });
      lastFailure = errorMessage(error);
    }).finally(() => { runningSetup = undefined; });

    res.json({});
  } catch (error) {
    logger.error('Failed to start session', { error });
    sendError(res, 500, `Failed to start session: ${errorMessage(error)}`);
  }
});

/**
 * POST /api/session/save
 * Save a session configuration to a local file.
 */
router.post('/save', async (req: Request<object, object, SaveSessionConfigRequest>, res: Response<SaveSessionConfigResponse | ErrorResponse>) => {
  const { filename, config, previousName } = req.body;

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
    const saved = await saveSetup(filename, configToSave, previousName);
    logger.info(`Saved configuration to ${saved.filename}`);
    res.json({ success: true, ...saved });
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
 * Stop the currently active session.
 */
router.post('/stop', async (_req: Request, res: Response<StopSessionResponse | ErrorResponse>) => {
  const session = sessionRegistry.getActive();

  if (!session) {
    sendError(res, 404, 'No active session');
    return;
  }

  try {
    logger.info(`Stopping session ${session.id}`);

    await session.stop();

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

/**
 * GET /api/session/players-summary
 *
 * Get summary of all major players in the active session
 */
router.get('/players-summary', async (_req: Request, res: Response<PlayersSummaryResponse | ErrorResponse>) => {
  const session = sessionRegistry.getActive();

  if (!session) {
    sendError(res, 404, 'No active session');
    return;
  }

  // The turn is only known once the MCP server has loaded a game, so skip the call until then
  if (session.getTurn() === undefined) {
    sendError(res, 409, 'Game not loaded yet');
    return;
  }

  try {
    const result = await mcpClient.callTool('get-players', {});

    const playersData = splitReportTurn(unwrapMcpResponse(result, 'get-players')).report;

    const players = Object.fromEntries(Object.entries(playersData as PlayersReport).filter(([, data]) => typeof data === 'object' && data !== null && data.IsMajor === true)) as PlayersReport;

    const assignments = session.getPlayerAssignments();

    res.json({
      players,
      assignments
    });
  } catch (error) {
    if (hasReportErrorCode(errorMessage(error), noPictureErrorCode)) {
      sendError(res, 409, 'Game not loaded yet');
      return;
    }
    logger.error('Failed to get players summary', { error });
    sendError(res, 500, `Failed to get players summary: ${errorMessage(error)}`);
  }
});

export default router;
