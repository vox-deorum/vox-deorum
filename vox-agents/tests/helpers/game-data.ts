/**
 * @module tests/helpers/game-data
 *
 * A small copy of the game tables the new-game settings read, with the IDs the installed VP
 * database uses (vd-1732). Host tests load it into a fixture `Civ5DebugDatabase.db`.
 */

/** Type keys in ID order for each setting table. */
export const gameTables: Record<string, string[]> = {
  Worlds: ['WORLDSIZE_DUEL', 'WORLDSIZE_TINY', 'WORLDSIZE_SMALL', 'WORLDSIZE_STANDARD', 'WORLDSIZE_LARGE', 'WORLDSIZE_HUGE'],
  HandicapInfos: ['HANDICAP_SETTLER', 'HANDICAP_CHIEFTAIN', 'HANDICAP_WARLORD', 'HANDICAP_PRINCE', 'HANDICAP_KING',
    'HANDICAP_EMPEROR', 'HANDICAP_IMMORTAL', 'HANDICAP_DEITY', 'HANDICAP_AI_DEFAULT'],
  GameSpeeds: ['GAMESPEED_MARATHON', 'GAMESPEED_EPIC', 'GAMESPEED_STANDARD', 'GAMESPEED_QUICK'],
  Eras: ['ERA_ANCIENT', 'ERA_CLASSICAL', 'ERA_MEDIEVAL', 'ERA_RENAISSANCE', 'ERA_INDUSTRIAL', 'ERA_MODERN', 'ERA_POSTMODERN', 'ERA_FUTURE'],
  Climates: ['CLIMATE_TEMPERATE', 'CLIMATE_TROPICAL', 'CLIMATE_ARID', 'CLIMATE_ROCKY', 'CLIMATE_COLD'],
  SeaLevels: ['SEALEVEL_LOW', 'SEALEVEL_MEDIUM', 'SEALEVEL_HIGH'],
  Victories: ['VICTORY_TIME', 'VICTORY_SPACE_RACE', 'VICTORY_DOMINATION', 'VICTORY_CULTURAL', 'VICTORY_DIPLOMATIC'],
};

/** Civilizations by ID: playable majors, a minor, a human-only civ and two without a usable leader. */
export const civilizations: { id: number; type: string; playable: number; aiPlayable: number; leader?: string }[] = [
  { id: 5, type: 'CIVILIZATION_ENGLAND', playable: 1, aiPlayable: 1, leader: 'LEADER_ELIZABETH' },
  { id: 7, type: 'CIVILIZATION_EGYPT', playable: 1, aiPlayable: 1, leader: 'LEADER_RAMESSES' },
  { id: 30, type: 'CIVILIZATION_ROME', playable: 1, aiPlayable: 1, leader: 'LEADER_AUGUSTUS' },
  { id: 31, type: 'CIVILIZATION_GREECE', playable: 1, aiPlayable: 1, leader: 'LEADER_ALEXANDER' },
  { id: 40, type: 'CIVILIZATION_HUMAN_ONLY', playable: 1, aiPlayable: 0, leader: 'LEADER_HUMAN' },
  { id: 41, type: 'CIVILIZATION_LEADERLESS', playable: 1, aiPlayable: 1 },
  { id: 42, type: 'CIVILIZATION_BROKEN_LINK', playable: 1, aiPlayable: 1, leader: 'LEADER_MISSING' },
  { id: 43, type: 'CIVILIZATION_MINOR', playable: 0, aiPlayable: 0, leader: 'LEADER_MINOR_CIV_DEFAULT' },
];

/** The ID of a type key in the fixture tables. */
export function gameId(table: string, type: string): number {
  if (table === 'Civilizations') return civilizations.find(civ => civ.type === type)!.id;
  const id = gameTables[table].indexOf(type);
  if (id === -1) throw new Error(`${type} is not in the ${table} fixture`);
  return id;
}

/** SQL that creates the fixture tables. */
export const gameDataSql = [
  ...Object.entries(gameTables).map(([table, types]) =>
    `CREATE TABLE ${table}(ID INTEGER PRIMARY KEY, Type TEXT UNIQUE);
     INSERT INTO ${table} VALUES ${types.map((type, id) => `(${id}, '${type}')`).join(', ')};`),
  `CREATE TABLE Civilizations(ID INTEGER PRIMARY KEY, Type TEXT UNIQUE, Playable BOOLEAN, AIPlayable BOOLEAN);
   INSERT INTO Civilizations VALUES ${civilizations.map(civ => `(${civ.id}, '${civ.type}', ${civ.playable}, ${civ.aiPlayable})`).join(', ')};
   CREATE TABLE Leaders(ID INTEGER PRIMARY KEY, Type TEXT UNIQUE);
   INSERT INTO Leaders(Type) VALUES ('LEADER_ELIZABETH'), ('LEADER_RAMESSES'), ('LEADER_AUGUSTUS'), ('LEADER_ALEXANDER'),
     ('LEADER_HUMAN'), ('LEADER_MINOR_CIV_DEFAULT');
   CREATE TABLE Civilization_Leaders(CivilizationType TEXT, LeaderheadType TEXT);
   INSERT INTO Civilization_Leaders VALUES ${civilizations.filter(civ => civ.leader).map(civ => `('${civ.type}', '${civ.leader}')`).join(', ')};`,
].join('\n');
