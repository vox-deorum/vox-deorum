/** Exercise strategy collection at the Lua boundary with a real in-memory knowledge store. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../../src/knowledge/helpers/enum.js';
import { getPlayerStrategy } from '../../../../src/knowledge/getters/player-strategy.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';

let store: KnowledgeStore;

beforeEach(async () => {
  store = await setupStore(10);
  enumMappings.GrandStrategy = { 1: 'Conquest', 2: 'Culture' };
  enumMappings.EconomicStrategy = { 10: 'Growth', 11: 'Trade' };
  enumMappings.MilitaryStrategy = { 20: 'War', 21: 'Defense' };
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete (enumMappings as any).GrandStrategy;
  delete (enumMappings as any).EconomicStrategy;
  delete (enumMappings as any).MilitaryStrategy;
  await store.close();
});

/** Stub the Lua boundary to return canned current strategies. */
function mockLua(result: unknown, success = true) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({
    success,
    result,
  } as any);
}

describe('getPlayerStrategy', () => {
  it('returns null when the Lua call fails', async () => {
    mockLua({ GrandStrategy: 1, EconomicStrategies: [], MilitaryStrategies: [] }, false);
    expect(await getPlayerStrategy(0)).toBeNull();
    // Nothing persisted on failure.
    expect(await store.getMutableKnowledgeHistory('StrategyChanges', 0)).toHaveLength(0);
  });

  it('should save private strategy updates with in-game AI attribution', async () => {
    await store.storeMutableKnowledge('StrategyChanges', 0, {
      GrandStrategy: 'Culture', EconomicStrategies: [], MilitaryStrategies: [], Rationale: 'Build wonders',
    });
    mockLua({ GrandStrategy: 1, EconomicStrategies: [10], MilitaryStrategies: [20] });

    expect(await getPlayerStrategy(0)).toMatchObject({
      GrandStrategy: 'Conquest', EconomicStrategies: ['Growth'], MilitaryStrategies: ['War'],
    });
    const first = await store.getMutableKnowledge('StrategyChanges', 0, 0);
    expect(first).toMatchObject({
      Key: 0, GrandStrategy: 'Conquest', EconomicStrategies: ['Growth'], MilitaryStrategies: ['War'],
      Rationale: expect.stringMatching(/In-Game AI.*Build wonders/),
    });

    mockLua({ GrandStrategy: 2, EconomicStrategies: [11], MilitaryStrategies: [21] });
    await getPlayerStrategy(0);
    expect(await store.getMutableKnowledge('StrategyChanges', 0, 0)).toMatchObject({
      GrandStrategy: 'Culture', EconomicStrategies: ['Trade'], MilitaryStrategies: ['Defense'], Rationale: first?.Rationale,
    });
    expect(await store.getMutableKnowledge('StrategyChanges', 0, 1)).toBeUndefined();
  });

  it('normalizes empty Lua tables (objects) into empty arrays', async () => {
    mockLua({
      GrandStrategy: 2,
      EconomicStrategies: {},
      MilitaryStrategies: {},
    });

    const result = await getPlayerStrategy(3);
    expect(result).toMatchObject({
      GrandStrategy: 'Culture',
      EconomicStrategies: [],
      MilitaryStrategies: [],
    });

    const stored = await store.getMutableKnowledge('StrategyChanges', 3, 3);
    expect(stored).toMatchObject({ EconomicStrategies: [], MilitaryStrategies: [] });
  });
});
