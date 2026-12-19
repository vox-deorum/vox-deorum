/**
 * Tests for the unset-flavors action tool. The Lua boundary is stubbed (no bridge); the
 * store delta (marking any existing FlavorChanges row as IsLatest=0) and the replay push
 * run for real against an in-memory KnowledgeStore. No game-enum dependency.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, actionPushes, captureDirectives } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { composeVisibility } from '../../../src/knowledge/helpers/visibility.js';
import createUnsetFlavorsTool from '../../../src/tools/actions/unset-flavors.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import type { DirectiveUpdates } from '../../../src/knowledge/helpers/directives.js';
import { connectToolClient } from '../tool-client.js';

const tool = createUnsetFlavorsTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;
let directives: DirectiveUpdates;

beforeEach(async () => {
  store = await setupStore(10);
  directives = captureDirectives();
  client = await connectToolClient(tool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await client.close();
  await store.close();
});

/** Stub the Lua boundary so super.call() returns the canned unset-success payload. */
function mockLua(success = true, message = 'Custom flavors cleared successfully') {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({
    success: true,
    result: { Success: success, Message: message },
  } as any);
}

/** Seed a current FlavorChanges row for a player so the unset can mark it historical. */
async function seedFlavorRow(playerId: number) {
  await store.storeMutableKnowledge(
    'FlavorChanges',
    playerId,
    { Offense: 70, GrandStrategy: 'Conquest', Rationale: 'seed' } as any,
    composeVisibility([playerId]),
    undefined,
    10
  );
}

describe('unset-flavors', () => {
  describe('schema validation', () => {
    it('rejects a PlayerID above the major-civ max', async () => {
      await expect(client.call({ PlayerID: 999 })).rejects.toThrow();
    });
  });

  it('marks the existing latest FlavorChanges row as not-latest', async () => {
    await seedFlavorRow(0);
    expect(await store.getMutableKnowledge('FlavorChanges', 0)).not.toBeUndefined();

    mockLua();
    await client.call({ PlayerID: 0 });

    // No latest row remains, but the history still holds the now-historical version.
    expect(await store.getMutableKnowledge('FlavorChanges', 0)).toBeUndefined();
    expect(await store.getMutableKnowledgeHistory('FlavorChanges', 0)).toHaveLength(1);
  });

  it('only affects the targeted player rows', async () => {
    await seedFlavorRow(0);
    await seedFlavorRow(1);

    mockLua();
    await client.call({ PlayerID: 0 });

    expect(await store.getMutableKnowledge('FlavorChanges', 0)).toBeUndefined();
    expect(await store.getMutableKnowledge('FlavorChanges', 1)).not.toBeUndefined();
  });

  it('pushes an unset-flavors action with empty rationale and empty replay prefix', async () => {
    mockLua();

    await client.call({ PlayerID: 0, Turn: 7 });

    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ playerID: 0, actionType: 'unset-flavors', rationale: '', replayPrefix: '', turn: 7 });
    // A clear is an instruction too, so the next capture shows that no custom flavors apply
    expect(directives).toEqual(new Map([[0, { Flavors: { Flavors: {}, Cleared: true, Rationale: '', Turn: 7 } }]]));
  });

  it('does not touch the store or push when the Lua call fails', async () => {
    await seedFlavorRow(0);
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false } as any);

    const result = await client.call({ PlayerID: 0 });
    expect(result.Success).toBe(false);
    // The seeded latest row is untouched.
    expect(await store.getMutableKnowledge('FlavorChanges', 0)).not.toBeUndefined();
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });
});
