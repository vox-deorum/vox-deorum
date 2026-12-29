import { beforeEach, describe, expect, it } from 'vitest';
import { jumpInConfig, lastLeaders, rememberLeaders } from '@/utils/play-style';

describe('jump-in leaders', () => {
  beforeEach(() => localStorage.clear());

  it('remembers the last leaders and ignores damaged ones', () => {
    const chosen = { count: 7, options: { model: 'openai/a', style: 'simple-strategist-staffed', everyTurns: 10, interruption: 'none' } };
    const first = lastLeaders();
    rememberLeaders(chosen);
    expect(lastLeaders()).toEqual(chosen);
    for (const damaged of ['{', 'null', '{"count":3}', JSON.stringify({ ...chosen, count: 40 })]) {
      localStorage.setItem('jumpInLeaders', damaged);
      expect(lastLeaders()).toEqual(first);
    }
  });

  it('seats LLM leaders, only diplomats, or no LLM at all, without a setup name', () => {
    const leaders = { count: 2, options: { model: 'openai/a', style: 'simple-strategist', everyTurns: 3, interruption: 'none' } };
    const llm = jumpInConfig('llm', leaders);
    expect(llm).toMatchObject({ name: '', autoPlay: false });
    expect(llm.llmPlayers).toEqual(Object.fromEntries([1, 2].map(seat => [seat, {
      strategist: 'simple-strategist', pacing: { everyTurns: 3, interruption: 'none' }, llms: { default: 'openai/a' },
    }])));
    expect(Object.values(jumpInConfig('diplomats', leaders).llmPlayers)).toEqual([{ strategist: 'none-strategist' }]);
    expect(jumpInConfig('vp', leaders).llmPlayers).toEqual({});
  });

  it('carries a Tactical Difficulty for every kind of leader, and no game settings without one', () => {
    for (const style of ['llm', 'diplomats', 'vp'] as const) {
      expect(jumpInConfig(style, lastLeaders(), 'HANDICAP_DEITY').game).toEqual({ tacticalSearchDifficulty: 'HANDICAP_DEITY' });
      expect(jumpInConfig(style, lastLeaders())).not.toHaveProperty('game');
    }
  });
});
