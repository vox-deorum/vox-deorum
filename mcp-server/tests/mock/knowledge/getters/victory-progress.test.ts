/** Victory-progress getter: stubbed Lua boundary with real tag-stripping and a Key-0 store write. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { getVictoryProgress } from '../../../../src/knowledge/getters/victory-progress.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';

let store: KnowledgeStore;

beforeEach(async () => {
  store = await setupStore(10);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await store.close();
});

/** Stub the Lua boundary to return a canned victory-progress payload (array form). */
function mockLua(result: unknown, success = true) {
  return vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success, result } as any);
}

const sampleVictory = () => ({
  DominationVictory: 'In progress',
  ScienceVictory: 'Behind',
  CulturalVictory: 'Leading',
  DiplomaticVictory: {
    ActiveResolutions: {
      '[COLOR_POSITIVE_TEXT]World Religion[ENDCOLOR]': { Description: 'Choose a [ICON_PEACE]religion[ENDCOLOR]', Votes: 5 },
    },
    Proposals: {
      '[COLOR_POSITIVE_TEXT]Arts Funding[ENDCOLOR]': { Description: 'Boost [ICON_CULTURE]culture[ENDCOLOR]', Votes: 2 },
    },
  },
});

describe('getVictoryProgress', () => {
  it('returns null and stores nothing when the Lua reply fails or is empty', async () => {
    const execute = mockLua(undefined, false);
    expect(await getVictoryProgress()).toBeNull();

    execute.mockResolvedValue({ success: true, result: [] } as any);
    expect(await getVictoryProgress()).toBeNull();

    expect(await store.getMutableKnowledge('VictoryProgress', 0)).toBeFalsy();
  });

  it('strips localization tags and leaves the same global progress whether or not it saves', async () => {
    const expected = {
      DominationVictory: 'In progress',
      ScienceVictory: 'Behind',
      CulturalVictory: 'Leading',
      DiplomaticVictory: {
        ActiveResolutions: { 'World Religion': { Description: 'Choose a religion', Votes: 5 } },
        Proposals: { 'Arts Funding': { Description: 'Boost culture', Votes: 2 } },
      },
    };
    const execute = mockLua([sampleVictory()]);

    // No save: sanitized progress still comes back to the caller.
    const unsaved = await getVictoryProgress(false);
    expect(unsaved).toEqual(expected);
    expect(await store.getMutableKnowledge('VictoryProgress', 0)).toBeFalsy();

    // Save: the same sanitized progress is durable under Key 0.
    execute.mockResolvedValue({ success: true, result: [sampleVictory()] } as any);
    const saved = await getVictoryProgress();
    expect(saved).toEqual(expected);

    const stored = await store.getMutableKnowledge('VictoryProgress', 0);
    expect(stored).toMatchObject({ Key: 0, Turn: 10 });
    expect(stored).toMatchObject(expected);
  });
});
