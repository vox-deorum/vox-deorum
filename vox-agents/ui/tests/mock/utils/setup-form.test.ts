import { describe, expect, it } from 'vitest';
import { resolveGameSettings } from '@vox/game/game-settings';
import { defaultLeaderOptions, newSetup, readSetup, seedProblem, writeSetup, type SetupForm } from '@/utils/setup-form';
import type { StrategistSessionConfig } from '@/utils/types';

/** A hand-written setup with fields the editor has no control for. */
function handWritten(): StrategistSessionConfig {
  return {
    name: 'stream', type: 'strategist', autoPlay: true, description: 'Weekly', formerNames: ['old'], prompts: 'my-prompts',
    production: 'livestream', repetition: 'auto', randomizeSeating: 7, randomSeeds: [{ map: 1, sync: 4 }, { map: 2, sync: 5 }],
    game: { mapSize: 'Large', era: 'Modern', cityStates: 0, tacticalInference: 1, victories: ['Science'], civilizations: { 1: 'CIVILIZATION_ROME' } },
    llmPlayers: {
      0: { strategist: 'simple-strategist', pacing: { everyTurns: 5, interruption: 'importantEvents' }, llms: { default: 'openai/a' }, difficulty: 'Deity' },
      1: { strategist: 'simple-strategist', pacing: { everyTurns: 5, interruption: 'importantEvents' }, llms: { default: 'openai/b' } },
      2: { strategist: 'simple-strategist', pacing: { everyTurns: 5, interruption: 'importantEvents' }, llms: { default: 'openai/a', large: 'openai/c' } },
      3: { strategist: 'null-strategist', searchDifficulty: 'King' },
    },
  };
}

/** Change a setup through the form. */
function edit(config: StrategistSessionConfig, change: (form: SetupForm) => void): StrategistSessionConfig {
  const form = readSetup(config);
  change(form);
  return writeSetup(form, config);
}

