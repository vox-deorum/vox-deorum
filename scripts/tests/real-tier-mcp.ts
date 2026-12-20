/**
 * Shared real-tier helpers: this run's private endpoints, MCP clients over HTTP or stdio that wait for
 * the game, and identity checks against the live game and the Bridge Service.
 */
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import * as z from 'zod';

const root = resolve(import.meta.dirname, '../..');
const loopback = /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/;

/** The endpoints the isolated launcher published for this run, checked against the environment it gave Vitest. */
export interface RealTierRun {
  dir: string;
  transport: 'http' | 'stdio';
  bridge: string;
  /** The launcher's MCP HTTP service; absent for the stdio suite. */
  mcp?: string;
  gamepipe: string;
  gameTcpPort: number;
  pauseMutex: string;
  eventPipe: string;
}

/** One game event notification from the MCP Server. */
export interface GameEvent {
  event: string;
  playerID: number;
  turn: number;
  latestID: number;
  data: Record<string, unknown>;
}

const gameEventNotification = z.object({
  method: z.literal('vox-deorum/game-event'),
  params: z.object({
    event: z.string(), playerID: z.number(), turn: z.number(), latestID: z.number(),
    data: z.record(z.string(), z.unknown()),
  }),
});

/**
 * Read this run's discovery. Outside a real-tier run this throws instead of falling back to configured
 * or default ports.
 */
export function realTierRun(): RealTierRun {
  const dir = process.env.VD_ISOLATED_RUN_DIR;
  const transport = process.env.VD_REAL_TEST_TRANSPORT;
  if (!dir || !process.env.VD_ISOLATED_JOB || (transport !== 'http' && transport !== 'stdio')) {
    throw new Error('Real-tier tests run only through their npm scripts, such as npm run test:real -w mcp-server, ' +
      'which start a private headless game. They never connect to configured or default ports.');
  }
  const endpoints = JSON.parse(readFileSync(join(dir, 'endpoints.json'), 'utf8'));
  const problems: string[] = [];
  /** Record a mismatch between discovery and this run's environment. */
  const check = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  check(loopback.test(endpoints.bridge) && endpoints.bridge === process.env.BRIDGE_SERVICE_URL, 'bridge');
  if (transport === 'http') {
    check(loopback.test(endpoints.mcp?.replace(/\/mcp$/, '')) && endpoints.mcp.endsWith('/mcp') &&
      endpoints.mcp === process.env.MCP_ENDPOINT, 'mcp');
  } else {
    check(endpoints.mcp === undefined, 'mcp (the stdio suite has no MCP HTTP service)');
  }
  check(/^vd-[a-f0-9]{32}$/.test(endpoints.gamepipe) && endpoints.gamepipe === process.env.gamepipe_ID, 'gamepipe');
  check(Number.isInteger(endpoints.gameTcpPort) && String(endpoints.gameTcpPort) === process.env.gamepipe_TCP_PORT, 'gameTcpPort');
  check(endpoints.pauseMutex === `TurnByTurn_${endpoints.gamepipe}` &&
    endpoints.pauseMutex === process.env.VOX_DEORUM_PAUSE_MUTEX_NAME, 'pauseMutex');
  check(endpoints.eventPipe === `events_${endpoints.gamepipe}` && endpoints.eventPipe === process.env.EVENTPIPE_NAME, 'eventPipe');
  if (problems.length) throw new Error(`Invalid real-tier discovery in ${dir}: ${problems.join(', ')}`);
  return { dir, transport, ...endpoints };
}

/** Poll until a value is ready, failing with the label after the deadline. */
export async function waitFor<T>(label: string, timeoutMs: number, poll: () => T | undefined | Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await poll();
    if (value !== undefined && value !== false) return value;
    if (Date.now() > deadline) throw new Error(`Timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${label}`);
    await delay(250);
  }
}

/** Call the discovered Bridge Service with a bounded request and return its successful result. */
export async function bridgeRequest(run: RealTierRun, path: string, method = 'GET', body?: unknown): Promise<any> {
  const response = await fetch(run.bridge + path, {
    method, redirect: 'error', signal: AbortSignal.timeout(30_000),
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json() as { success?: boolean; result?: unknown; error?: unknown };
  if (!response.ok || payload.success !== true) throw new Error(`Bridge ${method} ${path} failed: ${JSON.stringify(payload)}`);
  return payload.result;
}

/** Check that the Bridge Service is connected to this run's game over its private pipe, port, mutex and event pipe. */
export async function verifyBridgePairing(run: RealTierRun): Promise<void> {
  const stats = await bridgeRequest(run, '/stats');
  const expected = {
    connected: true, instance: run.gamepipe, pauseMutex: run.pauseMutex, remotePort: run.gameTcpPort, eventPipe: run.eventPipe,
  };
  const actual = {
    connected: stats.dll?.connected, instance: stats.dll?.instance, pauseMutex: stats.dll?.pauseMutex,
    remotePort: stats.dll?.remotePort, eventPipe: stats.eventPipe?.pipeName,
  };
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`The Bridge Service is not paired with this run's game: ${JSON.stringify(actual)}`);
  }
}

