/**
 * DLL request timeouts - an unanswered call times out without breaking the pipe.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import { DLLConnector } from '../../../src/services/dll-connector.js';
import {
  ConnectionPeer,
  ConnectionPeerContext,
  startConnectionPeer,
  stopConnectionPeer
} from './connection-peer.js';

describe('DLLConnector request timeout', () => {
  let context: ConnectionPeerContext;
  let peer: ConnectionPeer;
  let connector: DLLConnector;

  beforeAll(async () => {
    context = await startConnectionPeer('connection-timeout');
    peer = context.peer;
    connector = new DLLConnector();
    await expect(connector.connect()).resolves.toBe(true);
  });

  afterAll(async () => {
    await connector.disconnect();
    await stopConnectionPeer(context);
  });

  // C5: the pending entry is removed at the deadline and a late reply is ignored.
  it('times out a held request and ignores its late reply', async () => {
    const timedOut = connector.send(
      { type: 'lua_call', id: 'slow-request', function: 'SlowCall', args: {} },
      100
    );
    await peer.waitForMessage((message) => message.id === 'slow-request');
    expect(connector.getStats().pendingRequests).toBe(1);

    const timeoutResponse = await timedOut;
    expect(timeoutResponse).toMatchObject({ success: false, error: { code: 'CALL_TIMEOUT' } });
    expect(connector.getStats().pendingRequests).toBe(0);

    const next = connector.send({ type: 'lua_call', function: 'NextCall', args: {} }, 1000);
    const nextRequest = await peer.waitForMessage((message) => message.function === 'NextCall');

    peer.sendFrames(JSON.stringify({
      type: 'lua_response',
      id: 'slow-request',
      success: true,
      result: 'late'
    }));
    await sleep(20);
    expect(connector.getStats().pendingRequests).toBe(1);

    peer.sendFrames(JSON.stringify({
      type: 'lua_response',
      id: nextRequest.id,
      success: true,
      result: 'next'
    }));
    await expect(next).resolves.toMatchObject({ success: true, result: 'next' });
    expect(connector.getStats().pendingRequests).toBe(0);
  });
});
