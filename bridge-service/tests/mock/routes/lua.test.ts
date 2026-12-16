/**
 * Lua route tests - Covers function calls, batches, scripts, and the registry mirror.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { app } from '../../../src/index.js';
import { dllConnector } from '../../../src/services/dll-connector.js';
import { luaManager } from '../../../src/services/lua-manager.js';
import { ErrorCode } from '../../../src/types/api.js';
import { IPCMessage } from '../../../src/types/event.js';
import { LuaCallMessage, LuaExecuteMessage, LuaTarget } from '../../../src/types/lua.js';
import { globalMockDLL } from '../../setup.js';
import { MockDLLServer } from '../../test-utils/mock-dll-server.js';
import { expectErrorResponse, TestServer } from '../../test-utils/helpers.js';
import { TEST_TIMEOUTS } from '../../test-utils/constants.js';

/** A fixture frame the fake DLL sends over the pipe. */
type DllFrame = { type: string } & Record<string, unknown>;

let testServer: TestServer;
let baseUrl: string;
let mockDLL: MockDLLServer;

/** Wait for the next `count` frames of one type sent towards the DLL. */
function nextFrames<T>(type: string, count = 1): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const frames: T[] = [];
    const timer = setTimeout(() => {
      dllConnector.off('ipc_send', onSend);
      reject(new Error(`Timed out waiting for ${count} ${type} frame(s)`));
    }, TEST_TIMEOUTS.SHORT);

    function onSend(frame: IPCMessage): void {
      if (frame.type !== type) return;
      frames.push(frame as T);
      if (frames.length === count) {
        clearTimeout(timer);
        dllConnector.off('ipc_send', onSend);
        resolve(frames);
      }
    }

    dllConnector.on('ipc_send', onSend);
  });
}

/** Send a fixture reply; it must beat the mock DLL's own 50ms reply to the same request id. */
function sendFrame(frame: DllFrame): void {
  mockDLL.sendRawMessage(frame);
}

/** Read the mirrored registry names through HTTP. */
async function getFunctionNames(): Promise<string[]> {
  const response = await request(baseUrl).get('/lua/functions').expect(200);
  return response.body.result.functions;
}

