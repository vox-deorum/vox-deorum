/**
 * @module tests/mock/web/server
 *
 * Supertest coverage for the complete web server. The shared MCP client mock keeps
 * the test in-process while preserving the same route wiring used in production.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { testServer } from '../../../../scripts/tests/loopback-server.js';
import fs from 'fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';

// Replace the singleton imported by web route modules with the shared MCP mock.
vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

// Keep the real chat turn runner, but let a test stand in for one successful stream.
vi.mock('../../../src/web/chat/turn.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/web/chat/turn.js')>();
  return { ...actual, runChatTurn: vi.fn(actual.runChatTurn) };
});

import { app, getWebServerUrl, shutdownWebServer, startWebServer } from '../../../src/web/server.js';
import { runChatTurn } from '../../../src/web/chat/turn.js';
import config from '../../../src/agents/config/load.js';
import { installMockMcpClient } from '../../helpers/mock-mcp-client.js';
import { NewspaperApplication } from '../../../src/newspaper/application.js';
import { createNewspaperBundle } from '../../helpers/newspaper-fixtures.js';
import { deferred } from '../../helpers/deferred.js';
import { ReplaySession } from '../../../src/newspaper/replay/session.js';
import { processManager } from '../../../src/agents/runtime/process-manager.js';

const portal = testServer(app);

/** A fake listening server whose address reports the port it was asked to bind. */
function fakeServer(port: number) {
  return Object.assign(new EventEmitter(), {
    address: () => ({ address: '127.0.0.1', port }),
    close: (callback: (error?: Error) => void) => callback(),
    closeAllConnections: vi.fn(),
  });
}

