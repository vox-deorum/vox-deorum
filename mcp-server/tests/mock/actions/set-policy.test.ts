/**
 * Tests for the set-policy action tool. The Lua boundary is stubbed (no bridge); the
 * enum name<->id resolution (BranchType / PolicyID), validation-failure handling, the
 * choice history writes and the replay push run for real against an in-memory
 * KnowledgeStore. The game enum maps are injected since the mock tier has no DB.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, actionPushes, captureDirectives } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import createSetPolicyTool from '../../../src/tools/actions/set-policy.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import type { DirectiveUpdates } from '../../../src/knowledge/helpers/directives.js';
import { connectToolClient } from '../tool-client.js';

const tool = createSetPolicyTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;
let directives: DirectiveUpdates;

beforeEach(async () => {
  store = await setupStore(10);
  directives = captureDirectives();
  enumMappings.BranchType = { 1: 'Tradition', 2: 'Liberty' };
  enumMappings.PolicyID = { 10: 'Aristocracy', 11: 'Legalism', 20: 'Hero of the People', 21: 'Workers’ Faculties' };
  client = await connectToolClient(tool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await client.close();
  delete (enumMappings as any).BranchType;
  delete (enumMappings as any).PolicyID;
  await store.close();
});

/** Stub the Lua boundary with a queue result or a validation failure. */
function mockLua(result: Record<string, number>) {
  return vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({
    success: true,
    result,
  } as any);
}

