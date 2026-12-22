/**
 * Mock-tier unit tests for BridgeManager (src/bridge/manager.ts).
 *
 * The bridge-service HTTP boundary (HttpClient), the event-pipe socket
 * (node:net createConnection) and the SSE client (eventsource) are all faked,
 * so these tests exercise the manager's own logic with no live socket/server:
 *   - Caller-visible health, Lua execution, pause, resume, and production-mode outcomes.
 *   - The queued Lua batch loop: success result mapping and error mapping.
 *   - Event-pipe delimiter parsing (incl. a frame split across chunks) and the
 *     pipe-error -> SSE fallback path, plus reconnect scheduling.
 *
 * Each test builds a fresh `new BridgeManager(...)` and calls `shutdown()` in
 * afterEach so the queue-processor loop and any timers are stopped (no leaks).
 */

// Mock the SSE client module so connectSSE() never opens a real connection.
import { vi } from 'vitest';

interface FakeEventSource {
  url: string;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: ((err: unknown) => void) | null;
  closed: boolean;
  close(): void;
}

// `vi.mock` is hoisted, so the instance registry and fake class must be created
// via vi.hoisted() to be available inside the (also hoisted) factory.
const { eventSourceInstances, FakeEventSource } = vi.hoisted(() => {
  const instances: any[] = [];
  class FakeEventSourceImpl {
    public url: string;
    public onopen: (() => void) | null = null;
    public onmessage: ((ev: { data: string }) => void) | null = null;
    public onerror: ((err: unknown) => void) | null = null;
    public closed = false;
    constructor(url: string) {
      this.url = url;
      instances.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  return { eventSourceInstances: instances as FakeEventSource[], FakeEventSource: FakeEventSourceImpl };
});

vi.mock('eventsource', () => ({
  EventSource: FakeEventSource,
}));

// node:net's namespace is not configurable in ESM, so we cannot vi.spyOn its
// createConnection. Mock the module and route createConnection to a per-test
// socket supplied through this hoisted holder.
const netHolder = vi.hoisted(() => ({ nextSocket: null as any, paths: [] as unknown[] }));
vi.mock('node:net', () => ({
  createConnection: (path: unknown) => {
    netHolder.paths.push(path);
    return netHolder.nextSocket;
  },
}));

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { BridgeManager, type GameEvent } from '../../../src/bridge/manager.js';
import { HttpClient, HttpError } from '../../../src/bridge/http-client.js';
import { config } from '../../../src/utils/config.js';
import { eventPipePath } from '../../../src/bridge/protocol.js';
import { logger } from '../../../src/utils/logger.js';

const PIPE_DELIM = '!@#$%^!';

/** Record the message of every log entry at any level, including debug, until restored. */
function recordLogs(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const spy = vi.spyOn(logger, 'write').mockImplementation((info: any) => {
    lines.push(String(info.message));
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}

/** A minimal fake of the net.Socket the event pipe uses. */
class FakeSocket extends EventEmitter {
  public encoding: string | null = null;
  public destroyed = false;
  setEncoding(enc: string) {
    this.encoding = enc;
    return this;
  }
  destroy() {
    this.destroyed = true;
    return this;
  }
}

let manager: BridgeManager;
let getSpy: ReturnType<typeof vi.spyOn>;
let postSpy: ReturnType<typeof vi.spyOn>;
let deleteSpy: ReturnType<typeof vi.spyOn>;
let gamePaused: boolean;
let pausedPlayers: Set<number>;
let productionMode: boolean;
let pauseRequests: number;
let resumeRequests: number;

/** Force the manager's DLL-connected state via the public checkHealth() path. */
async function markDllConnected(connected: boolean) {
  getSpy.mockResolvedValueOnce({
    result: { success: true, dll_connected: connected, uptime: 1, version: 'x' },
  } as any);
  await manager.checkHealth();
}

beforeEach(() => {
  vi.useFakeTimers();
  gamePaused = false;
  pausedPlayers = new Set();
  productionMode = false;
  pauseRequests = 0;
  resumeRequests = 0;
  // Stub the HTTP boundary before construction (the constructor's queue loop
  // immediately fires resumeGame()).
  getSpy = vi.spyOn(HttpClient.prototype, 'get').mockResolvedValue({} as any);
  postSpy = vi.spyOn(HttpClient.prototype, 'post').mockImplementation(async (route: string, body?: any) => {
    if (route === '/lua/execute') return { success: true, result: body.script } as any;
    if (route === '/external/pause') {
      pauseRequests++;
      gamePaused = true;
      return { success: true } as any;
    }
    if (route === '/external/resume') {
      resumeRequests++;
      gamePaused = false;
      return { success: true } as any;
    }
    if (route.startsWith('/external/pause-player/')) {
      pausedPlayers.add(Number(route.split('/').at(-1)));
      return { success: true } as any;
    }
    if (route === '/external/production-mode') {
      productionMode = body.enabled;
      return { success: true } as any;
    }
    return { success: true } as any;
  });
  deleteSpy = vi.spyOn(HttpClient.prototype, 'delete').mockImplementation(async (route: string) => {
    if (route.startsWith('/external/pause-player/')) pausedPlayers.delete(Number(route.split('/').at(-1)));
    return { success: true } as any;
  });
  vi.spyOn(HttpClient.prototype, 'shutdown').mockResolvedValue();

  manager = new BridgeManager('http://test-bridge:9999');
});

it('retires both Bridge transports when the owner replaces the listener', async () => {
  const old = netHolder.nextSocket = new FakeSocket();
  manager.connectEventPipe();
  old.emit('connect');
  await markDllConnected(true);
  manager.rebind(null);
  expect(old.destroyed).toBe(true);
  expect(manager.dllConnected).toBe(false);
  const next = netHolder.nextSocket = new FakeSocket();
  manager.rebind(5101);
  next.emit('connect');
  await markDllConnected(true);
  expect(getSpy.mock.contexts.at(-1)).toMatchObject({ baseUrl: 'http://127.0.0.1:5101' });
  expect(next.destroyed).toBe(false);
  expect(manager.dllConnected).toBe(true);
});

afterEach(async () => {
  await manager.shutdown();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  eventSourceInstances.length = 0;
  netHolder.paths.length = 0;
});

describe('BridgeManager HTTP caller outcomes', () => {
  it.each([true, false])('keeps a newer DLL status event (%s) over a delayed health reply', async connected => {
    let reply!: (response: any) => void;
    getSpy.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }));
    const health = manager.checkHealth();
    manager.connectSSE();
    eventSourceInstances.at(-1)!.onmessage!({ data: JSON.stringify({ type: 'dll_status', payload: { connected } }) });
    reply({ result: { success: true, dll_connected: !connected, uptime: 1, version: 'x' } });
    await health;
    expect(manager.dllConnected).toBe(connected);
  });

  it('reports bridge health and connection state to callers', async () => {
    getSpy.mockResolvedValueOnce({
      result: { success: true, dll_connected: true, uptime: 42, version: '1.2.3' },
    } as any);

    const health = await manager.checkHealth();

    expect(health.dll_connected).toBe(true);
    expect(manager.dllConnected).toBe(true);
  });

  it('returns a successful Lua execution result to the caller', async () => {
    const script = 'return fixture value';
    const res = await manager.executeLuaScript(script);
    expect(res).toEqual({ success: true, result: script });
  });

  it('forwards an explicit script target and leaves an absent one off the request', async () => {
    const scriptBodies = () => postSpy.mock.calls
      .filter(([route]) => route === '/lua/execute')
      .map(([, body]) => body);

    await manager.executeLuaScript('return 1');
    await manager.executeLuaScript('return 2', 'client');
    await manager.executeLuaScript('return 3', 'gameplay');

    expect(scriptBodies()).toEqual([
      { script: 'return 1' },
      { script: 'return 2', target: 'client' },
      { script: 'return 3', target: 'gameplay' },
    ]);
  });

  it('executeLuaScript maps an HttpError into a NETWORK/HTTP error LuaResponse', async () => {
    postSpy.mockRejectedValueOnce(new HttpError('fixture script failure', 500, 'HTTP_REQUEST_FAILED'));

    const res = await manager.executeLuaScript('bad');

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe('HTTP_REQUEST_FAILED');
    expect(res.error?.message).toBe('fixture script failure');
  });

  it('pauses the game and reports success to the caller', async () => {
    const ok = await manager.pauseGame();
    expect(ok).toBe(true);
    expect(gamePaused).toBe(true);
  });

  it('pauseGame returns false (swallows) when the request throws', async () => {
    postSpy.mockRejectedValueOnce(new HttpError('down', undefined, 'CONNECTION_FAILED'));
    const ok = await manager.pauseGame();
    expect(ok).toBe(false);
    expect(gamePaused).toBe(false);
  });

  it('reports that a game resume request succeeded', async () => {
    gamePaused = true;
    const ok = await manager.resumeGame();
    expect(ok).toBe(true);
    expect(gamePaused).toBe(false);
  });

  it('reports successful pause and resume registration for a player', async () => {
    expect(await manager.pausePlayer(3)).toBe(true);
    expect(pausedPlayers.has(3)).toBe(true);

    expect(await manager.resumePlayer(3)).toBe(true);
    expect(pausedPlayers.has(3)).toBe(false);
  });

  it('pausePlayer / resumePlayer return false when the bridge answers success: false', async () => {
    postSpy.mockResolvedValueOnce({ success: false, error: { code: 'DLL_DISCONNECTED', message: 'DLL is not connected' } } as any);
    expect(await manager.pausePlayer(3)).toBe(false);
    expect(pausedPlayers.has(3)).toBe(false);

    deleteSpy.mockResolvedValueOnce({ success: false, error: { code: 'DLL_DISCONNECTED', message: 'DLL is not connected' } } as any);
    expect(await manager.resumePlayer(3)).toBe(false);
  });

  it('reports production-mode success and failure to callers', async () => {
    expect(await manager.setProductionMode(true)).toBe(true);
    expect(productionMode).toBe(true);
    postSpy.mockResolvedValueOnce({ success: false, error: { code: 'INTERNAL_ERROR', message: 'boom' } } as any);
    expect(await manager.setProductionMode(false)).toBe(false);
    expect(productionMode).toBe(true);
  });
});

describe('BridgeManager queued Lua batch', () => {
  it('rejects immediately with DLL_DISCONNECTED when the DLL is down', async () => {
    // DLL starts disconnected; no batch POST should be needed.
    const res = await manager.callLuaFunction('GetSomething', [1]);
    expect(res.success).toBe(false);
    expect(res.error?.code).toBe('DLL_DISCONNECTED');
  });

  it('batches queued calls to /lua/batch and maps results back per call', async () => {
    await markDllConnected(true);

    // The batch POST shape: [{ function, args }, ...] -> { result: { results: [...] } }.
    postSpy.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/lua/batch') {
        const calls = body as Array<{ function: string; args: any[] }>;
        return {
          success: true,
          result: {
            results: calls.map((c) => ({ success: true, result: `${c.function}:${c.args[0]}` })),
          },
        } as any;
      }
      return { success: true } as any;
    });

    const p1 = manager.callLuaFunction('Foo', [10]);
    const p2 = manager.callLuaFunction('Bar', [20]);

    // Drive the queue-processor loop (it polls with timers).
    await vi.advanceTimersByTimeAsync(50);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toEqual({ success: true, result: 'Foo:10' });
    expect(r2).toEqual({ success: true, result: 'Bar:20' });

  });

  it('maps a whole-batch failure to BATCH_ERROR for every call', async () => {
    await markDllConnected(true);

    postSpy.mockImplementation(async (path: string) => {
      if (path === '/lua/batch') {
        return { success: false, error: { message: 'engine exploded' } } as any;
      }
      return { success: true } as any;
    });

    const p = manager.callLuaFunction('Foo', []);
    await vi.advanceTimersByTimeAsync(50);
    const res = await p;

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe('BATCH_ERROR');
    expect(res.error?.message).toBe('engine exploded');
  });

  it('maps a thrown batch request to a NETWORK/HTTP error for every call', async () => {
    await markDllConnected(true);

    postSpy.mockImplementation(async (path: string) => {
      if (path === '/lua/batch') {
        throw new HttpError('connection lost', undefined, 'CONNECTION_FAILED');
      }
      return { success: true } as any;
    });

    const p = manager.callLuaFunction('Foo', []);
    await vi.advanceTimersByTimeAsync(50);
    const res = await p;

    expect(res.success).toBe(false);
    expect(res.error?.code).toBe('CONNECTION_FAILED');
    expect(res.error?.message).toBe('connection lost');
  });

  it('maps each result to its caller when the queue spans more than one batch', async () => {
    await markDllConnected(true);
    postSpy.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/lua/batch') {
        const calls = body as Array<{ function: string; args: number[] }>;
        return {
          success: true,
          result: { results: calls.map(call => ({ success: true, result: `${call.function}:${call.args[0]}` })) },
        } as any;
      }
      return { success: true } as any;
    });

    const callers = Array.from({ length: 51 }, (_, index) => manager.callLuaFunction(`Read${index}`, [index]));
    await vi.advanceTimersByTimeAsync(500);
    const results = await Promise.all(callers);

    expect(results).toEqual(Array.from({ length: 51 }, (_, index) => ({
      success: true,
      result: `Read${index}:${index}`,
    })));
  });

  it.each([74, 75])('paces a %i-call backlog and returns every batch result', async count => {
    await markDllConnected(true);
    // Exclude the constructor's initial resume request from backlog outcomes.
    pauseRequests = 0;
    resumeRequests = 0;
    let firstBatchStarted!: () => void;
    let releaseFirstBatch!: () => void;
    const started = new Promise<void>(resolve => { firstBatchStarted = resolve; });
    const firstBatchGate = new Promise<void>(resolve => { releaseFirstBatch = resolve; });
    const forwardHttpPost = postSpy.getMockImplementation()!;
    let batchNumber = 0;
    postSpy.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/lua/batch') {
        const calls = body as Array<{ function: string; args: number[] }>;
        if (batchNumber++ === 0) {
          firstBatchStarted();
          await firstBatchGate;
        }
        return {
          success: true,
          result: { results: calls.map(call => ({ success: true, result: `${call.function}:${call.args[0]}` })) },
        } as any;
      }
      return await forwardHttpPost(path, body);
    });

    const callers = Array.from({ length: count }, (_, index) => manager.callLuaFunction(`Read${index}`, [index]));
    await vi.advanceTimersByTimeAsync(20);
    await started;
    const expectedTransitions = count === 75 ? [1, 1] : [0, 0];
    expect([pauseRequests, resumeRequests]).toEqual([expectedTransitions[0], 0]);
    expect(gamePaused).toBe(count === 75);

    releaseFirstBatch();
    await vi.advanceTimersByTimeAsync(100);
    const results = await Promise.all(callers);

    expect(results).toEqual(Array.from({ length: count }, (_, index) => ({
      success: true,
      result: `Read${index}:${index}`,
    })));
    expect([pauseRequests, resumeRequests]).toEqual(expectedTransitions);
    expect(gamePaused).toBe(false);
  });

  it.each(['DLL disconnect', 'shutdown'])('settles queued callers after %s', async cause => {
    await markDllConnected(true);
    let firstBatchStarted!: () => void;
    let releaseFirstBatch!: () => void;
    const started = new Promise<void>(resolve => { firstBatchStarted = resolve; });
    const firstBatchGate = new Promise<void>(resolve => { releaseFirstBatch = resolve; });
    postSpy.mockImplementation(async (path: string, body?: unknown) => {
      if (path === '/lua/batch') {
        firstBatchStarted();
        await firstBatchGate;
        const calls = body as Array<{ function: string; args: number[] }>;
        return { success: true, result: { results: calls.map(() => ({ success: true, result: 'finished' })) } } as any;
      }
      return { success: true } as any;
    });

    const activeCall = manager.callLuaFunction('Active', []);
    await vi.advanceTimersByTimeAsync(20);
    await started;
    const queuedCall = manager.callLuaFunction('Queued', []);

    if (cause === 'DLL disconnect') {
      getSpy.mockResolvedValueOnce({
        result: { success: true, dll_connected: false, uptime: 1, version: 'x' },
      } as any);
      await manager.checkHealth();
      releaseFirstBatch();
      await vi.advanceTimersByTimeAsync(250);
    } else {
      const queuedResult = queuedCall;
      await manager.shutdown();
      releaseFirstBatch();
      await vi.advanceTimersByTimeAsync(20);
      expect(await queuedResult).toMatchObject({ success: false, error: { code: 'QUEUE_DROPPED' } });
    }

    expect(await activeCall).toEqual({ success: true, result: 'finished' });
    if (cause === 'DLL disconnect') {
      expect(await queuedCall).toMatchObject({ success: false, error: { code: 'QUEUE_DROPPED' } });
    }
  });
});

