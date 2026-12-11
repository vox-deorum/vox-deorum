import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { getPlayerOpinions } from '../../../../src/knowledge/getters/player-opinions.js';

let store: Awaited<ReturnType<typeof setupStore>>;
const opinions = { 2: [['Likes your culture'], ['You distrust them']] };

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  store = await setupStore();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

describe('getPlayerOpinions', () => {
  it('returns no opinions and saves nothing without a player or usable Lua reply', async () => {
    const execute = vi.mocked(LuaFunction.prototype.execute);
    execute.mockResolvedValue({ success: true, result: opinions });
    expect(await getPlayerOpinions(undefined)).toBeUndefined();
    for (const reply of [
      { success: false, result: opinions },
      { success: true, result: 'unavailable' },
      { success: true, result: null },
    ]) {
      execute.mockResolvedValueOnce(reply);
      expect(await getPlayerOpinions(1)).toBeUndefined();
      expect(await store.getMutableKnowledge('PlayerOpinions', 1)).toBeUndefined();
    }
  });

  it('returns both directions on a no-save read and persists them privately by default', async () => {
    vi.mocked(LuaFunction.prototype.execute).mockResolvedValue({
      success: true, result: opinions,
    });
    const expected = {
      Key: 1, OpinionFrom2: 'Likes your culture', OpinionTo2: 'You distrust them',
    };

    expect(await getPlayerOpinions(1, false)).toMatchObject(expected);
    expect(await store.getMutableKnowledge('PlayerOpinions', 1)).toBeUndefined();

    expect(await getPlayerOpinions(1)).toMatchObject(expected);
    expect(await store.getMutableKnowledge('PlayerOpinions', 1, 1)).toMatchObject(expected);
    expect(await store.getMutableKnowledge('PlayerOpinions', 1, 3)).toBeUndefined();
  });
});
