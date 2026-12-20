/** Exercise flavor collection at the Lua boundary with a real in-memory knowledge store. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../../src/knowledge/helpers/enum.js';
import * as loader from '../../../../src/utils/strategies/loader.js';
import { setupKnowledgeDatabase } from '../../../../src/knowledge/schema/setup.js';
import { getPlayerFlavors } from '../../../../src/knowledge/getters/player-flavors.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';

let store: KnowledgeStore;

beforeEach(async () => {
  store = await setupStore(10);
  enumMappings.GrandStrategy = { 1: 'Conquest', 2: 'Culture' };
  // A small known flavor catalog so defaulting-to-50 is observable.
  vi.spyOn(loader, 'loadFlavorDescriptions').mockResolvedValue({ Military: {
    Offense: 'Attack', Defense: 'Protect units', HoldCity: 'Protect cities',
  } });
});

afterEach(async () => {
  vi.restoreAllMocks();
  delete (enumMappings as any).GrandStrategy;
  await store.close();
});

/** Stub the Lua boundary to return a canned {Flavors, GrandStrategy} payload. */
function mockLua(result: unknown, success = true) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success, result } as any);
}

describe('getPlayerFlavors', () => {
  it('should save nothing on a failed read or when no custom flavors are set', async () => {
    mockLua({ Flavors: { FLAVOR_OFFENSE: 80 }, GrandStrategy: 1 }, false);
    expect(await getPlayerFlavors(1)).toBeNull();

    mockLua({ Flavors: {}, GrandStrategy: 1 });
    expect(await getPlayerFlavors(1)).toBeNull();
    expect(await store.getMutableKnowledgeHistory('FlavorChanges', 1)).toEqual([]);
  });

  it('should normalize flavor names, default unset flavors and keep private updates', async () => {
    mockLua({ Flavors: { FLAVOR_OFFENSE: 80, FLAVOR_HOLD_CITY: 85 }, GrandStrategy: 2 });
    expect(await getPlayerFlavors(1)).toMatchObject({
      Key: 1, Offense: 80, HoldCity: 85, Defense: 50, GrandStrategy: 'Culture',
    });

    const first = await store.getMutableKnowledge('FlavorChanges', 1, 1);
    expect(first).toMatchObject({
      Key: 1, Offense: 80, HoldCity: 85, Defense: 50, GrandStrategy: 'Culture',
      Rationale: expect.stringContaining('In-Game AI'),
    });

    mockLua({ Flavors: { FLAVOR_OFFENSE: 70 }, GrandStrategy: 1 });
    await getPlayerFlavors(1);
    expect(await store.getMutableKnowledge('FlavorChanges', 1, 1)).toMatchObject({
      Offense: 70, HoldCity: 50, GrandStrategy: 'Conquest', Rationale: first?.Rationale,
    });
    expect(await store.getMutableKnowledge('FlavorChanges', 1, 2)).toBeUndefined();
  });

  it('falls back to "Unknown" when the grand strategy id is not in the enum map', async () => {
    mockLua({ Flavors: { FLAVOR_OFFENSE: 60 }, GrandStrategy: 999 });

    const result = await getPlayerFlavors(1);
    expect(result!.GrandStrategy).toBe('Unknown');
  });

  it('adds the five tactical columns to an existing FlavorChanges table without losing rows', async () => {
    const db = store.getDatabase();
    for (const column of ['Risk', 'Occupation', 'Attrition', 'HoldCity', 'HoldGround']) {
      await db.schema.alterTable('FlavorChanges').dropColumn(column).execute();
    }
    await store.storeMutableKnowledge('FlavorChanges', 1, {
      Offense: 80,
      GrandStrategy: 'Conquest',
      Rationale: 'old game',
    } as any);

    await setupKnowledgeDatabase(db);

    const row = await db.selectFrom('FlavorChanges').selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({
      Offense: 80, Rationale: 'old game', Risk: 50, Occupation: 50, Attrition: 50, HoldCity: 50, HoldGround: 50,
    });
  });
});
