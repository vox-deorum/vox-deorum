/**
 * Both hosts turn the same config into the same game (Done when 2 of vd-1688). Each example
 * config is resolved once; the desktop's StartGame settings table and the headless server.cfg
 * must name the same game database IDs, and an unset field must use each host's documented
 * default. No game is launched.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveGameSettings } from '../../../src/game/game-settings.js';
import { newGameSettings } from '../../../src/game/standalone-config.js';
import { VoxCivilization } from '../../../src/game/vox-civilization.js';
import type { GameSettingsConfig, StrategistSessionConfig } from '../../../src/types/config.js';
import { gameDataSql, gameId } from '../../helpers/game-data.js';

/** Seats 0..n-1 assigned to the built-in AI. */
const seats = (count: number) =>
  Object.fromEntries(Array.from({ length: count }, (_, seat) => [seat, { strategist: 'none-strategist' }]));

/** One shared set of examples, including the old config shapes. */
const examples: [string, Pick<StrategistSessionConfig, 'llmPlayers' | 'mapScript' | 'game'>][] = [
  ['no game settings', { llmPlayers: seats(8) }],
  ['only a top-level mapScript', { llmPlayers: seats(8), mapScript: 'Assets\\Maps\\Continents.lua' }],
  ['self-play.json', { llmPlayers: { 7: { strategist: 'none-strategist' } } }],
  ['the emperor-quick example', {
    llmPlayers: { 1: { strategist: 'simple-strategist' } },
    game: {
      mapScript: 'Assets\\Maps\\Continents.lua', mapSize: 'Standard', cityStates: 16, difficulty: 'Emperor', speed: 'Quick',
      era: 'Ancient', climate: 'Temperate', seaLevel: 'Medium',
      victories: ['Domination', 'Science', 'Culture', 'Diplomatic', 'Time'], civilizations: { 1: 'CIVILIZATION_ROME' },
    },
  }],
  ['a victory subset with no city-states on an explicit Huge map with 14 players', {
    llmPlayers: seats(14),
    game: { mapSize: 'Huge', cityStates: 0, victories: ['Domination'], civilizations: { 0: 'CIVILIZATION_ENGLAND', 13: 'CIVILIZATION_EGYPT' } },
  }],
  ['late era, rocky climate and low sea level', {
    llmPlayers: seats(4), game: { era: 'Information', climate: 'Rocky', seaLevel: 'Low', difficulty: 'Deity', speed: 'Marathon' },
  }],
  ['type keys, as the dashboard stores them', {
    llmPlayers: seats(8),
    game: {
      mapSize: 'WORLDSIZE_LARGE', difficulty: 'HANDICAP_KING', speed: 'GAMESPEED_EPIC', era: 'ERA_MODERN', climate: 'CLIMATE_ARID',
      seaLevel: 'SEALEVEL_HIGH', victories: ['VICTORY_TIME', 'VICTORY_CULTURAL'],
    },
  }],
  ['an empty game block', { llmPlayers: seats(6), game: {} }],
];

/** Convert the generated Lua table literal to a JavaScript value. Its strings never contain quotes. */
function luaToJs(text: string): Record<string, any> {
  let json = '';
  const closers: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const end = text.indexOf('"', i + 1);
      json += text.slice(i, end + 1);
      i = end;
    } else if (c === '{') {
      const isObject = /^\s*\w+ = /.test(text.slice(i + 1));
      closers.push(isObject ? '}' : ']');
      json += isObject ? '{' : '[';
    } else if (c === '}') {
      json += closers.pop();
    } else {
      json += c;
    }
  }
  return JSON.parse(json.replace(/(\w+) = /g, '"$1": ').replace(/,(\s*[}\]])/g, '$1'));
}

let root: string;
let db: string;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd-hosts-'));
  db = join(root, 'Civ5DebugDatabase.db');
  const handle = new Database(db);
  handle.exec(gameDataSql);
  handle.close();
});

afterAll(async () => {
  await rm(root, { recursive: true });
});

