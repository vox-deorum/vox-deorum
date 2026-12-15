/**
 * DLL connection lifespan - waiting for the pipe, losing it, and shutting down.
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

/** Resolve on the next disconnected event, failing when it never arrives. */
function waitForDisconnected(connector: DLLConnector, timeoutMs: number): Promise<void> {
  let settled = false;
  const timeout = sleep(timeoutMs).then(() => {
    if (!settled) throw new Error('Timed out waiting for the DLL disconnect');
  });
  const event = new Promise<void>((resolve) => {
    connector.once('disconnected', () => {
      settled = true;
      resolve();
    });
  });

  return Promise.race([event, timeout]);
}

describe('DLLConnector connection lifespan', () => {
  let context: ConnectionPeerContext;
  let peer: ConnectionPeer;
  let connector: DLLConnector | undefined;

  beforeAll(async () => {
    context = await startConnectionPeer('connection-lifecycle');
    peer = context.peer;
  });

  afterAll(async () => {
    await connector?.disconnect();
    await stopConnectionPeer(context);
  });

  afterEach(async () => {
    await connector?.disconnect();
    connector = undefined;
    peer.clearMessages();
  });

  // C1: the bridge waits for the game, dials when the pipe appears, and calls.
  it('connects when the matching pipe appears and completes a call', async () => {
    await peer.stop();
    connector = new DLLConnector();

    const connected = waitForEvent(connector, 'connected', 5000);
    await expect(connector.connect()).resolves.toBe(false);
    expect(connector.isConnected()).toBe(false);
    expect(connector.getStats().reconnectAttempts).toBeGreaterThan(0);

    // Opening the pipe is enough; the scheduled retry dials it without help.
    await peer.start();
    await connected;
    expect(connector.getStats().reconnectAttempts).toBe(0);

    const call = connector.send({ type: 'lua_call', function: 'GetPlayerName', args: {} }, 2000);
    const request = await peer.waitForMessage((message) => message.function === 'GetPlayerName');
    peer.sendFrames(JSON.stringify({
      type: 'lua_response',
      id: request.id,
      success: true,
      result: 'Mock Player'
    }));

    await expect(call).resolves.toMatchObject({ success: true, result: 'Mock Player' });
    expect(connector.getStats().pendingRequests).toBe(0);
  });

  // C5: a peer drop settles held requests and rejects new sends at once.
  it('settles held requests as disconnected when the peer drops', async () => {
    connector = new DLLConnector();
    await expect(connector.connect()).resolves.toBe(true);
    peer.clearMessages();

    const first = connector.send({ type: 'lua_call', id: 'held-one', function: 'HoldOne', args: {} }, 5000);
    const second = connector.send({ type: 'lua_call', id: 'held-two', function: 'HoldTwo', args: {} }, 5000);
    await peer.waitForMessage((message) => message.id === 'held-one');
    await peer.waitForMessage((message) => message.id === 'held-two');
    expect(connector.getStats().pendingRequests).toBe(2);

    peer.dropClient();

    await expect(first).resolves.toMatchObject({
      success: false,
      error: { code: 'DLL_DISCONNECTED' }
    });
    await expect(second).resolves.toMatchObject({
      success: false,
      error: { code: 'DLL_DISCONNECTED' }
    });
    expect(connector.getStats().pendingRequests).toBe(0);
    expect(connector.isConnected()).toBe(false);

    const startedAt = Date.now();
    const rejected = await connector.send({ type: 'lua_call', function: 'AfterDrop', args: {} });
    expect(rejected).toMatchObject({ success: false, error: { code: 'DLL_DISCONNECTED' } });
    expect(Date.now() - startedAt).toBeLessThan(500);
    expect(connector.getStats().reconnectAttempts).toBeGreaterThan(0);
  });

  // C6: shutdown settles a held request, is repeatable, and never dials again.
  it('settles a held request and stops reconnecting on shutdown', async () => {
    connector = new DLLConnector();
    await expect(connector.connect()).resolves.toBe(true);
    peer.clearMessages();

    const held = connector.send({ type: 'lua_call', id: 'shutdown-held', function: 'ShutdownHeld', args: {} }, 5000);
    await peer.waitForMessage((message) => message.id === 'shutdown-held');
    expect(connector.getStats().pendingRequests).toBe(1);

    await connector.disconnect();
    await expect(held).resolves.toMatchObject({
      success: false,
      error: { code: 'DLL_DISCONNECTED' }
    });
    expect(connector.isConnected()).toBe(false);
    expect(connector.getStats().pendingRequests).toBe(0);

    const connectionsBefore = peer.connectionCount;
    await expect(connector.disconnect()).resolves.toBeUndefined();
    expect(peer.connectionCount).toBe(connectionsBefore);

    // A retry that was already scheduled is cleared by the shutdown.
    await expect(connector.connect()).resolves.toBe(true);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const disconnected = waitForDisconnected(connector, 2000);
      peer.dropClient();
      await disconnected;
      expect(connector.getStats().reconnectAttempts).toBeGreaterThan(0);

      await connector.disconnect();
      vi.advanceTimersByTime(5000);
      await sleep(50);
      expect(peer.connectionCount).toBe(connectionsBefore + 1);
    } finally {
      vi.useRealTimers();
    }
  });
});
