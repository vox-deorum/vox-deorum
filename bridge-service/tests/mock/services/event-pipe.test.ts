/**
 * Event pipe tests - Covers the raw wire subscribers use: one welcome per
 * client, ordered batches, the configured pipe name and the shutdown goodbye.
 *
 * The mock DLL fixture and the event pipe share node-ipc's server object, so
 * the fixture is stopped before these tests open a listener. Raw net clients
 * connect to the pipe instead of mocking node-ipc, which keeps the framing and
 * fan-out under test. A closing client is asserted to decrement the count that
 * /stats exposes as eventPipe.clients.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import ipc from 'node-ipc';
import { EventPipe, eventPipe } from '../../../src/services/event-pipe.js';
import { dllConnector } from '../../../src/services/dll-connector.js';
import '../../../src/routes/events.js';
import { config } from '../../../src/utils/config.js';
import { globalMockDLL } from '../../setup.js';
import { TEST_TIMEOUTS } from '../../test-utils/constants.js';
import { recordLogs } from '../../test-utils/helpers.js';

const DELIMITER = '!@#$%^!';

/** Build the pipe path node-ipc uses for a configured event pipe name. */
function pipePath(name: string): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\tmp-app.${name}` : `/tmp/app.${name}`;
}

class RawPipeClient {
  private readonly queue: any[] = [];
  private readonly pending: Array<(message: any) => void> = [];
  private buffer = '';
  readonly received: any[] = [];
  readonly frames: string[] = [];

  constructor(private readonly socket: net.Socket) {
    socket.setEncoding('utf8');
    socket.on('data', chunk => this.receive(chunk));
  }

  /** Split incoming data into delimiter-terminated JSON frames. */
  private receive(chunk: string): void {
    this.buffer += chunk;
    let index = this.buffer.indexOf(DELIMITER);
    while (index !== -1) {
      const frame = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + DELIMITER.length);
      index = this.buffer.indexOf(DELIMITER);
      if (!frame) continue;

      this.frames.push(frame);
      const message = JSON.parse(frame);
      this.received.push(message);
      const waiter = this.pending.shift();
      if (waiter) waiter(message);
      else this.queue.push(message);
    }
  }

  /** Return the next frame, failing after a bounded wait. */
  next(timeout: number = TEST_TIMEOUTS.SHORT): Promise<any> {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift());
    return new Promise((resolve, reject) => {
      const handler = (message: any) => {
        clearTimeout(timer);
        resolve(message);
      };
      const timer = setTimeout(() => {
        const pendingIndex = this.pending.indexOf(handler);
        if (pendingIndex !== -1) this.pending.splice(pendingIndex, 1);
        reject(new Error('Timeout waiting for an event pipe message'));
      }, timeout);
      this.pending.push(handler);
    });
  }

  /** Destroy this test's socket. */
  close(): void {
    this.socket.destroy();
  }
}

/** Connect a raw client to the pipe server after it starts listening. */
function connectClient(name: string): Promise<RawPipeClient> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath(name));
    const client = new RawPipeClient(socket);
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      socket.on('error', () => undefined);
      resolve(client);
    });
  });
}

/** Attempt a bounded connection and resolve with the error that arrived. */
function connectionFailure(name: string): Promise<Error> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(pipePath(name));
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Connection attempt did not settle'));
    }, TEST_TIMEOUTS.SHORT);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      reject(new Error('Connected to an event pipe that should be closed'));
    });
    socket.once('error', error => {
      clearTimeout(timer);
      socket.destroy();
      resolve(error);
    });
  });
}

/** Wait until a stopped event pipe releases its endpoint for the next test. */
async function waitForPipeRelease(name: string): Promise<void> {
  await vi.waitFor(async () => {
    await expect(connectionFailure(name)).resolves.toBeInstanceOf(Error);
  }, { timeout: TEST_TIMEOUTS.SHORT, interval: 20 });
}

describe('EventPipe', () => {
  const sockets: RawPipeClient[] = [];
  let pipe: EventPipe | undefined;
  let wasEnabled: boolean;

  beforeAll(async () => {
    await globalMockDLL?.stop();
  });

  beforeEach(() => {
    wasEnabled = config.eventpipe.enabled;
  });

  afterEach(async () => {
    await pipe?.stop();
    pipe = undefined;
    sockets.forEach(client => client.close());
    sockets.length = 0;
    config.eventpipe.enabled = wasEnabled;
    await waitForPipeRelease(config.eventpipe.name);
  });

  it('should deliver one welcome and ordered batches to two raw clients', async () => {
    config.eventpipe.enabled = true;
    pipe = new EventPipe();
    await pipe.start();

    const first = await connectClient(config.eventpipe.name);
    sockets.push(first);
    const firstWelcome = await first.next();
    expect(firstWelcome.type).toBe('connected');
    expect(firstWelcome.timestamp).toEqual(expect.any(String));
    expect(pipe.getStats()).toEqual({
      enabled: true,
      clients: 1,
      pipeName: config.eventpipe.name,
    });

    const second = await connectClient(config.eventpipe.name);
    sockets.push(second);
    const secondWelcome = await second.next();
    expect(secondWelcome.type).toBe('connected');
    expect(pipe.getStats().clients).toBe(2);

    pipe.broadcastBatch([{ id: 'barrier', type: 'CityFounded', payload: { city: 'Athens' } }]);
    expect(await first.next()).toMatchObject({ id: 'barrier', type: 'CityFounded' });
    expect(await second.next()).toMatchObject({ id: 'barrier', type: 'CityFounded' });

    pipe.broadcastBatch([
      { id: 'batch-1', type: 'PlayerDoTurn', payload: { turn: 1 } },
      { id: 'batch-2', type: 'CityFounded', payload: { city: 'Rome' } },
    ]);
    expect((await first.next()).id).toBe('batch-1');
    expect((await first.next()).id).toBe('batch-2');
    expect((await second.next()).id).toBe('batch-1');
    expect((await second.next()).id).toBe('batch-2');

    await pipe.stop();
    expect((await first.next()).type).toBe('disconnecting');
    expect((await second.next()).type).toBe('disconnecting');

    expect(first.received.filter(message => message.type === 'connected')).toHaveLength(1);
    expect(second.received.filter(message => message.type === 'connected')).toHaveLength(1);
  });

  it('should decrement the client count when a raw client closes', async () => {
    config.eventpipe.enabled = true;
    pipe = new EventPipe();
    await pipe.start();

    const first = await connectClient(config.eventpipe.name);
    sockets.push(first);
    await first.next();
    const second = await connectClient(config.eventpipe.name);
    sockets.push(second);
    await second.next();
    expect(pipe.getStats().clients).toBe(2);

    first.close();
    await vi.waitFor(() => {
      expect(pipe!.getStats().clients).toBe(1);
    }, { timeout: TEST_TIMEOUTS.SHORT, interval: 20 });
  });

  it('relays large captures with literal delimiters and keeps pending bytes on their original socket', async () => {
    config.eventpipe.enabled = true;
    pipe = new EventPipe();
    await pipe.start();
    const first = await connectClient(config.eventpipe.name);
    sockets.push(first);
    await first.next();
    const events = [
      { id: 1, type: 'PlayerDoTurn', payload: {} },
      { type: 'ProbeBroadcast', payload: { [DELIMITER + '\x01']: (DELIMITER + '@#$%^! café🌐\x02').repeat(10000) } },
      { id: 2, type: 'PlayerDoneTurn', payload: {}, snapshot: {
        [DELIMITER]: (DELIMITER + '@#$%^! café🌐').repeat(180000)
      } },
      { id: 3, type: 'PlayerDoneTurn', payload: {},
        snapshotError: { code: 'CAPTURE_FAILED' as const, message: DELIMITER } },
      { id: 4, type: 'PlayerDoTurn', payload: {} }
    ];
    pipe.broadcastBatch(events);
    const second = await connectClient(config.eventpipe.name);
    sockets.push(second);
    expect((await second.next()).type).toBe('connected');
    const next = { id: 5, type: 'PlayerDoTurn', payload: {} };
    pipe.broadcastBatch([next]);
    expect(await second.next()).toEqual(next);
    for (const event of [...events, next])
      expect(await first.next(10000)).toEqual(event);
  }, 20000);

  it('relays DLL events in order with ordinary frame bytes unchanged and bounded logs', async () => {
    config.eventpipe.enabled = true;
    // The event routes broadcast through the shared instance.
    pipe = eventPipe;
    await pipe.start();
    const client = await connectClient(config.eventpipe.name);
    sockets.push(client);
    await client.next();
    const marker = 'snapshot-marker-5c1e';
    const messages = [
      { type: 'game_event', id: 81000001, event: 'PlayerDoTurn', payload: { PlayerID: 0 } },
      { type: 'game_event', event: 'ProbeBroadcast', payload: { [DELIMITER + '\x01']: (DELIMITER + '@#$%^! café🌐\x02').repeat(10000) } },
      { type: 'game_event', id: 81000002, event: 'PlayerDoneTurn', payload: { PlayerID: 63 }, visibility: [0],
        snapshot: { Marker: marker, [DELIMITER]: (DELIMITER + '@#$%^! café🌐').repeat(180000) } },
      { type: 'game_event', id: 82000001, event: 'PlayerDoneTurn', payload: { PlayerID: 63 },
        snapshotError: { code: 'CAPTURE_FAILED', message: 'Example ' + DELIMITER } },
      { type: 'game_event', id: 82000002, event: 'PlayerDoTurn', payload: { PlayerID: 0 } },
    ];
    const logs = recordLogs();
    try {
      for (const message of messages) dllConnector.emit('game_event', message);
      for (const { event, ...data } of messages)
        expect(await client.next(10000)).toEqual({ ...data, type: event });
      // Ordinary events keep the exact bytes the relay sent before captures existed.
      expect(client.frames[1]).toBe('{"type":"PlayerDoTurn","id":81000001,"payload":{"PlayerID":0}}');
      expect(client.frames[5]).toBe('{"type":"PlayerDoTurn","id":82000002,"payload":{"PlayerID":0}}');
      const text = logs.lines.join('\n');
      expect(text).not.toContain(marker);
      expect(text).toMatch(/Broadcast batch of 1 events \(\d{7,} bytes\)/);
    } finally {
      logs.restore();
    }
  }, 20000);

  it('should leave the endpoint closed when disabled', async () => {
    config.eventpipe.enabled = false;
    pipe = new EventPipe();
    await pipe.start();

    expect(pipe.getStats()).toEqual({
      enabled: false,
      clients: 0,
      pipeName: config.eventpipe.name,
    });
    await expect(connectionFailure(config.eventpipe.name)).resolves.toBeInstanceOf(Error);
  });

  it('should reject start when the pipe endpoint is unavailable', async () => {
    config.eventpipe.enabled = true;
    const occupied = net.createServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      occupied.once('error', reject);
      occupied.listen(pipePath(config.eventpipe.name), resolve);
    });

    // Keep node-ipc from unlinking the occupied Unix socket before it tries to bind.
    const unlink = ipc.config.unlink;
    try {
      ipc.config.unlink = false;
      pipe = new EventPipe();
      await expect(pipe.start()).rejects.toBeInstanceOf(Error);
    } finally {
      ipc.config.unlink = unlink;
      await new Promise<void>(resolve => occupied.close(() => resolve()));
    }
  });
});
