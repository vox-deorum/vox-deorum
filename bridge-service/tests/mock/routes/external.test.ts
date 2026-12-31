/**
 * External function routes: registration, listing, removal and call dispatch.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { testServer } from '../../../../scripts/tests/loopback-server.js';
import { app } from '../../../src/index.js';
import bridgeService from '../../../src/service.js';
import { pauseManager } from '../../../src/services/pause-manager.js';
import { ErrorCode } from '../../../src/types/api.js';
import { globalMockDLL } from '../../setup.js';
import { cleanupAllExternalFunctions, expectErrorResponse } from '../../test-utils/helpers.js';
import type { MockDLLServer } from '../../test-utils/mock-dll-server.js';
import {
  ExternalCallbackServer,
  recordDllFrames,
  sendExternalCall,
  type DllFrameRecorder
} from '../../test-utils/external-helpers.js';

const server = testServer(app);

/** List the functions currently registered through the public route. */
async function listFunctions(): Promise<Array<Record<string, any>>> {
  const response = await request(server).get('/external/functions').expect(200);
  expect(response.body.success).toBe(true);
  return response.body.result.functions;
}

/** Register a function through the public route and expect the route envelope. */
function register(registration: Record<string, unknown>) {
  return request(server).post('/external/register').send(registration).expect(200);
}

