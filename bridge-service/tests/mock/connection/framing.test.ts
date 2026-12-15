/**
 * DLL pipe framing - split chunks, coalesced frames, and a stale partial frame.
 *
 * node-ipc's client decodes socket chunks with its own UTF-8 decoder today
 * (dao/client.js calls socket.setEncoding('utf8')), so the split-byte cases
 * below guard the wire contract rather than DLLConnector's decoder directly.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
});
