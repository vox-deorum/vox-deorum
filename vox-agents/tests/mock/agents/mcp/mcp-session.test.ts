/** Exercise Vox Agents session cleanup against the real HTTP server and SDK transports. */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../../../../src/agents/config/load.js';
import { MCPClient, type GameEventNotification } from '../../../../src/agents/mcp/mcp-client.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { config as serverConfig } from '../../../../../mcp-server/src/utils/config.js';
import { MCPServer } from '../../../../../mcp-server/src/server.js';
import { isolateExternalManagers, readPublishedUrl } from '../../../../../mcp-server/tests/fixtures/server-process.js';

describe('MCP HTTP session lifecycle', () => {
  const clients: MCPClient[] = [];
  const previousTransport = config.mcpServer.transport;
  const previousServerTransport = serverConfig.transport;
  const previousEventPipe = serverConfig.bridgeService.eventPipe;
  const previousShutdownFile = process.env.MCP_SHUTDOWN_URL_FILE;
  let tempDirectory: string;
  let restoreManagers: (() => void) | undefined;
  let stopServer: (() => Promise<void>) | undefined;
  let server: MCPServer;
  let latestID = 0;

  beforeAll(async () => {
    // Use an OS-assigned loopback port and no game, databases or Bridge Service.
    vi.stubEnv('NODE_ENV', 'test');
    restoreManagers = await isolateExternalManagers();
    tempDirectory = await mkdtemp(path.join(os.tmpdir(), 'mcp-session-'));
    const shutdownFile = path.join(tempDirectory, 'shutdown-url.txt');
    process.env.MCP_SHUTDOWN_URL_FILE = shutdownFile;
    serverConfig.transport = { type: 'http', host: '127.0.0.1', port: 0 };
    serverConfig.bridgeService.eventPipe = { enabled: false, name: 'unused' };
    const { startHttpServer } = await import('../../../../../mcp-server/src/http.js');
    stopServer = await startHttpServer(false);
    server = MCPServer.getInstance();
    const shutdownUrl = await readPublishedUrl(shutdownFile);
    config.mcpServer.transport = { type: 'http', endpoint: shutdownUrl.replace(/\/shutdown$/, '/mcp') };
  });

  afterEach(async () => {
    await Promise.all(clients.splice(0).map(client => client.disconnect()));
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await stopServer?.();
    restoreManagers?.();
    config.mcpServer.transport = previousTransport;
    serverConfig.transport = previousServerTransport;
    serverConfig.bridgeService.eventPipe = previousEventPipe;
    if (previousShutdownFile === undefined) delete process.env.MCP_SHUTDOWN_URL_FILE;
    else process.env.MCP_SHUTDOWN_URL_FILE = previousShutdownFile;
    if (tempDirectory) await rm(tempDirectory, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  /** Track the events delivered through the real client's notification handler. */
  function createClient() {
    const client = new MCPClient();
    clients.push(client);
    const received: GameEventNotification[] = [];
    client.onNotification(event => received.push(event));
    return { client, received };
  }

  /** Wait for the asynchronous GET streams to open using a probe notification. */
  async function waitForStreams(live: ReturnType<typeof createClient>[]) {
    const probe = ++latestID;
    await vi.waitFor(() => {
      server.sendNotification('PlayerDoneTurn', 0, 1, probe);
      for (const { received } of live) expect(received.some(event => event.latestID === probe)).toBe(true);
    });
  }

  /** Check each broadcast's recipients and deliveries over the live streams. */
  async function expectBroadcast(live: ReturnType<typeof createClient>[], retired: ReturnType<typeof createClient>[] = []) {
    await waitForStreams(live);
    const recipients = vi.spyOn(server, 'sendNotificationTo');
    const eventID = ++latestID;
    const barrierID = ++latestID;
    server.sendNotification('PlayerDoneTurn', 0, 1, eventID);
    server.sendNotification('PlayerDoneTurn', 0, 1, barrierID);
    expect(recipients.mock.calls.filter(call => call[4] === eventID).map(call => call[0]))
      .toEqual([...server.getServers().values()]);
    expect(recipients.mock.calls.filter(call => call[4] === eventID)).toHaveLength(live.length);
    // SSE is ordered. Once the barrier arrives, all deliveries for eventID preceded it.
    await vi.waitFor(() => {
      for (const { received } of live) expect(received.some(event => event.latestID === barrierID)).toBe(true);
    });
    for (const { received } of live) expect(received.filter(event => event.latestID === eventID)).toHaveLength(1);
    for (const { received } of retired) expect(received.filter(event => event.latestID === eventID)).toHaveLength(0);
    recipients.mockRestore();
  }

  it('releases each game session and preserves other clients on a persistent server', async () => {
    const observer = createClient();
    const player = createClient();
    await observer.client.connect();
    const baseline = [...server.getServers().keys()];
    expect(baseline).toHaveLength(1);

    for (let game = 0; game < 15; game++) {
      await player.client.connect();
      expect(server.getServers().size).toBe(2);
      await expectBroadcast([observer, player]);
      await player.client.disconnect();
      expect([...server.getServers().keys()]).toEqual(baseline);
      await expectBroadcast([observer], [player]);
    }

    await player.client.connect();
    await waitForStreams([observer, player]);
    const oldSession = [...server.getServers().keys()].find(id => !baseline.includes(id));
    // Drive the transport's recovery callback while the old session still exists on the server.
    player.client['transport'].onerror?.(new Error('Simulated transport error'));
    // The SDK callback starts recovery asynchronously and does not return its promise.
    await vi.waitFor(() => expect(player.client.connected).toBe(true));
    expect(server.getServers().size).toBe(2);
    expect(server.getServers().has(oldSession!)).toBe(false);
    expect(server.getServers().has(baseline[0])).toBe(true);
    await expectBroadcast([observer, player]);

    await player.client.disconnect();
    expect([...server.getServers().keys()]).toEqual(baseline);
    await observer.client.disconnect();
    expect(server.getServers().size).toBe(0);
  }, 30000);

  it('still disconnects locally when the server is already unavailable', async () => {
    const player = createClient();
    await player.client.connect();
    await waitForStreams([player]);
    const transport = player.client['transport'] as StreamableHTTPClientTransport;
    const terminate = vi.spyOn(transport, 'terminateSession');
    const close = vi.spyOn(transport, 'close');
    // The listener and its sockets close synchronously before shutdown awaits manager cleanup.
    const stopping = stopServer!();
    await expect(player.client.disconnect()).resolves.toBeUndefined();
    await stopping;
    stopServer = undefined;
    expect(terminate).toHaveBeenCalledOnce();
    await expect(terminate.mock.results[0].value).rejects.toThrow();
    expect(close).toHaveBeenCalledOnce();
    expect(player.client['transport']).not.toBe(transport);
    expect(player.client.connected).toBe(false);
    await expect(player.client.disconnect()).resolves.toBeUndefined();
  });
});