describe('External Routes', () => {
  const callback = new ExternalCallbackServer();
  let frames: DllFrameRecorder;
  let mockDll: MockDLLServer;

  beforeAll(async () => {
    await callback.start();
    mockDll = globalMockDLL as MockDLLServer;
    frames = recordDllFrames(mockDll);
    await bridgeService.start();
  });

  afterAll(async () => {
    frames.stop();
    await bridgeService.shutdown();
    pauseManager.finalize();
    await callback.stop();
  });

  describe('External Function Management', () => {
    afterEach(async () => {
      await cleanupAllExternalFunctions(server);
    });

    it('registers, lists, removes and re-registers functions', async () => {
      const alpha = { name: 'alphaFunction', url: callback.url, async: true, description: 'alpha binding' };
      const alphaFrame = frames.waitFor(frame => frame.type === 'external_register' && frame.name === alpha.name);
      expect((await register(alpha)).body).toMatchObject({ success: true });
      expect(await alphaFrame).toMatchObject({ type: 'external_register', name: alpha.name, async: true });
      const [listedAlpha] = await listFunctions();
      expect(listedAlpha).toMatchObject({ ...alpha, timeout: 5000 });
      expect(listedAlpha.registeredAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

      const duplicate = await register({ ...alpha, url: `${callback.url}/other` });
      expectErrorResponse(duplicate, ErrorCode.INVALID_ARGUMENTS, 'already registered');
      expect(await listFunctions()).toEqual([expect.objectContaining({ name: alpha.name, url: alpha.url })]);

      const beta = { name: 'betaFunction', url: callback.url, async: false, timeout: 1200, description: 'beta binding' };
      const betaFrame = frames.waitFor(frame => frame.type === 'external_register' && frame.name === beta.name);
      await register(beta);
      expect(await betaFrame).toMatchObject({ async: false });
      const functions = await listFunctions();
      expect(functions).toHaveLength(2);
      expect(functions.find(f => f.name === beta.name)).toMatchObject(beta);

      const unregisterFrame = frames.waitFor(frame => frame.type === 'external_unregister' && frame.name === alpha.name);
      expect((await request(server).delete(`/external/register/${alpha.name}`).expect(200)).body).toMatchObject({ success: true });
      expect(await unregisterFrame).toMatchObject({ name: alpha.name });
      expect((await listFunctions()).map(f => f.name)).toEqual([beta.name]);
      expectErrorResponse(
        await request(server).delete(`/external/register/${alpha.name}`).expect(200),
        ErrorCode.INVALID_FUNCTION,
        'not registered'
      );

      const rebound = { name: alpha.name, url: `${callback.url}/v2`, async: false, timeout: 250, description: 'alpha rebind' };
      const reRegisterFrame = frames.waitFor(frame => frame.type === 'external_register' && frame.name === rebound.name);
      await register(rebound);
      expect(await reRegisterFrame).toMatchObject({ async: false });
      const reboundFunctions = await listFunctions();
      expect(reboundFunctions).toHaveLength(2);
      expect(reboundFunctions.find(f => f.name === rebound.name)).toMatchObject(rebound);
    });

    it('rejects invalid registrations without changing the list', async () => {
      const before = await listFunctions();
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ name: '123-invalid!', url: callback.url, async: true }, 'valid identifier'],
        [{ name: 'invalidUrlFunction', url: 'not-a-valid-url', async: true }, 'valid URL'],
        [{ name: 'fileSchemeFunction', url: 'file:///example', async: true }, 'http or https'],
        [{ name: 'negativeTimeout', url: callback.url, async: true, timeout: -1000 }, 'positive integer'],
        [{ name: 'nonBooleanAsync', url: callback.url, async: 'yes' }, 'boolean'],
        [{ name: 'fractionalTimeout', url: callback.url, async: true, timeout: 1.5 }, 'positive integer']
      ];

      for (const [registration, message] of cases) {
        expectErrorResponse(await register(registration), ErrorCode.INVALID_ARGUMENTS, message);
      }

      // The unsupported scheme is refused before the DLL is notified.
      await expect(
        frames.waitFor(frame => frame.type === 'external_register' && frame.name === 'fileSchemeFunction', 150)
      ).rejects.toThrow('Timed out');

      expect(await listFunctions()).toEqual(before);
    });
  });

  describe('External Function Calls', () => {
    const registrations = [
      { name: 'syncEchoFunction', async: false, timeout: 2000 },
      { name: 'asyncEchoFunction', async: true, timeout: 2000 },
      { name: 'timeoutEchoFunction', async: false, timeout: 250 }
    ];

    beforeAll(async () => {
      for (const registration of registrations) {
        await register({ ...registration, url: callback.url });
      }
    });

    afterAll(async () => {
      await cleanupAllExternalFunctions(server);
    });

    afterEach(() => {
      callback.reset();
    });

    it.each([
      { mode: 'synchronous', functionName: 'syncEchoFunction', async: false, id: 'sync-call-1', args: 'sync arguments' },
      { mode: 'asynchronous', functionName: 'asyncEchoFunction', async: true, id: 'async-call-1', args: 'async arguments' }
    ])('dispatches a $mode call and returns its response frame', async ({ functionName, async, id, args }) => {
      const responseFrame = frames.waitFor(frame => frame.type === 'external_response' && frame.id === id);

      sendExternalCall(mockDll, { function: functionName, args, id, async });

      expect(await responseFrame).toMatchObject({ id, success: true, result: args });
      expect(callback.lastRequest).toMatchObject({ args });
    });

    it('reports a failed callback and keeps the registration usable without retrying', async () => {
      callback.setMode('fail');

      const failedFrame = frames.waitFor(frame => frame.type === 'external_response' && frame.id === 'failed-call-1');
      sendExternalCall(mockDll, { function: 'syncEchoFunction', args: 'failure arguments', id: 'failed-call-1', async: false });

      // A non-2xx callback response is reported as NETWORK_ERROR, the confirmed contract.
      expect(await failedFrame).toMatchObject({
        id: 'failed-call-1',
        success: false,
        error: { code: ErrorCode.NETWORK_ERROR }
      });

      expect(callback.callCount).toBe(1);

      callback.setMode('echo');
      const recoveredFrame = frames.waitFor(frame => frame.type === 'external_response' && frame.id === 'recovered-call-1');
      sendExternalCall(mockDll, { function: 'syncEchoFunction', args: 'recovered arguments', id: 'recovered-call-1', async: false });

      await expect(recoveredFrame).resolves.toMatchObject({
        id: 'recovered-call-1',
        success: true,
        result: 'recovered arguments'
      });
      expect(callback.callCount).toBe(2);
    });

    it('times out an unanswered callback and recovers on the next call', async () => {
      callback.setMode('hold');

      const timeoutFrame = frames.waitFor(frame => frame.type === 'external_response' && frame.id === 'timeout-call-1');
      sendExternalCall(mockDll, { function: 'timeoutEchoFunction', args: 'timeout arguments', id: 'timeout-call-1', async: false });
      await expect(timeoutFrame).resolves.toMatchObject({
        id: 'timeout-call-1',
        success: false,
        error: { code: ErrorCode.CALL_TIMEOUT }
      });

      callback.setMode('echo');
      const recoveredFrame = frames.waitFor(frame => frame.type === 'external_response' && frame.id === 'timeout-recovered-1');
      sendExternalCall(mockDll, { function: 'timeoutEchoFunction', args: 'after timeout', id: 'timeout-recovered-1', async: false });
      await expect(recoveredFrame).resolves.toMatchObject({
        id: 'timeout-recovered-1',
        success: true,
        result: 'after timeout'
      });
    });

    it('reports an unreachable callback as a network error', async () => {
      // Start a callback, then close it so its loopback port refuses connections.
      const offline = new ExternalCallbackServer();
      await offline.start();
      const url = offline.url;
      await offline.stop();

      await register({ name: 'offlineEchoFunction', url, async: false, timeout: 2000 });

      const failedFrame = frames.waitFor(frame => frame.type === 'external_response' && frame.id === 'offline-call-1');
      sendExternalCall(mockDll, { function: 'offlineEchoFunction', args: 'offline arguments', id: 'offline-call-1', async: false });

      await expect(failedFrame).resolves.toMatchObject({
        id: 'offline-call-1',
        success: false,
        error: { code: ErrorCode.NETWORK_ERROR }
      });
    });

    it('rejects a call to an unregistered function without contacting the callback', async () => {
      const responseFrame = frames.waitFor(frame => frame.type === 'external_response' && frame.id === 'unknown-call-1');
      sendExternalCall(mockDll, { function: 'unregisteredFunction', args: 'ignored', id: 'unknown-call-1', async: false });

      await expect(responseFrame).resolves.toMatchObject({
        id: 'unknown-call-1',
        success: false,
        error: { code: ErrorCode.INVALID_FUNCTION }
      });
      expect(callback.callCount).toBe(0);
    });
  });
});
