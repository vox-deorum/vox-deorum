import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncGameIdentity } from '../../../../src/knowledge/getters/game-identity.js';
import { getRandomSeeds } from '../../../../src/knowledge/getters/random-seeds.js';
import { bridgeManager } from '../../../../src/server.js';
import { logger } from '../../../../src/utils/logger.js';

beforeEach(() => {
  vi.spyOn(bridgeManager, 'executeLuaScript').mockResolvedValue({ success: true, result: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Capture warnings sent to Winston by all loggers in the call path. */
function captureWarnings() {
  const write = vi.spyOn(logger, 'write');
  return () => write.mock.calls.map(([record]) => record).filter(record => record.level === 'warn');
}

describe.each([
  { name: 'syncGameIdentity', read: syncGameIdentity },
  { name: 'getRandomSeeds', read: getRandomSeeds },
])('$name Lua call failures', ({ name, read }) => {
  it('warns once with the Lua function name and error code', async () => {
    vi.spyOn(bridgeManager, 'callLuaFunction').mockResolvedValue({
      success: false,
      error: { code: 'LUA_ERROR', message: 'The game could not read this value' },
    });
    const warnings = captureWarnings();

    expect(await read()).toBeUndefined();
    const records = warnings();
    expect(records).toEqual([expect.objectContaining({ context: 'LuaFunction' })]);
    expect(records[0].message).toContain(name);
    expect(records[0].message).toContain('LUA_ERROR');
  });

  it('returns without a warning when the DLL is disconnected', async () => {
    vi.spyOn(bridgeManager, 'callLuaFunction').mockResolvedValue({
      success: false,
      error: { code: 'DLL_DISCONNECTED', message: 'Not connected' },
    });
    const warnings = captureWarnings();

    expect(await read()).toBeUndefined();
    expect(warnings()).toHaveLength(0);
  });
});

it('warns when a successful seed call returns invalid data', async () => {
  vi.spyOn(bridgeManager, 'callLuaFunction').mockResolvedValue({
    success: true,
    result: { SyncRandSeed: 42 },
  });
  const warnings = captureWarnings();

  expect(await getRandomSeeds()).toBeUndefined();
  expect(warnings()).toEqual([expect.objectContaining({ context: 'RandomSeeds' })]);
});
