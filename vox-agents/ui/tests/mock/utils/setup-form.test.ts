import { describe, expect, it } from 'vitest';
import { resolveGameSettings } from '@vox/game/game-settings';
import { applyDefaults, changeLead, customModel, defaultLeaderOptions, newSetup, readSetup, seedProblem, writeSetup, type SetupForm } from '@/utils/setup-form';
import type { StrategistSessionConfig } from '@/utils/types';
import { gameOptions } from '../../helpers/game-options.js';

/** A hand-written setup with fields the editor has no control for. */
function handWritten(): StrategistSessionConfig {
  return {
    name: 'stream', type: 'strategist', autoPlay: true, description: 'Weekly', id: 'stream-id', prompts: 'my-prompts',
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

/** Save a new setup with the defaults of the player's game. */
function fresh(llmLeaders: number, change: (form: SetupForm) => void = () => {}): StrategistSessionConfig {
  const setup = newSetup('new', llmLeaders, defaultLeaderOptions);
  const form = readSetup(setup);
  const filled = applyDefaults(form, setup, gameOptions());
  change(form);
  return writeSetup(form, filled);
}

describe('setup form', () => {
  it('saves an unchanged setup with everything its file says, with the game\'s keys for short names', () => {
    const { game, ...rest } = handWritten();
    expect(edit(handWritten(), () => {})).toEqual({
      ...rest, game: { ...game, mapSize: 'WORLDSIZE_LARGE', era: 'ERA_MODERN', victories: ['VICTORY_SPACE_RACE'] },
    });
    expect(resolveGameSettings(edit(handWritten(), () => {}))).toEqual(resolveGameSettings(handWritten()));
  });

  it('keeps values it does not know as they are written', () => {
    const setup: StrategistSessionConfig = {
      name: 'modded', type: 'strategist', autoPlay: false, llmPlayers: { 3: { strategist: 'simple-strategist' } },
      game: { mapScript: 'D:/MODS/Lost.lua', mapSize: 'WORLDSIZE_LOST', difficulty: 'Emporer', era: 'ERA_LOST', victories: ['VICTORY_LOST'], civilizations: { 1: 'CIVILIZATION_LOST' } },
    };
    expect(edit(setup, () => {})).toEqual(setup);
  });

  it.each<[string, Partial<StrategistSessionConfig>]>([
    ['no seats', { llmPlayers: {} }],
    ['no seats in a watched game', { llmPlayers: {}, autoPlay: true }],
    ['seats left out', { llmPlayers: { 2: { strategist: 'simple-strategist' }, 5: { strategist: 'none-strategist' } } }],
    ['an old top-level map', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, mapScript: 'Assets/Maps/Lakes.lua' }],
    ['some game settings', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, game: { speed: 'GAMESPEED_QUICK' } }],
    ['an empty game block', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, game: {} }],
    ['several games without fixed seeds', { llmPlayers: { 3: { strategist: 'simple-strategist' } }, repetition: 'auto', randomSeeds: [{}, {}, {}] }],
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
    expect(fresh(1, form => { form.players.length = 4; }).game!.mapSize).toBe('WORLDSIZE_STANDARD');
    const automatic: StrategistSessionConfig = { name: 'a', type: 'strategist', autoPlay: false, llmPlayers: { 7: { strategist: 'none-strategist' } } };
    expect(edit(automatic, form => { form.players.length = 4; }).game!.mapSize).toBe('WORLDSIZE_STANDARD');
  });

  it('starts a new setup with the person, the LLM leaders and Vox Populi, in a game Civ V accepts', () => {
    const setup = fresh(3);
    expect(readSetup(setup).players.map(row => row.lead)).toEqual(['you', 'llm', 'llm', 'llm', 'vp', 'vp', 'vp', 'vp']);
    expect(resolveGameSettings(setup)).toMatchObject({
      majors: 8, mapScript: 'Assets\\Maps\\Communitu_79a.lua', mapSize: 'WORLDSIZE_STANDARD', difficulty: 'HANDICAP_PRINCE', speed: 'GAMESPEED_STANDARD',
    });
    expect(fresh(14).game).toMatchObject({ mapSize: 'WORLDSIZE_GIANT', victories: ['VICTORY_TIME', 'VICTORY_SPACE_RACE'] });
  });

  it('gives late defaults only to rules the player has not changed', () => {
    const setup = newSetup('late', 3, defaultLeaderOptions);
    const form = readSetup(setup);
    Object.assign(form.game, { map: 'Assets/Maps/Terra.lua', era: 'ERA_MODERN', cityStates: 3 });
    form.players.length = 4;
    expect(writeSetup(form, applyDefaults(form, setup, gameOptions())).game).toMatchObject({
      mapScript: 'Assets/Maps/Terra.lua', era: 'ERA_MODERN', cityStates: 3, mapSize: 'WORLDSIZE_TINY', difficulty: 'HANDICAP_PRINCE',
    });
  });

  it('keeps, changes and clears the Tactical Difficulty apart from the difficulty', () => {
    const setup: StrategistSessionConfig = { ...handWritten(), game: { difficulty: 'Prince', tacticalSearchDifficulty: 'Deity' } };
    const saved = (change: (form: SetupForm) => void) => edit(setup, change).game;
    expect(saved(() => {})).toMatchObject({ difficulty: 'HANDICAP_PRINCE', tacticalSearchDifficulty: 'HANDICAP_DEITY' });
    expect(saved(form => { form.game.tacticalDifficulty = 'HANDICAP_EMPEROR'; }))
      .toMatchObject({ difficulty: 'HANDICAP_PRINCE', tacticalSearchDifficulty: 'HANDICAP_EMPEROR' });
    expect(saved(form => { form.game.tacticalDifficulty = ''; })).not.toHaveProperty('tacticalSearchDifficulty');
  });

  it('keeps the Tactical Difficulty a new setup starts with when the defaults arrive', () => {
    const setup = { ...newSetup('late', 3, defaultLeaderOptions), game: { tacticalSearchDifficulty: 'HANDICAP_DEITY' } };
    const form = readSetup(setup);
    expect(writeSetup(form, applyDefaults(form, setup, gameOptions())).game)
      .toMatchObject({ difficulty: 'HANDICAP_PRINCE', tacticalSearchDifficulty: 'HANDICAP_DEITY' });
  });

  it('leaves out defaults that the game lacks', () => {
    const setup = newSetup('bare', 3, defaultLeaderOptions);
    const form = readSetup(setup);
    const { game } = writeSetup(form, applyDefaults(form, setup, { ...gameOptions(), defaults: {}, sizes: [], victories: [] }));
    expect(game).toEqual({});
  });

  it('shares the most common LLM options and changes only the players that follow them', () => {
    const form = readSetup(handWritten());
    expect(form.shared.model).toBe('openai/a');
    expect(form.players.map(row => row.own.model)).toEqual([undefined, 'openai/b', customModel, undefined]);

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

  it.each(['vp', 'direct'] as const)('keeps the models of the diplomat and negotiator when an LLM leader changes to %s and back', lead => {
    const speakers = { diplomat: 'openai/d', 'negotiator.large': 'openai/n' };
    const setup: StrategistSessionConfig = {
      name: 'voices', type: 'strategist', autoPlay: true,
      llmPlayers: {
        0: { strategist: 'simple-strategist', llms: { default: 'openai/a', 'simple-strategist': 'openai/s', ...speakers } },
        1: { strategist: 'simple-strategist', llms: { default: 'openai/b' } },
      },
    };
    const changed = edit(setup, form => changeLead(form.players[0]!, lead));
    expect(changed.llmPlayers[0]!.llms).toEqual(speakers);

    // Without saving in between, nothing changed. Afterwards the leader follows the shared model.
    expect(edit(setup, form => {
      changeLead(form.players[0]!, lead);
      changeLead(form.players[0]!, 'llm');
    }).llmPlayers[0]!.llms).toEqual(setup.llmPlayers[0]!.llms);
    expect(edit(changed, form => changeLead(form.players[0]!, 'llm')).llmPlayers[0]).toMatchObject({
      strategist: 'simple-strategist', llms: { default: 'openai/b', ...speakers },
    });
  });

  it('keeps the model of a diplomat that shares the one of the strategist', () => {
    const setup = handWritten();
    setup.llmPlayers[0]!.llms = { default: 'openai/a', 'simple-strategist': 'default', diplomat: 'simple-strategist', negotiator: 'large', large: 'openai/l' };
    expect(edit(setup, form => changeLead(form.players[0]!, 'vp')).llmPlayers[0]!.llms)
      .toEqual({ diplomat: 'openai/a', negotiator: 'large', large: 'openai/l' });
  });

  it('gives a new LLM leader the chosen model, whatever its Vox Populi entry had for that strategist', () => {
    const setup = handWritten();
    setup.llmPlayers[3]!.llms = { 'simple-strategist': 'openai/old', diplomat: 'openai/d' };
    expect(edit(setup, form => changeLead(form.players[3]!, 'llm')).llmPlayers[3]!.llms).toEqual({ default: 'openai/a', diplomat: 'openai/d' });
  });

  it('accepts a player whose models are null', () => {
    const setup = handWritten();
    setup.llmPlayers[0]!.llms = null as never;
    expect(edit(setup, form => changeLead(form.players[0]!, 'vp')).llmPlayers[0]).toEqual({ strategist: 'none-strategist', difficulty: 'Deity' });
  });

  it('replaces models set by hand when another model is chosen for the leader', () => {
    const { llmPlayers } = edit(handWritten(), form => { form.players[2]!.own = { model: 'openai/b' }; });
    expect(llmPlayers[2]!.llms).toEqual({ default: 'openai/b' });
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
    expect(form.game).toMatchObject({ map: 'Assets/Maps/Lakes.lua', size: 'WORLDSIZE_SMALL', difficulty: '', speed: '' });
  });

  it('moves an old top-level map into the game settings, where only one may be set', () => {
    const setup = edit({ ...handWritten(), mapScript: 'Assets/Maps/Lakes.lua' }, form => { form.game.map = 'Assets/Maps/Terra.lua'; });
    expect(setup.mapScript).toBeUndefined();
    expect(setup.game!.mapScript).toBe('Assets/Maps/Terra.lua');
  });

  it('leaves out settings that Civ V decides and options that are off', () => {
    const setup = edit(handWritten(), form => {
      Object.assign(form.game, { era: 'ERA_ANCIENT', cityStates: null });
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
