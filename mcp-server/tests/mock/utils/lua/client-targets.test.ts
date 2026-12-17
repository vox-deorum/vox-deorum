/** Check that LuaEvents push functions register on the client target and keep one call each. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { pushPlayerAction, pushPlayerInfo } from '../../../../src/utils/lua/player-actions.js';
import { presentHumanDecision } from '../../../../src/utils/lua/present-decision.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Stub the named-call boundary and return the spy. */
function mockExecute() {
  return vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: true, result: true });
}

/** The LuaFunction instance that made the given mocked call. */
function calledFunction(execute: ReturnType<typeof mockExecute>, index = 0): LuaFunction {
  return execute.mock.contexts[index] as LuaFunction;
}

describe('client-targeted Lua pushes', () => {
  it('keeps the observer event and optional replay write in one client call', async () => {
    const execute = mockExecute();

    await pushPlayerAction(2, 'research', 'Pottery', 'Grow the capital', 'Research', 12);

    expect(execute).toHaveBeenCalledTimes(1);
    const fn = calledFunction(execute);
    expect(fn.name).toBe('registerAction');
    expect(fn.target).toBe('client');
    const event = fn.script.indexOf('LuaEvents.VoxDeorumAction');
    const replay = fn.script.indexOf('AddReplayMessage');
    expect(event).toBeGreaterThanOrEqual(0);
    expect(event).toBeLessThan(replay);
  });

  it('keeps an action without replay in one client call too', async () => {
    const execute = mockExecute();

    await pushPlayerAction(2, 'research', 'Pottery', 'Grow the capital', undefined, 12);

    expect(execute).toHaveBeenCalledTimes(1);
    expect(calledFunction(execute).target).toBe('client');
  });

  it('registers setPlayerInfo on the client target', async () => {
    const execute = mockExecute();

    await pushPlayerInfo(2, 'deepseek-r1 / simple-strategist');

    expect(execute).toHaveBeenCalledTimes(1);
    const fn = calledFunction(execute);
    expect(fn.name).toBe('setPlayerInfo');
    expect(fn.target).toBe('client');
  });

  it('registers presentHumanDecision on the client target', async () => {
    const execute = mockExecute();

    await presentHumanDecision(1, 5, { Options: { Technologies: ['Pottery'] } });

    expect(execute).toHaveBeenCalledTimes(1);
    const fn = calledFunction(execute);
    expect(fn.name).toBe('presentHumanDecision');
    expect(fn.target).toBe('client');
  });
});
