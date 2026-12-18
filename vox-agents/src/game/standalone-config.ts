import { access, copyFile, cp, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import type { RandomSeedsConfig } from '../types/config.js';
import { validateRandomSeeds } from './random-seeds.js';

interface StandaloneOptions {
  runDir: string;
  autosaveDir: string;
  prefix: string;
  playerCount?: number;
  seeds?: Required<RandomSeedsConfig>;
  mapScript?: string;
  loadSave?: string;
}

/** Find the same installation used by the VP64 installer. */
export async function getStandaloneFolders(): Promise<{ gameDir: string; userDir: string }> {
  if (!process.env.LOCALAPPDATA) throw new Error('VP64 requires the Windows LOCALAPPDATA folder');
  const settings = join(process.env.LOCALAPPDATA, 'Vox Populi 64-bit patch', 'installer-folders.txt');
  const contents = await readFile(settings, 'utf8');
  const gameDir = contents.match(/^gamedir\t(.+)$/m)?.[1];
  const userDir = contents.match(/^mygames\t(.+)$/m)?.[1];
  if (!gameDir || !userDir) throw new Error(`Missing gamedir or mygames in ${settings}`);
  return { gameDir, userDir };
}

/** Copy only files the standalone VFS needs, leaving desktop assets untouched. */
async function copyAssets(game: string, mods: string, target: string): Promise<void> {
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
function saveMods(cache: string): string[] {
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

/** Prepare one private Release server launch, including a fresh cache for recovery. */
export async function prepareStandalone(options: StandaloneOptions): Promise<{ executable: string; configPath: string }> {
  const { runDir, loadSave, seeds } = options;
  if (!/^[a-zA-Z0-9_-]+$/.test(options.prefix)) throw new Error('Invalid standalone autosave prefix');
  const bin = resolve(import.meta.dirname, '../../../temp/vp64/release/bin');
  const executable = join(bin, 'VP64Server.exe');
  await access(executable);
  const { gameDir, userDir } = await getStandaloneFolders();
  const cache = join(userDir, 'cache');
  const db = join(runDir, 'Civ5DebugDatabase.db');
  const localization = join(runDir, 'Localization-Merged.db');
  await copyFile(join(cache, 'Civ5DebugDatabase.db'), db);
  await copyFile(join(cache, 'Localization-Merged.db'), localization);
  checkDatabase(db, "SELECT 1 FROM CustomModOptions WHERE Name = 'IPC_CHANNEL' AND Value = 1");
  checkDatabase(localization, "SELECT 1 FROM Language_en_US WHERE Tag = 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF'");

  const game = join(runDir, 'game');
  const settings: Record<string, string | number> = {
    run_dir: runDir, game_dir: game, db, loc_db: localization,
    dll: join(bin, 'CvGameCore_Expansion2.dll'), lua_dll: join(bin, 'lua51_x64.dll'),
    db_dll: join(bin, 'CvGameDatabase_x64.dll'), loc_dll: join(bin, 'CvLocalization_x64.dll'),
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
    validateRandomSeeds(seeds);
    // Match the desktop template: round up to even, cap world size at Huge.
    const majors = Math.ceil((options.playerCount || 8) / 2) * 2;
    const worldSize = Math.min(5, majors / 2 - 1);
    Object.assign(settings, {
      map_script: (options.mapScript || 'Assets/Maps/Communitu_79a.lua').replaceAll('/', '\\'),
      world_size: worldSize, majors, city_states: 4 * (worldSize + 1),
      speed: 2, era: 0, handicap: 3, climate: 0, sea_level: 1, victories: '0,1,2,3,4',
      seed_map: seeds.map, exe_seed: seeds.map, seed_sync: seeds.sync
    });
  }

  const lines = Object.entries(settings).map(([key, value]) => `${key}=${value}`);
  lines.push(...mods.map(mod => `save_mod=${mod}`));
  if (lines.some(line => /[\r\n\0]/.test(line))) throw new Error('Invalid character in standalone configuration');
  await copyAssets(gameDir, join(userDir, 'MODS'), game);
  await writeFile(join(runDir, 'host.lua'), `VoxDeorumHost = "${options.prefix}"\n`);
  const configPath = join(runDir, 'server.cfg');
  await writeFile(configPath, lines.join('\n') + '\n');
  return { executable, configPath };
}
