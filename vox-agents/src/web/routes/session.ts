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
import { config, getConfigsDir } from '../../agents/config/load.js';
import fs from 'fs/promises';
import path from 'path';
import type {
  SessionStatusResponse,
  SessionConfigEntry,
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
  PlayersReport
} from '../../types/api.js';
import { mcpClient } from '../../agents/mcp/mcp-client.js';
import { unwrapMcpResponse } from '../../agents/mcp/mcp-response.js';

const logger = createLogger('webui:session-routes');
const warnedLegacyGameModeFiles = new Set<string>();

type SessionConfigPayload = SessionConfig & Partial<Pick<SessionConfigEntry, 'filename' | 'updatedAt'>>;

/** Returns global LLM definitions stripped to the fields needed for model display and resolution. */
function sanitizedGlobalLlms(): Record<string, Model | string> {
  return Object.fromEntries(Object.entries(config.llms).map(([name, definition]) => [
    name,
    typeof definition === 'string'
      ? definition
      : { provider: definition.provider, name: definition.name },
  ]));
}

/** Reports whether a request value is one of the supported launch modes. */
function isGameMode(value: unknown): value is NonNullable<StartSessionRequest['gameMode']> {
  return value === 'start' || value === 'load' || value === 'wait';
}

/** Removes launch-time and API-only fields before a config is run or persisted. */
function cleanSessionConfig(config: SessionConfigPayload): SessionConfig {
  const {
    gameMode: _gameMode,
    filename: _filename,
    updatedAt: _updatedAt,
    ...cleaned
  } = config;
  return cleaned;
}

/** Removes a legacy saved launch mode and warns once for each affected configuration file. */
function cleanListedSessionConfig(config: StrategistSessionConfig, filename: string): StrategistSessionConfig {
  const { gameMode: _gameMode, ...cleaned } = config;
  if (Object.hasOwn(config, 'gameMode') && !warnedLegacyGameModeFiles.has(filename)) {
    warnedLegacyGameModeFiles.add(filename);
    logger.warn(`Ignoring legacy gameMode in ${filename}; choose the launch mode when starting the session.`);
  }
  return cleaned;
}

