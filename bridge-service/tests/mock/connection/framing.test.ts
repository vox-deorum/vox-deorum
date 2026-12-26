/**
 * DLL pipe framing - split chunks, coalesced frames, and a stale partial frame.
 *
 * node-ipc's client decodes socket chunks with its own UTF-8 decoder today
 * (dao/client.js calls socket.setEncoding('utf8')), so the split-byte cases
 * below guard the wire contract rather than DLLConnector's decoder directly.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { DLLConnector } from '../../../src/services/dll-connector.js';
import { waitForEvent } from '../../test-utils/helpers.js';
import {
  ConnectionPeer,
  ConnectionPeerContext,
  startConnectionPeer,
  stopConnectionPeer
} from './connection-peer.js';

const delimiter = '!@#$%^!';

describe('DLLConnector framing', () => {
  let context: ConnectionPeerContext;
  let peer: ConnectionPeer;
  let connector: DLLConnector;

  beforeAll(async () => {
    context = await startConnectionPeer('connection-framing');
    peer = context.peer;
    connector = new DLLConnector();
    await expect(connector.connect()).resolves.toBe(true);
  });

  afterAll(async () => {
    await connector.disconnect();
    await stopConnectionPeer(context);
  });

  afterEach(() => {
    peer.clearMessages();
  });

  // C2, C3: a split frame and an unescaped control character still parse.
  it('reassembles a split frame that contains a raw control character', async () => {
    const pending = connector.send({ type: 'lua_call', function: 'SplitFrame', args: {} }, 2000);
    const request = await peer.waitForMessage((message) => message.function === 'SplitFrame');

    // The result holds a real newline, and the write splits the delimiter itself.
    const frame = `{"type":"lua_response","id":"${request.id}","success":true,"result":"first line\nsecond line"}`;
    peer.sendRaw(frame + delimiter.slice(0, 3));
    await sleep(10);
    peer.sendRaw(delimiter.slice(3));

    await expect(pending).resolves.toMatchObject({
      success: true,
      result: 'first line\nsecond line'
    });
  });

  // C2, C3: a multibyte character split across two writes still arrives intact.
  // node-ipc reassembles these bytes before the connector sees them today.
  it('keeps a multibyte character split across chunks', async () => {
    const pending = connector.send({ type: 'lua_call', function: 'SplitUtf8', args: {} }, 2000);
    const request = await peer.waitForMessage((message) => message.function === 'SplitUtf8');

    const frame = Buffer.from(
      `{"type":"lua_response","id":"${request.id}","success":true,"result":"café"}`,
      'utf8'
    );
    const charStart = frame.indexOf(Buffer.from('é', 'utf8'));
    expect(charStart).toBeGreaterThan(-1);

    // é is two bytes; each write stops short of a complete character.
    peer.sendBytes(frame.subarray(0, charStart + 1));
    await sleep(10);
    peer.sendBytes(Buffer.concat([frame.subarray(charStart + 1), Buffer.from(delimiter)]));

    await expect(pending).resolves.toMatchObject({ success: true, result: 'café' });
  });

  it('delivers large ordinary events and captures whole and in order', async () => {
    const events = [
      { type: 'game_event', id: 81000001, event: 'PlayerDoTurn', payload: { PlayerID: 0 } },
      { type: 'game_event', event: 'ProbeBroadcast', payload: { [delimiter + '\x01']: (delimiter + '@#$%^! café🌐\x02').repeat(10000) } },
      { type: 'game_event', id: 81000002, event: 'PlayerDoneTurn', payload: { PlayerID: 63 },
        snapshot: { Turn: 81, [delimiter]: (delimiter + '@#$%^! café🌐').repeat(180000) } },
      { type: 'game_event', id: 82000001, event: 'PlayerDoneTurn', payload: { PlayerID: 63 },
        snapshotError: { code: 'CAPTURE_FAILED', message: delimiter } },
      { type: 'game_event', id: 82000002, event: 'PlayerDoTurn', payload: { PlayerID: 0 } },
    ];
    const received: unknown[] = [];
    const append = (event: unknown) => received.push(event);
    connector.on('game_event', append);
    try {
      const framed = events.map(event => JSON.stringify(event).replace(/!(?=@#\$%\^!)/g, '\\u0021')).join(delimiter) + delimiter;
      const bytes = Buffer.from(framed);
      for (let offset = 0; offset < bytes.length; offset += 32767)
        peer.sendBytes(bytes.subarray(offset, offset + 32767));
      await vi.waitFor(() => expect(received).toHaveLength(events.length), { timeout: 10000 });
      expect(received).toEqual(events);
    } finally {
      connector.off('game_event', append);
    }
  });

  it('sends a request whose script contains the delimiter as one frame', async () => {
    const script = `return { ["${delimiter}"] = "${delimiter}@#$%^! café" }`;
    const pending = connector.send({ type: 'lua_execute', script }, 2000);
    const request = await peer.waitForMessage((message) => message.type === 'lua_execute');
    expect(request.script).toBe(script);
    peer.sendFrames(JSON.stringify({ type: 'lua_response', id: request.id, success: true, result: true }));
    await expect(pending).resolves.toMatchObject({ success: true, result: true });
  });

  // The DLL's second read of an unreadable request only finds what precedes the payload.
  it('writes id and type before the payload', async () => {
    const pending = connector.send({ function: 'RoutingFirst', args: [1], type: 'lua_call' } as any, 2000);
    const request = await peer.waitForMessage((message) => message.function === 'RoutingFirst');

    expect(Object.keys(request)).toEqual(['id', 'type', 'function', 'args']);
    peer.sendFrames(JSON.stringify({ type: 'lua_response', id: request.id, success: true, result: true }));
    await expect(pending).resolves.toMatchObject({ success: true });
  });

  // C2, C3, C4: one write, out of order, with a bad frame and an unknown id.
  it('settles each request from its own reply in a coalesced write', async () => {
    const first = connector.send({ type: 'lua_call', function: 'BatchFirst', args: {} }, 2000);
    const second = connector.send({ type: 'lua_call', function: 'BatchSecond', args: {} }, 2000);
    const firstRequest = await peer.waitForMessage((message) => message.function === 'BatchFirst');
    const secondRequest = await peer.waitForMessage((message) => message.function === 'BatchSecond');

    peer.sendFrames(
      'not-json',
      JSON.stringify({ type: 'lua_response', id: 'unknown-request', success: true, result: 'ignored' }),
      JSON.stringify({ type: 'lua_response', id: secondRequest.id, success: true, result: 222 }),
      JSON.stringify({ type: 'lua_response', id: firstRequest.id, success: true, result: 111 })
    );

    await expect(first).resolves.toMatchObject({ success: true, result: 111 });
    await expect(second).resolves.toMatchObject({ success: true, result: 222 });
    expect(connector.getStats().pendingRequests).toBe(0);
  });

  // C2: a partial frame and a partial character from an old socket must not corrupt the next connection.
  // node-ipc's own decoder holds the lone byte today, so this guards the reconnect contract.
  it('clears a partial frame before reading the next connection', async () => {
    const disconnected = waitForEvent(connector, 'disconnected', 5000);
    const reconnected = waitForEvent(connector, 'connected', 5000);
    const clientConnected = waitForEvent(peer, 'client_connected', 5000);

    // Leave an unfinished frame and the first byte of a two-byte character.
    peer.sendBytes(Buffer.concat([
      Buffer.from('{"type":"lua_response","id":"stale"'),
      Buffer.from([0xc3])
    ]));
    await sleep(20);

    await peer.stop();
    await disconnected;
    await peer.start();
    await Promise.all([reconnected, clientConnected]);

    const pending = connector.send({ type: 'lua_call', function: 'FreshAfterReconnect', args: {} }, 2000);
    const request = await peer.waitForMessage((message) => message.function === 'FreshAfterReconnect');
    peer.sendFrames(JSON.stringify({ type: 'lua_response', id: request.id, success: true, result: 'fresh' }));

    await expect(pending).resolves.toMatchObject({ success: true, result: 'fresh' });
  });

  // A capture cut by a disconnect is dropped; the next connection's capture arrives whole, once.
  it('drops a large capture cut by a disconnect and delivers the next capture once', async () => {
    const received: unknown[] = [];
    const append = (event: unknown) => received.push(event);
    const reads = vi.spyOn(connector as any, 'receive');
    connector.on('game_event', append);
    try {
      const cut = { type: 'game_event', id: 90000001, event: 'PlayerDoneTurn', payload: { PlayerID: 63 },
        snapshot: { Turn: 90, Text: 'café🌐'.repeat(300000) } };
      const bytes = Buffer.from(JSON.stringify(cut));
      // Stop halfway through the snapshot, inside a four-byte character.
      const end = bytes.indexOf(Buffer.from('🌐'), Math.floor(bytes.length / 2)) + 2;
      const disconnected = waitForEvent(connector, 'disconnected', 5000);
      const reconnected = waitForEvent(connector, 'connected', 5000);
      const clientConnected = waitForEvent(peer, 'client_connected', 5000);
      peer.sendBytes(bytes.subarray(0, end));
      // Disconnect only once the connector holds the whole prefix, apart from the split character.
      await vi.waitFor(() => {
        const read = reads.mock.calls.reduce((sum, [data]) => sum + Buffer.byteLength(data as any), 0);
        expect(read).toBeGreaterThanOrEqual(end - 2);
      }, { timeout: 5000 });

      await peer.stop();
      await disconnected;
      await peer.start();
      await Promise.all([reconnected, clientConnected]);

      const next = { ...cut, id: 91000001, snapshot: { Turn: 91, Text: '🌐café'.repeat(300000) } };
      const ordinary = { type: 'game_event', id: 91000002, event: 'PlayerDoTurn', payload: { PlayerID: 0 } };
      const framed = Buffer.from(JSON.stringify(next) + delimiter + JSON.stringify(ordinary) + delimiter);
      for (let offset = 0; offset < framed.length; offset += 65531)
        peer.sendBytes(framed.subarray(offset, offset + 65531));
      await vi.waitFor(() => expect(received).toHaveLength(2), { timeout: 10000 });
      expect(received).toEqual([next, ordinary]);
    } finally {
      connector.off('game_event', append);
      reads.mockRestore();
    }
  }, 20000);
});