describe('BridgeManager event-pipe parsing', () => {
  let socket: FakeSocket;

  beforeEach(() => {
    socket = new FakeSocket();
    netHolder.nextSocket = socket;
  });

  it('parses delimited frames in a single chunk into GameEvents', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', (e) => received.push(e));

    manager.connectEventPipe();
    socket.emit('connect');

    const e1: GameEvent = { type: 'turn', payload: { turn: 1 }, timestamp: 't1' };
    const e2: GameEvent = { type: 'combat', payload: { winner: 'a' }, timestamp: 't2' };
    socket.emit('data', JSON.stringify(e1) + PIPE_DELIM + JSON.stringify(e2) + PIPE_DELIM);

    expect(received).toEqual([e1, e2]);
  });

  it('handles a frame split across two chunks (buffering)', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', (e) => received.push(e));

    manager.connectEventPipe();
    socket.emit('connect');

    const e1: GameEvent = { type: 'event', payload: { a: 1, b: 'two' }, timestamp: 'ts' };
    const full = JSON.stringify(e1) + PIPE_DELIM;
    const mid = Math.floor(full.length / 2);

    socket.emit('data', full.slice(0, mid)); // incomplete -> buffered
    expect(received).toHaveLength(0);

    socket.emit('data', full.slice(mid)); // completes the frame
    expect(received).toEqual([e1]);
  });

  it('flips dllConnected from a dll_status event and emits gameEvent', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', (e) => received.push(e));

    manager.connectEventPipe();
    socket.emit('connect');

    expect(manager.dllConnected).toBe(false);
    const ev: GameEvent = { type: 'dll_status', payload: { connected: true }, timestamp: 'ts' };
    socket.emit('data', JSON.stringify(ev) + PIPE_DELIM);

    expect(manager.dllConnected).toBe(true);
    expect(received).toEqual([ev]);
  });

  it('ignores a malformed frame but still parses surrounding valid ones', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', (e) => received.push(e));

    manager.connectEventPipe();
    socket.emit('connect');

    const good: GameEvent = { type: 'ok', payload: {}, timestamp: 'ts' };
    // Valid JSON that is not an event object fails on its own, like unparsable text.
    socket.emit('data', '{not json}' + PIPE_DELIM + 'null' + PIPE_DELIM + JSON.stringify(good) + PIPE_DELIM);

    expect(received).toEqual([good]);
  });

  it('preserves large captures and error events across delimiter splits and tiny chunks', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', event => received.push(event));
    manager.connectEventPipe();
    socket.emit('connect');
    const marker = 'snapshot-marker-0d7a';
    const events = [
      { id: 1, type: 'PlayerDoTurn', payload: {} },
      { type: 'ProbeBroadcast', payload: { [PIPE_DELIM + '\x01']: (PIPE_DELIM + '@#$%^! café🌐\x02').repeat(10000) } },
      { id: 2, type: 'PlayerDoneTurn', payload: {},
        snapshot: { Marker: marker, [PIPE_DELIM]: 'café🌐'.repeat(400000) } },
      { id: 3, type: 'PlayerDoneTurn', payload: {}, snapshotError: { code: 'CAPTURE_FAILED', message: PIPE_DELIM } },
      { id: 4, type: 'PlayerDoTurn', payload: {} }
    ];
    const logs = recordLogs();
    try {
      for (const event of events) {
        const frame = JSON.stringify(event).replace(/!(?=@#\$%\^!)/g, '\\u0021');
        for (let pos = 0; pos < frame.length; pos += 37)
          socket.emit('data', frame.slice(pos, pos + 37));
        for (const character of PIPE_DELIM) socket.emit('data', character);
      }
    } finally {
      logs.restore();
    }
    expect(received).toEqual(events);
    expect(logs.lines.filter(line => line.includes(marker))).toEqual([]);
    expect(logs.lines).toContainEqual(expect.stringMatching(/ 2 PlayerDoneTurn \(\d{7,} bytes\).*snapshot/));
  });
});