describe('web server', () => {
  let mcp: ReturnType<typeof installMockMcpClient>;
  let shutdownTempDir: string | undefined;
  const originalShutdownUrlFile = process.env.VOX_SHUTDOWN_URL_FILE;

  beforeEach(() => {
    mcp = installMockMcpClient();
  });

  afterEach(async () => {
    await shutdownWebServer();
    if (originalShutdownUrlFile === undefined) {
      delete process.env.VOX_SHUTDOWN_URL_FILE;
    } else {
      process.env.VOX_SHUTDOWN_URL_FILE = originalShutdownUrlFile;
    }
    if (shutdownTempDir) {
      fs.rmSync(shutdownTempDir, { recursive: true, force: true });
      shutdownTempDir = undefined;
    }
    vi.restoreAllMocks();
  });

  it('serves health with the current release version', async () => {
    const response = await request(portal).get('/api/health');

    expect(response.status).toBe(200);
    expect(response.body.service).toBe('vox-agents-webui');
    expect(response.body.timestamp).toEqual(expect.any(String));
    expect(response.body.version).toBe(config.versionInfo?.version ?? '0.0.0');
    expect(response.body.uptime).toEqual(expect.any(Number));
    expect(response.body.clients).toBe(0);
    expect(response.body.port).toBe(config.webui.port);
  });

  it('returns JSON 404 for an unknown API endpoint', async () => {
    const response = await request(portal).get('/api/not-a-route');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'API endpoint not found' });
  });

  it('rejects API requests whose Host header is not loopback', async () => {
    const response = await request(portal).get('/api/health').set('Host', 'portal.test');

    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: expect.any(String) });
  });

  it('rejects cross-origin shutdown requests', async () => {
    const response = await request(portal).post('/shutdown').set('Origin', 'https://attacker.test');

    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: expect.any(String) });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('should handle newspaper exports before the smaller portal JSON parser and reject oversized input', async () => {
    const cached = { key: 'a'.repeat(64), directory: 'private-cache-path', bundle: createNewspaperBundle() };
    vi.spyOn(NewspaperApplication.prototype, 'exportIssue').mockResolvedValue(cached);
    const response = await request(portal).post('/api/newspaper/export').send({ article: 'a'.repeat(150 * 1024) });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ key: cached.key, bundle: cached.bundle });
    await request(portal).post('/api/newspaper/export').send({ article: 'a'.repeat(2 * 1024 * 1024) }).expect(413);
  });

  it('should guard newspaper assets and exports before parsing and keep missing assets out of the portal fallback', async () => {
    await request(portal).post('/api/newspaper/export').set('Host', 'attacker.test')
      .set('Content-Type', 'application/json').send('{invalid-json').expect(403);
    await request(portal).get('/newspaper/export.html').set('Origin', 'https://attacker.test').expect(403);
    const missing = await request(portal).get('/newspaper/missing-reader-asset.js');
    expect(missing.status).toBe(404);
    expect(missing.type).toBe('application/json');
  });

  it('should return debug success only after show completes and report game failures', async () => {
    const result = { success: true as const, issueId: 'sample-issue', key: 'a'.repeat(64) };
    vi.spyOn(NewspaperApplication.prototype, 'showSample').mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new Error('Reader rejected the active seat'));
    await request(portal).post('/api/debug/newspaper/show').expect(200, result);
    const rejected = await request(portal).post('/api/debug/newspaper/show');
    expect(rejected.status).toBe(503);
    expect(rejected.body.error).toContain('Reader rejected the active seat');
    await request(portal).post('/api/debug/newspaper/show').set('Host', 'attacker.test').expect(403);
  });

  it.each([
    ['a loopback page on another port', 'http://localhost:5173', 'http://localhost:5173'],
    ['a client that sends no Origin', undefined, undefined],
  ])('applies the loopback CORS policy to a chat stream from %s', async (_label, origin, allowed) => {
    vi.mocked(runChatTurn).mockImplementationOnce(async (_body, sink) => {
      sink.connected({ rows: [] } as never);
      sink.done({ rows: [] } as never);
      return undefined;
    });

    let call = request(portal).post('/api/agents/message');
    if (origin !== undefined) call = call.set('Origin', origin);
    const response = await call.send({ kind: 'text', chatId: 'chat-1', message: 'hello' });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('text/event-stream');
    expect(response.headers['access-control-allow-origin']).toBe(allowed);
  });

  it('rejects a form-encoded chat message before reading its fields', async () => {
    const response = await request(portal)
      .post('/api/agents/message')
      .type('form')
      .send({ kind: 'text', chatId: 'no-such-chat', message: 'hello' });

    // A parsed form would reach the thread lookup and get 404; the unparsed body has no chat ID.
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/chat id/i);
  });

  it('serves portal JavaScript and CSS with their standard types and UTF-8 charset', async () => {
    const distUi = path.resolve(import.meta.dirname, '../../../dist-ui');
    const createdDir = !fs.existsSync(distUi);
    const name = `vd-server-test-${process.pid}`;
    fs.mkdirSync(distUi, { recursive: true });
    fs.writeFileSync(path.join(distUi, `${name}.js`), 'export {};\n');
    fs.writeFileSync(path.join(distUi, `${name}.css`), 'body {}\n');
    try {
      const script = await request(portal).get(`/${name}.js`);
      const style = await request(portal).get(`/${name}.css`);

      expect(script.status).toBe(200);
      expect(script.headers['content-type']).toBe('application/javascript; charset=UTF-8');
      expect(style.status).toBe(200);
      expect(style.headers['content-type']).toBe('text/css; charset=UTF-8');
    } finally {
      if (createdDir) {
        fs.rmSync(distUi, { recursive: true, force: true });
      } else {
        fs.rmSync(path.join(distUi, `${name}.js`), { force: true });
        fs.rmSync(path.join(distUi, `${name}.css`), { force: true });
      }
    }
  });

  it('uses the SPA fallback when the UI has not been built', async () => {
    vi.spyOn(fs, 'existsSync').mockReturnValue(false);

    const response = await request(portal).get('/session/123');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: 'UI not built',
      details: 'Run "npm run build" in ui/ directory to build the frontend',
    });
  });

  it.each([undefined, { publishNewspapers: true }])('binds to loopback with options %j and connects to MCP only for live play', async (options) => {
    const server = fakeServer(7654);
    const listen = vi.spyOn(app, 'listen').mockImplementation(((_port: number, _host: string, callback: () => void) => {
      queueMicrotask(callback);
      return server;
    }) as never);
    const unsubscribe = vi.fn();
    mcp.connected = false;
    mcp.onNotification.mockImplementation(() => unsubscribe);

    await expect(startWebServer(options)).resolves.toBe(7654);
    expect(listen).toHaveBeenCalledWith(config.webui.port, '127.0.0.1', expect.any(Function));
    const subscriptions = options?.publishNewspapers ? 1 : 0;
    expect(mcp.connect).toHaveBeenCalledTimes(subscriptions);
    expect(mcp.onNotification).toHaveBeenCalledTimes(subscriptions);
    await expect(shutdownWebServer()).resolves.toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledTimes(subscriptions);
  });

  it('should mount replay routes on the server and close HTTP only after replay drains', async () => {
    const server = fakeServer(7656);
    const close = vi.spyOn(server, 'close');
    const release = deferred();
    const originalClose = ReplaySession.prototype.close;
    const replayClose = vi.spyOn(ReplaySession.prototype, 'close').mockImplementation(function (this: ReplaySession) {
      return originalClose.call(this).then(() => release.promise);
    });
    // Newspaper delivery settles on its own, so only the held replay drain can keep HTTP open.
    vi.spyOn(NewspaperApplication.prototype, 'close').mockResolvedValue(undefined);
    vi.spyOn(app, 'listen').mockImplementation(((_port: number, _host: string, callback: () => void) => {
      queueMicrotask(callback);
      return server;
    }) as never);
    let closing: Promise<void> | undefined;
    try {
      await startWebServer();
      // An unconfigured session answers on the mounted route, so the request proves the mount.
      await request(portal).get('/api/newspaper/replay').expect(409);
      closing = shutdownWebServer();
      await new Promise(resolve => setImmediate(resolve));
      expect(close).not.toHaveBeenCalled();
      release.resolve();
      await closing;
      expect(replayClose).toHaveBeenCalledOnce();
      expect(close).toHaveBeenCalledOnce();
    } finally {
      release.resolve();
      await closing;
    }
  });

  it('should keep the actual bound address and HTTP connection alive until newspaper work drains', async () => {
    const server = fakeServer(7655);
    const close = vi.spyOn(server, 'close');
    vi.spyOn(app, 'listen').mockImplementation(((_port: number, _host: string, callback: () => void) => {
      queueMicrotask(callback);
      return server;
    }) as never);
    // Replay settles on its own, so only the held newspaper drain can keep HTTP open.
    vi.spyOn(ReplaySession.prototype, 'close').mockResolvedValue(undefined);
    const draining = deferred();
    const drain = vi.spyOn(NewspaperApplication.prototype, 'close').mockReturnValue(draining.promise);
    let shutdown: Promise<void> | undefined;
    try {
      await startWebServer();
      expect(getWebServerUrl()).toBe('http://127.0.0.1:7655');
      shutdown = shutdownWebServer();
      expect(shutdownWebServer()).toBe(shutdown);
      expect(drain).toHaveBeenCalledOnce();
      await new Promise(resolve => setImmediate(resolve));
      expect(close).not.toHaveBeenCalled();
      expect(getWebServerUrl()).toBe('http://127.0.0.1:7655');
      draining.resolve();
      await shutdown;
      expect(close).toHaveBeenCalledOnce();
      expect(() => getWebServerUrl()).toThrow();
    } finally {
      draining.resolve();
      await shutdown;
    }
  });

  it('should publish the shutdown URL for the fallback port it binds', async () => {
    shutdownTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-server-fallback-'));
    const discoveryPath = path.join(shutdownTempDir, 'shutdown-url.txt');
    process.env.VOX_SHUTDOWN_URL_FILE = discoveryPath;
    const fallbackPort = config.webui.port + 1;
    // The configured port reports EADDRINUSE; the fallback port binds.
    const listen = vi.spyOn(app, 'listen').mockImplementation(((port: number, _host: string, callback: () => void) => {
      const server = fakeServer(port);
      queueMicrotask(() => {
        if (port === config.webui.port) {
          server.emit('error', Object.assign(new Error('in use'), { code: 'EADDRINUSE' }));
        } else {
          callback();
        }
      });
      return server;
    }) as never);

    await expect(startWebServer()).resolves.toBe(fallbackPort);
    expect(listen).toHaveBeenLastCalledWith(fallbackPort, '127.0.0.1', expect.any(Function));
    await vi.waitFor(() => {
      expect(fs.readFileSync(discoveryPath, 'utf8').trim()).toBe(`http://127.0.0.1:${fallbackPort}/shutdown`);
    });
  });

  it('should accept POST /shutdown from loopback with 202 and start shutdown', async () => {
    const shutdown = vi.spyOn(processManager, 'shutdown').mockResolvedValue(undefined);

    const response = await request(portal).post('/shutdown');
    expect(response.status).toBe(202);

    await vi.waitFor(() => {
      expect(shutdown).toHaveBeenCalledWith('http-shutdown');
    });
  });
});
