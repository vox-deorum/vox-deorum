/** Lua executor calls through MCP into the headless game's Lua VM. */
import { describe, it, expect } from 'vitest';
import { mcpClient, prefix } from '../../../setup.js';

/** Call the tool and return its structured result. */
async function execute(args: Record<string, unknown>) {
  const result = await mcpClient.callTool({ name: 'lua-executor', arguments: args });
  expect(result.isError).not.toBe(true);
  return result.structuredContent as { Success: boolean; Result?: unknown; Error?: { Code: string; Message: string } };
}

describe('Lua executor in the live game', () => {
  it('should return script results from the game', async () => {
    const testCases = [
      { Script: 'return 2 + 3', expected: 5 },
      { Script: 'return 10 * 5', expected: 50 },
      { Script: 'return math.sqrt(16)', expected: 4 },
      { Script: 'return 2^8', expected: 256 },
      { Script: 'return (10 + 5) * 2', expected: 30 }
    ];

    for (const test of testCases) {
      expect(await execute({ Script: test.Script })).toMatchObject({ Success: true, Result: test.expected });
    }
  });

  it('should report invalid Lua as a failed script', async () => {
    const result = await execute({ Script: 'invalid lua code @#$' });
    expect(result.Success).toBe(false);
    expect(result.Error).toMatchObject({ Code: expect.any(String), Message: expect.any(String) });
    expect(result.Error!.Message.length).toBeGreaterThan(0);
  });

  it('should run gameplay calls by default and client calls on request', async () => {
    const gameplay = await execute({ Script: 'return Game.GetGameTurn()' });
    expect(gameplay).toMatchObject({ Success: true, Result: expect.any(Number) });
    expect(await execute({ Script: 'return Game.GetGameTurn()', Target: 'gameplay' })).toMatchObject({
      Success: true, Result: gameplay.Result
    });
    expect(await execute({ Script: 'return VoxDeorumHost', Target: 'client' })).toMatchObject({ Success: true, Result: prefix });
  });

  it('should reject an unsupported target before running the script', async () => {
    const result = await mcpClient.callTool({
      name: 'lua-executor',
      arguments: { Script: 'return 1', Target: 'ui' }
    });

    expect(result.isError).toBe(true);
  });
});
