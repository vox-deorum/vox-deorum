/**
 * Tests the per-game caching of the tactical flavor switch read.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

/** Load a fresh copy of the module so each test starts with an empty cache. */
async function loadModule() {
  vi.resetModules();
  const fresh = await import('../../../src/utils/strategies/tactical-flavors.js');
  const freshLua = await import('../../../src/bridge/lua-function.js');
  const freshServer = await import('../../../src/server.js');
  return { ...fresh, LuaFunction: freshLua.LuaFunction, knowledgeManager: freshServer.knowledgeManager };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('isTacticalFlavorsEnabled', () => {
  it('reads once per game and reads again when the game changes', async () => {
    const mod = await loadModule();
    const gameId = vi.spyOn(mod.knowledgeManager, 'getGameId').mockReturnValue('game-a');
    const execute = vi.spyOn(mod.LuaFunction.prototype, 'execute')
      .mockResolvedValue({ success: true, result: true } as any);

    expect(await mod.isTacticalFlavorsEnabled()).toBe(true);
    expect(await mod.isTacticalFlavorsEnabled()).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);

    gameId.mockReturnValue('game-b');
    execute.mockResolvedValue({ success: true, result: false } as any);
    expect(await mod.isTacticalFlavorsEnabled()).toBe(false);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('counts a failed read as off and tries again on the next call', async () => {
    const mod = await loadModule();
    vi.spyOn(mod.knowledgeManager, 'getGameId').mockReturnValue('game-a');
    const execute = vi.spyOn(mod.LuaFunction.prototype, 'execute')
      .mockResolvedValueOnce({ success: false } as any)
      .mockResolvedValue({ success: true, result: true } as any);

    expect(await mod.isTacticalFlavorsEnabled()).toBe(false);
    expect(await mod.isTacticalFlavorsEnabled()).toBe(true);
    expect(execute).toHaveBeenCalledTimes(2);
  });
});
