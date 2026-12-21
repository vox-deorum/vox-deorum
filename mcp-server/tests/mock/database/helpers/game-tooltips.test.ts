/** Check that game-tooltip registration includes the reference script on the client target and retries once in order. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const bridge = vi.hoisted(() => ({
  callLuaFunction: vi.fn(),
  executeLuaScript: vi.fn(),
}));

vi.mock('../../../../src/server.js', () => ({
  bridgeManager: bridge,
  gameDatabase: { getDatabase: vi.fn(), localizeObjects: vi.fn() },
}));

import { fetchGameTooltips } from '../../../../src/database/helpers/game-tooltips.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('fetchGameTooltips registration', () => {
  it('includes the reference script on the client target and retries the call once in order', async () => {
    bridge.callLuaFunction
      .mockResolvedValueOnce({ success: false, error: { code: 'INVALID_FUNCTION', message: 'not registered' } })
      .mockResolvedValueOnce({ success: true, result: {} });
    bridge.executeLuaScript.mockResolvedValue({ success: true, result: true });

    await expect(fetchGameTooltips('unit', ['UNIT_WARRIOR'])).resolves.toEqual(new Map());

    expect(bridge.callLuaFunction).toHaveBeenCalledTimes(2);
    expect(bridge.executeLuaScript).toHaveBeenCalledTimes(1);
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(
      'include("VoxDeorumReference")\nreturn true',
      'client',
    );
    expect(bridge.callLuaFunction.mock.invocationCallOrder[0])
      .toBeLessThan(bridge.executeLuaScript.mock.invocationCallOrder[0]);
    expect(bridge.executeLuaScript.mock.invocationCallOrder[0])
      .toBeLessThan(bridge.callLuaFunction.mock.invocationCallOrder[1]);
  });

  it('reports a failed registration without retrying the tooltip call', async () => {
    bridge.callLuaFunction.mockResolvedValueOnce({
      success: false, error: { code: 'INVALID_FUNCTION', message: 'not registered' },
    });
    bridge.executeLuaScript.mockResolvedValue({
      success: false, error: { code: 'SCRIPT_ERROR', message: 'no client' },
    });

    await expect(fetchGameTooltips('unit', ['UNIT_WARRIOR'])).rejects.toThrow('Could not ask the game to register');
    expect(bridge.callLuaFunction).toHaveBeenCalledTimes(1);
    expect(bridge.executeLuaScript).toHaveBeenCalledWith(expect.stringContaining('include("VoxDeorumReference")'), 'client');
  });
});