/** Turns a requested config name into a safe file name with a .json extension. */
function configFileName(name: string): string {
  const sanitized = name.replace(/[/\\:*?"<>|]/g, '_');
  return sanitized.endsWith('.json') ? sanitized : `${sanitized}.json`;
}

/**
 * Create session management routes.
 */
export function createSessionRoutes(): Router {
  const router = Router();

  /**
   * GET /api/session/status
   * Get the current session status.
   */
  router.get('/status', (_req: Request, res: Response<SessionStatusResponse | ErrorResponse>) => {
    try {
      const session = sessionRegistry.getActive();

      const response: SessionStatusResponse = {
        active: !!session,
        session: session?.getStatus()
      };
      res.json(response);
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
      const configDir = getConfigsDir();

      // Check if configs directory exists
      try {
        await fs.access(configDir);
      } catch {
        const response: SessionConfigsResponse = { configs: [], globalLlms: sanitizedGlobalLlms() };
        res.json(response);
        return;
      }

      const files = await fs.readdir(configDir);

      // Filter and parse JSON config files
      const configs = (await Promise.all(
        files
          .filter(f => f.endsWith('.json') && !f.endsWith('.seating.json'))
          .map(async filename => {
            try {
              const filePath = path.join(configDir, filename);
              const [content, stats] = await Promise.all([fs.readFile(filePath, 'utf-8'), fs.stat(filePath)]);
              const config = JSON.parse(content) as SessionConfig;
              if (config.type !== undefined && config.type !== 'strategist') return undefined;
              if (!('llmPlayers' in config) || typeof config.llmPlayers !== 'object') return undefined;
              const strategistConfig = cleanListedSessionConfig(config as StrategistSessionConfig, filename);
              return {
                ...strategistConfig,
                name: filename.replace('.json', ''),
                type: 'strategist',
                filename,
                updatedAt: stats.mtime.toISOString(),
              } satisfies SessionConfigEntry;
            } catch (error) {
              logger.warn(`Failed to parse config file ${filename}:`, error);
              return undefined;
            }
          })
      )).filter((entry): entry is SessionConfigEntry => entry !== undefined)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

      const response: SessionConfigsResponse = { configs, globalLlms: sanitizedGlobalLlms() };
      res.json(response);
    } catch (error) {
      logger.error('Failed to list configs', { error });
      sendError(res, 500, 'Failed to list configurations');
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

    if (!isGameMode(gameMode)) {
      sendError(res, 400, 'gameMode must be start, load, or wait');
      return;
    }

    if (sessionRegistry.hasActiveSession()) {
      sendError(res, 400, 'A session is already active');
      return;
    }

    try {
      const config = { ...cleanSessionConfig(requestedConfig as SessionConfigPayload), gameMode };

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
      runStrategistLoop({
        config: strategistConfig,
        maxRepetitions,
        stopAfterCurrentCycle: isAutoRepetition && cycleEnabled,
      }).catch(error => {
        logger.error('Strategist loop failed', { error });
      });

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
    const { filename, config } = req.body;

    if (!filename) {
      sendError(res, 400, 'Filename required');
      return;
    }

    if (!config) {
      sendError(res, 400, 'Config object required');
      return;
    }

    const configToSave = cleanSessionConfig(config as SessionConfigPayload);

    const finalFilename = configFileName(filename);

    try {
      const configDir = getConfigsDir();
      await fs.mkdir(configDir, { recursive: true });

      if (!configToSave.type) {
        configToSave.type = 'strategist';
      }

      if (configToSave.type === 'strategist') {
        const strategistConfig = configToSave as StrategistSessionConfig;
        if (!strategistConfig.llmPlayers || typeof strategistConfig.llmPlayers !== 'object') {
          sendError(res, 400, 'Strategist config must include llmPlayers configuration');
          return;
        }
      }

      configToSave.name = finalFilename.replace('.json', '');

      const configPath = path.join(configDir, finalFilename);
      await fs.writeFile(configPath, JSON.stringify(configToSave, null, 2), 'utf-8');

      logger.info(`Saved configuration to ${finalFilename}`);

      const response: SaveSessionConfigResponse = {
        success: true,
        filename: finalFilename,
        path: configPath
      };
      res.json(response);
    } catch (error) {
      logger.error('Failed to save config', { error });
      sendError(res, 500, `Failed to save configuration: ${errorMessage(error)}`);
    }
  });

  /**
   * DELETE /api/session/config/:filename
   * Delete a saved configuration file.
   */
  router.delete('/config/:filename', async (req: Request<{ filename: string }>, res: Response<DeleteSessionConfigResponse | ErrorResponse>) => {
    const { filename } = req.params;

    const finalFilename = configFileName(filename);

    try {
      const configDir = getConfigsDir();
      const configPath = path.join(configDir, finalFilename);

      try {
        await fs.access(configPath);
      } catch {
        sendError(res, 404, `Config file not found: ${finalFilename}`);
        return;
      }

      await fs.unlink(configPath);

      logger.info(`Deleted configuration file: ${finalFilename}`);

      const response: DeleteSessionConfigResponse = {
        success: true,
        message: `Configuration ${finalFilename} deleted successfully`
      };
      res.json(response);
    } catch (error) {
      logger.error('Failed to delete config', { error });
      sendError(res, 500, `Failed to delete configuration: ${errorMessage(error)}`);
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

      const response: StopSessionResponse = {
        success: true,
        message: 'Session stopped successfully'
      };
      res.json(response);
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

        const response = {
          success: true,
          message: `Session ${action.done} successfully`,
          paused: session.isPaused()
        };
        res.json(response);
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

      let playersData = unwrapMcpResponse(result, 'get-players');
      playersData = splitReportTurn((playersData.Result ?? playersData) as Record<string, unknown>).report;

      const players = Object.fromEntries(Object.entries(playersData as PlayersReport).filter(([, data]) => typeof data === 'object' && data !== null && data.IsMajor === true)) as PlayersReport;

      const assignments = session.getPlayerAssignments();

      const response: PlayersSummaryResponse = {
        players,
        assignments
      };
      res.json(response);
    } catch (error) {
      if (hasReportErrorCode(errorMessage(error), noPictureErrorCode)) {
        sendError(res, 409, 'Game not loaded yet');
        return;
      }
      logger.error('Failed to get players summary', { error });
      sendError(res, 500, `Failed to get players summary: ${errorMessage(error)}`);
    }
  });

  return router;
}

export default createSessionRoutes();