describe.each(examples)('%s', (_, config) => {
  const settings = resolveGameSettings(config);
  const desktop = () => luaToJs(VoxCivilization.toGameSettingsLua(settings, 'MARKER'));
  const headless = () => newGameSettings(db, settings);
  const game: GameSettingsConfig = config.game ?? {};

  it('gives both hosts the same seats, size, era, climate and sea level', () => {
    const lua = desktop();
    const cfg = headless();
    expect(lua.majors).toBe(cfg.majors);
    expect(gameId('Worlds', lua.mapSize)).toBe(cfg.world_size);
    expect(gameId('Eras', lua.era)).toBe(cfg.era);
    expect(gameId('Climates', lua.climate)).toBe(cfg.climate);
    expect(gameId('SeaLevels', lua.seaLevel)).toBe(cfg.sea_level);
  });

  it('gives both hosts the same configured difficulty, speed, victories and city-states, and the documented defaults otherwise', () => {
    const lua = desktop();
    const cfg = headless();
    // An unset field is absent from the desktop table, which keeps Civ V's saved choice.
    expect(lua.difficulty === undefined ? 3 : gameId('HandicapInfos', lua.difficulty)).toBe(cfg.handicap);
    expect(lua.difficulty === undefined).toBe(game.difficulty === undefined);
    expect(lua.speed === undefined ? 2 : gameId('GameSpeeds', lua.speed)).toBe(cfg.speed);
    expect(lua.speed === undefined).toBe(game.speed === undefined);
    expect((lua.victories ?? ['VICTORY_TIME', 'VICTORY_SPACE_RACE', 'VICTORY_DOMINATION', 'VICTORY_CULTURAL', 'VICTORY_DIPLOMATIC'])
      .map((type: string) => gameId('Victories', type)).join(',')).toBe(cfg.victories);
    expect(lua.victories === undefined).toBe(game.victories === undefined);
    expect(lua.cityStates ?? 4 * (cfg.world_size as number + 1)).toBe(cfg.city_states);
    expect(lua.cityStates === undefined).toBe(game.cityStates === undefined);
  });

  it('gives both hosts the same civilization for each picked seat and leaves the rest random', () => {
    const lua = desktop();
    const cfg = headless();
    const picks = Object.fromEntries(lua.civilizations.map((pick: { seat: number; type: string }) =>
      [`slot${pick.seat}_civ`, gameId('Civilizations', pick.type)]));
    expect(picks).toEqual(Object.fromEntries(Object.entries(cfg).filter(([key]) => /^slot\d+_civ$/.test(key))));
    // With a game block the desktop sets every seat, so a saved civilization cannot fill an unpicked one.
    expect(lua.assignCivilizations).toBe(config.game !== undefined);
  });

  it('gives both hosts the configured map script, and headless falls back to Communitu_79a', () => {
    const script = config.mapScript || game.mapScript;
    expect(desktop().mapScript).toBe(script);
    expect(headless().map_script).toBe((script || 'Assets/Maps/Communitu_79a.lua').replaceAll('/', '\\'));
  });
});

it('gives a headless game on a size from a mod the city-states the size suggests, and refuses a size the data lacks', () => {
  const modded = join(root, 'modded.db');
  const handle = new Database(modded);
  handle.exec(`${gameDataSql}; ALTER TABLE Worlds ADD COLUMN DefaultMinorCivs INTEGER;
    INSERT INTO Worlds(ID, Type, DefaultMinorCivs) VALUES (6, 'WORLDSIZE_GIANT', 30);`);
  handle.close();
  const settings = resolveGameSettings({ llmPlayers: seats(8), game: { mapSize: 'WORLDSIZE_GIANT' } });
  expect(newGameSettings(modded, settings)).toMatchObject({ world_size: 6, city_states: 30 });
  expect(() => newGameSettings(db, settings)).toThrow('game.mapSize: WORLDSIZE_GIANT is not in the game data');
});

it('reads every field the generator writes in the StartGame template', async () => {
  const template = await readFile(new URL('../../../scripts/StartGame.template.lua', import.meta.url), 'utf8');
  const settings = resolveGameSettings({ llmPlayers: seats(2), game: { cityStates: 1, victories: ['Time'], difficulty: 'King', speed: 'Epic' } });
  const fields = Object.keys(luaToJs(VoxCivilization.toGameSettingsLua(settings, 'MARKER')));
  for (const field of fields.filter(field => !['mapSize', 'era', 'climate', 'seaLevel', 'difficulty', 'speed'].includes(field))) {
    expect(template, field).toContain(`gameSettings.${field}`);
  }
  // Table-backed fields are read through gameSettings.tables.
  expect(Object.keys(luaToJs(VoxCivilization.toGameSettingsLua(settings, 'MARKER')).tables).sort())
    .toEqual(['climate', 'difficulty', 'era', 'mapSize', 'seaLevel', 'speed']);
  expect(template).toContain('{{GAME_SETTINGS}}');
});
