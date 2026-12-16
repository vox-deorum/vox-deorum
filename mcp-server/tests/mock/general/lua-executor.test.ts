/** Check that lua-executor forwards the optional target and rejects other values. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bridgeManager } from '../../../src/server.js';
import createLuaExecutorTool from '../../../src/tools/general/lua-executor.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';

const tool = createLuaExecutorTool();
let client: ToolClient;

beforeEach(async () => {
  client = await connectToolClient(tool);
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
});

describe('lua-executor', () => {
  it('runs on the gameplay default when no target is given', async () => {
    const execute = vi.spyOn(bridgeManager, 'executeLuaScript').mockResolvedValue({ success: true, result: 1 });

    await expect(client.call({ Script: 'return 1' })).resolves.toMatchObject({ Success: true, Result: 1 });
    expect(execute).toHaveBeenCalledWith('return 1', undefined);
  });

  it.each(['gameplay', 'client'])('forwards an explicit %s target', async (target) => {
    const execute = vi.spyOn(bridgeManager, 'executeLuaScript').mockResolvedValue({ success: true, result: true });

    await expect(client.call({ Script: 'return 1', Target: target })).resolves.toMatchObject({ Success: true });
    expect(execute).toHaveBeenCalledWith('return 1', target);
  });

  it.each([
    { Target: 'ui', name: 'an unknown string' },
    { Target: 'Client', name: 'a differently cased string' },
    { Target: null, name: 'null' },
    { Target: 7, name: 'a number' }
  ])('rejects $name before it reaches the bridge', async ({ Target }) => {
    const execute = vi.spyOn(bridgeManager, 'executeLuaScript');

    await expect(client.call({ Script: 'return 1', Target })).rejects.toThrow();
    expect(execute).not.toHaveBeenCalled();
  });

  it('publishes a bridge INVALID_TARGET error unchanged', async () => {
    vi.spyOn(bridgeManager, 'executeLuaScript').mockResolvedValue({
      success: false,
      error: { code: 'INVALID_TARGET', message: 'bad target' },
    });

    await expect(client.call({ Script: 'return 1', Target: 'client' })).resolves.toMatchObject({
      Success: false,
      Error: { Code: 'INVALID_TARGET', Message: 'bad target' },
    });
  });
});
