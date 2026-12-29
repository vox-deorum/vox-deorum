/**
 * @module game/game-settings
 *
 * The one place that turns a session config's new-game settings into a checked list both hosts
 * apply. Names such as "Emperor" become game type keys such as `HANDICAP_EMPEROR`; each host
 * then looks the keys up in its own game data to get numeric IDs, so no ID is written here.
 * The dashboard also imports this file, so it must stay free of Node imports.
 */

import type { GameSettingsConfig, StrategistSessionConfig } from '../types/config.js';

/** Logging also applies on load, which skips the new-game setup. */
function loggingProblem(value: unknown): string | undefined {
  if (value !== undefined && typeof value !== 'boolean') return 'game.dllLogging must be a boolean';
  return undefined;
}

/** Check launch constraints before either host starts. */
export function tacticalInferenceProblem(
  config: Pick<StrategistSessionConfig, 'game' | 'llmPlayers' | 'gameMode'>,
): string | undefined {
  const loaded = config.gameMode === 'load' || config.gameMode === 'wait';
  if (loaded) {
    if (Object.values(config.llmPlayers).some(player => player.tacticalInference !== undefined)) {
      return 'Player tacticalInference requires a new game so seating is known before launch.';
    }
    if (Object.values(config.llmPlayers).some(player => player.difficulty !== undefined)) {
      return 'Player difficulty requires a new game.';
    }
    const problem = loggingProblem(config.game?.dllLogging);
    if (problem) return problem;
  }
  try {
    if (loaded) resolveSearchSettings(config);
    else resolveGameSettings(config);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

/**
 * The checked settings for one new game. Values are game type keys. An absent optional field
 * means the host keeps its own default (see {@link headlessDefaults} and the game session docs).
 */
export interface ResolvedGameSettings {
  /** Whether the config had a `game` block. With one, every seat without a pick is random. */
  configured: boolean;
  /** Major civilization seats: the highest `llmPlayers` seat plus one, rounded up to even. */
  majors: number;
  mapScript?: string;
  mapSize: string;
  cityStates?: number;
  tacticalInference?: GameSettingsConfig['tacticalInference'];
  /** The decoder override exactly as written. The game checks it at paused setup. */
  tacticalDecoder?: string;
  tacticalCandidates?: number;
  tacticalTemperature?: number;
  tacticalBeamSelection?: string;
  tacticalSearchDifficulty?: string;
  dllLogging?: boolean;
  /** Actual major IDs after seating. An empty list selects native search for everyone. */
  tacticalInferencePlayers?: number[];
  /** Effective handicap keys indexed by physical major ID. An omitted key uses the desktop default. */
  seatDifficulties?: { difficulty?: string; searchDifficulty?: string; overrideAI?: boolean }[];
  playerDifficultyOverrides?: boolean;
  desktopAutoPlayStart?: boolean;
  difficulty?: string;
  speed?: string;
  era: string;
  climate: string;
  seaLevel: string;
  victories?: string[];
  /** Civilization type key per seat, in seat order. `human` marks the person's own seat, which may take one no computer player can. */
  civilizations: { seat: number; type: string; human?: true }[];
}

/** The resolved settings the game takes after it has loaded, before or during play. */
export type TacticalSettings = Pick<ResolvedGameSettings,
  'tacticalInference' | 'tacticalInferencePlayers' | 'tacticalDecoder' | 'tacticalCandidates' | 'tacticalTemperature' |
  'tacticalBeamSelection' | 'tacticalSearchDifficulty' | 'playerDifficultyOverrides' | 'seatDifficulties'>;

/** Whether a launch overrides the decoder. Any one field counts, so the game can check all four. */
export function hasDecoderOverride(settings: TacticalSettings): boolean {
  return settings.tacticalDecoder !== undefined || settings.tacticalCandidates !== undefined ||
    settings.tacticalTemperature !== undefined || settings.tacticalBeamSelection !== undefined;
}

/**
 * Settings written as one value, the game table their type keys live in, and the short names a
 * hand-written setup may use instead of a key. The names are shorthand only. What a player can
 * choose comes from the game's data, see {@link GameOptions}.
 */
export const namedGameSettings = {
  mapSize: {
    table: 'Worlds',
    names: {
      Duel: 'WORLDSIZE_DUEL', Tiny: 'WORLDSIZE_TINY', Small: 'WORLDSIZE_SMALL',
      Standard: 'WORLDSIZE_STANDARD', Large: 'WORLDSIZE_LARGE', Huge: 'WORLDSIZE_HUGE',
    },
  },
  difficulty: {
    table: 'HandicapInfos',
    names: {
      Settler: 'HANDICAP_SETTLER', Chieftain: 'HANDICAP_CHIEFTAIN', Warlord: 'HANDICAP_WARLORD',
      Prince: 'HANDICAP_PRINCE', King: 'HANDICAP_KING', Emperor: 'HANDICAP_EMPEROR',
      Immortal: 'HANDICAP_IMMORTAL', Deity: 'HANDICAP_DEITY',
    },
  },
  speed: {
    table: 'GameSpeeds',
    names: { Quick: 'GAMESPEED_QUICK', Standard: 'GAMESPEED_STANDARD', Epic: 'GAMESPEED_EPIC', Marathon: 'GAMESPEED_MARATHON' },
  },
  era: {
    table: 'Eras',
    names: {
      Ancient: 'ERA_ANCIENT', Classical: 'ERA_CLASSICAL', Medieval: 'ERA_MEDIEVAL', Renaissance: 'ERA_RENAISSANCE',
      Industrial: 'ERA_INDUSTRIAL', Modern: 'ERA_MODERN', Atomic: 'ERA_POSTMODERN', Information: 'ERA_FUTURE',
    },
  },
  climate: {
    table: 'Climates',
    names: { Temperate: 'CLIMATE_TEMPERATE', Tropical: 'CLIMATE_TROPICAL', Arid: 'CLIMATE_ARID', Rocky: 'CLIMATE_ROCKY', Cold: 'CLIMATE_COLD' },
  },
  seaLevel: {
    table: 'SeaLevels',
    names: { Low: 'SEALEVEL_LOW', Medium: 'SEALEVEL_MEDIUM', High: 'SEALEVEL_HIGH' },
  },
  victories: {
    table: 'Victories',
    names: {
      Time: 'VICTORY_TIME', Science: 'VICTORY_SPACE_RACE', Domination: 'VICTORY_DOMINATION',
      Culture: 'VICTORY_CULTURAL', Diplomatic: 'VICTORY_DIPLOMATIC',
    },
  },
} as const;

/** A setting written as one name per value. */
export type NamedGameSetting = keyof typeof namedGameSettings;

/** VP's major civilization slots (`MAX_MAJOR_CIVS`). */
export const maxMajors = 22;
/** VP's city-state slots (`MAX_MINOR_CIVS`). The game silently cuts a larger count. */
export const maxCityStates = 41;

/** Sizes in order; the automatic size and the headless city-state default both follow it. */
const sizeOrder = ['WORLDSIZE_DUEL', 'WORLDSIZE_TINY', 'WORLDSIZE_SMALL', 'WORLDSIZE_STANDARD', 'WORLDSIZE_LARGE', 'WORLDSIZE_HUGE'];

/** What the headless host writes for a setting the config leaves unset. These match its fixed values before shared settings. */
export const headlessDefaults = {
  mapScript: 'Assets/Maps/Communitu_79a.lua',
  difficulty: 'HANDICAP_PRINCE',
  speed: 'GAMESPEED_STANDARD',
  victories: Object.values(namedGameSettings.victories.names) as string[],
};

/** The headless city-state count for a size: Duel 4, Tiny 8, up to Huge 24. A size added by a mod has none here. */
export function defaultCityStates(mapSize: string): number | undefined {
  const index = sizeOrder.indexOf(mapSize);
  return index < 0 ? undefined : 4 * (index + 1);
}

/** One choice from the game's data: the value a setup stores and the name the game shows. */
export interface GameOption {
  key: string;
  name: string;
}

/** A map size with the player and city-state counts the game suggests for it. */
export interface SizeOption extends GameOption {
  players: number;
  cityStates: number;
}

/** A civilization a person may play. */
export interface CivilizationOption extends GameOption {
  /** Whether a computer player may take it too. */
  computer: boolean;
}

/** Everything a setup can choose, read from the player's own game data by `game/game-options.ts`. */
export interface GameOptions {
  /** Sorted by name, like the maps. The other lists keep the game's order. */
  civilizations: CivilizationOption[];
  /**
   * Maps to offer, one per script file. A mod's map has the short key `Assets\\Maps\\<file>`, which
   * works on every computer. Any other map has the path the game registered it under.
   */
  maps: GameOption[];
  /** Other paths the game registered, such as an original that a mod replaces. A setup may name one; {@link findMap} knows them. */
  otherMaps: GameOption[];
  sizes: SizeOption[];
  difficulties: GameOption[];
  speeds: GameOption[];
  eras: GameOption[];
  climates: GameOption[];
  seaLevels: GameOption[];
  victories: GameOption[];
  maxPlayers: number;
  maxCityStates: number;
  /** Keys for a new setup. Each is present only when the lists above have it. */
  defaults: Partial<Record<'mapScript' | 'difficulty' | 'speed' | 'era' | 'climate' | 'seaLevel', string>>;
}

/** Write a map script path one way, since Civ V ignores case and slash direction. */
export function normalizeMapScript(script: string): string {
  return script.replaceAll('/', '\\').toLowerCase();
}

/** Find the map a setup's path names, including one the lists do not offer. */
export function findMap(options: Pick<GameOptions, 'maps' | 'otherMaps'>, script: string): GameOption | undefined {
  const wanted = normalizeMapScript(script);
  return [...options.maps, ...options.otherMaps].find(map => normalizeMapScript(map.key) === wanted);
}

/** The size to suggest for a player count: the smallest that seats everyone, or the largest there is. */
export function suggestedSize(sizes: SizeOption[], players: number): SizeOption | undefined {
  const ordered = [...sizes].sort((a, b) => a.players - b.players);
  return ordered.find(size => size.players >= players) ?? ordered.at(-1);
}

/** Why a civilization cannot fill a seat. Both hosts report these exact reasons. */
export const civilizationProblems = {
  unknown: 'is unknown',
  notMajor: 'is not a playable major civilization',
  notAI: 'cannot be played by the AI',
  noLeader: 'has no leader',
};

/** A civilization row as read from a host's game data, or undefined when the type is missing. */
export interface CivilizationRow {
  playable: boolean;
  aiPlayable: boolean;
  hasLeader: boolean;
}

/** Check that a civilization can fill a computer seat. Returns the field-named problem, if any. */
export function civilizationProblem(seat: number, type: string, row: CivilizationRow | undefined): string | undefined {
  const reason = !row ? civilizationProblems.unknown
    : !row.playable ? civilizationProblems.notMajor
      : !row.aiPlayable ? civilizationProblems.notAI
        : !row.hasLeader ? civilizationProblems.noLeader : undefined;
  return reason && `game.civilizations[${seat}]: ${type} ${reason}`;
}

/** The message for a type key the host's game data does not have. */
export function missingTypeProblem(field: string, type: string): string {
  return `game.${field}: ${type} is not in the game data`;
}

/**
 * The type key a setting's value stands for: "Emperor" and `HANDICAP_EMPEROR` both give the key.
 * Any other key passes, since a mod may add it and each host checks it against its own game data.
 * Type keys go into generated Lua, so only plain identifiers count. The underscore tells a key
 * from a misspelled name, which gives undefined.
 */
export function gameSettingKey(field: NamedGameSetting, value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const names: Record<string, string> = namedGameSettings[field].names;
  if (Object.hasOwn(names, value)) return names[value];
  return /^[A-Za-z]\w*_\w+$/.test(value) ? value : undefined;
}

/** Turn one name or type key into its type key, naming the field and the short names on failure. */
function resolveName(field: NamedGameSetting, value: unknown, label: string = field): string {
  const key = gameSettingKey(field, value);
  if (key) return key;
  const names = namedGameSettings[field].names;
  throw new Error(`${label.startsWith('llmPlayers[') ? label : `game.${label}`} ${JSON.stringify(value)} is not one of ${Object.keys(names).join(', ')}`);
}

/** The automatic size for a player count: 2 Duel, 4 Tiny, 6 Small, 8 Standard, 10 Large, 12 or more Huge. */
export function automaticMapSize(majors: number): string {
  return sizeOrder[Math.min(sizeOrder.length - 1, Math.max(0, majors / 2 - 1))]!;
}

/** Turn a map script's path into the name a player knows, such as `Assets/Maps/InlandSea.lua` into Inland Sea. */
export function mapName(script: string): string {
  return script.split(/[\\/]/).pop()!.replace(/\.lua$/i, '').replaceAll('_', ' ').replace(/([a-z])([A-Z])/g, '$1 $2');
}

/** Major seats for a config: the highest `llmPlayers` seat plus one, rounded up to even; 8 without seats. */
export function majorSeats(config: Pick<StrategistSessionConfig, 'llmPlayers'>): number {
  const seats = Object.keys(config.llmPlayers).map(Number);
  if (seats.length === 0) return 8;
  return Math.ceil((Math.max(...seats) + 1) / 2) * 2;
}

/** Fields a `game` block may have. */
const gameFields = ['mapScript', 'mapSize', 'cityStates', 'difficulty', 'speed', 'era', 'climate', 'seaLevel', 'victories', 'civilizations', 'tacticalInference', 'tacticalDecoder', 'tacticalCandidates', 'tacticalTemperature', 'tacticalBeamSelection', 'tacticalSearchDifficulty', 'dllLogging'];

/** Read an optional map script path, naming the field when it is not a string. An empty string counts as unset. */
function mapScriptOf(field: string, value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new Error(`${field} ${JSON.stringify(value)} must be a map script path such as Assets/Maps/Continents.lua`);
  }
  return value;
}

/**
 * Check a session config's new-game settings and resolve them to type keys. Throws an error
 * naming the field for an unknown name, a conflicting map script, too many seats, a bad
 * city-state count, an empty victory list, or a civilization seat that is out of range or
 * picked twice. Player tacticalInference values must be boolean and cannot be combined with
 * game.tacticalInference. Each host later checks civilization names against its own game data.
 * @param seatingMap Optional config slot to player ID mapping for tactical inference.
 * Civilizations stay on their original seats. Without a map, slot IDs are player IDs.
 */
export function resolveGameSettings(
  config: Pick<StrategistSessionConfig, 'llmPlayers' | 'mapScript' | 'game'> & { autoPlay?: boolean },
  seatingMap?: Record<string, number>,
  headless = false,
): ResolvedGameSettings {
  const block: unknown = config.game;
  if (block !== undefined && (block === null || typeof block !== 'object' || Array.isArray(block))) {
    throw new Error(`game ${JSON.stringify(block)} must be an object of game settings`);
  }
  const game: GameSettingsConfig = config.game ?? {};
  for (const field of Object.keys(game)) {
    if (!gameFields.includes(field)) throw new Error(`game.${field} is not a game setting; use ${gameFields.join(', ')}`);
  }

  const majors = majorSeats(config);
  if (majors > maxMajors) throw new Error(`llmPlayers requires ${majors} seats; maximum is ${maxMajors}`);

  // An empty map script counts as unset in both places, as it always has at the top level.
  const topScript = mapScriptOf('mapScript', config.mapScript);
  const gameScript = mapScriptOf('game.mapScript', game.mapScript);
  if (topScript && gameScript && topScript !== gameScript) {
    throw new Error(`mapScript ${JSON.stringify(topScript)} and game.mapScript ${JSON.stringify(gameScript)} differ; set only one`);
  }

  const settings: ResolvedGameSettings = {
    configured: config.game !== undefined,
    majors,
    mapSize: game.mapSize === undefined ? automaticMapSize(majors) : resolveName('mapSize', game.mapSize),
    era: game.era === undefined ? 'ERA_ANCIENT' : resolveName('era', game.era),
    climate: game.climate === undefined ? 'CLIMATE_TEMPERATE' : resolveName('climate', game.climate),
    seaLevel: game.seaLevel === undefined ? 'SEALEVEL_MEDIUM' : resolveName('seaLevel', game.seaLevel),
    civilizations: [],
  };
  const mapScript = topScript ?? gameScript;
  if (mapScript) settings.mapScript = mapScript;
  if (game.difficulty !== undefined) settings.difficulty = resolveName('difficulty', game.difficulty);
  if (game.tacticalSearchDifficulty !== undefined) {
    settings.tacticalSearchDifficulty = resolveName('difficulty', game.tacticalSearchDifficulty, 'tacticalSearchDifficulty');
  }
  if (game.dllLogging !== undefined) {
    const problem = loggingProblem(game.dllLogging);
    if (problem) throw new Error(problem);
    settings.dllLogging = game.dllLogging;
  }
  if (game.speed !== undefined) settings.speed = resolveName('speed', game.speed);

  const world = settings.difficulty ?? (headless ? headlessDefaults.difficulty : undefined);
  if (Object.values(config.llmPlayers).some(p => p.difficulty !== undefined || p.searchDifficulty !== undefined)) {
    settings.playerDifficultyOverrides = true;
    if (!headless && config.autoPlay) settings.desktopAutoPlayStart = true;
  }
  if (headless || settings.playerDifficultyOverrides || world || settings.tacticalSearchDifficulty) {
    settings.seatDifficulties = Array.from({ length: majors }, () => ({
      difficulty: world, searchDifficulty: settings.tacticalSearchDifficulty ?? world,
    }));
  }
  for (const [slot, player] of Object.entries(config.llmPlayers)) {
    const seat = seatingMap?.[slot] ?? Number(slot);
    if (player.difficulty !== undefined || player.searchDifficulty !== undefined) {
      const row = settings.seatDifficulties?.[seat];
      if (!row) throw new Error(`Invalid difficulty seat for llmPlayers[${slot}]`);
      if (player.difficulty !== undefined) {
        row.difficulty = resolveName('difficulty', player.difficulty, `llmPlayers[${slot}].difficulty`);
        row.overrideAI = true;
      }
      row.searchDifficulty = player.searchDifficulty !== undefined
        ? resolveName('difficulty', player.searchDifficulty, `llmPlayers[${slot}].searchDifficulty`)
        : settings.tacticalSearchDifficulty ?? row.difficulty;
    }
    if (player.tacticalInference === undefined) continue;
    if (typeof player.tacticalInference !== 'boolean') {
      throw new Error(`llmPlayers[${slot}].tacticalInference must be a boolean`);
    }
    if (game.tacticalInference !== undefined) {
      throw new Error('Choose either game.tacticalInference or llmPlayers tacticalInference settings.');
    }
    settings.tacticalInferencePlayers ??= [];
    if (player.tacticalInference) settings.tacticalInferencePlayers.push(seat);
  }

  // Only types are checked here. The game owns the names, ranges and defaults, so nothing is filled in.
  for (const field of ['tacticalDecoder', 'tacticalBeamSelection'] as const) {
    const value: unknown = game[field];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      throw new Error(`game.${field} ${JSON.stringify(value)} must be a string`);
    }
    settings[field] = value;
  }
  for (const field of ['tacticalCandidates', 'tacticalTemperature'] as const) {
    const value: unknown = game[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error(`game.${field} ${typeof value === 'number' ? value : JSON.stringify(value)} must be a finite number`);
    }
    settings[field] = value;
  }
  if (game.tacticalInference !== undefined) {
    if (![0, 1, 2].includes(game.tacticalInference)) {
      throw new Error(`game.tacticalInference ${JSON.stringify(game.tacticalInference)} must be 0 (off), 1 (majors) or 2 (majors and city-states)`);
    }
    settings.tacticalInference = game.tacticalInference;
  }

  if (game.cityStates !== undefined) {
    if (!Number.isInteger(game.cityStates) || game.cityStates < 0 || game.cityStates > maxCityStates) {
      throw new Error(`game.cityStates ${JSON.stringify(game.cityStates)} must be a whole number from 0 to ${maxCityStates}`);
    }
    settings.cityStates = game.cityStates;
  }

  if (game.victories !== undefined) {
    if (!Array.isArray(game.victories) || game.victories.length === 0) {
      throw new Error('game.victories must list at least one victory type');
    }
    settings.victories = [...new Set(game.victories.map(name => resolveName('victories', name)))];
  }

  if (game.civilizations !== undefined) {
    if (typeof game.civilizations !== 'object' || game.civilizations === null || Array.isArray(game.civilizations)) {
      throw new Error('game.civilizations must map player indices to civilization type keys');
    }
    const picked = new Map<string, number>();
    for (const [key, type] of Object.entries(game.civilizations)) {
      const seat = Number(key);
      if (!/^(0|[1-9]\d*)$/.test(key) || seat >= majors) {
        throw new Error(`game.civilizations[${key}]: seat must be a player index from 0 to ${majors - 1}`);
      }
      // Type keys go into generated Lua, so only plain identifiers are accepted.
      if (typeof type !== 'string' || !/^\w+$/.test(type)) {
        throw new Error(`game.civilizations[${key}]: ${JSON.stringify(type)} is not a civilization type key such as CIVILIZATION_ROME`);
      }
      const other = picked.get(type);
      if (other !== undefined) throw new Error(`game.civilizations[${key}]: ${type} is already picked for seat ${other}`);
      picked.set(type, seat);
      settings.civilizations.push({ seat, type });
    }
    settings.civilizations.sort((a, b) => a.seat - b.seat);
  }
  // Interactive desktop seat 0 belongs to the person, even after a seating swap.
  if (!headless && config.autoPlay === false) {
    if (settings.seatDifficulties) {
      settings.seatDifficulties[0] = { difficulty: world, searchDifficulty: settings.tacticalSearchDifficulty ?? world };
    }
    const own = settings.civilizations.find(pick => pick.seat === 0);
    if (own) own.human = true;
  }
  return settings;
}

