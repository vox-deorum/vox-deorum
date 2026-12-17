/** Tests for the game identity and pregame random seed getters at the bridge boundary. */

import { describe, expect, it, vi } from 'vitest';
import type { BridgeManager } from '../../../../src/bridge/manager.js';
import { syncGameIdentity } from '../../../../src/knowledge/getters/game-identity.js';
import { getRandomSeeds } from '../../../../src/knowledge/getters/random-seeds.js';

const bridge = vi.hoisted(() => ({
  addFunction: vi.fn(),
  executeLuaScript: vi.fn<BridgeManager['executeLuaScript']>().mockResolvedValue({ success: true }),
  callLuaFunction: vi.fn<BridgeManager['callLuaFunction']>(),
}));

// Supply Lua replies without starting the live bridge queue.
vi.mock('../../../../src/server.js', () => ({
  MCPServer: { getInstance: () => ({ getBridgeManager: () => bridge }) },
}));

/** Check that a failed live read and a disconnected DLL both yield no value. */
async function expectUnavailable(read: () => Promise<unknown>) {
  bridge.callLuaFunction.mockResolvedValue({
    success: false, error: { code: 'LUA_ERROR', message: 'The game could not read this value' },
  });
  expect(await read()).toBeUndefined();

  bridge.callLuaFunction.mockResolvedValue({
    success: false, error: { code: 'DLL_DISCONNECTED', message: 'Not connected' },
  });
  expect(await read()).toBeUndefined();
}

describe('syncGameIdentity', () => {
  it('should return the game ID, turn, active player and timestamp from the live game', async () => {
    bridge.callLuaFunction.mockResolvedValue({
      success: true,
      result: { gameId: 'abc-123', turn: 42, activePlayerId: 3, timestamp: 1700000000 },
    });

    expect(await syncGameIdentity()).toMatchObject({
      gameId: 'abc-123', turn: 42, activePlayerId: 3, timestamp: 1700000000,
    });
    const registered = bridge.addFunction.mock.calls
      .map(([luaFunction]) => luaFunction)
      .find((luaFunction) => luaFunction.name === 'syncGameIdentity');
    expect(registered?.target).toBe('client');
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(
      expect.stringContaining('syncGameIdentity'),
      'client',
    );

    bridge.executeLuaScript.mockClear();
    bridge.callLuaFunction
      .mockResolvedValueOnce({ success: false, error: { code: 'INVALID_FUNCTION', message: 'not registered' } })
      .mockResolvedValueOnce({ success: true, result: { gameId: 'abc-123', turn: 43 } });

    expect(await syncGameIdentity()).toMatchObject({ gameId: 'abc-123', turn: 43 });

    expect(bridge.callLuaFunction).toHaveBeenCalledTimes(3);
    expect(bridge.executeLuaScript).toHaveBeenCalledTimes(1);
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(
      expect.stringContaining('syncGameIdentity'),
      'client',
    );
  });

  it('should return no identity on a failed read but reject a successful reply missing its identity', async () => {
    await expectUnavailable(syncGameIdentity);
    bridge.callLuaFunction.mockResolvedValue({ success: true });

    await expect(syncGameIdentity()).rejects.toThrow();
  });
});

describe('getRandomSeeds', () => {
  it('should register the seed getter on the default gameplay target', async () => {
    bridge.callLuaFunction.mockResolvedValue({
      success: true,
      result: { SyncRandSeed: 42, MapRandSeed: 813 },
    });

    await getRandomSeeds();

    const registered = bridge.addFunction.mock.calls
      .map(([luaFunction]) => luaFunction)
      .find((luaFunction) => luaFunction.name === 'getRandomSeeds');
    expect(registered?.target).toBe('gameplay');
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(
      expect.stringContaining('getRandomSeeds'),
      'gameplay',
    );
  });

  it('should return no seeds when the live read fails', async () => {
    await expectUnavailable(getRandomSeeds);
  });

  it('should reject an incomplete seed pair and return both seeds from a complete reply', async () => {
    bridge.callLuaFunction.mockResolvedValue({
      success: true,
      result: { SyncRandSeed: 42 },
    });

    expect(await getRandomSeeds()).toBeUndefined();

    bridge.callLuaFunction.mockResolvedValue({
      success: true,
      result: { SyncRandSeed: 42, MapRandSeed: 813 },
    });
    expect(await getRandomSeeds()).toEqual({ SyncRandSeed: 42, MapRandSeed: 813 });
  });
});
