/**
 * @module game/game-options-reader
 *
 * Reads what a new game can choose from the two databases Civ V and the game data builder write.
 */

import Database from 'better-sqlite3';
import {
  findMap, headlessDefaults, maxCityStates, maxMajors, normalizeMapScript,
  type CivilizationOption, type GameOption, type GameOptions, type SizeOption,
} from './game-settings.js';
import { checkGameDatabases } from './standalone-config.js';

/** One registered map script. */
interface MapRow {
  file: string;
  name: string;
  offered: number;
}

/** Order options by the name a player sees. */
function byName(left: GameOption, right: GameOption): number {
  return left.name.localeCompare(right.name);
}

/**
 * Choose one map per script file. A mod's script replaces an original with the same file name.
 * Civ V's cache registers it under its installed path, and the game data builder registers it as
 * `Assets\Maps\<file>`, so that path comes next.
 */
function readMaps(rows: MapRow[]): Pick<GameOptions, 'maps' | 'otherMaps'> {
  const chosen = new Map<string, { key: string; row: MapRow; rank: number }>();
  for (const row of rows) {
    const path = normalizeMapScript(row.file);
    const file = path.split('\\').pop()!;
    const shortPath = `Assets\\Maps\\${row.file.split(/[\\/]/).pop()}`;
    const mod = path.includes('\\mods\\');
    const rank = mod ? 2 : path === normalizeMapScript(shortPath) ? 1 : 0;
    const current = chosen.get(file);
    // Of two mods the later one wins, as it does in the StartGame script.
    if (!current || rank > current.rank || (mod && rank === current.rank)) {
      chosen.set(file, { key: mod ? shortPath : row.file, row, rank });
    }
  }
  const maps = [...chosen.values()].filter(({ row }) => row.offered)
    .map(({ key, row }) => ({ key, name: row.name })).sort(byName);
  const otherMaps = rows.map(row => ({ key: row.file, name: row.name }))
    .filter(map => !findMap({ maps, otherMaps: [] }, map.key));
  return { maps, otherMaps };
}

/**
 * Read every option. Throws when the databases lack Vox Deorum's data, so the cache of a game
 * played without the mods is never used, or when Civ V has not finished writing them.
 */
export function readGameOptions(gameplay: string, localization: string): GameOptions {
  checkGameDatabases(gameplay, localization, 'Open Civ V with the Vox Deorum mods once.');
  const db = new Database(gameplay, { readonly: true, timeout: 0 });
  let text: Database.Database | undefined;
  try {
    text = new Database(localization, { readonly: true, timeout: 0 });
    const english = text.prepare('SELECT Text FROM Language_en_US WHERE Tag = ?').pluck();
    /** Read rows, turning each name from its text key into English. Some mods write plain text instead. */
    const read = <T extends { name: string }>(query: string): T[] =>
      (db.prepare(query).all() as T[]).map(row => ({ ...row, name: (english.get(row.name) as string | undefined) ?? row.name }));
    /** Read a table whose rows have a type key and a description, in the game's order. */
    const named = (table: string, where = ''): GameOption[] =>
      read(`SELECT Type AS key, coalesce(Description, Type) AS name FROM ${table} ${where} ORDER BY ID`);
    /** Read a slot limit, never above what {@link resolveGameSettings} accepts. */
    const limit = (name: string, most: number): number =>
      Math.min(most, Number(db.prepare('SELECT Value FROM Defines WHERE Name = ?').pluck().get(name) ?? most));
    /** Read one of the game's standard keys. */
    const standard = (name: string) => db.prepare('SELECT Key FROM PostDefines WHERE Name = ?').pluck().get(name) as string | undefined;
    /** Keep a key only when its list has it. */
    const known = (options: GameOption[], key: string | undefined) => options.find(option => option.key === key)?.key;

    const civilizations = read<CivilizationOption>(`
      SELECT c.Type AS key, coalesce(c.ShortDescription, c.Type) AS name, c.AIPlayable AS computer
      FROM Civilizations c WHERE c.Playable = 1 AND EXISTS(
        SELECT 1 FROM Civilization_Leaders cl JOIN Leaders l ON l.Type = cl.LeaderheadType WHERE cl.CivilizationType = c.Type
      )`).map(row => ({ ...row, computer: !!row.computer })).sort(byName);
    const { maps, otherMaps } = readMaps(
      read<MapRow>('SELECT FileName AS file, Name AS name, SupportsSinglePlayer = 1 AND Hidden = 0 AS offered FROM MapScripts ORDER BY rowid'));
    // An empty list means that Civ V has not finished writing its cache.
    if (!civilizations.length || !maps.length) throw new Error(`The game data in ${gameplay} is incomplete.`);

    const difficulties = named('HandicapInfos', "WHERE Type <> 'HANDICAP_AI_DEFAULT'");
    const speeds = named('GameSpeeds');
    const eras = named('Eras');
    const climates = named('Climates');
    const seaLevels = named('SeaLevels');
    return {
      civilizations, maps, otherMaps,
      sizes: read<SizeOption>(`SELECT Type AS key, coalesce(Description, Type) AS name,
        DefaultPlayers AS players, DefaultMinorCivs AS cityStates FROM Worlds ORDER BY ID`),
      difficulties, speeds, eras, climates, seaLevels, victories: named('Victories'),
      maxPlayers: limit('MAX_MAJOR_CIVS', maxMajors),
      maxCityStates: limit('MAX_MINOR_CIVS', maxCityStates),
      defaults: {
        mapScript: findMap({ maps, otherMaps: [] }, headlessDefaults.mapScript)?.key,
        // The game's STANDARD_HANDICAP is Chieftain. Vox Deorum starts new setups on Prince.
        difficulty: known(difficulties, headlessDefaults.difficulty),
        speed: known(speeds, headlessDefaults.speed),
        era: known(eras, standard('STANDARD_ERA')),
        climate: known(climates, standard('STANDARD_CLIMATE')),
        seaLevel: known(seaLevels, standard('STANDARD_SEALEVEL')),
      },
    };
  } finally {
    db.close();
    text?.close();
  }
}
