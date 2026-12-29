import Database from 'better-sqlite3';
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, writeFileSync, appendFileSync, mkdtempSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve, win32 } from 'node:path';
import { checkGameDatabases } from '../game/standalone-config.js';
import { gameplayFile, localizationFile, serverFilesIn } from '../portable/layout.js';
import { snapshotGameAssets } from './assets.js';
import { loadArt } from './art.js';
import { applyXml, ident, readXml } from './xml.js';
import { readInput, verifyGameDataInputs, type GameDataInputs, type InputFile } from './inputs.js';

export { resolveGameDataInputs } from './inputs.js';
export { gameplayFile, localizationFile };

/** Open a fresh database with the foreign-key checking behavior of the desktop loader. */
function openDatabase(path: string): Database.Database {
  const db = new Database(path);
  db.pragma('foreign_keys = OFF');
  return db;
}

/** Execute one database file, keeping prior successful statements on an action error. */
export function applyDatabaseFile(db: Database.Database, file: string, content: Buffer, packageId?: string): void {
  if (/\.sql$/i.test(file)) db.exec(content.toString('utf8').replace(/^\uFEFF/, ''));
  else if (/\.xml$/i.test(file)) applyXml(db, readXml(content.toString('utf8')), packageId);
  else throw new Error(`Unsupported database file ${file}`);
}

/** Apply a resolved source, without swallowing changed-input or unreadable-file failures. */
function action(db: Database.Database, inputs: GameDataInputs, file: InputFile, onError: (message: string) => void, packageId?: string): void {
  const content = readInput(inputs, file);
  try { applyDatabaseFile(db, file.path, content, packageId); }
  catch (error) { onError(`${file.path}: ${error instanceof Error ? error.message : String(error)}`); }
}

/** Build the core database from the schema and logical XML sequence. */
function buildCore(inputs: GameDataInputs, path: string, onError: (message: string) => void): void {
  const db = openDatabase(path);
  try {
    db.exec(readInput(inputs, inputs.coreSchema).toString('utf8'));
    db.transaction(() => {
      db.prepare('INSERT INTO ApplicationInfo(Version) VALUES (?)').run(inputs.applicationVersion);
      const scan = db.prepare('INSERT INTO ScannedFiles(Path, DateTime) VALUES (?, ?)');
      const art = [];
      for (const entry of inputs.core) {
        if (!entry.unscanned)
          scan.run((entry.file?.packed ? entry.logical : entry.file?.path ?? entry.logical).replaceAll('/', '\\'), BigInt(entry.file?.dateTime ?? '0'));
        if (!entry.file) continue;
        const root = readXml(readInput(inputs, entry.file).toString('utf8'));
        if (root.name === 'GameData') {
          try { applyXml(db, root); }
          catch (error) { onError(`${entry.file.path}: ${String(error)}`); }
        } else art.push(root);
      }
      loadArt(db, art);
      db.exec('ANALYZE');
    })();
  } finally { db.close(); }
}

/** Recreate the base localization tables and merge the independently loaded package texts. */
function buildLocalization(inputs: GameDataInputs, path: string, onError: (message: string) => void): void {
  const db = openDatabase(path);
  try {
    db.exec(readInput(inputs, inputs.localizationSchema).toString('utf8'));
    const packageSchema = readInput(inputs, inputs.packageSchema).toString('utf8');
    db.transaction(() => {
      for (const file of [...inputs.baseText, ...inputs.userText]) action(db, inputs, file, onError);
      const languages = db.prepare('SELECT Type, TableName FROM Languages ORDER BY ID').all() as { Type: string; TableName: string }[];
      const schema = openDatabase(':memory:');
      try {
        schema.exec(packageSchema);
        for (const language of languages) {
          const name = ident(language.TableName);
          db.prepare(`INSERT INTO LocalizedText(Language,Tag,Text,Gender,Plurality) SELECT ?,Tag,Text,Gender,Plurality FROM ${name}`).run(language.Type);
          db.prepare(`DROP TABLE ${name}`).run();
          const definitions = schema.prepare('SELECT sql FROM sqlite_master WHERE tbl_name = ? AND type IN (\'view\',\'trigger\') ORDER BY rowid').pluck().all(language.TableName) as string[];
          for (const sql of definitions) db.exec(sql);
          db.prepare('INSERT OR IGNORE INTO LanguagePriorities VALUES (?, ?, 100)').run(language.Type, language.Type);
        }
      } finally { schema.close(); }
      const merge = db.prepare('INSERT OR REPLACE INTO LocalizedText(Language,Tag,Text,Gender,Plurality) VALUES (?,?,?,?,?)');
      for (const pkg of inputs.packages) {
        if (!pkg.active) continue;
        const text = openDatabase(':memory:');
        try {
          text.exec(packageSchema);
          for (const file of pkg.text) action(text, inputs, file, onError);
          for (const row of text.prepare('SELECT Language,Tag,Text,Gender,Plurality FROM LocalizedText').raw().iterate() as Iterable<unknown[]>) merge.run(...row);
        } finally { text.close(); }
      }
      const fallback = db.prepare('INSERT OR IGNORE INTO LocalizedText(Language,Tag,Text,Gender,Plurality) VALUES (?,?,?,?,?)');
      for (const pkg of inputs.packages) {
        if (!pkg.firaxis) continue;
        for (const language of pkg.names) {
          if (pkg.active) fallback.run(language.language, `TXT_KEY_${pkg.id}_NAME`, language.name, null, null);
          fallback.run(language.language, `TXT_KEY_${pkg.id}_DESCRIPTION`, language.description, null, null);
        }
      }
      db.exec('ANALYZE');
    })();
  } finally { db.close(); }
}

