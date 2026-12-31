/**
 * DLL reconnect state - registrations and production mode are replayed,
 * while paused players are cleared and left out.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { testServer } from '../../../../scripts/tests/loopback-server.js';
import { app } from '../../../src/index.js';
import bridgeService from '../../../src/service.js';
import { dllConnector } from '../../../src/services/dll-connector.js';
import { externalManager } from '../../../src/services/external-manager.js';
import { pauseManager } from '../../../src/services/pause-manager.js';
import { waitForEvent } from '../../test-utils/helpers.js';
import {
  ConnectionPeer,
  ConnectionPeerContext,
  startConnectionPeer,
  stopConnectionPeer
} from './connection-peer.js';

const server = testServer(app);

const externalUrl = 'http://127.0.0.1:19876/execute';

describe('DLL reconnect state', () => {
  let context: ConnectionPeerContext;
  let peer: ConnectionPeer;

  beforeAll(async () => {
    context = await startConnectionPeer('connection-reconnect-state');
    peer = context.peer;
    await bridgeService.start();
  });

  afterEach(async () => {
    pauseManager.setProductionMode(false);
    pauseManager.finalize();
    for (const func of externalManager.getFunctions().result?.functions ?? []) {
      await externalManager.unregisterFunction(func.name);
    }
    peer.clearMessages();
  });

  afterAll(async () => {
    await bridgeService.shutdown();
    pauseManager.finalize();
    await stopConnectionPeer(context);
  });

  // X2, P3, P4: one real drop and reconnect covers all three saved states.
  it('replays registrations and production mode but not paused players', async () => {
    await request(server)
      .post('/external/register')
      .send({ name: 'asyncFunction', url: externalUrl, async: true })
      .expect(200);
    await request(server)
      .post('/external/register')
      .send({ name: 'syncFunction', url: externalUrl, async: false })
      .expect(200);
    await request(server).post('/external/pause-player/9').expect(200);
    await request(server).post('/external/production-mode').send({ enabled: true }).expect(200);

    const before = await request(server).get('/external/paused-players').expect(200);
    expect(before.body.result.pausedPlayers).toEqual([9]);

    peer.clearMessages();
    const disconnected = waitForEvent(dllConnector, 'disconnected', 5000);
    const reconnected = waitForEvent(dllConnector, 'connected', 8000);
    const clientConnected = waitForEvent(peer, 'client_connected', 8000);

    await peer.stop();
    await disconnected;
    expect(pauseManager.getPausedPlayers()).toEqual([]);

    const downRegistration = await request(server)
      .post('/external/register')
      .send({ name: 'whileDownFunction', url: externalUrl, async: false })
      .expect(200);
    expect(downRegistration.body).toMatchObject({
      success: false,
      error: { code: 'DLL_DISCONNECTED' }
    });

    await peer.start();
    await Promise.all([reconnected, clientConnected]);

    // This call is a stream barrier: every replayed frame is already on the pipe.
    const freshResponse = request(server)
      .post('/lua/call')
      .send({ function: 'GetCurrentTurn', args: {} })
      .then((response) => response);
    const freshRequest = await peer.waitForMessage(
      (message) => message.type === 'lua_call' && message.function === 'GetCurrentTurn'
    );
    peer.sendFrames(JSON.stringify({
      type: 'lua_response',
      id: freshRequest.id,
      success: true,
      result: 42
    }));
    const fresh = await freshResponse;
    expect(fresh.body).toMatchObject({ success: true, result: 42 });

    const replayed = peer.messages.filter((message) => message !== freshRequest);
    expect(replayed).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'external_register', name: 'asyncFunction', async: true }),
      expect.objectContaining({ type: 'external_register', name: 'syncFunction', async: false }),
      expect.objectContaining({ type: 'external_register', name: 'whileDownFunction', async: false }),
      expect.objectContaining({ type: 'set_production_mode', enabled: true })
    ]));
    expect(replayed.filter((message) => message.type === 'pause_player')).toEqual([]);

    const after = await request(server).get('/external/paused-players').expect(200);
    expect(after.body.result.pausedPlayers).toEqual([]);
  });
});