describe('BridgeManager event-pipe -> SSE fallback & reconnect', () => {
  let socket: FakeSocket;

  beforeEach(() => {
    socket = new FakeSocket();
    netHolder.nextSocket = socket;
  });

  it('falls back to SSE when the event pipe errors', () => {
    manager.connectEventPipe();

    expect(eventSourceInstances).toHaveLength(0);
    socket.emit('error', new Error('pipe gone'));

    expect(socket.destroyed).toBe(true);
    expect(eventSourceInstances).toHaveLength(1);
    expect(eventSourceInstances[0].url).toBe('http://test-bridge:9999/events');
  });

  it('parses GameEvents arriving over the SSE fallback', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', (e) => received.push(e));

    manager.connectEventPipe();
    socket.emit('error', new Error('pipe gone'));

    const es = eventSourceInstances[0];
    es.onopen?.();
    const ev: GameEvent = { type: 'sse', payload: { x: 1 }, timestamp: 'ts' };
    es.onmessage?.({ data: JSON.stringify(ev) });

    expect(received).toEqual([ev]);
  });

  it('delivers ordinary, large capture and error events in order over SSE without logging snapshots', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', event => received.push(event));
    const logs = recordLogs();
    try {
      manager.connectEventPipe();
      socket.emit('error', new Error('pipe gone'));
      const es = eventSourceInstances[0];
      es.onopen?.();
      const marker = 'snapshot-marker-91c4';
      const events = [
        { id: 1, type: 'PlayerDoTurn', payload: {}, timestamp: 't1' },
        { id: 2, type: 'PlayerDoneTurn', payload: {}, timestamp: 't2',
          snapshot: { Marker: marker, [PIPE_DELIM]: 'café🌐'.repeat(400000) } },
        { id: 3, type: 'PlayerDoneTurn', payload: {}, timestamp: 't3',
          snapshotError: { code: 'CAPTURE_FAILED' as const, message: marker } },
        { id: 4, type: 'PlayerDoTurn', payload: {}, timestamp: 't4' },
      ];
      for (const event of events) es.onmessage?.({ data: JSON.stringify(event) });

      expect(received).toEqual(events);
      expect(logs.lines.filter(line => line.includes(marker))).toEqual([]);
      expect(logs.lines).toContainEqual(expect.stringMatching(/ 2 PlayerDoneTurn \(\d{7,} bytes\).*snapshot/));
      expect(logs.lines).toContainEqual(expect.stringMatching(/ 3 PlayerDoneTurn \(\d+ bytes\).*CAPTURE_FAILED/));
    } finally {
      logs.restore();
    }
  });

  it('drops interrupted frames and retired callbacks when switching between feeds', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', event => received.push(event));
    manager.connectEventPipe();
    socket.emit('connect');
    const oldData = socket.listeners('data')[0];
    socket.emit('data', '{"type":"stale","snapshot":"' + 'x'.repeat(2000000));
    socket.emit('end');
    const es = eventSourceInstances[0];
    es.onopen?.();
    const sseEvent = { id: 2, type: 'PlayerDoneTurn', payload: {}, snapshot: false };
    es.onmessage?.({ data: JSON.stringify(sseEvent) });
    const oldSSE = es.onmessage;
    const oldSSEError = es.onerror;
    const replacement = new FakeSocket();
    netHolder.nextSocket = replacement;
    vi.advanceTimersByTime(1000);
    replacement.emit('connect');
    expect(es.closed).toBe(true);
    oldData('"}' + PIPE_DELIM);
    oldSSE?.({ data: JSON.stringify(sseEvent) });
    oldSSEError?.(new Error('late error'));
    socket.emit('close');
    const next = { id: 3, type: 'PlayerDoneTurn', payload: {}, snapshot: { Turn: 1 } };
    replacement.emit('data', JSON.stringify(next) + PIPE_DELIM);
    expect(received).toEqual([sseEvent, next]);
    manager.disconnectStreams();
    replacement.emit('data', JSON.stringify(next) + PIPE_DELIM);
    replacement.emit('close');
    vi.advanceTimersByTime(2000);
    expect(received).toEqual([sseEvent, next]);
    expect(eventSourceInstances).toHaveLength(1);
  });

  it('continues delivering pipe events without opening an SSE fallback while the pipe is healthy', () => {
    const received: GameEvent[] = [];
    manager.on('gameEvent', event => received.push(event));

    manager.connectEventPipe();
    socket.emit('connect');
    const event: GameEvent = { type: 'turn', payload: { turn: 12 }, timestamp: 'fixture-time' };
    socket.emit('data', JSON.stringify(event) + PIPE_DELIM);

    expect(received).toEqual([event]);
    expect(eventSourceInstances).toHaveLength(0);
  });

  it('uses the selected private event pipe and falls back only to its own bridge', () => {
    const original = config.bridgeService.eventPipe;
    config.bridgeService.eventPipe = { name: 'events_vd-private', enabled: true };
    try {
      manager.connectEventPipe();
      expect(netHolder.paths).toEqual([eventPipePath('events_vd-private')]);
      socket.emit('error', new Error('private pipe disconnected'));
      expect(eventSourceInstances).toHaveLength(1);
      expect(new URL(eventSourceInstances[0].url).origin).toBe('http://test-bridge:9999');
    } finally {
      config.bridgeService.eventPipe = original;
    }
  });

  it.each([
    { enabled: true, transport: 'event pipe' },
    { enabled: false, transport: 'SSE' },
  ])('reconnects over the $transport after SSE reports an error when the pipe is enabled=$enabled', ({ enabled }) => {
    const originalEventPipe = config.bridgeService.eventPipe;
    config.bridgeService.eventPipe = { name: originalEventPipe?.name ?? 'vox-deorum-events', enabled };
    try {
      manager.connectEventPipe();
      socket.emit('error', new Error('pipe gone')); // -> SSE fallback (instance #0)

      const es = eventSourceInstances[0];
      const sseCountBefore = eventSourceInstances.length;

      // Hand the next reconnect attempt a fresh socket so we can detect a re-open.
      const reconnectSocket = new FakeSocket();
      netHolder.nextSocket = reconnectSocket;

      // SSE error -> scheduleReconnect() sets a ~1s timer.
      es.onerror?.(new Error('sse dropped'));
      expect(reconnectSocket.encoding).toBeNull(); // not yet reconnected

      vi.advanceTimersByTime(1000);

      if (enabled) {
        expect(reconnectSocket.encoding).toBe('utf8');
        expect(eventSourceInstances).toHaveLength(sseCountBefore);
      } else {
        expect(reconnectSocket.encoding).toBeNull();
        expect(eventSourceInstances.length).toBeGreaterThan(sseCountBefore);
      }
    } finally {
      config.bridgeService.eventPipe = originalEventPipe;
    }
  });
});