/** Run DLC actions and then the ordered mod actions with the merged text database attached. */
function applyActions(inputs: GameDataInputs, gameplay: string, localization: string, onError: (message: string) => void): void {
  const db = openDatabase(gameplay);
  try {
    db.prepare('ATTACH DATABASE ? AS Localization').run(localization);
    db.transaction(() => {
      const content = db.prepare('INSERT INTO DownloadableContent VALUES (?,?,?,?,?,?,?)');
      for (const pkg of inputs.packages) {
        if (pkg.firaxis) content.run(pkg.id, `TXT_KEY_${pkg.id}_NAME`, `TXT_KEY_${pkg.id}_DESCRIPTION`,
          pkg.version, 1, Number(pkg.active), Number(pkg.upgrade));
        if (pkg.active) for (const file of pkg.actions) action(db, inputs, file, onError, pkg.id);
      }
      for (const mod of inputs.mods) for (const file of mod.actions) action(db, inputs, file, onError);
    })();
  } finally { db.close(); }
}

/** Run the native post-processor with its own private binary and asset tree. Aborting stops the server. */
export async function postProcess(inputs: GameDataInputs, folder: string, gameplay: string, localization: string,
  signal?: AbortSignal): Promise<void> {
  const run = mkdtempSync(join(folder, 'native-'));
  const game = join(run, 'game');
  const bin = join(run, 'bin');
  mkdirSync(bin);
  await snapshotGameAssets(inputs, run);
  // The scanner opens literal paths. Mirror the VFS basename override for base and DLC paths alike.
  const overrides = new Map(inputs.mods.flatMap(mod => mod.mapEntries)
    .map(file => [basename(file.path).toLowerCase(), file]));
  mkdirSync(join(game, 'Assets', 'Maps'), { recursive: true });
  for (const script of inputs.mapScripts) {
    const file = overrides.get(win32.basename(script).toLowerCase());
    if (file) writeFileSync(join(game, script.replaceAll('\\', '/')), readInput(inputs, file));
  }
  for (const file of inputs.binaries) {
    const destination = join(bin, file.path);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, readInput(inputs, file));
  }
  const serverFiles = serverFilesIn(bin);
  const maps = join(run, 'maps.txt');
  writeFileSync(maps, inputs.mapScripts.join('\n') + '\n');
  const config = join(run, 'server.cfg');
  const executable = join(bin, serverFiles.executable);
  const settings = {
    run_dir: run, game_dir: game, db: gameplay, loc_db: localization,
    dll: join(bin, serverFiles.dll), lua_dll: join(bin, serverFiles.lua_dll),
    db_dll: join(bin, serverFiles.db_dll), loc_dll: join(bin, serverFiles.loc_dll), map_scripts: maps,
  };
  writeFileSync(config, Object.entries(settings).map(([key, val]) => `${key}=${val}`).join('\n') + '\n');
  const rebuild = `The Release server ${executable} does not support database-only builds. Rebuild it: cd civ5-dll; .\\build_vd.cmd --release`;
  const output = join(run, 'output.log');
  let stderr = '';
  const code = await new Promise<number | null>((accept, reject) => {
    const process = spawn(executable, ['--build-database', config], { cwd: run, windowsHide: true, signal });
    process.stdout.on('data', bytes => appendFileSync(output, bytes));
    process.stderr.on('data', bytes => {
      stderr += bytes.toString();
      appendFileSync(output, bytes);
    });
    process.on('error', reject);
    process.on('close', accept);
  });
  if (/usage:|unknown (?:argument|option)|unrecognized (?:argument|option)/i.test(stderr)) throw new Error(rebuild);
  if (code !== 0) throw new Error(`The server rejected the game data (exit ${code}). Read ${join(run, 'server.log')} (process output: ${output}).`);
  if (!existsSync(join(run, 'database-built-v1.ok'))) throw new Error(rebuild);
}

/** Build both databases in an empty folder and publish a manifest only after validation. */
export async function buildGameData(inputs: GameDataInputs, folder: string, signal?: AbortSignal): Promise<{ errors: number }> {
  folder = resolve(folder);
  mkdirSync(folder, { recursive: true });
  if (readdirSync(folder).length) throw new Error(`Game data build folder must be empty: ${folder}`);
  const log = join(folder, 'build.log');
  const start = Date.now();
  writeFileSync(log, [`Game data input: ${inputs.fingerprint}`, ...inputs.notices, ...inputs.mods.map(mod => `${mod.name} v${mod.version}`)].join('\n') + '\n');
  let errors = 0;
  /** Record loader errors while preserving the already applied statements. */
  const onError = (message: string) => { errors++; appendFileSync(log, message + '\n'); };
  const gameplay = join(folder, gameplayFile), localization = join(folder, localizationFile);
  try {
    buildCore(inputs, gameplay, onError);
    buildLocalization(inputs, localization, onError);
    applyActions(inputs, gameplay, localization, onError);
    await postProcess(inputs, folder, gameplay, localization, signal);
    checkGameDatabases(gameplay, localization,
      `Check that Vox Deorum's database files in MODS still add it (file errors, if any, are in ${log}), then launch again.`);
    await verifyGameDataInputs(inputs);
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify({ ...inputs, errors }, null, 2) + '\n');
    appendFileSync(log, `Built in ${((Date.now() - start) / 1000).toFixed(2)} s, ${errors} database file errors\n`);
    return { errors };
  } catch (error) {
    appendFileSync(log, String(error) + '\n');
    throw error;
  }
}
