/**
 * @module tests/helpers/game-options-data
 *
 * Small gameplay and localization databases with the tables the game options come from. They hold
 * a modded era, a hidden and a multiplayer map, maps a mod replaces and civilizations with limits.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { gameplayFile, localizationFile } from '../../src/portable/layout.js';

const modMaps = "\\\\Mac\\Home\\My Games\\Sid Meier''s Civilization 5\\MODS\\(2) Vox Populi\\Mapscripts/";

/** SQL that creates the option tables of the gameplay database, as Civ V's cache holds them. */
export const optionTablesSql = [
  ...Object.entries({
    HandicapInfos: ['HANDICAP_CHIEFTAIN', 'HANDICAP_PRINCE', 'HANDICAP_AI_DEFAULT'],
    GameSpeeds: ['GAMESPEED_EPIC', 'GAMESPEED_STANDARD'],
    Eras: ['ERA_ANCIENT', 'ERA_ENLIGHTENMENT'],
    Climates: ['CLIMATE_ARID', 'CLIMATE_TEMPERATE'],
    SeaLevels: ['SEALEVEL_LOW', 'SEALEVEL_MEDIUM'],
    Victories: ['VICTORY_TIME', 'VICTORY_SPACE_RACE'],
  }).map(([table, types]) => `DROP TABLE IF EXISTS ${table};
    CREATE TABLE ${table}(ID INTEGER PRIMARY KEY, Type TEXT, Description TEXT);
    INSERT INTO ${table} VALUES ${types.map((type, id) => `(${id}, '${type}', 'TXT_KEY_${type}')`).join(', ')};`),
  `DROP TABLE IF EXISTS Civilizations; DROP TABLE IF EXISTS Leaders; DROP TABLE IF EXISTS MapScripts;
   CREATE TABLE Worlds(ID INTEGER PRIMARY KEY, Type TEXT, Description TEXT, DefaultPlayers INTEGER, DefaultMinorCivs INTEGER);
   INSERT INTO Worlds VALUES (0, 'WORLDSIZE_DUEL', 'TXT_KEY_WORLDSIZE_DUEL', 2, 4), (1, 'WORLDSIZE_GIANT', 'TXT_KEY_WORLDSIZE_GIANT', 16, 30);
   CREATE TABLE Civilizations(ID INTEGER PRIMARY KEY, Type TEXT, ShortDescription TEXT, Playable BOOLEAN, AIPlayable BOOLEAN);
   INSERT INTO Civilizations VALUES (0, 'CIVILIZATION_ZULU', 'TXT_KEY_CIVILIZATION_ZULU', 1, 1), (1, 'CIVILIZATION_ROME', 'TXT_KEY_CIVILIZATION_ROME', 1, 1),
     (2, 'CIVILIZATION_HUMAN_ONLY', 'Atlantis', 1, 0), (3, 'CIVILIZATION_LEADERLESS', 'Lemuria', 1, 1), (4, 'CIVILIZATION_MINOR', 'City State', 0, 0);
   CREATE TABLE Leaders(Type TEXT);
   INSERT INTO Leaders VALUES ('LEADER_SHAKA'), ('LEADER_AUGUSTUS'), ('LEADER_HUMAN');
   CREATE TABLE Civilization_Leaders(CivilizationType TEXT, LeaderheadType TEXT);
   INSERT INTO Civilization_Leaders VALUES ('CIVILIZATION_ZULU', 'LEADER_SHAKA'), ('CIVILIZATION_ROME', 'LEADER_AUGUSTUS'),
     ('CIVILIZATION_HUMAN_ONLY', 'LEADER_HUMAN'), ('CIVILIZATION_LEADERLESS', 'LEADER_MISSING');
   CREATE TABLE PostDefines(Name TEXT, Key TEXT, "Table" TEXT);
   INSERT INTO PostDefines VALUES ('STANDARD_ERA', 'ERA_ANCIENT', 'Eras'), ('STANDARD_CLIMATE', 'CLIMATE_TEMPERATE', 'Climates'),
     ('STANDARD_SEALEVEL', 'SEALEVEL_HIGH', 'Sealevels'), ('STANDARD_HANDICAP', 'HANDICAP_CHIEFTAIN', 'HandicapInfos');
   CREATE TABLE Defines(Name TEXT, Value);
   INSERT INTO Defines VALUES ('MAX_MAJOR_CIVS', 16), ('MAX_MINOR_CIVS', 41);
   CREATE TABLE MapScripts(FileName TEXT, Name TEXT, SupportsSinglePlayer INTEGER DEFAULT 1, Hidden INTEGER DEFAULT 0);`,
].join('\n');

