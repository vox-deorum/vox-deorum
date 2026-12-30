import { beforeEach, describe, expect, it } from 'vitest';
import { lastLlmLeaders, launchSetup, rememberLlmLeaders } from '@/utils/play-style';
import { countLlmLeaders, countVpLeaders, usesLlm } from '@/utils/session-summary';

describe('the New setup dialog\'s answers', () => {
  beforeEach(() => localStorage.clear());

  it('remembers how many LLM leaders were chosen and ignores a damaged number', () => {
    const first = lastLlmLeaders();
    rememberLlmLeaders(7);
    expect(lastLlmLeaders()).toBe(7);
    for (const damaged of ['many', '0', '40', '2.5']) {
      localStorage.setItem('llmLeaders', damaged);
      expect(lastLlmLeaders()).toBe(first);
    }
  });

  it('describe a full game for every kind of leader', () => {
    const setups = (['llm', 'diplomats', 'vp'] as const).map(style => launchSetup(style, 3));
    expect(setups.map(setup => [countLlmLeaders(setup), countVpLeaders(setup)])).toEqual([[3, 4], [0, 7], [0, 7]]);
    expect(setups.map(usesLlm)).toEqual([true, true, false]);
    // Enough players for more leaders than a usual game has.
    expect(countLlmLeaders(launchSetup('llm', 21))).toBe(21);
  });

  it('have a name that tells them apart', () => {
    const tactics = { key: 'HANDICAP_DEITY', name: 'Deity' };
    const setups = [launchSetup('llm', 1), launchSetup('llm', 3), launchSetup('llm', 3, tactics), launchSetup('diplomats', 3), launchSetup('vp', 3), launchSetup('vp', 3, tactics)];
    expect(new Set(setups.map(setup => setup.name)).size).toBe(setups.length);
    expect(setups[2]).toMatchObject({ name: expect.stringContaining('Deity'), game: { tacticalSearchDifficulty: 'HANDICAP_DEITY' } });
    expect(setups[1]!.game).toEqual({});
  });
});
