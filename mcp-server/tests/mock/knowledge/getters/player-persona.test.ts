/** Exercise persona collection at the Lua boundary with a real in-memory knowledge store. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { getPlayerPersona } from '../../../../src/knowledge/getters/player-persona.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';

let store: KnowledgeStore;

beforeEach(async () => {
  store = await setupStore(10);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

/** Stub the Lua boundary to return a canned persona payload. */
function mockLua(result: unknown, success = true) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success, result } as any);
}

/** A complete persona table (all notNull PersonaChanges columns) with a fixed base value. */
function fullPersona(base = 5): Record<string, number> {
  const fields = [
    'VictoryCompetitiveness', 'WonderCompetitiveness', 'MinorCivCompetitiveness', 'Boldness',
    'WarBias', 'HostileBias', 'WarmongerHate', 'NeutralBias', 'FriendlyBias', 'GuardedBias', 'AfraidBias',
    'DiplomaticBalance', 'Friendliness', 'WorkWithWillingness', 'WorkAgainstWillingness', 'Loyalty',
    'MinorCivFriendlyBias', 'MinorCivNeutralBias', 'MinorCivHostileBias', 'MinorCivWarBias',
    'DenounceWillingness', 'Forgiveness', 'Meanness', 'Neediness', 'Chattiness', 'DeceptiveBias',
  ];
  return Object.fromEntries(fields.map((f) => [f, base]));
}

describe('getPlayerPersona', () => {
  it('should reject failed and malformed Lua replies without saving a persona', async () => {
    mockLua(fullPersona(7), false);
    expect(await getPlayerPersona(1)).toBeNull();

    mockLua([fullPersona(7)]);
    expect(await getPlayerPersona(1)).toBeNull();
    expect(await store.getMutableKnowledgeHistory('PersonaChanges', 1)).toEqual([]);
  });

  it('should save private changes and preserve the prior rationale with in-game AI attribution', async () => {
    await store.storeMutableKnowledge('PersonaChanges', 1, { ...fullPersona(5), Rationale: 'Bold plan' });
    mockLua(fullPersona(7));
    expect(await getPlayerPersona(1)).toMatchObject({ Boldness: 7, Loyalty: 7 });

    const first = await store.getMutableKnowledge('PersonaChanges', 1, 1);
    expect(first).toMatchObject({
      Key: 1, Boldness: 7, Loyalty: 7,
      Rationale: expect.stringMatching(/In-Game AI.*Bold plan/),
    });

    mockLua(fullPersona(9));
    await getPlayerPersona(1);
    expect(await store.getMutableKnowledge('PersonaChanges', 1, 1)).toMatchObject({
      Boldness: 9, Loyalty: 9, Rationale: first?.Rationale,
    });
    expect(await store.getMutableKnowledge('PersonaChanges', 1, 2)).toBeUndefined();
  });
});
