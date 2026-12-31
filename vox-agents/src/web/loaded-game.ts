/**
 * @module web/loaded-game
 *
 * Shared checks for routes that read the game being played: whether it is loaded, whether the session
 * has moved on to another one, and which players the person has met.
 */

import type { Response } from 'express';
import { hasReportErrorCode, noPictureErrorCode, splitReportTurn } from '../../../mcp-server/dist/tools/knowledge/report-wire.js';
import { mcpClient } from '../agents/mcp/mcp-client.js';
import { unwrapMcpResponse } from '../agents/mcp/mcp-response.js';
import { sessionRegistry } from '../agents/runtime/session-registry.js';
import type { VoxSession } from '../agents/runtime/vox-session.js';
import type { ErrorResponse, PlayersReport } from '../types/api.js';
import { errorMessage } from '../utils/errors.js';
import { createLogger } from '../utils/logger.js';
import { sendError } from './http-utils.js';

const logger = createLogger('webui:loaded-game');

/** How get-players describes a major civilization the viewer has not met. */
export const unmetMajorEntry = 'Unmet Major Civilization';

/** Read the recorded players report, as one player sees it or without fog of war. */
export async function readPlayers(viewerID?: number): Promise<PlayersReport> {
  const result = await mcpClient.callTool('get-players', viewerID === undefined ? {} : { PlayerID: viewerID });
  return splitReportTurn(unwrapMcpResponse(result, 'get-players')).report as PlayersReport;
}

/** Return the active session and its game once that is loaded, or answer 404 or 409 and return undefined. */
export function requireLoadedGame(res: Response<ErrorResponse>): { session: VoxSession, gameID: string, turn: number } | undefined {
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

/** Whether the session ended or left this game, so that what was read meanwhile can belong to another one. */
export function leftGame(session: VoxSession, gameID: string): boolean {
  return sessionRegistry.getActive() !== session || session.switching || session.getStatus().gameID !== gameID;
}

/** Answer a failed players read: 409 before the first turn is recorded or after a switch, else a server error. */
export function sendPlayersError(res: Response<ErrorResponse>, error: unknown, action: string, left: boolean): void {
  if (left || hasReportErrorCode(errorMessage(error), noPictureErrorCode)) {
    sendError(res, 409, 'Game not loaded yet');
    return;
  }
  logger.error(`Failed to ${action}`, { error });
  sendError(res, 500, `Failed to ${action}: ${errorMessage(error)}`);
}
