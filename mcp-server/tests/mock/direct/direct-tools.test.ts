/**
 * Tests for the direct-control tools. The Lua boundary is stubbed, so these cover what the server
 * adds: arguments in script order, the game's refusals as errors, and script targets.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { bridgeManager } from '../../../src/server.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import type { ToolBase } from '../../../src/tools/base.js';
import { getTool } from '../../../src/tools/index.js';
import { actionPushes, setupStore } from '../helpers.js';
import { callToolOnce } from '../tool-client.js';

let store: KnowledgeStore;

beforeEach(async () => {
  store = await setupStore(10);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await store.close();
});

/** Stub the script result and return the spy. */
function mockScript(...results: unknown[]) {
  const spy = vi.spyOn(LuaFunction.prototype, 'execute');
  for (const result of results) spy.mockResolvedValueOnce({ success: true, result });
  return spy;
}

describe('read tools', () => {
  it.each([
    ['getMapArea', { Center: 'Moscow' }, ['Moscow', 5]],
    ['measureDistance', { To: '3,4' }, ['', '3,4']],
    ['getFront', { Civilization: 'Rome' }, ['Rome']],
    ['compareStrength', {}, []],
  ] as const)('%s passes its arguments in script order and returns the text', async (key, args, scriptArgs) => {
    const script = mockScript({ Text: 'report' });
    const result = await callToolOnce(getTool(key)! as ToolBase, { PlayerID: 1, ...args });
    expect(result).toEqual({ Success: true, Result: 'report' });
    expect(script).toHaveBeenCalledExactlyOnceWith(1, ...scriptArgs);
    expect(actionPushes()).toHaveLength(0);
  });

  it('reports a refusal by the script and a failed call as errors', async () => {
    const script = mockScript({ Error: 'You have not met Rome yet.' });
    await expect(callToolOnce(getTool('getFront')!, { PlayerID: 1, Civilization: 'Rome' })).rejects.toThrow('You have not met Rome yet.');
    script.mockResolvedValueOnce({ success: false, error: { code: 'DLL_DISCONNECTED', message: 'gone' } });
    await expect(callToolOnce(getTool('getFront')!, { PlayerID: 1, Civilization: 'Rome' })).rejects.toThrow('DLL_DISCONNECTED');
  });
});

describe('script targets', () => {
  it.each([
    ['getFront', { Civilization: 'Rome' }, 'gameplay'],
  ] as const)('%s registers its script in the context it needs', async (key, args, target) => {
    const run = vi.spyOn(bridgeManager, 'executeLuaScript').mockResolvedValue({ success: true, result: true });
    vi.spyOn(bridgeManager, 'callLuaFunction').mockResolvedValue({ success: true, result: { Text: 'ok' } });
    const tool = getTool(key)! as ToolBase & { function?: LuaFunction };
    tool.function = undefined;
    await callToolOnce(tool, { PlayerID: 1, ...args });
    const registration = run.mock.calls.find(([script]) => script.includes(`default-func-${tool.name}`));
    expect(registration?.[1]).toBe(target);
  });
});
