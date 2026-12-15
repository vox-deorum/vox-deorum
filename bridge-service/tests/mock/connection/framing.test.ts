/**
 * DLL pipe framing - split chunks, coalesced frames, and a stale partial frame.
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

  // C2: a partial frame from an old socket must not corrupt the next connection.
  it('clears a partial frame before reading the next connection', async () => {
    const disconnected = waitForEvent(connector, 'disconnected', 5000);
    const reconnected = waitForEvent(connector, 'connected', 5000);
    const clientConnected = waitForEvent(peer, 'client_connected', 5000);

    peer.sendRaw('{"type":"lua_response","id":"stale"');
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