/** The map rows of Civ V's cache, where a mod's map has its installed path. */
export const cacheMapsSql = `INSERT INTO MapScripts VALUES
  ('Assets\\Maps\\Continents.lua', 'TXT_KEY_MAP_CONTINENTS', 1, 0), ('Assets\\Maps\\Highlands.lua', 'TXT_KEY_MAP_HIGHLANDS', 1, 0),
  ('Assets\\DLC\\Expansion\\Maps\\Boreal.lua', 'TXT_KEY_MAP_BOREAL', 1, 0), ('Assets\\DLC\\Expansion\\Maps\\Shuffle.lua', 'Shuffle', 1, 0),
  ('Assets\\Maps\\Secret.lua', 'Secret', 1, 1), ('Assets\\Maps\\Duel_Only.lua', 'Duel only', 0, 0),
  ('${modMaps}Highlands.lua', 'TXT_KEY_MAP_HIGHLANDS_VP', 1, 0), ('${modMaps}Boreal.lua', 'Boreal for VP', 1, 0),
  ('${modMaps}Communitu_79a.lua', 'Communitu_79a v3.1.0', 1, 0);`;

/** The map rows of a game data build, where a mod's map has the short path and also fills its original's row. */
export const buildMapsSql = `INSERT INTO MapScripts VALUES
  ('Assets\\Maps\\Highlands.lua', 'TXT_KEY_MAP_HIGHLANDS_VP', 1, 0), ('Assets\\DLC\\Expansion\\Maps\\Boreal.lua', 'Boreal for VP', 1, 0),
  ('Assets\\DLC\\Expansion\\Maps\\Shuffle.lua', 'Shuffle', 1, 0), ('Assets\\Maps\\Boreal.lua', 'Boreal for VP', 1, 0);`;

/** The English names, as rows of the localization database. */
const names: Record<string, string> = {
  HANDICAP_CHIEFTAIN: 'Chieftain', HANDICAP_PRINCE: 'Prince', HANDICAP_AI_DEFAULT: 'AI', GAMESPEED_EPIC: 'Epic', GAMESPEED_STANDARD: 'Standard',
  ERA_ANCIENT: 'Ancient Era', ERA_ENLIGHTENMENT: 'Enlightenment Era', CLIMATE_ARID: 'Arid', CLIMATE_TEMPERATE: 'Temperate',
  SEALEVEL_LOW: 'Low', SEALEVEL_MEDIUM: 'Medium', VICTORY_TIME: 'Time', VICTORY_SPACE_RACE: 'Science', WORLDSIZE_DUEL: 'Duel',
  WORLDSIZE_GIANT: 'Giant', CIVILIZATION_ZULU: 'The Zulus', CIVILIZATION_ROME: 'Rome', MAP_CONTINENTS: 'Continents',
  MAP_HIGHLANDS: 'Highlands', MAP_BOREAL: 'Boreal', MAP_HIGHLANDS_VP: 'Highlands for VP',
};

/** Rows for the localization database's text table, each a language, a tag and a text. */
export const optionNames = Object.entries(names).flatMap(([key, text]) => [['en_US', `TXT_KEY_${key}`, text], ['de_DE', `TXT_KEY_${key}`, `(${text})`]]);

/** Write a Civ V cache folder. Without the mods it lacks what Vox Deorum adds, as after a plain game. */
export function writeGameCache(folder: string, { modded = true, maps = cacheMapsSql } = {}): void {
  mkdirSync(folder, { recursive: true });
  const db = new Database(join(folder, gameplayFile));
  db.exec(`${optionTablesSql} ${maps} CREATE TABLE CustomModOptions(Name TEXT, Value INTEGER);`);
  if (modded) db.exec("INSERT INTO CustomModOptions VALUES ('IPC_CHANNEL', 1)");
  db.close();
  const text = new Database(join(folder, localizationFile));
  text.exec(`CREATE TABLE LocalizedText(Language TEXT, Tag TEXT, Text TEXT, PRIMARY KEY(Language, Tag));
    CREATE VIEW Language_en_US AS SELECT Tag, Text FROM LocalizedText WHERE Language = 'en_US';
    INSERT INTO LocalizedText VALUES ('en_US', 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF', 'text');`);
  const insert = text.prepare('INSERT INTO LocalizedText VALUES (?, ?, ?)');
  for (const row of optionNames) insert.run(...row);
  text.close();
}
