/**
 * Real-tier client setup. Each test file connects its own MCP client to the run's headless game: over HTTP to
 * the launcher's MCP Server, or over stdio to a source MCP Server child that closes before the next file.
 */
import { afterAll, beforeAll } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  connectMcp, realTierRun, verifyBridgePairing, verifyGame,
  type GameEvent, type McpConnection, type RealTierRun,
} from '../../scripts/tests/real-tier-mcp.js';

process.env.NODE_ENV = 'test';

const run: RealTierRun = realTierRun();
const gameId = process.env.VD_REAL_GAME_ID;
const prefix = process.env.VD_REAL_GAME_PREFIX;
let connection: McpConnection | undefined;
let mcpClient: Client;
let gameEvents: GameEvent[] = [];

beforeAll(async () => {
  if (!gameId || !prefix) throw new Error('The real-tier global setup did not record the test game');
  connection = await connectMcp(run, 'real-tier-test', 180_000, gameId);
  mcpClient = connection.client;
  gameEvents = connection.events;
  await verifyGame(connection, prefix);
  await verifyBridgePairing(run);
});

afterAll(async () => {
  await connection?.close();
});

export { mcpClient, gameEvents, run, prefix };
