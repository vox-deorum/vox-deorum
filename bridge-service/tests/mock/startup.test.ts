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
import { globalMockDLL } from '../setup.js';
import { configureMockBindings } from '../test-utils/mock-bindings.js';
import { createTestMockDLL } from '../test-utils/mock-dll-server.js';

const mutex = vi.hoisted(() => ({ open: vi.fn(), release: vi.fn() }));
vi.mock('windows-mutex-prebuilt', () => ({
  Mutex: class {
    /** Assert the actual name before allowing the fake mutex to open. */
    constructor(name: string) { mutex.open(name); }
    /** Record release without accessing any native mutex. */
    release() { mutex.release(); }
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
async function readPublishedShutdownUrl(filePath: string): Promise<string> {
  for (let attempt = 0; attempt < 50; attempt++) {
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
  it('publishes its shutdown URL before IPC initialization starts', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'bridge-http-startup-'));
    const shutdownFile = join(directory, 'shutdown-url.txt');
    process.env.BRIDGE_SHUTDOWN_URL_FILE = shutdownFile;
    vi.resetModules();

    const { BridgeService } = await import('../../src/service.js');
    const deferred = createDeferred();
    let shutdownFileAtIpcStart = '';
    vi.spyOn(BridgeService.prototype, 'start').mockImplementation(async () => {
      shutdownFileAtIpcStart = await readFile(shutdownFile, 'utf8');
      return deferred.promise;
    });
    const shutdownSpy = vi.spyOn(BridgeService.prototype, 'shutdown').mockResolvedValue();
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const { startServer } = await import('../../src/index.js');

    const startPromise = startServer();
    let shutdownUrl: string | undefined;
    try {
      shutdownUrl = await readPublishedShutdownUrl(shutdownFile);
      await vi.waitFor(() => expect(shutdownFileAtIpcStart.trim()).toBe(shutdownUrl));

      const healthResponse = await fetch(shutdownUrl.replace('/shutdown', '/health'));
      expect(healthResponse.status).toBe(200);

      const shutdownResponse = await fetch(shutdownUrl, { method: 'POST' });
      expect(shutdownResponse.status).toBe(202);
      await vi.waitFor(() => expect(shutdownSpy).toHaveBeenCalledOnce());
      await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
    } finally {
      if (shutdownUrl && !exitSpy.mock.calls.length) {
        await fetch(shutdownUrl, { method: 'POST' }).catch(() => undefined);
      }
      deferred.resolve();
      await startPromise;
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('uses separate HTTP, DLL and mutex bindings despite inherited live settings', async () => {
    expect(process.env.HOST).toBe('127.0.0.1');
    expect(process.env.PORT).toBe('0');
    expect(process.env.EVENTPIPE_ENABLED).toBe('false');
    const occupied = createServer();
    const directory = await mkdtemp(join(tmpdir(), 'bridge-mock-bindings-'));
    occupied.listen(0, '127.0.0.1');
    await once(occupied, 'listening');
    const { port } = occupied.address() as { port: number };
    const inheritedPipe = 'pretend-live-dll';
    const inheritedEventPipe = 'pretend-live-events';
    const inheritedShutdownFile = join(directory, 'pretend-live-url.txt');
    vi.stubEnv('HOST', '0.0.0.0');
    vi.stubEnv('PORT', String(port));
    vi.stubEnv('gamepipe_ID', inheritedPipe);
    vi.stubEnv('EVENTPIPE_NAME', inheritedEventPipe);
    vi.stubEnv('EVENTPIPE_ENABLED', 'true');
    vi.stubEnv('TEST_PAUSE_MUTEX_NAME', 'TurnByTurn');
    vi.stubEnv('BRIDGE_SHUTDOWN_URL_FILE', inheritedShutdownFile);
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    let shutdownUrl: string | undefined;
    try {
      configureMockBindings();
      expect(process.env.BRIDGE_SHUTDOWN_URL_FILE).toBeUndefined();
      const mutexName = process.env.TEST_PAUSE_MUTEX_NAME;
      expect(mutexName).toMatch(/^vox-deorum-pause-test-/);
      mutex.open.mockImplementation((name: string) => expect(name).toBe(mutexName));

      const shutdownFile = join(directory, 'mock-shutdown-url.txt');
      process.env.BRIDGE_SHUTDOWN_URL_FILE = shutdownFile;
      const { config } = await import('../../src/utils/config.js');
      expect(config.gamepipe.id).not.toBe(inheritedPipe);
      expect(config.eventpipe).toMatchObject({ enabled: false, name: expect.stringMatching(/^vox-deorum-events-test-/) });
      expect(config.rest).toEqual({ host: '127.0.0.1', port: 0 });
      // Both fixtures use the same node-ipc server object, so run them sequentially.
      await globalMockDLL?.stop();
      const mockDLL = await createTestMockDLL();
      try {
        const { startServer } = await import('../../src/index.js');
        await startServer();
        shutdownUrl = await readPublishedShutdownUrl(shutdownFile);
        const origin = new URL(shutdownUrl).origin;
        expect(origin).not.toBe(`http://127.0.0.1:${port}`);
        const lua = await fetch(`${origin}/lua/execute`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ script: 'return 42' }),
        });
        expect(await lua.json()).toMatchObject({ success: true, result: 42 });
        for (const action of ['pause', 'resume']) {
          const response = await fetch(`${origin}/external/${action}`, { method: 'POST' });
          expect(await response.json()).toMatchObject({ success: true });
        }
        expect(mutex.open).toHaveBeenCalledExactlyOnceWith(mutexName);
        expect(mutex.release).toHaveBeenCalledOnce();
      } finally {
        if (shutdownUrl) {
          await fetch(shutdownUrl, { method: 'POST' });
          await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
        }
        await mockDLL.stop();
      }
    } finally {
      await new Promise<void>(resolve => occupied.close(() => resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });
});
