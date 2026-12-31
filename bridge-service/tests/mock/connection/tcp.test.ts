/**
 * DLL connection over loopback TCP - pairing by instance name, framing, reconnect,
 * startup when the first attempt fails, and two games side by side.
 *
 * Each fake game is a Node `net` listener (TcpDllPeer), so several can run on
 * different ports in one process. The shared pipe fixture is stopped first because
 * the event pipe and that fixture share node-ipc's server object.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import net from 'node:net';
import ipc from 'node-ipc';
import request from 'supertest';
import { testServer } from '../../../../scripts/tests/loopback-server.js';
import { app } from '../../../src/index.js';
import bridgeService from '../../../src/service.js';
import { dllConnector, pairingTimeoutMs } from '../../../src/services/dll-connector.js';
import { externalManager } from '../../../src/services/external-manager.js';
import { pauseManager } from '../../../src/services/pause-manager.js';
import { config } from '../../../src/utils/config.js';
import { globalMockDLL, USE_MOCK } from '../../setup.js';
import { waitForEvent } from '../../test-utils/helpers.js';
import { TcpDllPeer } from '../../test-utils/tcp-dll-peer.js';

const server = testServer(app);

const delimiter = '!@#$%^!';
const externalUrl = 'http://127.0.0.1:19876/execute';
const saved = { ...config.gamepipe, eventpipe: { ...config.eventpipe } };
const peers: TcpDllPeer[] = [];

/**
 * An unfinished frame that stops partway through a three-byte character. A failed or
 * dropped connection that leaves this behind must not spoil the next connection's frames.
 */
const staleTail = (() => {
  const bytes = Buffer.from('{"type":"game_event","id":98,"event":"Stale 漢', 'utf8');
  return bytes.subarray(0, bytes.length - 2);
})();

/** Wait the given number of milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Turn on the bridge's event pipe under a fresh name and return that name. */
function enableEventPipe(): string {
  config.eventpipe.enabled = true;
  config.eventpipe.name = `vd-tcp-events-${process.pid}-${Date.now()}`;
  // The pipe fixture repointed node-ipc's shared id; the event pipe serves on it
  ipc.config.id = config.eventpipe.name;
  return config.eventpipe.name;
}

/** Start a fake game with its own instance name on a free port, or on a given port. */
async function startPeer(instance: string, port?: number): Promise<TcpDllPeer> {
  const peer = new TcpDllPeer(instance);
  await peer.start(port);
  peers.push(peer);
  return peer;
}

/** Point the bridge at a TCP port and instance name, as gamepipe.tcpPort and gamepipe.id would. */
function useTcp(port: number, instance: string): void {
  config.gamepipe.tcpPort = port;
  config.gamepipe.id = instance;
}

/** Start the bridge and wait until it has paired with the configured game. */
async function startPaired(): Promise<void> {
  const connected = waitForEvent(dllConnector, 'connected', 5000);
  await bridgeService.start();
  await connected;
}

/** Find a port with nothing listening on it. */
async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Send one /lua/call through the bridge and let the peer answer it. */
async function luaRoundTrip(peer: TcpDllPeer, functionName: string, result: unknown): Promise<any> {
  const pending = request(server).post('/lua/call').send({ function: functionName, args: {} });
  const responsePromise = pending.then((response) => response);
  const call = await peer.waitForMessage((m) => m.type === 'lua_call' && m.function === functionName);
  peer.reply(call, result);
  return (await responsePromise).body;
}

/** Collect the messages of every game_event the connector emits. */
function collectGameEvents(): { events: any[]; stop: () => void } {
  const events: any[] = [];
  const handler = (event: any) => events.push(event);
  dllConnector.on('game_event', handler);
  return { events, stop: () => dllConnector.off('game_event', handler) };
}

