import { buildTacticsLua } from '../../../src/game/control-lua.js';
import { describe, expect, it } from 'vitest';
import { majorSeats, resolveGameSettings, tacticalInferenceProblem } from '../../../src/game/game-settings.js';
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
    expect(buildTacticsLua(settings, 'G1', prefix)).toContain(
      `SetStrategistTactics(3, ${1 << id}, 2, 0, 1, "HANDICAP_DEITY", true)`);
  }
});

it('distinguishes native comparisons, global off, decoder-only and no overrides', () => {
  const native = resolveGameSettings({ llmPlayers: { 0: { strategist: 'none-strategist', tacticalInference: false } } });
  expect(buildTacticsLua(native, 'G')).toContain('(0, 0, 0, 0, 0, nil, true)');
  expect(buildTacticsLua(resolve({ tacticalInference: 0 }), 'G')).toContain('(0, 0, 0, 0, 0, nil, false)');
  expect(buildTacticsLua(resolve({ tacticalDecoder: 'outcome-beam', tacticalTemperature: 0.75 }), 'G'))
    .toContain('(-1, 0, 5, 4, 0.75, nil, false)');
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
    it('resolves an explicit beam override with defaults', () => {
      expect(resolve({ tacticalDecoder: 'outcome-beam' })).toMatchObject({
        tacticalDecoder: 'outcome-beam', tacticalCandidates: 4, tacticalTemperature: 1.0,
      });
    });

    it('rejects the removed outcome-ranked decoder', () => {
      expect(() => resolve(JSON.parse('{"tacticalDecoder": "outcome-ranked"}'))).toThrow(/game\.tacticalDecoder "outcome-ranked" must be/);
    });

    it('passes beam width and cutoff defaults without enabling inference', () => {
      expect(buildTacticsLua(resolve({ tacticalDecoder: 'outcome-beam' }), 'G'))
        .toContain('(-1, 0, 5, 4, 1, nil, false)');
      expect(buildTacticsLua(resolve({ tacticalDecoder: 'outcome-beam', tacticalCandidates: 8 }), 'G'))
        .toContain('(-1, 0, 5, 8, 1, nil, false)');
    });

    it('keeps a fractional temperature and explicit candidates', () => {
      expect(resolve({ tacticalDecoder: 'outcome-beam', tacticalCandidates: 2, tacticalTemperature: 0.7 })).toMatchObject({
        tacticalDecoder: 'outcome-beam', tacticalCandidates: 2, tacticalTemperature: 0.7,
      });
    });

    it.each([['outcome', 2], ['sampled', 4]] as const)('passes %s temperature without a candidate count', (decoder, id) => {
      const settings = resolve({ tacticalDecoder: decoder });
      expect(settings.tacticalCandidates).toBeUndefined();
      expect(settings.tacticalTemperature).toBe(1);
      expect(buildTacticsLua(resolve({ tacticalDecoder: decoder, tacticalTemperature: 1.3 }), 'G'))
        .toContain(`(-1, 0, ${id}, 0, 1.3, nil, false)`);
    });

    it.each([
      [{ tacticalDecoder: 'greedy', tacticalCandidates: 4 }, /game\.tacticalCandidates requires game\.tacticalDecoder "outcome-beam"/],
      [{ tacticalDecoder: 'outcome', tacticalCandidates: 4 }, /game\.tacticalCandidates requires game\.tacticalDecoder "outcome-beam"/],
      [{ tacticalDecoder: 'sampled', tacticalCandidates: 4 }, /game\.tacticalCandidates/],
      [{ tacticalCandidates: 4 }, /game\.tacticalCandidates requires game\.tacticalDecoder "outcome-beam"/],
      [{ tacticalDecoder: 'greedy', tacticalTemperature: 1.0 }, /game\.tacticalTemperature/],
      [{ tacticalTemperature: 1.0 }, /game\.tacticalTemperature/],
    ])('rejects misplaced tuning %j', (game, message) => {
      expect(() => resolve(game as GameSettingsConfig)).toThrow(message);
    });

    it.each([
      [{ tacticalDecoder: 'outcome-beam', tacticalCandidates: 0 }, /game\.tacticalCandidates/],
      [{ tacticalDecoder: 'outcome-beam', tacticalCandidates: -1 }, /game\.tacticalCandidates/],
      [{ tacticalDecoder: 'outcome-beam', tacticalCandidates: 2.5 }, /game\.tacticalCandidates/],
      [{ tacticalDecoder: 'outcome-beam', tacticalCandidates: '4' as unknown as number }, /game\.tacticalCandidates/],
      [{ tacticalDecoder: 'outcome-beam', tacticalTemperature: 0 }, /game\.tacticalTemperature/],
      [{ tacticalDecoder: 'outcome-beam', tacticalTemperature: -1 }, /game\.tacticalTemperature/],
      [{ tacticalDecoder: 'outcome-beam', tacticalTemperature: Number.POSITIVE_INFINITY }, /game\.tacticalTemperature/],
      [{ tacticalDecoder: 'outcome-beam', tacticalTemperature: Number.NaN }, /game\.tacticalTemperature/],
      [{ tacticalDecoder: 'outcome-beam', tacticalTemperature: '1' as unknown as number }, /game\.tacticalTemperature/],
    ])('rejects invalid beam tuning %j', (game, message) => {
      expect(() => resolve(game as GameSettingsConfig)).toThrow(message);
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
      ['{"game": {"tacticalDecoder": "ranked"}}', /^game\.tacticalDecoder\b/],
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
