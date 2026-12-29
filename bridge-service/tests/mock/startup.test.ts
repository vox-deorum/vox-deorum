/**
 * Bridge HTTP startup lifecycle tests.
 *
 * The shutdown endpoint must be available before IPC initialization starts so
 * the service manager can always stop a Bridge that stalls on a named pipe.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { globalMockDLL } from '../setup.js';
import { configureMockBindings } from '../test-utils/mock-bindings.js';
import { createTestMockDLL } from '../test-utils/mock-dll-server.js';

const mutex = vi.hoisted(() => ({ name: '', held: false }));
vi.mock('windows-mutex-prebuilt', () => ({
  Mutex: class {
    /** Record the named mutex the pause manager acquired. */
    constructor(name: string) {
      mutex.name = name;
      mutex.held = true;
    }
    /** Record that the pause manager released the mutex. */
    release() {
      mutex.held = false;
    }
  }
}));

/** Create a promise whose completion is controlled by the test. */
function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

/** Read the shutdown URL after the listener publishes its dynamic port. */
async function readPublishedShutdownUrl(filePath: string, timeoutMs = 1000): Promise<string> {
  const attempts = Math.ceil(timeoutMs / 10);
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const url = (await readFile(filePath, 'utf8')).trim();
      if (url) return url;
    } catch {
      // The listener has not published the file yet.
    }
    await setTimeout(10);
  }

  throw new Error('Bridge Service did not publish its shutdown URL');
}

const originalShutdownUrlFile = process.env.BRIDGE_SHUTDOWN_URL_FILE;
const trackedEvents = ['SIGTERM', 'SIGBREAK', 'SIGINT', 'uncaughtException', 'unhandledRejection'] as const;
const originalProcessListeners = new Map(
  trackedEvents.map((event) => [event, new Set(process.listeners(event))]),
);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  mutex.name = '';
  mutex.held = false;

  if (originalShutdownUrlFile === undefined) {
    delete process.env.BRIDGE_SHUTDOWN_URL_FILE;
  } else {
    process.env.BRIDGE_SHUTDOWN_URL_FILE = originalShutdownUrlFile;
  }

  for (const event of trackedEvents) {
    const originalListeners = originalProcessListeners.get(event)!;
    for (const listener of process.listeners(event)) {
      if (!originalListeners.has(listener)) {
        process.removeListener(event, listener as never);
      }
    }
  }
});

