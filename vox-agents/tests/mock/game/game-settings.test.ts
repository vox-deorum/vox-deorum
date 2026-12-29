import { buildTacticsLua } from '../../../src/game/control-lua.js';
import { describe, expect, it } from 'vitest';
import { gameSettingKey, majorSeats, resolveGameSettings, resolveSearchSettings, suggestedSize, tacticalInferenceProblem } from '../../../src/game/game-settings.js';
import type { GameSettingsConfig } from '../../../src/types/config.js';

/** Seats 0..n-1 assigned to the built-in AI. */
function seats(count: number): Record<number, { strategist: string }> {
  return Object.fromEntries(Array.from({ length: count }, (_, seat) => [seat, { strategist: 'none-strategist' }]));
}

/** Resolve a game block with eight seats. */
const resolve = (game?: GameSettingsConfig, mapScript?: string) =>
  resolveGameSettings({ llmPlayers: seats(8), game, mapScript });

it.each([0, 1])('moves only the learned player to seat %i on both hosts', id => {
  const config = {
    llmPlayers: {
      0: { strategist: 'none-strategist', tacticalInference: true },
      1: { strategist: 'none-strategist' },
    },
    game: { difficulty: 'Prince', tacticalSearchDifficulty: 'Deity', tacticalDecoder: 'outcome' as const,
      civilizations: { 0: 'CIVILIZATION_ROME' } },
  };
  expect(tacticalInferenceProblem(config)).toBeUndefined();
  expect(tacticalInferenceProblem({ ...config, gameMode: 'load' })).toBeDefined();
  const settings = resolveGameSettings(config, { 0: id, 1: 1 - id });
  expect(settings.civilizations[0].seat).toBe(0);
  expect(settings.tacticalInferencePlayers).toEqual([id]);
  for (const prefix of [undefined, 'vd-test']) {
    expect(buildTacticsLua(settings, 'G1', { prefix })).toContain(
      `SetStrategistTactics(3, ${1 << id}, "outcome", nil, nil, "HANDICAP_DEITY", true)`);
  }
});

it('distinguishes native comparisons, global off, decoder-only and no overrides', () => {
  const native = resolveGameSettings({ llmPlayers: { 0: { strategist: 'none-strategist', tacticalInference: false } } });
  expect(buildTacticsLua(native, 'G')).toContain('(0, 0, nil, nil, nil, nil, true)');
  expect(buildTacticsLua(resolve({ tacticalInference: 0 }), 'G')).toContain('(0, 0, nil, nil, nil, nil, false)');
  expect(buildTacticsLua(resolve({ tacticalDecoder: 'outcome-beam', tacticalTemperature: 0.75 }), 'G'))
    .toContain('(-1, 0, "outcome-beam", nil, 0.75, nil, false)');
  expect(buildTacticsLua(resolve(), 'G')).toBeUndefined();
  expect(() => resolve({ tacticalSearchDifficulty: 'Unknown' })).toThrow(/tacticalSearchDifficulty/);
  expect(() => resolve(JSON.parse('{"dllLogging":1}'))).toThrow(/dllLogging/);
});

it('rotates AI bonuses independently of native search and inference', () => {
  const config = {
    llmPlayers: {
      0: { strategist: 'none-strategist', difficulty: 'Immortal' },
      1: { strategist: 'none-strategist', searchDifficulty: 'King' },
    },
  };
  const map = { 0: 1, 1: 0 };
  const settings = resolveGameSettings(config, map, true);
  expect(settings.seatDifficulties).toEqual([
    { difficulty: 'HANDICAP_PRINCE', searchDifficulty: 'HANDICAP_KING' },
    { difficulty: 'HANDICAP_IMMORTAL', searchDifficulty: 'HANDICAP_IMMORTAL', overrideAI: true },
  ]);
  const global = resolveGameSettings({ ...config, game: { tacticalSearchDifficulty: 'Deity' } }, map);
  expect(global.seatDifficulties?.map(row => row.searchDifficulty)).toEqual(['HANDICAP_KING', 'HANDICAP_DEITY']);
  expect(buildTacticsLua(global, 'G')).toContain('{nil, "HANDICAP_KING"}, {"HANDICAP_IMMORTAL", "HANDICAP_DEITY"}');
  expect(tacticalInferenceProblem({ ...config, gameMode: 'wait' })).toBeDefined();
  for (const key of ['difficulty', 'searchDifficulty']) {
    expect(tacticalInferenceProblem({ llmPlayers: { 0: { strategist: 'none-strategist', [key]: 'Hard' } } }))
      .toContain(`llmPlayers[0].${key}`);
  }
});

