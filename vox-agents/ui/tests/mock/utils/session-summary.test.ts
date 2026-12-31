import { describe, expect, it } from 'vitest';
import { countLlmLeaders, describeChoices, describeGame, describePlayers, isWatchOnly, modelName, plainConfig, usesMainAi } from '@/utils/session-summary';
import { mapName } from '@vox/game/game-settings';
import type { StrategistSessionConfig } from '@/utils/types';
import { gameOptions } from '../../helpers/game-options.js';

/** Builds a setup from the strategist of each seat. */
function setup(autoPlay: boolean, strategists: Record<number, string>, rest: Partial<StrategistSessionConfig> = {}): StrategistSessionConfig {
  const llmPlayers = Object.fromEntries(Object.entries(strategists).map(([seat, strategist]) => [seat, { strategist }]));
  return { name: 'setup', type: 'strategist', autoPlay, llmPlayers, ...rest };
}

describe('setup summaries', () => {
  it('counts only the players an LLM leads', () => {
    expect(countLlmLeaders(setup(true, { 0: 'human-strategist', 1: 'none-strategist', 2: 'null-strategist', 3: 'simple-strategist' }))).toBe(1);
    // The person plays seat 0, so its entry leads nobody.
    expect(countLlmLeaders(setup(false, { 0: 'simple-strategist' }))).toBe(0);
  });

  it('says who leads the players, and whether the person only watches', () => {
    const setups = [
      setup(false, { 1: 'simple-strategist', 3: 'none-strategist' }),
      setup(true, { 0: 'human-strategist', 1: 'none-strategist' }),
      setup(true, { 0: 'simple-strategist', 1: 'simple-strategist', 2: 'simple-strategist' }),
    ];
    const [plays, directs, watches] = setups.map(describePlayers);
    expect(plays).toMatch(/^1 LLM leader\b.*Vox Populi/);
    // The player can open a game of another size, so only the LLM leaders are counted.
    expect(plays!.match(/\d+/g)).toEqual(['1']);
    expect(directs).toMatch(/^You set strategy.*1 Vox Populi leader\b/);
    // Civ V rounds three players up to four.
    expect(watches).toBe('3 LLM leaders, 1 Vox Populi leader');
    expect(setups.map(isWatchOnly)).toEqual([false, false, true]);
  });

  it('tells Vox Populi leaders with LLM diplomats from those without', () => {
    expect(describePlayers(setup(false, { 7: 'none-strategist' }))).toMatch(/^Vox Populi leaders with .*diplomats$/);
    expect(describePlayers(setup(false, {}))).toBe('Vox Populi leaders');
  });

  it('names the game a setup starts, with the size Civ V would pick when the setup has none', () => {
    const seats = { 1: 'simple-strategist', 5: 'none-strategist' };
    expect(describeGame(setup(false, seats, { game: { mapScript: 'Assets\\Maps\\InlandSea.lua', mapSize: 'Huge', difficulty: 'King', speed: 'Epic' }, production: 'livestream', repetition: 3 })))
      .toBe('Inland Sea, Huge, King, Epic speed, Livestream, 3 games');
    expect(describeGame(setup(false, seats))).toContain('Small');
  });

  it('names only what a setup chose about its game', () => {
    const game = (options: StrategistSessionConfig['game'], rest: Partial<StrategistSessionConfig> = {}) => describeChoices(setup(false, { 1: 'simple-strategist', 5: 'none-strategist' }, { game: options, ...rest }));
    expect(game(undefined)).toBe('');
    // The size Civ V picks for this many players, and the usual speed.
    expect(game({ mapSize: 'Small', speed: 'Standard' })).toBe('');
    expect(game({ mapScript: 'Assets/Maps/InlandSea.lua', mapSize: 'Huge', difficulty: 'King', tacticalSearchDifficulty: 'HANDICAP_DEITY', speed: 'Epic' }, { repetition: 3 }))
      .toBe('Inland Sea, Huge, King, Deity tactics, Epic speed, 3 games');
  });

  it('names the tactics only when they differ from the difficulty', () => {
    const game = (tacticalSearchDifficulty: string, difficulty?: string) => describeGame(setup(false, {}, { game: { difficulty, tacticalSearchDifficulty } }));
    expect(game('HANDICAP_DEITY', 'Prince')).toContain('Prince, Deity tactics');
    expect(game('HANDICAP_DEITY')).toContain('Deity tactics');
    expect(game('HANDICAP_DEITY', 'Deity')).not.toContain('tactics');
  });

  it('uses the names of the player\'s game once they are known, for keys and short names alike', () => {
    const game = (difficulty: string, speed: string) => setup(false, { 7: 'none-strategist' }, { game: { mapScript: 'Assets/Maps/Lakes.lua', mapSize: 'WORLDSIZE_GIANT', difficulty, speed } });
    expect(describeGame(game('HANDICAP_EMPEROR', 'GAMESPEED_QUICK'))).toBe('Lakes, Giant, Emperor, Quick speed');
    for (const written of [game('HANDICAP_EMPEROR', 'GAMESPEED_QUICK'), game('Emperor', 'Quick')]) {
      expect(describeGame(written, gameOptions())).toBe('Great Lakes, Giant, Emperor, Quick speed');
    }
  });

  it('reads a map name from either kind of path', () => {
    expect(mapName('Assets/Maps/Communitu_79a.lua')).toBe('Communitu 79a');
    expect(mapName('Assets\\DLC\\Expansion\\Maps\\Large_Islands.LUA')).toBe('Large Islands');
  });

  it('names a model through the names the settings give it', () => {
    const llms = { default: 'mine', mine: 'openai/a', 'openai/a': { provider: 'openai', name: 'model-a' }, loop: 'loop' };
    expect(['default', 'openai/a', 'openrouter/maker/model-b'].map(name => modelName(name, llms))).toEqual(['model-a', 'model-a', 'maker/model-b']);
    expect(modelName('loop', llms)).toBe('loop');
    expect(modelName('mine@high', llms)).toBe('model-a');
  });

  it('knows a seat on the Main AI by its model, whatever its effort', () => {
    const uses = (llms: Record<string, string>) => usesMainAi(setup(false, {}, { llmPlayers: { 1: { strategist: 'simple-strategist', llms } } }),
      { default: 'mine@low', mine: 'openai/a' });
    expect(['mine', 'openai/a@high', 'openai/a@preview', 'openai/b'].map(model => uses({ default: model }))).toEqual([true, true, false, false]);
    // A seat without a default of its own can still give another meaning to a name that the Main AI goes through.
    expect([uses({}), uses({ mine: 'openai/b' })]).toEqual([true, false]);
  });

  it('drops what the list adds to a setup', () => {
    const plain = setup(false, {});
    expect(plainConfig({ ...plain, filename: 'setup.json', updatedAt: '2026-01-01', lastPlayed: '2026-01-02' })).toEqual(plain);
  });
});
