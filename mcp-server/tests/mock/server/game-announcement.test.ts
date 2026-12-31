/** Verify that every HTTP client learns which game is loaded, whenever it connects. */
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as z from 'zod';
import { bridgeManager, gameDatabase, knowledgeManager } from '../../../src/server.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappingTables } from '../../../src/database/manager.js';
import { config } from '../../../src/utils/config.js';
import { isolateExternalManagers, readPublishedUrl } from '../../fixtures/server-process.js';

const gameEvent = z.object({
  method: z.literal('vox-deorum/game-event'),
  params: z.object({ event: z.string(), turn: z.number(), data: z.record(z.string(), z.unknown()) }),
});
type Notice = z.infer<typeof gameEvent>['params'];

const previous = {
  transport: { ...config.transport },
  databasePath: (knowledgeManager as any).config.databasePath,
  eventPipe: config.bridgeService.eventPipe.enabled,
  shutdownFile: process.env.MCP_SHUTDOWN_URL_FILE,
};
let directory: string;
let endpoint: URL;
let closeServer: () => Promise<void>;
let restoreManagers: () => void;
let game: { gameId: string; turn: number; activePlayerId: number };
const open: Array<() => Promise<void>> = [];

/** Deliver a DLL status event to the server's own knowledge manager. */
function dllStatus(connected: boolean): Promise<void> {
  return (knowledgeManager as any).receive({ type: 'dll_status', payload: { connected } });
}

/** Connect a client over HTTP, optionally holding back the event stream that carries its notices. */
async function connect(streamOpens: Promise<void> = Promise.resolve()) {
  const notices: Notice[] = [];
  let opened!: () => void;
  const listening = new Promise<void>(resolve => { opened = resolve; });
  const client = new Client({ name: 'announcement-client', version: '1.0.0' });
  client.setNotificationHandler(gameEvent, ({ params }) => { notices.push(params); });
  const transport = new StreamableHTTPClientTransport(endpoint, {
    fetch: async (url, init) => {
      if (init?.method !== 'GET') return fetch(url, init);
      await streamOpens;
      const response = await fetch(url, init);
      opened();
      return response;
    },
  });
  await client.connect(transport);
  let closed = false;
  /** End the session as Vox Agents does when a strategist session stops. */
  const close = async () => {
    if (closed) return;
    closed = true;
    await transport.terminateSession();
    await client.close();
  };
  open.push(close);
  return { notices, listening, close };
}

/** The games a client was told about, in order. */
const games = (notices: Notice[]) => notices.filter(n => n.event === 'GameSwitched').map(n => n.data.gameID);

/** Wait past the delay after which the server announces the game to a listening client. */
const settle = () => new Promise(resolve => setTimeout(resolve, 1300));

beforeAll(async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'mcp-announcement-'));
  restoreManagers = await isolateExternalManagers();
  Object.assign(config.transport, { type: 'http', host: '127.0.0.1', port: 0 });
  config.bridgeService.eventPipe.enabled = false;
  process.env.MCP_SHUTDOWN_URL_FILE = path.join(directory, 'shutdown-url.txt');
  (knowledgeManager as any).config.databasePath = directory;
  // Import after setting the file path because the HTTP module snapshots it.
  const { startHttpServer } = await import('../../../src/http.js');
  closeServer = await startHttpServer(false);
  endpoint = new URL((await readPublishedUrl(process.env.MCP_SHUTDOWN_URL_FILE)).replace(/\/shutdown$/, '/mcp'));
});

beforeEach(() => {
  game = { gameId: 'game-one', turn: 10, activePlayerId: 1 };
  vi.spyOn(bridgeManager, 'dllConnected', 'get').mockReturnValue(true);
  vi.spyOn(gameDatabase, 'reloadMappings').mockResolvedValue(undefined as any);
  vi.spyOn(LuaFunction.prototype, 'register').mockResolvedValue(true);
  vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async function (this: LuaFunction) {
    if (this.name === 'getTableChecksums') {
      return { success: true, result: { tables: Object.fromEntries(enumMappingTables.map(([table]) => [table, { Count: 1, Checksum: 1 }])) } };
    }
    if (this.name === 'syncGameIdentity') return { success: true, result: { ...game } };
    return { success: false };
  });
});

afterEach(async () => {
  await dllStatus(false);
  await Promise.all(open.splice(0).map(close => close()));
  vi.restoreAllMocks();
});

afterAll(async () => {
  await closeServer();
  restoreManagers();
  Object.assign(config.transport, previous.transport);
  (knowledgeManager as any).config.databasePath = previous.databasePath;
  config.bridgeService.eventPipe.enabled = previous.eventPipe;
  if (previous.shutdownFile === undefined) delete process.env.MCP_SHUTDOWN_URL_FILE;
  else process.env.MCP_SHUTDOWN_URL_FILE = previous.shutdownFile;
  await rm(directory, { recursive: true, force: true });
});

it('names the game to a session started after another one stopped, when the same save loads again', async () => {
  const first = await connect();
  await first.listening;
  await dllStatus(true);
  await vi.waitFor(() => expect(games(first.notices)).toEqual(['game-one']));
  await first.close();
  await dllStatus(false);

  const second = await connect();
  await second.listening;
  await dllStatus(true);
  await settle();
  expect(second.notices.map(n => n.event)).toEqual(['GameSwitched', 'DLLConnected']);
  expect(second.notices[0]).toMatchObject({ turn: 10, data: { gameID: 'game-one' } });
  expect(second.notices[0]!.data.Timeline).toBe(second.notices[1]!.data.Timeline);
});

it('names a game that is already loaded when the client connects', async () => {
  await dllStatus(true);
  const { notices } = await connect();
  await vi.waitFor(() => expect(games(notices)).toEqual(['game-one']), { timeout: 3000 });
});

it('names a game verified before the client could listen, however long its stream takes to open', async () => {
  await dllStatus(true);
  await dllStatus(false);
  let openStream!: () => void;
  const { notices } = await connect(new Promise<void>(resolve => { openStream = resolve; }));
  // The server drops notices sent now, because the client has no event stream yet.
  await dllStatus(true);
  await settle();
  openStream();
  await vi.waitFor(() => expect(games(notices)).toEqual(['game-one']), { timeout: 3000 });
  expect(notices[0]!.data.Timeline).toBe((await knowledgeManager.reportTimeline())!.timeline);
});

it('does not repeat a game after the client was told and the save loads again', async () => {
  const { notices, listening } = await connect();
  await listening;
  await dllStatus(true);
  await dllStatus(false);
  await settle();
  await dllStatus(true);
  await vi.waitFor(() => expect(notices.map(n => n.event)).toEqual(['GameSwitched', 'DLLConnected', 'DLLDisconnected', 'DLLConnected']));
});

it('never names a game that was replaced before the new client was told', async () => {
  await dllStatus(true);
  const { notices, listening } = await connect();
  await listening;
  await dllStatus(false);
  game = { gameId: 'game-two', turn: 20, activePlayerId: 1 };
  await dllStatus(true);
  await settle();
  expect(games(notices)).toEqual(['game-two']);
});