/** A connected MCP client bound to the test game. */
export interface McpConnection {
  client: Client;
  /** Every game event notification received since connecting, in order. */
  events: GameEvent[];
  gameId: string;
  /** Close the client and, for stdio, wait until its MCP Server process has exited. */
  close(): Promise<void>;
}

/** Wait for a process to exit, polling its PID. */
async function waitForExit(pid: number, timeoutMs: number): Promise<void> {
  await waitFor(`MCP Server process ${pid} to exit`, timeoutMs, () => {
    try {
      process.kill(pid, 0);
      return undefined;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true;
      throw error;
    }
  });
}

/**
 * Connect an MCP client over this run's transport and wait for GameSwitched. Over stdio the client starts its
 * own source MCP Server, which connects to the run's Bridge Service and event pipe. With `gameId`, the
 * connection must bind that game.
 */
export async function connectMcp(run: RealTierRun, name: string, timeoutMs: number, gameId?: string): Promise<McpConnection> {
  const events: GameEvent[] = [];
  let disconnected = false;
  const client = new Client({ name, version: '1.0.0' });
  client.onclose = () => { disconnected = true; };
  // Subscribe before connecting, so the replayed GameSwitched cannot be missed.
  client.setNotificationHandler(gameEventNotification, ({ params }) => { events.push(params); });
  let pid: number | null = null;
  if (run.transport === 'http') {
    await client.connect(new StreamableHTTPClientTransport(new URL(run.mcp!)), { timeout: 60_000 });
  } else {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && key !== 'MCP_SHUTDOWN_URL_FILE') env[key] = value;
    }
    env.MCP_TRANSPORT = 'stdio';
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ['--import', 'tsx', join(root, 'mcp-server', 'tests', 'real-source-bootstrap.ts')],
      cwd: join(root, 'mcp-server'),
      env,
    });
    await client.connect(transport, { timeout: 60_000 });
    pid = transport.pid;
  }
  const close = async () => {
    client.onclose = undefined;
    await client.close();
    if (pid !== null) await waitForExit(pid, 10_000);
  };
  try {
    const switched = await waitFor('GameSwitched from the MCP Server', timeoutMs, () => {
      if (disconnected) throw new Error('The MCP client disconnected before the game was ready');
      return events.find(event => event.event === 'GameSwitched');
    });
    const bound = switched.data.gameID;
    if (typeof bound !== 'string' || !/^[A-Za-z0-9-]+$/.test(bound)) throw new Error(`Invalid game ID ${JSON.stringify(bound)}`);
    if (gameId !== undefined && bound !== gameId) throw new Error(`The MCP Server bound game ${bound}, expected ${gameId}`);
    return { client, events, gameId: bound, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/** Run Lua through the lua-executor tool and return its successful result. */
export async function lua(client: Client, script: string, target: 'gameplay' | 'client' = 'gameplay'): Promise<any> {
  const response = await client.callTool({ name: 'lua-executor', arguments: { Script: script, Target: target } });
  const result = response.structuredContent as { Success?: boolean; Result?: unknown } | undefined;
  if (response.isError || result?.Success !== true) throw new Error(`Lua failed: ${JSON.stringify(response)}`);
  return result.Result;
}

/** The live game's identity and state: the GameID MCP saved, the host's launch prefix, the turn and the pause player. */
export interface LiveGame {
  gameId: string;
  prefix: string;
  turn: number;
  pausePlayer: number;
}

/** Read the live game's identity and state through MCP. */
export function liveGame(client: Client): Promise<LiveGame> {
  return lua(client, `
    local gameId = ""
    for row in Modding.OpenSaveData().Query("SELECT Value FROM Deorum WHERE Key = 'GameID'") do gameId = row.Value end
    return { gameId = gameId, prefix = VoxDeorumHost, turn = Game.GetGameTurn(), pausePlayer = Game.GetPausePlayer() }
  `, 'client');
}

/** Check that the connection's game is this run's StandaloneHost game. */
export async function verifyGame(connection: McpConnection, prefix: string): Promise<LiveGame> {
  const live = await liveGame(connection.client);
  if (live.gameId !== connection.gameId || live.prefix !== prefix) {
    throw new Error(`The live game ${JSON.stringify(live)} is not the test game ${connection.gameId} (${prefix})`);
  }
  return live;
}
