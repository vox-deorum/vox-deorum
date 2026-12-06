import { afterEach, describe, expect, it, vi } from 'vitest';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { getTool } from '../../../src/tools/index.js';
import { callToolOnce } from '../tool-client.js';

afterEach(() => { vi.restoreAllMocks(); });

describe('set-strategist', () => {
  it.each([
    { PlayerID: 2, Active: true },
    { PlayerID: 17, Active: false },
  ])('sends the requested mark through Lua for $PlayerID ($Active)', async (args) => {
    const lua = vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: true, result: true });

    expect(await callToolOnce(getTool('setStrategist')!, args)).toBe(true);
    expect(lua).toHaveBeenCalledExactlyOnceWith(args.PlayerID, args.Active);
  });

  it('reports a failed mark update without reporting success', async () => {
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });

    expect(await callToolOnce(getTool('setStrategist')!, { PlayerID: 2, Active: false })).toBe(false);
  });
});