describe('tactical search in a game Vox Deorum did not start', () => {
  const seat = { strategist: 'none-strategist' };

  it.each(['load', 'wait'] as const)('accepts search levels for %s, but no AI bonuses or learned tactics', gameMode => {
    const problem = (llmPlayers: Record<number, object>, game?: GameSettingsConfig) =>
      tacticalInferenceProblem({ gameMode, game, llmPlayers: llmPlayers as Record<number, typeof seat> });
    expect(problem({ 1: { ...seat, searchDifficulty: 'Deity' } }, { tacticalSearchDifficulty: 'Emperor' })).toBeUndefined();
    expect(problem({ 1: seat }, { tacticalSearchDifficulty: 'Hard' })).toContain('tacticalSearchDifficulty');
    expect(problem({ 1: { ...seat, searchDifficulty: 'Hard' } })).toContain('llmPlayers[1].searchDifficulty');
    expect(problem({ 22: { ...seat, searchDifficulty: 'Deity' } })).toContain('llmPlayers[22]');
    expect(problem({ 1: { ...seat, difficulty: 'Deity' } })).toBeDefined();
    expect(problem({ 1: { ...seat, tacticalInference: true } })).toBeDefined();
  });

  it('follows the seating and never names AI bonuses', () => {
    const settings = resolveSearchSettings({
      llmPlayers: { 0: { ...seat, difficulty: 'Immortal' }, 1: { ...seat, searchDifficulty: 'Deity' } },
      game: { difficulty: 'Prince', tacticalSearchDifficulty: 'Emperor', tacticalInference: 2 },
    }, { 0: 1, 1: 2 });
    expect(buildTacticsLua(settings, 'G')).toContain(
      'SetStrategistTactics(-1, 0, nil, nil, nil, "HANDICAP_EMPEROR", false, {{nil, nil}, {nil, nil}, {nil, "HANDICAP_DEITY"}})');
  });

  it('asks nothing of the game when no level is set', () => {
    expect(buildTacticsLua(resolveSearchSettings({ llmPlayers: { 1: seat }, game: { difficulty: 'Deity' } }), 'G')).toBeUndefined();
  });

  it('puts the pause back before it reports a refusal', () => {
    const settings = resolveSearchSettings({ llmPlayers: {}, game: { tacticalSearchDifficulty: 'Deity' } });
    expect(buildTacticsLua(settings, 'G')).not.toContain('SetPausePlayer');
    const script = buildTacticsLua(settings, 'G', { whilePlaying: true })!;
    const steps = ['SetPausePlayer(0)', 'pcall(', 'SetStrategistTactics(', 'SetPausePlayer(-1)', 'error(result'].map(step => script.indexOf(step));
    expect(steps).not.toContain(-1);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
  });
});