describe('Bridge HTTP startup lifecycle', () => {
  it('should publish a working shutdown URL before IPC startup finishes', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-http-startup-'));
    const shutdownFile = join(directory, 'shutdown-url.txt');
    process.env.BRIDGE_SHUTDOWN_URL_FILE = shutdownFile;

    const { BridgeService } = await import('../../src/service.js');
    const ipcStart = createDeferred();
    let urlAtIpcStart = '';
    vi.spyOn(BridgeService.prototype, 'start').mockImplementation(async () => {
      urlAtIpcStart = (await readFile(shutdownFile, 'utf8')).trim();
      return ipcStart.promise;
    });
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    const { startServer } = await import('../../src/index.js');
    const startPromise = startServer();
    let shutdownUrl: string | undefined;
    try {
      shutdownUrl = await readPublishedShutdownUrl(shutdownFile);
      await vi.waitFor(() => expect(urlAtIpcStart).toBe(shutdownUrl));

      const origin = new URL(shutdownUrl).origin;
      const health = await fetch(`${origin}/health`);
      expect(health.status).toBe(200);

      const shutdown = await fetch(shutdownUrl, { method: 'POST' });
      expect(shutdown.status).toBe(202);
      await vi.waitFor(async () => {
        await expect(fetch(`${origin}/health`)).rejects.toThrow();
      });
    } finally {
      if (shutdownUrl) {
        await fetch(shutdownUrl, { method: 'POST' }).catch(() => undefined);
      }
      ipcStart.resolve();
      await startPromise.catch(() => undefined);
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('should serve /health when the source entry point is run directly', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-entrypoint-'));
    const shutdownFile = join(directory, 'shutdown-url.txt');
    const child = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
      cwd: new URL('../../', import.meta.url),
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: '0',
        BRIDGE_SHUTDOWN_URL_FILE: shutdownFile,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    const exited = new Promise<void>((resolve) => {
      child.once('exit', () => resolve());
      child.once('error', () => resolve());
    });

    let shutdownUrl: string | undefined;
    try {
      try {
        shutdownUrl = await readPublishedShutdownUrl(shutdownFile, 10000);
      } catch (error) {
        throw new Error(`${String(error)}\n${stderr}`);
      }
      const health = await fetch(`${new URL(shutdownUrl).origin}/health`);
      expect(health.status).toBe(200);
    } finally {
      if (shutdownUrl) {
        await fetch(shutdownUrl, { method: 'POST' }).catch(() => undefined);
      }
      child.kill();
      await exited;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('should isolate mock HTTP, DLL and mutex bindings from inherited live settings', async () => {
    expect(process.env.HOST).toBe('127.0.0.1');
    expect(process.env.PORT).toBe('0');
    expect(process.env.EVENTPIPE_ENABLED).toBe('false');
    const occupied = createServer();
    const directory = await mkdtemp(join(tmpdir(), 'bridge-mock-bindings-'));
    await new Promise<void>((resolve, reject) => {
      occupied.once('error', reject);
      occupied.listen(0, '127.0.0.1', resolve);
    });
    const occupiedPort = (occupied.address() as { port: number }).port;
    vi.stubEnv('HOST', '0.0.0.0');
    vi.stubEnv('PORT', String(occupiedPort));
    vi.stubEnv('gamepipe_ID', 'pretend-live-dll');
    vi.stubEnv('EVENTPIPE_NAME', 'pretend-live-events');
    vi.stubEnv('EVENTPIPE_ENABLED', 'true');
    vi.stubEnv('TEST_PAUSE_MUTEX_NAME', 'TurnByTurn');
    vi.stubEnv('BRIDGE_SHUTDOWN_URL_FILE', join(directory, 'pretend-live-url.txt'));
    vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    let shutdownUrl: string | undefined;
    try {
      configureMockBindings();
      expect(process.env.BRIDGE_SHUTDOWN_URL_FILE).toBeUndefined();
      const mutexName = process.env.TEST_PAUSE_MUTEX_NAME!;
      expect(mutexName).toMatch(/^vox-deorum-pause-test-/);
      const shutdownFile = join(directory, 'mock-shutdown-url.txt');
      process.env.BRIDGE_SHUTDOWN_URL_FILE = shutdownFile;

      await globalMockDLL?.stop();
      const mockDLL = await createTestMockDLL();
      try {
        const { startServer } = await import('../../src/index.js');
        await startServer();
        shutdownUrl = await readPublishedShutdownUrl(shutdownFile);

        const published = new URL(shutdownUrl);
        expect(published.hostname).toBe('127.0.0.1');
        expect(published.port).not.toBe(String(occupiedPort));

        const stats = await (await fetch(`${published.origin}/stats`)).json();
        expect(stats.result).toMatchObject({
          dll: { connected: true },
          eventPipe: { enabled: false, pipeName: expect.stringMatching(/^vox-deorum-events-test-/) }
        });

        const lua = await fetch(`${published.origin}/lua/execute`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ script: 'return 42' })
        });
        expect(await lua.json()).toMatchObject({ success: true, result: 42 });

        await fetch(`${published.origin}/external/pause`, { method: 'POST' });
        const paused = await (await fetch(`${published.origin}/external/paused-players`)).json();
        // Only a Windows bridge can acquire the game's manual pause mutex.
        const supportsPause = process.platform === 'win32';
        expect(paused.result.isGamePaused).toBe(supportsPause);
        expect(mutex).toEqual({ name: supportsPause ? mutexName : '', held: supportsPause });

        await fetch(`${published.origin}/external/resume`, { method: 'POST' });
        const resumed = await (await fetch(`${published.origin}/external/paused-players`)).json();
        expect(resumed.result.isGamePaused).toBe(false);
        expect(mutex.held).toBe(false);

        await fetch(`${published.origin}/external/pause`, { method: 'POST' });
        expect(mutex.held).toBe(supportsPause);
        const shutdown = await fetch(shutdownUrl, { method: 'POST' });
        expect(shutdown.status).toBe(202);
        await vi.waitFor(() => expect(mutex.held).toBe(false));
      } finally {
        if (shutdownUrl) {
          await fetch(shutdownUrl, { method: 'POST' }).catch(() => undefined);
        }
        await mockDLL.stop();
      }
    } finally {
      await new Promise<void>((resolve) => occupied.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });
});