describe('DLL connection over loopback TCP', () => {
  beforeAll(async () => {
    await bridgeService.shutdown();
    pauseManager.finalize();
    if (USE_MOCK && globalMockDLL?.getStatus().running) await globalMockDLL.stop();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await bridgeService.shutdown();
    pauseManager.finalize();
    pauseManager.setProductionMode(false);
    for (const func of externalManager.getFunctions().result?.functions ?? []) {
      await externalManager.unregisterFunction(func.name);
    }
    for (const peer of peers.splice(0)) await peer.stop();
    config.gamepipe.id = saved.id;
    config.gamepipe.tcpPort = saved.tcpPort;
    config.gamepipe.pauseMutex = saved.pauseMutex;
    config.eventpipe.enabled = saved.eventpipe.enabled;
    config.eventpipe.name = saved.eventpipe.name;
  });

  afterAll(async () => {
    if (USE_MOCK && globalMockDLL && !globalMockDLL.getStatus().running) await globalMockDLL.start();
  });

  it('pairs, answers a request and delivers an event', async () => {
    const peer = await startPeer('game-a');
    useTcp(peer.port, 'game-a');
    await startPaired();

    expect(peer.hellos).toEqual([{ type: 'connection_hello', instance: 'game-a' }]);
    expect(dllConnector.isConnected()).toBe(true);
    expect(await luaRoundTrip(peer, 'GetCurrentTurn', 42)).toMatchObject({ success: true, result: 42 });

    const event = waitForEvent(dllConnector, 'game_event', 3000);
    peer.sendFrames({ type: 'game_event', id: 1, event: 'TurnStarted', payload: { turn: 3 } });
    expect(await event).toMatchObject({ event: 'TurnStarted', payload: { turn: 3 } });
  });

  it('refuses a stale or wrong pause contract and reports the accepted identity through recovery', async () => {
    const peer = await startPeer('game-private');
    useTcp(peer.port, 'game-private');
    config.gamepipe.pauseMutex = 'TurnByTurn_private';
    expect(await dllConnector.connect()).toBe(false);
    expect(dllConnector.getStats()).not.toHaveProperty('instance');
    expect(peer.messages).toEqual([]);

    peer.pauseMutex = 'TurnByTurn_wrong';
    const refused = waitForEvent(dllConnector, 'disconnected', 5000);
    await refused;
    expect(dllConnector.isConnected()).toBe(false);
    expect(peer.messages).toEqual([]);

    peer.pauseMutex = config.gamepipe.pauseMutex;
    await waitForEvent(dllConnector, 'connected', 5000);
    const stats = { instance: peer.instance, pauseMutex: peer.pauseMutex, remotePort: peer.port };
    expect(dllConnector.getStats()).toMatchObject(stats);
    const disconnected = waitForEvent(dllConnector, 'disconnected', 5000);
    const reconnected = waitForEvent(dllConnector, 'connected', 5000);
    peer.dropClient();
    await disconnected;
    expect(dllConnector.getStats()).not.toHaveProperty('pauseMutex');
    await reconnected;
    expect(dllConnector.getStats()).toMatchObject(stats);
  });

  it('reassembles split frames and splits combined ones', async () => {
    const peer = await startPeer('game-a');
    useTcp(peer.port, 'game-a');
    await startPaired();
    const collected = collectGameEvents();

    try {
      // One large frame in many writes, with the delimiter itself split across two
      const big = JSON.stringify({ type: 'game_event', id: 1, event: 'Big', payload: { text: 'x'.repeat(200000) } });
      const framed = big + delimiter;
      const cut = framed.length - 3;
      for (let i = 0; i < cut; i += 16384) {
        peer.sendRaw(framed.slice(i, Math.min(i + 16384, cut)));
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
      peer.sendRaw(framed.slice(cut));

      // Many frames in one write
      peer.sendFrames(
        { type: 'game_event', id: 2, event: 'A' },
        { type: 'game_event', id: 3, event: 'B' },
        { type: 'game_event', id: 4, event: 'C' }
      );

      // A multi-byte character split across two writes
      const bytes = Buffer.from(JSON.stringify({ type: 'game_event', id: 5, event: 'Ünïcødé 漢字' }) + delimiter, 'utf8');
      const split = bytes.indexOf(Buffer.from('漢', 'utf8')) + 1;
      peer.sendRaw(bytes.subarray(0, split));
      await new Promise((resolve) => setTimeout(resolve, 20));
      peer.sendRaw(bytes.subarray(split));

      await vi.waitFor(() => expect(collected.events).toHaveLength(5), { timeout: 3000 });
      expect(collected.events.map((e) => e.event)).toEqual(['Big', 'A', 'B', 'C', 'Ünïcødé 漢字']);
      expect(collected.events[0].payload.text).toHaveLength(200000);
    } finally {
      collected.stop();
    }
  });

  it('keeps frames that arrive in the same read as connection_ready', async () => {
    const peer = await startPeer('game-a');
    peer.mode = 'silent';
    peer.on('connection', (socket: net.Socket) => {
      socket.once('data', () => {
        socket.write(
          JSON.stringify({ type: 'connection_ready', instance: 'game-a' }) + delimiter +
          JSON.stringify({ type: 'game_event', id: 9, event: 'Queued' }) + delimiter
        );
      });
    });
    useTcp(peer.port, 'game-a');
    const event = waitForEvent(dllConnector, 'game_event', 5000);
    await startPaired();
    expect(await event).toMatchObject({ event: 'Queued' });
  });

  it('settles pending calls on a drop, then reconnects and restores state once', async () => {
    const peer = await startPeer('game-a');
    useTcp(peer.port, 'game-a');
    await startPaired();

    await request(server).post('/external/register').send({ name: 'tcpFunction', url: externalUrl, async: true }).expect(200);
    await request(server).post('/external/production-mode').send({ enabled: true }).expect(200);
    await request(server).post('/external/pause-player/4').expect(200);

    const pending = request(server).post('/lua/call').send({ function: 'Slow', args: {} }).then((r) => r);
    await peer.waitForMessage((m) => m.type === 'lua_call' && m.function === 'Slow');

    const disconnected = waitForEvent(dllConnector, 'disconnected', 3000);
    const reconnected = waitForEvent(dllConnector, 'connected', 8000);
    const collected = collectGameEvents();
    peer.messages.length = 0;
    // The old connection ends partway through a frame and a character
    peer.dropClient(staleTail);

    expect((await pending).body).toMatchObject({ success: false, error: { code: 'DLL_DISCONNECTED' } });
    await disconnected;
    expect(pauseManager.getPausedPlayers()).toEqual([]);
    await reconnected;

    // A fresh round trip is a barrier: every restore frame is ahead of it on the socket
    expect(await luaRoundTrip(peer, 'AfterReconnect', 1)).toMatchObject({ success: true });
    const restored = peer.messages.filter((m) => m.type !== 'lua_call');
    expect(restored.filter((m) => m.type === 'external_register')).toEqual([
      expect.objectContaining({ name: 'tcpFunction', async: true })
    ]);
    expect(restored.filter((m) => m.type === 'set_production_mode')).toEqual([
      expect.objectContaining({ enabled: true })
    ]);
    expect(restored.filter((m) => m.type === 'pause_player')).toEqual([]);

    // Nothing of the old connection's partial frame reaches the new one
    try {
      peer.sendFrames({ type: 'game_event', id: 10, event: 'Fresh 漢字' });
      await vi.waitFor(() => expect(collected.events).toHaveLength(1), { timeout: 3000 });
      await sleep(50);
      expect(collected.events.map((e) => e.event)).toEqual(['Fresh 漢字']);
    } finally {
      collected.stop();
    }
  });

  it('opens no event pipe and dials no more when shut down while pairing', async () => {
    const peer = await startPeer('game-a');
    peer.mode = 'silent';
    useTcp(peer.port, 'game-a');
    const eventPipeName = enableEventPipe();
    // Every TCP dial, first or retry, goes through connect()
    const dials = vi.spyOn(dllConnector, 'connect');

    const starting = bridgeService.start();
    await vi.waitFor(() => expect(peer.hellos).toHaveLength(1), { timeout: 3000 });
    await bridgeService.shutdown();
    await starting;
    expect(await eventPipeAnswers(eventPipeName)).toBe(false);

    // Past the pairing deadline and several backoff steps: no timer dials again
    await sleep(pairingTimeoutMs + 500);
    expect(dials).toHaveBeenCalledTimes(1);
    expect(peer.connections).toBe(1);
    expect(await eventPipeAnswers(eventPipeName)).toBe(false);
  }, 15000);

  it('refuses a wrong name, times out a silent stranger and closes on a malformed reply', async () => {
    const refusing = await startPeer('game-b');
    const silent = await startPeer('game-b');
    silent.mode = 'silent';
    const garbage = await startPeer('game-b');
    garbage.mode = 'garbage';

    for (const peer of [refusing, garbage, silent]) {
      useTcp(peer.port, 'game-a');
      const started = Date.now();
      await bridgeService.start();
      expect(dllConnector.isConnected()).toBe(false);
      if (peer === silent) expect(Date.now() - started).toBeGreaterThanOrEqual(4900);

      const call = await request(server).post('/lua/call').send({ function: 'Nope', args: {} });
      expect(call.body).toMatchObject({ success: false, error: { code: 'DLL_DISCONNECTED' } });
      await request(server).post('/external/register').send({ name: 'strangerFunction', url: externalUrl, async: false });

      await bridgeService.shutdown();
      expect(peer.hellos[0]).toEqual({ type: 'connection_hello', instance: 'game-a' });
      expect(peer.messages).toEqual([]);
      expect(peer.unpairedFrames).toEqual([]);
    }
  }, 20000);

  it.each(['refused', 'close', 'garbage', 'no listener', 'silent'] as const)(
    'finishes startup when the first attempt fails (%s) and pairs later',
    async (failure) => {
      const port = failure === 'no listener' ? await freePort() : 0;
      const peer = new TcpDllPeer(failure === 'refused' ? 'someone-else' : 'game-a');
      if (failure === 'close' || failure === 'garbage' || failure === 'silent') peer.mode = failure;
      // Every failed connection leaves a partial frame and a partial character behind
      peer.failureTail = staleTail;
      if (failure !== 'no listener') {
        await peer.start(port);
        peers.push(peer);
      }
      useTcp(failure === 'no listener' ? port : peer.port, 'game-a');

      // Registrations and production mode made before the game is reachable
      await externalManager.registerFunction({ name: 'earlyFunction', url: externalUrl, async: false });
      pauseManager.setProductionMode(true);

      // The bridge's event pipe must come up even though the first attempt failed
      enableEventPipe();
      // Every TCP dial, first or retry, goes through connect()
      const dials = vi.spyOn(dllConnector, 'connect');
      const collected = collectGameEvents();
      let disconnects = 0;
      const countDisconnects = () => { disconnects += 1; };
      dllConnector.on('disconnected', countDisconnects);

      try {
        await bridgeService.start();
        expect(dllConnector.isConnected()).toBe(false);
        const welcome = await readFirstFrame(config.eventpipe.name);
        expect(welcome).toMatchObject({ type: 'connected' });

        // Let a couple of retries fail, then make the game answer correctly
        const settle = failure === 'silent' ? 0 : 900;
        await new Promise((resolve) => setTimeout(resolve, settle));
        const game = failure === 'no listener' ? await startPeer('game-a', port) : peer;
        game.instance = 'game-a';
        game.mode = 'pair';
        if (failure === 'silent') game.dropClient();

        await waitForEvent(dllConnector, 'connected', 8000);
        const connectionsAtPairing = game.connections;
        const dialsAtPairing = dials.mock.calls.length;
        const failedAttempts = disconnects;
        expect(failedAttempts).toBeGreaterThanOrEqual(1);

        expect(await luaRoundTrip(game, 'Ready', true)).toMatchObject({ success: true });
        expect(game.messages.filter((m) => m.type === 'external_register')).toEqual([
          expect.objectContaining({ name: 'earlyFunction' })
        ]);
        expect(game.messages.filter((m) => m.type === 'set_production_mode')).toEqual([
          expect.objectContaining({ enabled: true })
        ]);
        expect(game.unpairedFrames).toEqual([]);

        // One retry per failure: each failed attempt led to exactly one new dial
        expect(dialsAtPairing).toBe(failedAttempts + 1);
        if (failure !== 'no listener') expect(connectionsAtPairing).toBe(failedAttempts + 1);

        // The stale bytes never surfaced, and the next frames decode intact
        game.sendFrames({ type: 'game_event', id: 11, event: 'Fresh 漢字' });
        await vi.waitFor(() => expect(collected.events).toHaveLength(1), { timeout: 3000 });
        expect(collected.events.map((e) => e.event)).toEqual(['Fresh 漢字']);

        // Past the pairing deadline: no timer left by a failed attempt fires or dials again
        await sleep(pairingTimeoutMs + 500);
        expect(dials.mock.calls.length).toBe(dialsAtPairing);
        expect(game.connections).toBe(connectionsAtPairing);
        expect(disconnects).toBe(failedAttempts);
        expect(dllConnector.isConnected()).toBe(true);
        expect(collected.events).toHaveLength(1);
      } finally {
        collected.stop();
        dllConnector.off('disconnected', countDisconnects);
      }
    },
    30000
  );

  it('never drives a game with another name, then pairs once reconfigured', async () => {
    const gameB = await startPeer('game-b');
    // Game B's refusal carries a complete game event and a partial frame in the same write
    gameB.failureTail = Buffer.concat([
      Buffer.from(JSON.stringify({ type: 'game_event', id: 1, event: 'ShouldNotArrive' }) + delimiter, 'utf8'),
      staleTail
    ]);
    useTcp(gameB.port, 'game-a');
    const event = collectGameEvents();
    let disconnects = 0;
    const countDisconnects = () => { disconnects += 1; };
    dllConnector.on('disconnected', countDisconnects);
    try {
      await bridgeService.start();
      // Two refused attempts, each with its tail read and dropped by the bridge
      await vi.waitFor(() => expect(disconnects).toBeGreaterThanOrEqual(2), { timeout: 3000 });
      expect(gameB.hellos.length).toBeGreaterThanOrEqual(2);
      await sleep(50);
      expect(dllConnector.isConnected()).toBe(false);
      expect(event.events).toEqual([]);
      expect(gameB.messages).toEqual([]);
      expect(gameB.unpairedFrames).toEqual([]);
    } finally {
      event.stop();
      dllConnector.off('disconnected', countDisconnects);
    }
    await bridgeService.shutdown();

    useTcp(gameB.port, 'game-b');
    await startPaired();
    expect(await luaRoundTrip(gameB, 'WhoAmI', 'game-b')).toMatchObject({ success: true, result: 'game-b' });
  });

  it('accepts and closes a second client without disturbing the first', async () => {
    const peer = await startPeer('game-a');
    useTcp(peer.port, 'game-a');
    await startPaired();

    const extra = net.createConnection(peer.port, '127.0.0.1');
    await new Promise<void>((resolve) => extra.once('close', () => resolve()));
    expect(dllConnector.isConnected()).toBe(true);
    expect(await luaRoundTrip(peer, 'StillHere', 1)).toMatchObject({ success: true });
  });

  it('keeps two games apart when one stops and restarts on the same port', async () => {
    const gameA = await startPeer('game-a');
    const gameB = await startPeer('game-b');
    const portA = gameA.port;
    useTcp(portA, 'game-a');
    await startPaired();

    const disconnected = waitForEvent(dllConnector, 'disconnected', 3000);
    await gameA.stop();
    await disconnected;
    // Bridge A keeps retrying port A and never reaches game B
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(gameB.connections).toBe(0);
    expect(dllConnector.isConnected()).toBe(false);

    const reconnected = waitForEvent(dllConnector, 'connected', 8000);
    const restarted = new TcpDllPeer('game-a');
    await restarted.start(portA);
    peers.push(restarted);
    await reconnected;
    expect(await luaRoundTrip(restarted, 'Back', 'a')).toMatchObject({ success: true, result: 'a' });
    expect(gameB.connections).toBe(0);
  });
});

/** The socket path node-ipc serves an event pipe name on. */
function eventPipePath(name: string): string {
  return process.platform === 'win32' ? `\\\\.\\pipe\\tmp-app.${name}` : `/tmp/app.${name}`;
}

/** Whether anything is listening on the bridge's event pipe. */
function eventPipeAnswers(name: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection(eventPipePath(name));
    const finish = (answered: boolean) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(answered);
    };
    const timer = setTimeout(() => finish(false), 1000);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

/** Connect a raw client to the bridge's event pipe and read its first frame. */
function readFirstFrame(name: string): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(eventPipePath(name));
    let buffer = '';
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('No event pipe welcome'));
    }, 3000);
    socket.setEncoding('utf8');
    socket.on('error', reject);
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      const index = buffer.indexOf(delimiter);
      if (index === -1) return;
      clearTimeout(timer);
      socket.destroy();
      resolve(JSON.parse(buffer.slice(0, index)));
    });
  });
}