describe('Lua routes', () => {
  beforeAll(async () => {
    if (!globalMockDLL) throw new Error('Mock DLL was not started');
    mockDLL = globalMockDLL;
    mockDLL.addLuaFunction('EchoCall', (args) => ({ received: args }));
    testServer = new TestServer();
    baseUrl = await testServer.start(app, 0);
  }, TEST_TIMEOUTS.LONG);

  afterAll(async () => {
    await testServer.stop();
  }, TEST_TIMEOUTS.LONG);

  it('executes a script through the DLL and returns its outcome', async () => {
    const script = 'return Game.GetGameTurn()';
    const sentScript = nextFrames<LuaExecuteMessage>('lua_execute');
    const scriptRequest = request(baseUrl).post('/lua/execute').send({ script })
      .expect(200).then((response) => response);
    const [scriptFrame] = await sentScript;
    expect(scriptFrame.script).toBe(script);
    expect(scriptFrame).not.toHaveProperty('target');
    sendFrame({ type: 'lua_response', id: scriptFrame.id, success: true, result: 123 });
    expect((await scriptRequest).body).toMatchObject({ success: true, result: 123 });

    const sentFailure = nextFrames<LuaExecuteMessage>('lua_execute');
    const failureRequest = request(baseUrl).post('/lua/execute').send({ script: 'error("no such thing")' })
      .expect(200).then((response) => response);
    const [failureFrame] = await sentFailure;
    const scriptError = { code: 'LUA_EXECUTION_ERROR', message: 'no such thing' };
    sendFrame({ type: 'lua_response', id: failureFrame.id, success: false, error: scriptError });
    expect((await failureRequest).body).toMatchObject({ success: false, error: scriptError });
  });

  it('returns a Lua script failure as HTTP 200 with the DLL code and message', async () => {
    const sentScript = nextFrames<LuaExecuteMessage>('lua_execute');
    const scriptRequest = request(baseUrl).post('/lua/execute')
      .send({ script: 'local x = ; return x' })
      .expect(200).then((response) => response);
    const [scriptFrame] = await sentScript;
    const dllError = {
      code: 'LUA_EXECUTION_ERROR',
      message: "Failed to execute script: [string \"local x = ; return x\"]:1: unexpected symbol near ';'"
    };
    sendFrame({ type: 'lua_response', id: scriptFrame.id, success: false, error: dllError });
    const body = (await scriptRequest).body;
    expect(body).toMatchObject({ success: false, error: dllError });
  });

  it.each([
    { payload: {}, name: 'a missing script field' },
    { payload: { script: '' }, name: 'an empty script' },
    { payload: { script: 42 }, name: 'a numeric script' }
  ])('rejects $name with INVALID_SCRIPT', async ({ payload }) => {
    const response = await request(baseUrl).post('/lua/execute').send(payload).expect(200);
    expectErrorResponse(response, ErrorCode.INVALID_SCRIPT);
  });

  it.each(['gameplay', 'client'] as LuaTarget[])('forwards an explicit %s target to the DLL', async (target) => {
    const sentScript = nextFrames<LuaExecuteMessage>('lua_execute');
    const scriptRequest = request(baseUrl).post('/lua/execute')
      .send({ script: 'return 7', target }).expect(200).then((response) => response);
    const [scriptFrame] = await sentScript;
    expect(scriptFrame.target).toBe(target);
    expect(scriptFrame.script).toBe('return 7');
    sendFrame({ type: 'lua_response', id: scriptFrame.id, success: true, result: 7 });
    expect((await scriptRequest).body).toMatchObject({ success: true, result: 7 });
  });

  it.each([
    { target: null, name: 'a null target' },
    { target: 42, name: 'a numeric target' },
    { target: true, name: 'a boolean target' },
    { target: { context: 'client' }, name: 'an object target' },
    { target: ['client'], name: 'an array target' },
    { target: 'Client', name: 'a differently cased target' },
    { target: 'ui', name: 'an unknown target' }
  ])('rejects $name with INVALID_TARGET before dispatch', async ({ target }) => {
    const sendSpy = vi.spyOn(dllConnector, 'send');
    try {
      const response = await request(baseUrl).post('/lua/execute')
        .send({ script: 'return 1', target }).expect(200);
      expectErrorResponse(response, ErrorCode.INVALID_TARGET);
      expect(sendSpy).not.toHaveBeenCalled();
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('correlates a failure and a success to the request that owns each id', async () => {
    const sentScripts = nextFrames<LuaExecuteMessage>('lua_execute', 2);
    const gameplayRequest = request(baseUrl).post('/lua/execute')
      .send({ script: 'return "gameplay"', target: 'gameplay' }).expect(200)
      .then((response) => response);
    const clientRequest = request(baseUrl).post('/lua/execute')
      .send({ script: 'return "client"', target: 'client' }).expect(200)
      .then((response) => response);
    const frames = await sentScripts;
    const gameplayFrame = frames.find((frame) => frame.script === 'return "gameplay"')!;
    const clientFrame = frames.find((frame) => frame.script === 'return "client"')!;
    const clientError = { code: 'LUA_EXECUTION_ERROR', message: 'the client script failed' };
    sendFrame({ type: 'lua_response', id: clientFrame.id, success: false, error: clientError });
    sendFrame({ type: 'lua_response', id: gameplayFrame.id, success: true, result: 'gameplay' });
    const [gameplayResponse, clientResponse] = await Promise.all([gameplayRequest, clientRequest]);
    expect(gameplayFrame.target).toBe('gameplay');
    expect(clientFrame.target).toBe('client');
    expect(gameplayResponse.body).toMatchObject({ success: true, result: 'gameplay' });
    expect(clientResponse.body).toMatchObject({ success: false, error: clientError });
  });

  it('rejects an invalid target in the manager before dispatch', async () => {
    const sendSpy = vi.spyOn(dllConnector, 'send');
    try {
      const response = await luaManager.executeScript({
        script: 'return 1',
        target: null as unknown as LuaTarget
      });
      expect(response).toMatchObject({ success: false, error: { code: ErrorCode.INVALID_TARGET } });
      expect(sendSpy).not.toHaveBeenCalled();
    } finally {
      sendSpy.mockRestore();
    }
  });

  it('mirrors register, unregister, and clear events through GET /lua/functions', async () => {
    sendFrame({ type: 'lua_register', function: 'GetEmpireMood', description: 'Returns the empire mood' });
    sendFrame({ type: 'lua_register', function: 'GetCityOutlook', description: 'Returns the city outlook' });
    await vi.waitFor(async () => {
      expect(await getFunctionNames()).toEqual(['GetEmpireMood', 'GetCityOutlook']);
    }, TEST_TIMEOUTS.SHORT);

    sendFrame({ type: 'lua_unregister', function: 'GetEmpireMood' });
    await vi.waitFor(async () => {
      const names = await getFunctionNames();
      expect(names).toContain('GetCityOutlook');
      expect(names).not.toContain('GetEmpireMood');
    }, TEST_TIMEOUTS.SHORT);

    sendFrame({ type: 'lua_clear' });
    await vi.waitFor(async () => {
      expect(await getFunctionNames()).toEqual([]);
    }, TEST_TIMEOUTS.SHORT);
  });

  it('calls a function with its arguments and defaults missing args to an empty object', async () => {
    const withArgs = await request(baseUrl).post('/lua/call')
      .send({ function: 'EchoCall', args: { playerId: 7 } }).expect(200);
    expect(withArgs.body).toMatchObject({ success: true, result: { received: { playerId: 7 } } });

    const withoutArgs = await request(baseUrl).post('/lua/call')
      .send({ function: 'EchoCall' }).expect(200);
    expect(withoutArgs.body).toMatchObject({ success: true, result: { received: {} } });
  });

  it('rejects a call without a function name', async () => {
    const response = await request(baseUrl).post('/lua/call')
      .send({ args: { playerId: 1 } }).expect(200);
    expectErrorResponse(response, ErrorCode.INVALID_ARGUMENTS);
  });

  it('passes a DLL function failure through unchanged', async () => {
    const sentCall = nextFrames<LuaCallMessage>('lua_call');
    const callRequest = request(baseUrl).post('/lua/call').send({ function: 'NotRegistered', args: {} })
      .expect(200).then((response) => response);
    const [callFrame] = await sentCall;
    const callError = { code: 'INVALID_FUNCTION', message: 'No such function' };
    sendFrame({ type: 'lua_response', id: callFrame.id, success: false, error: callError });
    expect((await callRequest).body).toMatchObject({ success: false, error: callError });
  });

  it('returns batch results in request order when the DLL replies in reverse', async () => {
    const sentBatch = nextFrames<LuaCallMessage>('lua_call', 2);
    const batchRequest = request(baseUrl).post('/lua/batch')
      .send([
        { function: 'GetPlayerName', args: { playerId: 7 } },
        { function: 'GetCurrentTurn' }
      ]).expect(200).then((response) => response);
    const [playerFrame, turnFrame] = await sentBatch;
    expect(playerFrame.args).toEqual({ playerId: 7 });
    expect(turnFrame.args).toEqual({});
    sendFrame({ type: 'lua_response', id: turnFrame.id, success: true, result: 42 });
    sendFrame({ type: 'lua_response', id: playerFrame.id, success: true, result: 'Player 7' });
    const results = (await batchRequest).body.result.results;
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ success: true, result: 'Player 7' });
    expect(results[1]).toMatchObject({ success: true, result: 42 });
  });

  it.each([
    { payload: [], name: 'an empty batch array' },
    { payload: { function: 'EchoCall', args: {} }, name: 'a non-array batch request' }
  ])('rejects $name with INVALID_ARGUMENTS', async ({ payload }) => {
    const response = await request(baseUrl).post('/lua/batch').send(payload).expect(200);
    expectErrorResponse(response, ErrorCode.INVALID_ARGUMENTS);
  });

  it('keeps per-result codes and order for a mixed batch', async () => {
    const sentBatch = nextFrames<LuaCallMessage>('lua_call', 2);
    const batchRequest = request(baseUrl).post('/lua/batch')
      .send([
        { function: 'GetPlayerName', args: { playerId: 1 } },
        { function: 'NotRegistered', args: {} }
      ]).expect(200).then((response) => response);
    const [okFrame, failFrame] = await sentBatch;
    const callError = { code: 'INVALID_FUNCTION', message: 'No such function' };
    sendFrame({ type: 'lua_response', id: failFrame.id, success: false, error: callError });
    sendFrame({ type: 'lua_response', id: okFrame.id, success: true, result: 'Player 1' });
    const batchResponse = await batchRequest;
    expect(batchResponse.body.success).toBe(true);
    const results = batchResponse.body.result.results;
    expect(results).toHaveLength(2);
    expect(results[0]).toMatchObject({ success: true, result: 'Player 1' });
    expect(results[1]).toMatchObject({ success: false, error: callError });
  });

  it('fails a Lua call while the DLL is disconnected', async () => {
    await dllConnector.disconnect();
    try {
      const response = await request(baseUrl).post('/lua/call')
        .send({ function: 'EchoCall', args: {} }).expect(200);
      expectErrorResponse(response, ErrorCode.DLL_DISCONNECTED);
    } finally {
      await expect(dllConnector.connect()).resolves.toBe(true);
    }
  });
});
