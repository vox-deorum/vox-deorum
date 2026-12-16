/** Check LuaFunction target storage, registration, and re-registration. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  addFunction: vi.fn(),
  executeLuaScript: vi.fn(),
  callLuaFunction: vi.fn(),
}));

vi.mock('../../../src/server.js', () => ({
  MCPServer: {
    getInstance: () => ({ getBridgeManager: () => bridge }),
  },
}));

import { LuaFunction } from '../../../src/bridge/lua-function.js';

beforeEach(() => {
  vi.clearAllMocks();
  bridge.executeLuaScript.mockResolvedValue({ success: true, result: true });
});

describe('LuaFunction script targets', () => {
  it('defaults a new function to gameplay for registration', async () => {
    const fn = new LuaFunction('GetSeeds', [], ' return 1');

    expect(fn.target).toBe('gameplay');
    await expect(fn.register()).resolves.toBe(true);
    expect(bridge.addFunction).toHaveBeenCalledWith(fn);
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(
      expect.stringContaining('Game.RegisterFunction("GetSeeds"'),
      'gameplay',
    );
  });

  it('stores the target set through fromFile', async () => {
    const fn = LuaFunction.fromFile('get-random-seeds.lua', 'GetSeeds', [], undefined, 'client');

    expect(fn.target).toBe('client');
    await expect(fn.register()).resolves.toBe(true);
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(
      expect.stringContaining('Game.RegisterFunction("GetSeeds"'),
      'client',
    );
  });

  it('uses the stored target for a custom registration script', async () => {
    const script = 'Game.RegisterFunction("${Name}", function(${Arguments}) return true end)\nreturn true';
    const fn = new LuaFunction('ClientRegistration', [], script, 'client');

    await expect(fn.register()).resolves.toBe(true);
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(
      expect.stringContaining('Game.RegisterFunction("ClientRegistration"'),
      'client',
    );
  });

  it('re-registers with the same target after INVALID_FUNCTION', async () => {
    bridge.callLuaFunction
      .mockResolvedValueOnce({ success: false, error: { code: 'INVALID_FUNCTION', message: 'not registered' } })
      .mockResolvedValueOnce({ success: true, result: 42 });
    const fn = new LuaFunction('ClientFunction', [], 'return 1', 'client');

    await expect(fn.register()).resolves.toBe(true);
    await expect(fn.execute()).resolves.toEqual({ success: true, result: 42 });
    expect(bridge.executeLuaScript).toHaveBeenCalledTimes(2);
    expect(bridge.executeLuaScript).toHaveBeenNthCalledWith(2, expect.stringContaining('ClientFunction'), 'client');
  });

  it('does not fall back to another target when client registration fails', async () => {
    bridge.executeLuaScript.mockResolvedValue({ success: false, error: { code: 'SCRIPT_ERROR', message: 'no client' } });
    bridge.callLuaFunction
      .mockResolvedValueOnce({ success: false, error: { code: 'INVALID_FUNCTION', message: 'not registered' } });
    const fn = new LuaFunction('ClientFunction', [], 'return 1', 'client');

    await expect(fn.execute()).resolves.toMatchObject({
      success: false,
      error: { code: 'REGISTRATION_FAILED' },
    });
    expect(bridge.executeLuaScript.mock.calls.length).toBeGreaterThan(0);
    expect(bridge.executeLuaScript.mock.calls.every(([, target]) => target === 'client')).toBe(true);
    expect(bridge.callLuaFunction).toHaveBeenCalledTimes(1);
  });
});