describe('set-policy', () => {
  it('throws for a policy name that resolves to no enum value', async () => {
    mockLua({ PreviousPolicy: -1, PreviousBranch: -1 });
    await expect(
      client.call({ PlayerID: 0, Policy: 'Nonexistent', Rationale: 'r' })
    ).rejects.toThrow();
  });

  it('resolves a branch name, stores it as a branch, and stamps the turn', async () => {
    mockLua({ PreviousPolicy: -1, PreviousBranch: -1 });

    await client.call({ PlayerID: 0, Policy: 'Liberty (New Branch)', Rationale: 'expand' });

    const row = (await store.getMutableKnowledge('PolicyChanges', 0))!;
    expect(row).not.toBeNull();
    expect(row.Policy).toBe('Liberty'); // parenthetical stripped
    expect(row.IsBranch).toBe(1);
    expect(row.Rationale).toBe('expand');
    expect(row.Turn).toBe(10);
    // The instruction names the game's branch, so a captured selection can match it
    expect(directives.get(0)).toEqual({ Policy: { Policy: 'Liberty', IsBranch: true, Rationale: 'expand', Turn: 10 } });
  });

  it('resolves an individual policy name and stores it as a non-branch', async () => {
    const lua = mockLua({ PreviousPolicy: -1, PreviousBranch: -1 });

    await client.call({ PlayerID: 0, Policy: 'Aristocracy', Rationale: 'tall' });

    const row = (await store.getMutableKnowledge('PolicyChanges', 0))!;
    expect(lua).toHaveBeenCalledWith(0, 10, -1, false);
    expect(row.Policy).toBe('Aristocracy');
    expect(row.IsBranch).toBe(0);
    expect(await store.getMutableKnowledgeHistory('IdeologyChanges', 0)).toHaveLength(0);
    expect(directives.get(0)).toEqual({ Policy: { Policy: 'Aristocracy', IsBranch: false, Rationale: 'tall', Turn: 10 } });
  });

  it('resolves the previous branch id back to a name in the replay summary', async () => {
    mockLua({ PreviousPolicy: -1, PreviousBranch: 1 }); // previously Tradition

    await client.call({ PlayerID: 0, Policy: 'Liberty', Rationale: 'switch' });

    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ playerID: 0, actionType: 'policy', replayPrefix: 'Changed next policy branch', rationale: 'switch', turn: 10 });
    expect(pushes[0].summary).toContain('Tradition');
    expect(pushes[0].summary).toContain('Liberty');
  });

  it('throws and writes no store row or push on a validation failure (Next === -1)', async () => {
    mockLua({ Next: -1 });

    await expect(
      client.call({ PlayerID: 0, Policy: 'Liberty', Rationale: 'r' })
    ).rejects.toThrow();
    expect(await store.getMutableKnowledgeHistory('PolicyChanges', 0)).toHaveLength(0);
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });

  it('does no store write or push when the Lua call fails', async () => {
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false } as any);

    const result = await client.call({ PlayerID: 0, Policy: 'Liberty', Rationale: 'r' });
    expect(result.Success).toBe(false);
    expect(await store.getMutableKnowledgeHistory('PolicyChanges', 0)).toHaveLength(0);
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });

  it('records a changed first tenet separately from the queued policy', async () => {
    const lua = mockLua({ PreviousFirstTenet: 20 });
    await store.storeMutableKnowledge('PolicyChanges', 0, { Policy: 'Aristocracy', IsBranch: 0, Rationale: 'tall' });

    await client.call({ PlayerID: 0, Policy: 'Workers’ Faculties (First Tenet of Ideology Order)', Rationale: 'build factories', Turn: 8 });

    expect(lua).toHaveBeenCalledWith(0, 21, -1, true);
    expect(await store.getMutableKnowledge('IdeologyChanges', 0)).toMatchObject({
      Tenet: 'Workers’ Faculties', Rationale: 'build factories', Turn: 8,
    });
    expect(await store.getMutableKnowledgeHistory('PolicyChanges', 0)).toMatchObject([{ Policy: 'Aristocracy' }]);
    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0].summary).toContain('Hero of the People');
    expect(pushes[0].summary).toContain('Workers’ Faculties');
    expect(pushes[0].turn).toBe(8);
    // The first tenet is its own instruction under the game's name, leaving the queued policy alone
    expect(directives.get(0)).toEqual({ Tenet: { Tenet: 'Workers’ Faculties', Rationale: 'build factories', Turn: 8 } });
  });

  it('accepts an available first tenet by name with an empty previous slot', async () => {
    const lua = mockLua({ PreviousFirstTenet: -1 });

    await client.call({ PlayerID: 0, Policy: 'Hero of the People', Rationale: 'earn great people' });

    expect(lua).toHaveBeenCalledWith(0, 20, -1, false);
    expect(await store.getMutableKnowledge('IdeologyChanges', 0)).toMatchObject({ Tenet: 'Hero of the People' });
    expect(await store.getMutableKnowledgeHistory('PolicyChanges', 0)).toHaveLength(0);
  });

  it.each([
    { scenario: 'outside the valid list', failure: -1 },
    { scenario: 'submitted after adopting an ideology', failure: -3 },
  ])('rejects a labeled first tenet $scenario', async ({ failure }) => {
    const lua = mockLua({ Next: failure });

    await expect(client.call({ PlayerID: 0, Policy: 'Hero of the People (First Tenet of Ideology Order)', Rationale: 'r' })).rejects.toThrow();

    expect(lua).toHaveBeenCalledWith(0, 20, -1, true);
    expect(await store.getMutableKnowledgeHistory('PolicyChanges', 0)).toHaveLength(0);
    expect(await store.getMutableKnowledgeHistory('IdeologyChanges', 0)).toHaveLength(0);
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });

  it('clears the normal policy while preserving the first-tenet choice and rationale', async () => {
    const lua = mockLua({ PreviousPolicy: 10, PreviousBranch: -1 });
    await store.storeMutableKnowledge('PolicyChanges', 0, { Policy: 'Aristocracy', IsBranch: 0, Rationale: 'tall' });
    await store.storeMutableKnowledge('IdeologyChanges', 0, { Tenet: 'Hero of the People', Rationale: 'earn great people' });

    await client.call({ PlayerID: 0, Policy: 'None', Rationale: 'reconsider' });

    expect(lua).toHaveBeenCalledWith(0, -1, -1, false);
    expect(await store.getMutableKnowledge('PolicyChanges', 0)).toMatchObject({ Policy: 'None' });
    expect(await store.getMutableKnowledgeHistory('IdeologyChanges', 0)).toMatchObject([
      { Tenet: 'Hero of the People', Rationale: 'earn great people' },
    ]);
    expect(directives.get(0)).toEqual({ Policy: { Policy: 'None', IsBranch: false, Rationale: 'reconsider', Turn: 10 } });
  });
});
