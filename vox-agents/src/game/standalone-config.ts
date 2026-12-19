import { access, copyFile, cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { RandomSeedsConfig } from '../types/config.js';
import { validateRandomSeeds } from './random-seeds.js';
import type { ResolvedRetention } from './retention.js';
import { isPortable, portableLayout, portableUserDir, serverFiles } from '../portable/layout.js';
import {
  civilizationProblem,
  defaultCityStates,
  headlessDefaults,
  missingTypeProblem,
  namedGameSettings,
  type NamedGameSetting,
  type ResolvedGameSettings
} from './game-settings.js';

interface StandaloneOptions {
  runDir: string;
  autosaveDir: string;
  prefix: string;
  seeds?: Required<RandomSeedsConfig>;
  /** The resolved settings for a new game; a loaded save keeps its own. */
  settings?: ResolvedGameSettings;
  loadSave?: string;
  /** A VFS prepared once by the exporter. Without it, each launch copies one from the game. */
  preparedGame?: string;
  /** Convert native absolute paths to what the server reads. Windows passes them through. */
  toGamePaths?: (paths: string[]) => Promise<string[]>;
  /** A retained game's save and recording choices, which MCP reads live at victory. */
  retention?: Pick<ResolvedRetention, 'saves' | 'rlRecording'>;
}

/** Find the same installation used by the VP64 installer, or the exported folder on Linux. */
export async function getStandaloneFolders(): Promise<{ gameDir: string; userDir: string }> {
  if (isPortable()) return { gameDir: portableLayout().game, userDir: portableUserDir() };
  if (!process.env.LOCALAPPDATA) throw new Error('VP64 requires the Windows LOCALAPPDATA folder');
  const settings = join(process.env.LOCALAPPDATA, 'Vox Populi 64-bit patch', 'installer-folders.txt');
  const contents = await readFile(settings, 'utf8');
  const gameDir = contents.match(/^gamedir\t(.+)$/m)?.[1]?.trim();
  const userDir = contents.match(/^mygames\t(.+)$/m)?.[1]?.trim();
  if (!gameDir || !userDir) throw new Error(`Missing gamedir or mygames in ${settings}`);
  return { gameDir, userDir };
}

/** Copy only files the standalone VFS needs, leaving desktop assets untouched. */
export async function stageGameAssets(game: string, mods: string, target: string): Promise<void> {
  for (const folder of ['Assets', 'Locale']) {
    await cp(join(game, folder), join(target, folder), {
      recursive: true,
      filter: async file => /\.(lua|civ5pkg|dat)$/i.test(file) || (await lstat(file)).isDirectory()
    });
  }

  // The server searches packages by priority and resolves map includes by filename.
  const overlay = join(target, 'Assets', 'DLC', 'VoxDeorum');
  await mkdir(overlay, { recursive: true });
  await writeFile(join(overlay, 'VD.Civ5Pkg'), '<Priority>9999</Priority>');
  for (const folder of ['(1) Community Patch', '(2) Vox Populi']) {
    await cp(join(mods, folder), join(overlay, folder), {
      recursive: true,
      filter: async file => /\.lua$/i.test(file) || (await lstat(file)).isDirectory()
    });
  }
}

/** Read activated gameplay mods in numbered folder order, excluding UI-only mods. */
export function saveMods(cache: string): string[] {
  const db = new Database(join(cache, 'Civ5ModsDatabase.db'), { readonly: true });
  try {
    const mods = db.prepare(`
      SELECT m.ModID, m.Version, n.Value AS Name
      FROM Mods m JOIN ModProperties n USING(ModID, Version)
      JOIN ModProperties a USING(ModID, Version)
      WHERE m.Activated AND n.Name = 'Name' AND a.Name = 'AffectsSavedGames' AND a.Value = '1'
      ORDER BY n.Value
    `).all() as { ModID: string; Version: string; Name: string }[];
    for (const id of ['d1b6328c-ff44-4b0d-aad7-c657f83610cd', '8411a7a8-dad3-4622-a18e-fcc18324c799', '04c67ca5-d408-4b9e-be1b-bbc00e67fd8e']) {
      if (!mods.some(mod => mod.ModID === id)) throw new Error(`Required mod ${id} is inactive in ${cache}`);
    }
    return mods.map(mod => `${mod.ModID}|${mod.Version}|${mod.Name}`);
  } finally {
    db.close();
  }
}

/** Detect an unmodded desktop cache before launching a server without IPC. */
function checkDatabase(file: string, query: string): void {
  const db = new Database(file, { readonly: true });
  try {
    if (!db.prepare(query).get()) throw new Error(`Missing Vox Deorum data in ${file}. Load the mods in Civ V first.`);
  } finally {
    db.close();
  }
}

/** Check the gameplay and localization databases the server will load. */
export function checkGameDatabases(db: string, localization: string): void {
  checkDatabase(db, "SELECT 1 FROM CustomModOptions WHERE Name = 'IPC_CHANNEL' AND Value = 1");
  checkDatabase(localization, "SELECT 1 FROM Language_en_US WHERE Tag = 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF'");
}

/**
 * Turn resolved settings into the server's new-game keys, filling unset fields with the headless
 * defaults. Reads each type key's ID from the game database the server will load, and rejects a
 * missing key or a civilization that cannot fill a computer seat before the server starts.
 */
export function newGameSettings(dbPath: string, settings: ResolvedGameSettings): Record<string, string | number> {
  const db = new Database(dbPath, { readonly: true });
  try {
    /** Read one type key's ID, naming the config field when the game data lacks it. */
    const id = (field: NamedGameSetting, type: string): number => {
      const row = db.prepare(`SELECT ID FROM ${namedGameSettings[field].table} WHERE Type = ?`).get(type) as { ID: number } | undefined;
      if (!row) throw new Error(missingTypeProblem(field, type));
      return row.ID;
    };

    const civilization = db.prepare(`
      SELECT c.ID, c.Playable, c.AIPlayable, EXISTS(
        SELECT 1 FROM Civilization_Leaders cl JOIN Leaders l ON l.Type = cl.LeaderheadType
        WHERE cl.CivilizationType = c.Type
      ) AS HasLeader
      FROM Civilizations c WHERE c.Type = ?
    `);
    const seats: Record<string, number> = {};
    for (const { seat, type } of settings.civilizations) {
      const row = civilization.get(type) as { ID: number; Playable: number; AIPlayable: number; HasLeader: number } | undefined;
      const problem = civilizationProblem(seat, type, row && {
        playable: !!row.Playable, aiPlayable: !!row.AIPlayable, hasLeader: !!row.HasLeader,
      });
      if (problem) throw new Error(problem);
      seats[`slot${seat}_civ`] = row!.ID;
    }

    const worldSize = id('mapSize', settings.mapSize);
    return {
      // A VFS-relative name, never converted at the Wine boundary.
      map_script: (settings.mapScript ?? headlessDefaults.mapScript).replaceAll('/', '\\'),
      world_size: worldSize, majors: settings.majors,
      city_states: settings.cityStates ?? defaultCityStates(settings.mapSize),
      speed: id('speed', settings.speed ?? headlessDefaults.speed),
      era: id('era', settings.era),
      handicap: id('difficulty', settings.difficulty ?? headlessDefaults.difficulty),
      climate: id('climate', settings.climate),
      sea_level: id('seaLevel', settings.seaLevel),
      victories: (settings.victories ?? headlessDefaults.victories).map(type => id('victories', type)).join(','),
      ...seats,
    };
  } finally {
    db.close();
  }
}

/** Absolute server settings that the Wine boundary must convert. */
const pathSettings = ['run_dir', 'game_dir', 'db', 'loc_db', 'dll', 'lua_dll', 'db_dll', 'loc_dll',
  'autosave_dir', 'lua_probe', 'load_save'];

/** Prepare one private Release server launch, including a fresh cache for recovery. */
export async function prepareStandalone(options: StandaloneOptions): Promise<{ executable: string; configPath: string }> {
  const { runDir, loadSave, seeds } = options;
  if (!/^[a-zA-Z0-9_-]+$/.test(options.prefix)) throw new Error('Invalid standalone autosave prefix');
  const bin = portableLayout().bin;
  const executable = join(bin, serverFiles.executable);
  await access(executable);
  const { gameDir, userDir } = await getStandaloneFolders();
  const cache = join(userDir, 'cache');
  const db = join(runDir, 'Civ5DebugDatabase.db');
  const localization = join(runDir, 'Localization-Merged.db');
  await copyFile(join(cache, 'Civ5DebugDatabase.db'), db);
  await copyFile(join(cache, 'Localization-Merged.db'), localization);
  checkGameDatabases(db, localization);

  const game = options.preparedGame ?? join(runDir, 'game');
  const settings: Record<string, string | number> = {
    run_dir: runDir, game_dir: game, db, loc_db: localization,
    dll: join(bin, serverFiles.dll), lua_dll: join(bin, serverFiles.lua_dll),
    db_dll: join(bin, serverFiles.db_dll), loc_dll: join(bin, serverFiles.loc_dll),
    // turns is an absolute server exit threshold independent of Civ's victory rules.
    turns: 1000000, start_paused: 1, idle_updates: 0, turn_timeout_seconds: 300,
    autosave_dir: options.autosaveDir, autosave_prefix: options.prefix,
    lua_probe: join(runDir, 'host.lua')
  };
  const mods = loadSave ? [] : saveMods(cache);
  if (loadSave) {
    settings.load_save = loadSave;
  } else {
    if (!seeds) throw new Error('A new standalone game requires map and sync seeds');
    if (!options.settings) throw new Error('A new standalone game requires resolved game settings');
    validateRandomSeeds(seeds);
    Object.assign(settings, newGameSettings(db, options.settings), {
      seed_map: seeds.map, exe_seed: seeds.map, seed_sync: seeds.sync
    });
  }

  if (options.toGamePaths) {
    const keys = pathSettings.filter(key => settings[key] !== undefined);
    const converted = await options.toGamePaths(keys.map(key => String(settings[key])));
    keys.forEach((key, index) => { settings[key] = converted[index]; });
  }
  const lines = Object.entries(settings).map(([key, value]) => `${key}=${value}`);
  lines.push(...mods.map(mod => `save_mod=${mod}`));
  if (lines.some(line => /[\r\n\0]/.test(line))) throw new Error('Invalid character in standalone configuration');
  if (!options.preparedGame) await stageGameAssets(gameDir, join(userDir, 'MODS'), game);
  // MCP reads these live values, so a loaded save never restores an older game's choices.
  const retention = options.retention
    ? `VoxDeorumRetention = { saves = "${options.retention.saves}", rlRecording = ${options.retention.rlRecording} }\n`
    : '';
  await writeFile(join(runDir, 'host.lua'), `VoxDeorumHost = "${options.prefix}"\n${retention}`);
  const configPath = join(runDir, 'server.cfg');
  await writeFile(configPath, lines.join('\n') + '\n');
  return { executable, configPath };
}
