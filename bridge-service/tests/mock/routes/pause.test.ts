import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../../src/index.js';
import { dllConnector } from '../../../src/services/dll-connector.js';
import { pauseManager } from '../../../src/services/pause-manager.js';
import { TestServer } from '../../test-utils/helpers.js';
import { restoreSharedMockDLL, startIsolatedMockDLL } from '../../test-utils/isolated-mock.js';
import { MockDLLServer } from '../../test-utils/mock-dll-server.js';

// Manual pause needs an optional native package. Fail its import so pause and resume
// exercise the unavailable-mutex path while the pipe-backed routes stay usable.
vi.mock('windows-mutex-prebuilt', () => {
  throw new Error('windows-mutex-prebuilt is not installed');
});

describe('Pause Routes', () => {
  const testServer = new TestServer();
  let baseUrl: string;
  let mockDLL: MockDLLServer;
  let originalPipeId: string;
  let receivedFrames = '';

  /** Record the raw frames the mock DLL receives from the bridge. */
  const collectFrames = (socket: any) => {
    socket.on('data', (data: Buffer) => {
      receivedFrames += data.toString();
    });
  };

  /** Return the completed pause frames received so far, ignoring other traffic. */
  const pauseFrames = () => receivedFrames
    .split('!@#$%^!')
    .filter(frame => frame.trim())
    .map(frame => JSON.parse(frame))
    .filter(message => ['pause_player', 'unpause_player', 'clear_paused_players'].includes(message.type));

  beforeAll(async () => {
    const isolated = await startIsolatedMockDLL('pause-routes');
    mockDLL = isolated.mockDLL;
    originalPipeId = isolated.originalPipeId;
    mockDLL.on('client_connected', collectFrames);
    baseUrl = await testServer.start(app, 0);
  });

  afterEach(() => {
    pauseManager.finalize();
    receivedFrames = '';
  });

  afterAll(async () => {
    await testServer.stop();
    await restoreSharedMockDLL(mockDLL, originalPipeId);
  });

  it('registers, deduplicates, lists, removes and clears paused players over the wire', async () => {
    await request(baseUrl).post('/external/pause-player/0').expect(200);
    const both = await request(baseUrl).post('/external/pause-player/63').expect(200);
    expect(both.body.result.pausedPlayers).toEqual([0, 63]);

    await vi.waitFor(() => expect(pauseFrames()).toEqual([
      { type: 'pause_player', playerID: 0 },
      { type: 'pause_player', playerID: 63 }
    ]));

    // The docs do not say whether a duplicate registration is resent to the DLL,
    // so only the HTTP set is checked here and the final frames skip pause_player.
    const duplicate = await request(baseUrl).post('/external/pause-player/0').expect(200);
    expect(duplicate.body.result.pausedPlayers).toEqual([0, 63]);

    const listed = await request(baseUrl).get('/external/paused-players').expect(200);
    expect(listed.body.result).toEqual({ pausedPlayers: [0, 63], isGamePaused: false });

    const removedZero = await request(baseUrl).delete('/external/pause-player/0').expect(200);
    expect(removedZero.body.result.pausedPlayers).toEqual([63]);

    const cleared = await request(baseUrl).delete('/external/paused-players').expect(200);
    expect(cleared.body.result).toEqual({ pausedPlayers: [] });

    await request(baseUrl).post('/external/pause-player/63').expect(200);
    const removedUpper = await request(baseUrl).delete('/external/pause-player/63').expect(200);
    expect(removedUpper.body.result.pausedPlayers).toEqual([]);

    await vi.waitFor(() => expect(
      pauseFrames().filter(message => message.type !== 'pause_player')
    ).toEqual([
      { type: 'unpause_player', playerID: 0 },
      { type: 'clear_paused_players' },
      { type: 'unpause_player', playerID: 63 }
    ]));
  });

  it('rejects player ids outside 0 to 63 without changing the set', async () => {
    for (const playerId of [-1, 64]) {
      const register = await request(baseUrl).post(`/external/pause-player/${playerId}`).expect(200);
      expect(register.body).toMatchObject({ success: false, error: { code: 'INVALID_ARGUMENTS' } });

      const unregister = await request(baseUrl).delete(`/external/pause-player/${playerId}`).expect(200);
      expect(unregister.body).toMatchObject({ success: false, error: { code: 'INVALID_ARGUMENTS' } });
    }

    const listed = await request(baseUrl).get('/external/paused-players').expect(200);
    expect(listed.body.result.pausedPlayers).toEqual([]);
    expect(pauseFrames()).toEqual([]);
  });

  it('fails manual pause and resume when the mutex is unavailable', async () => {
    const pause = await request(baseUrl).post('/external/pause').expect(200);
    expect(pause.body).toMatchObject({ success: false, error: { code: 'INTERNAL_ERROR' } });

    const resume = await request(baseUrl).post('/external/resume').expect(200);
    expect(resume.body).toMatchObject({ success: false, error: { code: 'INTERNAL_ERROR' } });

    const register = await request(baseUrl).post('/external/pause-player/5').expect(200);
    expect(register.body.result.pausedPlayers).toEqual([5]);

    const production = await request(baseUrl).post('/external/production-mode').send({ enabled: true }).expect(200);
    expect(production.body.result).toEqual({ productionMode: true });

    const listed = await request(baseUrl).get('/external/paused-players').expect(200);
    expect(listed.body.result).toEqual({ pausedPlayers: [5], isGamePaused: false });

    // Restore the default so later cases start from the same state.
    const productionOff = await request(baseUrl).post('/external/production-mode').send({ enabled: false }).expect(200);
    expect(productionOff.body.result).toEqual({ productionMode: false });
  });

  it('reports DLL_DISCONNECTED for a failed registration and leaves it out of the list', async () => {
    await mockDLL.stop();
    await vi.waitFor(() => expect(dllConnector.isConnected()).toBe(false), { timeout: 5000 });

    try {
      const register = await request(baseUrl).post('/external/pause-player/8').expect(200);
      expect(register.body).toMatchObject({ success: false, error: { code: 'DLL_DISCONNECTED' } });

      const listed = await request(baseUrl).get('/external/paused-players').expect(200);
      expect(listed.body.result.pausedPlayers).toEqual([]);

      const unregister = await request(baseUrl).delete('/external/pause-player/8').expect(200);
      expect(unregister.body).toMatchObject({ success: false, error: { code: 'DLL_DISCONNECTED' } });
    } finally {
      await dllConnector.disconnect();
    }
  });
});