/**
 * The tactical search limits a config asks for in a game Vox Deorum did not start, such as a loaded
 * save. That game keeps its own AI bonuses, so no seat names a `difficulty`. A seat without its own
 * limits is left to the game-wide ones, and those to the game's difficulty.
 * @param seatingMap Optional config slot to player ID mapping. Without a map, slot IDs are player IDs.
 * @throws an error naming the field for an unknown difficulty name
 */
export function resolveSearchSettings(
  config: Pick<StrategistSessionConfig, 'game' | 'llmPlayers'>,
  seatingMap?: Record<string, number>,
): TacticalSettings {
  const settings: TacticalSettings = {};
  const search = config.game?.tacticalSearchDifficulty;
  if (search !== undefined) settings.tacticalSearchDifficulty = resolveName('difficulty', search, 'tacticalSearchDifficulty');
  const seats = new Map<number, string>();
  for (const [slot, { searchDifficulty }] of Object.entries(config.llmPlayers)) {
    if (searchDifficulty === undefined) continue;
    const seat = seatingMap?.[slot] ?? Number(slot);
    if (!(seat >= 0 && seat < maxMajors)) throw new Error(`Invalid difficulty seat for llmPlayers[${slot}]`);
    seats.set(seat, resolveName('difficulty', searchDifficulty, `llmPlayers[${slot}].searchDifficulty`));
  }
  if (seats.size > 0) {
    settings.playerDifficultyOverrides = true;
    settings.seatDifficulties = Array.from({ length: Math.max(...seats.keys()) + 1 }, (_, seat) => ({ searchDifficulty: seats.get(seat) }));
  }
  return settings;
}