describe('resolveGameSettings', () => {
  it('resolves a config without a game block to the automatic size and host defaults', () => {
    expect(resolve()).toEqual({
      configured: false, majors: 8, mapSize: 'WORLDSIZE_STANDARD',
      era: 'ERA_ANCIENT', climate: 'CLIMATE_TEMPERATE', seaLevel: 'SEALEVEL_MEDIUM', civilizations: [],
    });
  });

  it.each([
    ['mapSize', 'Duel', 'WORLDSIZE_DUEL'], ['mapSize', 'Huge', 'WORLDSIZE_HUGE'],
    ['difficulty', 'Settler', 'HANDICAP_SETTLER'], ['difficulty', 'Deity', 'HANDICAP_DEITY'],
    ['speed', 'Quick', 'GAMESPEED_QUICK'], ['speed', 'Marathon', 'GAMESPEED_MARATHON'],
    ['era', 'Medieval', 'ERA_MEDIEVAL'], ['era', 'Atomic', 'ERA_POSTMODERN'], ['era', 'Information', 'ERA_FUTURE'],
    ['climate', 'Rocky', 'CLIMATE_ROCKY'], ['climate', 'Cold', 'CLIMATE_COLD'],
    ['seaLevel', 'Low', 'SEALEVEL_LOW'], ['seaLevel', 'High', 'SEALEVEL_HIGH'],
  ] as const)('maps %s %s to %s', (field, name, key) => {
    expect(resolve({ [field]: name })[field]).toBe(key);
  });

  it('gives a setup written with type keys the same settings as one written with short names', () => {
    const names = {
      mapSize: 'Huge', difficulty: 'Emperor', tacticalSearchDifficulty: 'Deity', speed: 'Quick', era: 'Atomic', climate: 'Cold',
      seaLevel: 'Low', victories: ['Science', 'Culture'],
    };
    const keys = {
      mapSize: 'WORLDSIZE_HUGE', difficulty: 'HANDICAP_EMPEROR', tacticalSearchDifficulty: 'HANDICAP_DEITY', speed: 'GAMESPEED_QUICK',
      era: 'ERA_POSTMODERN', climate: 'CLIMATE_COLD', seaLevel: 'SEALEVEL_LOW', victories: ['VICTORY_SPACE_RACE', 'VICTORY_CULTURAL'],
    };
    expect(resolve(keys)).toEqual(resolve(names));
    const player = (difficulty: string) => resolveGameSettings({ llmPlayers: { 0: { strategist: 'none-strategist', difficulty } } });
    expect(player('HANDICAP_KING')).toEqual(player('King'));
    expect(resolve({ victories: ['Science', 'VICTORY_SPACE_RACE'] }).victories).toEqual(['VICTORY_SPACE_RACE']);
  });

  it('passes on a key only a mod has, for the host to check against its game data', () => {
    expect(resolve({ era: 'ERA_ENLIGHTENMENT' }).era).toBe('ERA_ENLIGHTENMENT');
    expect(gameSettingKey('era', 'ERA_ENLIGHTENMENT')).toBe('ERA_ENLIGHTENMENT');
    expect(gameSettingKey('era', 'Atomic')).toBe('ERA_POSTMODERN');
    expect(gameSettingKey('era', 'Enlightenment')).toBeUndefined();
    expect(() => resolve({ era: 'ERA_"] os.exit()' })).toThrow(/game\.era/);
  });

  it("marks only the person's own seat as human", () => {
    const config = { llmPlayers: seats(4), game: { civilizations: { 0: 'CIVILIZATION_ROME', 1: 'CIVILIZATION_EGYPT' } } };
    const humans = (autoPlay: boolean, headless = false) =>
      resolveGameSettings({ ...config, autoPlay }, undefined, headless).civilizations.filter(pick => pick.human).map(pick => pick.seat);
    expect(humans(false)).toEqual([0]);
    expect(humans(true)).toEqual([]);
    expect(humans(false, true)).toEqual([]);
  });

  it('maps victory names to their keys and drops repeats', () => {
    expect(resolve({ victories: ['Science', 'Culture', 'Science', 'Time', 'Domination', 'Diplomatic'] }).victories)
      .toEqual(['VICTORY_SPACE_RACE', 'VICTORY_CULTURAL', 'VICTORY_TIME', 'VICTORY_DOMINATION', 'VICTORY_DIPLOMATIC']);
  });

  it.each([
    [{ speed: 'Fast' }, /game\.speed "Fast" is not one of Quick, Standard, Epic, Marathon/],
    [{ difficulty: 'emperor' }, /game\.difficulty "emperor"/],
    [{ mapSize: 3 as unknown as string }, /game\.mapSize 3/],
    [{ era: 'Future' }, /game\.era "Future"/],
    [{ climate: 'Polar' }, /game\.climate/],
    [{ seaLevel: 'Medium ' }, /game\.seaLevel/],
    [{ victories: ['Science', 'Religious'] }, /game\.victories "Religious"/],
    [{ victories: [] }, /game\.victories/],
    [{ cityStates: 42 }, /game\.cityStates 42 .* 0 to 41/],
    [{ cityStates: -1 }, /game\.cityStates/],
    [{ cityStates: 2.5 }, /game\.cityStates/],
    [{ civilizations: { 8: 'CIVILIZATION_ROME' } }, /game\.civilizations\[8\]: seat must be a player index from 0 to 7/],
    [{ civilizations: { '01': 'CIVILIZATION_ROME' } }, /game\.civilizations\[01\]/],
    [{ civilizations: { 1: 'CIVILIZATION_ROME', 3: 'CIVILIZATION_ROME' } }, /game\.civilizations\[3\]: CIVILIZATION_ROME is already picked for seat 1/],
    [{ civilizations: { 1: 'CIVILIZATION "ROME"' } }, /game\.civilizations\[1\]/],
    [{ dificulty: 'Emperor' } as GameSettingsConfig, /game\.dificulty is not a game setting/],
  ])('names the field for %j', (game, message) => {
    expect(() => resolve(game)).toThrow(message);
  });

  it('accepts the edges of the city-state range', () => {
    expect(resolve({ cityStates: 0 }).cityStates).toBe(0);
    expect(resolve({ cityStates: 41 }).cityStates).toBe(41);
  });

  it('keys civilizations by seat in seat order, including built-in AI seats', () => {
    expect(resolve({ civilizations: { 7: 'CIVILIZATION_ROME', 0: 'CIVILIZATION_EGYPT' } }).civilizations).toEqual([
      { seat: 0, type: 'CIVILIZATION_EGYPT' }, { seat: 7, type: 'CIVILIZATION_ROME' },
    ]);
  });

  it('marks a game block so the desktop randomizes seats without a pick', () => {
    expect(resolve({}).configured).toBe(true);
    expect(resolve().configured).toBe(false);
  });

  describe('tactical decoder override', () => {
    /** The three decoder arguments the generated call sends. */
    const sent = (game: unknown) =>
      buildTacticsLua(resolve(game as GameSettingsConfig), 'G')!.match(/SetStrategistTactics\(-1, 0, (.*), nil, false\)/)![1];

    /** Read a generated Lua string literal back into its text. */
    const unquote = (literal: string) => {
      const body = literal.slice(1, -1);
      const bytes = Array.from(body.matchAll(/\\(\d{3})|([^\\])/g), match => match[1] ? Number(match[1]) : match[2].charCodeAt(0));
      return Buffer.from(bytes).toString('utf8');
    };

    it.each([
      [{ tacticalDecoder: 'outcome', tacticalTemperature: 2 }, '"outcome", nil, 2'],
      [{ tacticalDecoder: 'outcome-beam' }, '"outcome-beam", nil, nil'],
      [{ tacticalDecoder: 'greedy', tacticalTemperature: 1 }, '"greedy", nil, 1'],
      [{ tacticalDecoder: 'outcme' }, '"outcme", nil, nil'],
      [{ tacticalDecoder: '' }, '"", nil, nil'],
      [{ tacticalCandidates: 8 }, 'nil, 8, nil'],
      [{ tacticalCandidates: 0 }, 'nil, 0, nil'],
      [{ tacticalTemperature: 0 }, 'nil, nil, 0'],
      [{ tacticalCandidates: 2.5, tacticalTemperature: -1 }, 'nil, 2.5, -1'],
      [{ tacticalCandidates: 4294967296, tacticalTemperature: Number.MAX_VALUE }, `nil, 4294967296, ${Number.MAX_VALUE}`],
      [{ tacticalTemperature: Number.MIN_VALUE }, `nil, nil, ${Number.MIN_VALUE}`],
    ])('sends %j to the game as written', (game, args) => {
      const settings = resolve(game);
      expect(sent(game)).toBe(args);
      // Nothing is filled in, so summaries show only what the config says.
      const { tacticalDecoder, tacticalCandidates, tacticalTemperature } = settings;
      expect(JSON.parse(JSON.stringify({ tacticalDecoder, tacticalCandidates, tacticalTemperature }))).toEqual(game);
    });

    it.each(['row-outcome', 'a"b\\c', 'line\nbreak]] --', 'head!@#$%^!tail', 'caf\u00e9 \u6c7a', '\u00001'])(
      'quotes the name %j so Lua reads it back unchanged', name => {
        const literal = sent({ tacticalDecoder: name }).replace(/, nil, nil$/, '');
        expect(literal).toMatch(/^"(?:[A-Za-z0-9 _.-]|\\\d{3})*"$/);
        expect(unquote(literal)).toBe(name);
      });

    it.each([
      ['quality', '"quality"'], ['quality-diversity', '"quality-diversity"'], ['', '""'], ['a"b', '"a\\034b"'],
    ])('sends the beam selection %j as argument 9 and checks the game names it back', (selection, literal) => {
      const script = buildTacticsLua(resolve({ tacticalDecoder: 'outcome-beam', tacticalBeamSelection: selection }), 'G')!;
      expect(script).toContain(
        `local applied, selection = Game.SetStrategistTactics(-1, 0, "outcome-beam", nil, nil, nil, false, nil, ${literal})`);
      expect(script).toContain(`if selection ~= ${literal} then error(`);
      expect(script).toMatch(/\n {2}return applied\nend\n/);
    });

    it('sends a selection alone, keeps the seat check beside it, and adds nothing without one', () => {
      expect(buildTacticsLua(resolve({ tacticalBeamSelection: 'quality' }), 'G'))
        .toContain('(-1, 0, nil, nil, nil, nil, false, nil, "quality")');
      // A player difficulty sends one row per seat.
      const llmPlayers = { ...seats(8), 0: { strategist: 'none-strategist', difficulty: 'King' } };
      const seated = (game: GameSettingsConfig) => buildTacticsLua(resolveGameSettings({ llmPlayers, game }), 'G')!;
      const named = seated({ tacticalDecoder: 'outcome-beam', tacticalBeamSelection: 'quality' });
      expect(named).toContain('{nil, nil}}, "quality")');
      expect(named).toContain('return applied == 8');
      const left = seated({ tacticalDecoder: 'outcome-beam' });
      expect(left).toContain('return Game.SetStrategistTactics(');
      expect(left).toContain('{nil, nil}}) == 8');
      expect(left).not.toContain('selection');
    });

    it.each([
      [{ tacticalDecoder: 4 }, /game\.tacticalDecoder 4 must be a string/],
      [{ tacticalDecoder: null }, /game\.tacticalDecoder/],
      [{ tacticalBeamSelection: 1 }, /game\.tacticalBeamSelection 1 must be a string/],
      [{ tacticalBeamSelection: null }, /game\.tacticalBeamSelection/],
      [{ tacticalCandidates: '4' }, /game\.tacticalCandidates "4" must be a finite number/],
      [{ tacticalCandidates: Number.NaN }, /game\.tacticalCandidates NaN/],
      [{ tacticalTemperature: Number.POSITIVE_INFINITY }, /game\.tacticalTemperature Infinity/],
      [{ tacticalTemperature: null }, /game\.tacticalTemperature/],
    ])('rejects a value it cannot send %j', (game, message) => {
      expect(() => resolve(game as unknown as GameSettingsConfig)).toThrow(message);
    });
  });

  describe('map script', () => {
    const script = 'Assets\\Maps\\Continents.lua';
    it.each([
      [undefined, undefined, undefined],
      ['', undefined, undefined],
      [undefined, '', undefined],
      [script, undefined, script],
      [undefined, script, script],
      [script, script, script],
      ['', script, script],
    ])('top level %j with game.mapScript %j resolves to %j', (top, nested, expected) => {
      expect(resolve(nested === undefined ? undefined : { mapScript: nested }, top).mapScript).toBe(expected);
    });

    it('names both fields when they differ', () => {
      expect(() => resolve({ mapScript: 'Assets\\Maps\\Pangaea.lua' }, script)).toThrow(/mapScript .* game\.mapScript .* differ/);
    });
  });

  describe('malformed JSON values', () => {
    it.each([
      ['{"game": null}', /^game\b/],
      ['{"game": []}', /^game\b/],
      ['{"game": "Emperor"}', /^game\b/],
      ['{"game": {"mapScript": 17}}', /^game\.mapScript\b/],
      ['{"game": {"mapScript": null}}', /^game\.mapScript\b/],
      ['{"mapScript": 17}', /^mapScript\b/],
      ['{"mapScript": ["Assets/Maps/Continents.lua"]}', /^mapScript\b/],
      ['{"game": {"difficulty": null}}', /^game\.difficulty\b/],
      ['{"game": {"cityStates": "16"}}', /^game\.cityStates\b/],
      ['{"game": {"tacticalDecoder": ["outcome"]}}', /^game\.tacticalDecoder\b/],
      ['{"game": {"tacticalCandidates": "4"}}', /^game\.tacticalCandidates\b/],
      ['{"game": {"tacticalTemperature": null}}', /^game\.tacticalTemperature\b/],
      ['{"game": {"tacticalInference": "1"}}', /^game\.tacticalInference\b/],
      ['{"game": {"tacticalInference": 3}}', /^game\.tacticalInference\b/],
      ['{"game": {"tacticalInference": 1.5}}', /^game\.tacticalInference\b/],
      ['{"game": {"victories": "Science"}}', /^game\.victories\b/],
      ['{"game": {"civilizations": null}}', /^game\.civilizations\b/],
    ])('rejects %s before launch, naming the field', (json, field) => {
      expect(() => resolveGameSettings({ llmPlayers: seats(8), ...JSON.parse(json) })).toThrow(field);
    });
  });

  describe('seats and sizes', () => {
    it.each([[1, 2, 'WORLDSIZE_DUEL'], [3, 4, 'WORLDSIZE_TINY'], [5, 6, 'WORLDSIZE_SMALL'], [7, 8, 'WORLDSIZE_STANDARD'],
      [9, 10, 'WORLDSIZE_LARGE'], [12, 12, 'WORLDSIZE_HUGE'], [13, 14, 'WORLDSIZE_HUGE'], [22, 22, 'WORLDSIZE_HUGE']])(
      'rounds %i seats up to %i on %s', (count, majors, size) => {
        const settings = resolveGameSettings({ llmPlayers: seats(count) });
        expect(settings.majors).toBe(majors);
        expect(settings.mapSize).toBe(size);
      });

    it('counts the highest seat, not the number of seats, and gives 8 without seats', () => {
      expect(majorSeats({ llmPlayers: { 7: { strategist: 'none-strategist' } } })).toBe(8);
      expect(majorSeats({ llmPlayers: {} })).toBe(8);
    });

    it('allows 14 players on an explicit Huge map, with no cap from the suggested player count', () => {
      expect(resolveGameSettings({ llmPlayers: seats(14), game: { mapSize: 'Huge' } })).toMatchObject({ majors: 14, mapSize: 'WORLDSIZE_HUGE' });
      expect(resolveGameSettings({ llmPlayers: seats(14), game: { mapSize: 'Duel' } })).toMatchObject({ majors: 14, mapSize: 'WORLDSIZE_DUEL' });
    });

    it('rejects more than 22 major seats after rounding', () => {
      expect(() => resolveGameSettings({ llmPlayers: seats(23) })).toThrow('llmPlayers requires 24 seats; maximum is 22');
    });

    it('does not let a civilization pick raise the seat count', () => {
      expect(() => resolveGameSettings({ llmPlayers: seats(2), game: { civilizations: { 3: 'CIVILIZATION_ROME' } } }))
        .toThrow(/game\.civilizations\[3\]: seat must be a player index from 0 to 1/);
    });
  });
});

it('suggests the smallest size that seats everyone, or the largest', () => {
  const size = (key: string, players: number) => ({ key, name: key, players, cityStates: 4 });
  const sizes = [size('HUGE', 12), size('DUEL', 2), size('TINY', 4)];
  expect([2, 3, 4, 5, 22].map(players => suggestedSize(sizes, players)?.key)).toEqual(['DUEL', 'TINY', 'TINY', 'HUGE', 'HUGE']);
  expect(suggestedSize([], 4)).toBeUndefined();
});