describe('setup form', () => {
  it('saves an unchanged setup with everything its file says', () => {
    expect(edit(handWritten(), () => {})).toEqual(handWritten());
  });

  it.each<[string, Partial<StrategistSessionConfig>]>([
    ['no seats', { llmPlayers: {} }],
    ['no seats in a watched game', { llmPlayers: {}, autoPlay: true }],
    ['seats left out', { llmPlayers: { 2: { strategist: 'simple-strategist' }, 5: { strategist: 'none-strategist' } } }],
    ['an old top-level map', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, mapScript: 'Assets/Maps/Lakes.lua' }],
    ['some game settings', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, game: { speed: 'Quick' } }],
    ['an empty game block', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, game: {} }],
    ['seeds for different games', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, randomSeeds: [{ map: 1 }, { sync: 2 }] }],
  ])('changes only the name of a setup with %s', (_case, fields) => {
    const setup: StrategistSessionConfig = { name: 'old', type: 'strategist', autoPlay: false, llmPlayers: {}, ...fields };
    expect(edit(setup, form => { form.name = 'new'; })).toEqual({ ...setup, name: 'new' });
  });

  it('gives every rival a diplomat once a setup without seats gets a leader or another size', () => {
    const empty: StrategistSessionConfig = { name: 'empty', type: 'strategist', autoPlay: false, llmPlayers: {} };
    const led = edit(empty, form => { form.players[1]!.lead = 'llm'; }).llmPlayers;
    expect(Object.keys(led)).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    expect(led[1]!.strategist).toBe('simple-strategist');
    expect(Object.keys(edit(empty, form => { form.players.length = 4; }).llmPlayers)).toEqual(['1', '2', '3']);
  });

  it('saves the size it shows when the number of players no longer fits it', () => {
    const setup = edit(newSetup('new', 1, defaultLeaderOptions), form => { form.players.length = 4; });
    expect(setup.game!.mapSize).toBe('Standard');
    const automatic: StrategistSessionConfig = { name: 'a', type: 'strategist', autoPlay: false, llmPlayers: { 7: { strategist: 'none-strategist' } } };
    expect(edit(automatic, form => { form.players.length = 4; }).game!.mapSize).toBe('Standard');
  });

  it('starts a new setup with the person, the LLM leaders and Vox Populi, in a game Civ V accepts', () => {
    const setup = newSetup('three', 3, { ...defaultLeaderOptions, model: 'openai/a' });
    expect(readSetup(setup).players.map(row => row.lead)).toEqual(['you', 'llm', 'llm', 'llm', 'vp', 'vp', 'vp', 'vp']);
    expect(resolveGameSettings(setup)).toMatchObject({
      majors: 8, mapScript: 'Assets\\Maps\\Communitu_79a.lua', mapSize: 'WORLDSIZE_STANDARD', difficulty: 'HANDICAP_PRINCE', speed: 'GAMESPEED_STANDARD',
    });
    expect(resolveGameSettings(newSetup('many', 14, defaultLeaderOptions))).toMatchObject({ majors: 16, mapSize: 'WORLDSIZE_HUGE' });
  });

  it('shares the most common LLM options and changes only the players that follow them', () => {
    const form = readSetup(handWritten());
    expect(form.shared.model).toBe('openai/a');
    expect(form.players.map(row => row.own.model)).toEqual([undefined, 'openai/b', 'custom', undefined]);

    const { llmPlayers } = edit(handWritten(), changed => { changed.shared.model = 'openai/new'; changed.shared.everyTurns = 9; });
    expect([0, 1, 2].map(seat => llmPlayers[seat]!.llms)).toEqual([{ default: 'openai/new' }, { default: 'openai/b' }, { default: 'openai/a', large: 'openai/c' }]);
    expect([0, 1, 2].map(seat => llmPlayers[seat]!.pacing!.everyTurns)).toEqual([9, 9, 9]);
    expect(llmPlayers[0]!.difficulty).toBe('Deity');
  });

  it('lets a player use the default model while the others share another', () => {
    const { llmPlayers } = edit(handWritten(), form => { form.players[0]!.own = { model: '' }; });
    expect(llmPlayers[0]!.llms).toBeUndefined();
  });

  it('turns the first row into a person and back into an observed game', () => {
    const played = edit(handWritten(), form => { form.players[0]!.lead = 'you'; });
    expect(played.autoPlay).toBe(false);
    expect(played.llmPlayers[0]).toBeUndefined();

    const directed = edit(played, form => { form.players[0]!.lead = 'direct'; });
    expect(directed).toMatchObject({ autoPlay: true, llmPlayers: { 0: { strategist: 'human-strategist', mode: 'Flavor', pacing: { everyTurns: 5 } } } });
    expect(readSetup(directed).players[0]!.lead).toBe('direct');
  });

  it('keeps an entry written by hand for the person who plays, until another leader takes the seat', () => {
    const own = { strategist: 'none-strategist', llms: { diplomat: 'openai/a' } };
    const loaded: StrategistSessionConfig = { name: 'mine', type: 'strategist', autoPlay: false, llmPlayers: { 0: own, 3: { strategist: 'simple-strategist' } } };
    expect(edit(loaded, form => { form.name = 'renamed'; }).llmPlayers).toEqual(loaded.llmPlayers);
    expect(edit(loaded, form => { form.players[0]!.lead = 'llm'; }).llmPlayers[0]!.strategist).toBe('simple-strategist');
  });

  it('gives a player that changes to Vox Populi no trace of the LLM leader', () => {
    const { llmPlayers } = edit(handWritten(), form => { form.players[0]!.lead = 'vp'; });
    expect(llmPlayers[0]).toEqual({ strategist: 'none-strategist', difficulty: 'Deity' });
  });

  it('moves civilizations with their rows and fills an odd table up with a Vox Populi leader', () => {
    const setup = edit(handWritten(), form => { form.players.splice(0, 1); });
    expect(setup.game!.civilizations).toEqual({ 0: 'CIVILIZATION_ROME' });
    expect(setup.llmPlayers[2]).toEqual({ strategist: 'null-strategist', searchDifficulty: 'King' });
    expect(setup.llmPlayers[3]).toEqual({ strategist: 'none-strategist' });
  });

  it('reads seats a file leaves out as Vox Populi leaders, and always names a size', () => {
    const form = readSetup({ name: 'sparse', type: 'strategist', autoPlay: false, mapScript: 'Assets/Maps/Lakes.lua', llmPlayers: { 5: { strategist: 'simple-strategist' } } });
    expect(form.players.map(row => row.lead)).toEqual(['you', 'vp', 'vp', 'vp', 'vp', 'llm']);
    expect(form.game).toMatchObject({ map: 'Assets/Maps/Lakes.lua', size: 'Small', difficulty: '', speed: '' });
  });

  it('moves an old top-level map into the game settings, where only one may be set', () => {
    const setup = edit({ ...handWritten(), mapScript: 'Assets/Maps/Lakes.lua' }, form => { form.game.map = 'Assets/Maps/Terra.lua'; });
    expect(setup.mapScript).toBeUndefined();
    expect(setup.game!.mapScript).toBe('Assets/Maps/Terra.lua');
  });

  it('leaves out settings that Civ V decides and options that are off', () => {
    const setup = edit(handWritten(), form => {
      Object.assign(form.game, { era: 'Ancient', cityStates: null });
      Object.assign(form.run, { production: 'none', untilDone: false, repeats: 1, rotate: false, mapSeeds: '', gameSeeds: '9' });
    });
    for (const key of ['production', 'repetition', 'randomizeSeating']) expect(setup).not.toHaveProperty(key);
    for (const key of ['era', 'cityStates']) expect(setup.game).not.toHaveProperty(key);
    expect(setup.randomSeeds).toEqual({ sync: 9 });
  });

  it('starts a new rotation when seats begin to rotate', () => {
    expect(edit(newSetup('new', 1, defaultLeaderOptions), form => { form.run.rotate = true; }).randomizeSeating).toBe(0);
  });

  it.each([
    ['', '', true], ['1, 2', '3, 4', true], ['1,2', '', true], ['4294967295', '', true],
    ['1, -', '-, 2', true], ['1, 2', '3', false], ['0', '', false], ['4294967296', '', false], ['1,,2', '', false], ['abc', '', false],
  ])('accepts seeds %j and %j: %s', (mapSeeds, gameSeeds, valid) => {
    expect(seedProblem({ ...readSetup(handWritten()).run, mapSeeds, gameSeeds }) === '').toBe(valid);
  });
});
