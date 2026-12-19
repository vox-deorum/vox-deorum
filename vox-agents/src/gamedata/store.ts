/**
 * @module gamedata/store
 *
 * The Windows store of complete game data builds under `temp/gamedata`. One process at a time
 * resolves the inputs, builds or reuses the matching build, copies it to its caller and prunes
 * obsolete builds, holding a write transaction on a separate SQLite lock database. The OS
 * releases that lock when a process dies, so an interrupted build never leaves the store locked.
 *
 * ```text
 * temp/gamedata/
 *   lock.db                   cross-process lock, never holds data
 *   current.json              { "fingerprint": ... } of the newest published build
 *   <fingerprint>/            Civ5DebugDatabase.db, Localization-Merged.db, manifest.json, build.log
 *   build-<random>/           a build in progress, or one that failed and keeps its logs
 * ```
 */

import Database from 'better-sqlite3';
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createLogger } from '../utils/logger.js';
import {
  gameDataLogFile, gameDataManifestFile, gameDataPointerFile, packageRoot,
} from '../portable/layout.js';
import { checkGameDatabases } from '../game/standalone-config.js';
import { buildGameData, gameplayFile, localizationFile, resolveGameDataInputs } from './build.js';
import { readInput, type GameDataFolders, type GameDataInputs, type InputFile } from './inputs.js';

const logger = createLogger('GameData');

/** The input description a build used, with its count of database file errors. */
export interface GameDataManifest extends GameDataInputs {
  errors: number;
}

/** A complete build copied to a caller's private folder. */
export interface GameDataSnapshot {
  fingerprint: string;
  manifest: GameDataManifest;
}

/** A game data failure whose message names the cause and the fix, so it is shown without a stack trace. */
export class GameDataError extends Error {
  name = 'GameDataError';
}

/** Community Patch and Vox Populi, whose Lua scripts a standalone game runs. */
const scriptModIds = ['d1b6328c-ff44-4b0d-aad7-c657f83610cd', '8411a7a8-dad3-4622-a18e-fcc18324c799'];

/** Stage the runtime VFS once for a host, reading only the exact assets described by its build. */
export async function snapshotGameAssets(manifest: GameDataManifest, destination: string): Promise<void> {
  const game = join(destination, 'game');
  /** Copy a manifest file, rejecting changed bytes instead of pairing them with old rules. */
  const copy = async (file: InputFile, target: string) => {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, readInput(manifest, file));
  };
  for (const file of manifest.nativeAssets) await copy(file, join(game, file.path));
  const overlay = join(game, 'Assets', 'DLC', 'VoxDeorum');
  await mkdir(overlay, { recursive: true });
  await writeFile(join(overlay, 'VD.Civ5Pkg'), '<Priority>9999</Priority>');
  for (const mod of manifest.mods.filter(mod => scriptModIds.includes(mod.id))) {
    const folder = join(overlay, basename(mod.directory));
    await mkdir(folder, { recursive: true });
    for (const file of mod.files.filter(file => /\.lua$/i.test(file.path))) {
      await copy(file, join(folder, relative(mod.directory, file.path)));
    }
  }
}

/** Store options for tests: another store folder and fixture installation folders. */
export interface GameDataStoreOptions {
  store?: string;
  folders?: GameDataFolders;
  /** Also copy build.log into the destination, as the Linux export needs it. */
  includeBuildLog?: boolean;
}

export const manifestFile = gameDataManifestFile;
/** The files a snapshot holds; the build log stays in the store. */
export const snapshotFiles = [gameplayFile, localizationFile, manifestFile] as const;

const lockFile = 'lock.db';
const lockRetryMs = 250;

/** The default store under the repository's temp folder. */
export function gameDataStore(root = packageRoot): string {
  return join(root, 'temp', 'gamedata');
}

/** Run `work` while this process holds the store lock. A waiter retries without blocking the event loop. */
async function withStoreLock<T>(store: string, work: () => Promise<T>): Promise<T> {
  await mkdir(store, { recursive: true });
  const lock = new Database(join(store, lockFile), { timeout: 0 });
  try {
    for (let waiting = false; ; waiting = true) {
      try {
        lock.exec('BEGIN IMMEDIATE');
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== 'SQLITE_BUSY') throw error;
        if (!waiting) logger.info('Game data: waiting for another launch to finish with the game data store');
        await delay(lockRetryMs);
      }
    }
    try {
      return await work();
    } finally {
      lock.exec('ROLLBACK');
    }
  } finally {
    lock.close();
  }
}

/** Read a published build, returning nothing unless it is complete and describes these inputs. */
async function publishedBuild(folder: string, fingerprint: string): Promise<GameDataManifest | undefined> {
  let manifest: GameDataManifest;
  try {
    manifest = JSON.parse(await readFile(join(folder, manifestFile), 'utf8')) as GameDataManifest;
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    logger.warn(`Game data: ignoring an unreadable build in ${folder}`, error);
    return undefined;
  }
  try {
    if (manifest.fingerprint !== fingerprint) throw new Error(`its manifest describes ${manifest.fingerprint}`);
    checkGameDatabases(join(folder, gameplayFile), join(folder, localizationFile), 'Building it again.');
    try {
      await access(join(folder, gameDataLogFile));
    } catch {
      throw new Error(`its ${gameDataLogFile} is missing`);
    }
    return manifest;
  } catch (error) {
    logger.warn(`Game data: ignoring an incomplete build in ${folder}: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}

/** Build into a unique temporary folder, then rename it into place once it is complete. */
async function publishBuild(store: string, inputs: GameDataInputs, folder: string): Promise<GameDataManifest> {
  logger.info(`Game data: building for ${inputs.mods.map(mod => mod.name).join(', ')}`);
  const start = Date.now();
  const temporary = await mkdtemp(join(store, 'build-'));
  const { errors } = await buildGameData(inputs, temporary);
  // The native run folder holds staged game files and binaries the published build does not need.
  for (const entry of await readdir(temporary)) {
    if (entry.startsWith('native-')) await rm(join(temporary, entry), { recursive: true, force: true, maxRetries: 3 });
  }
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  await rename(temporary, folder);
  const seconds = ((Date.now() - start) / 1000).toFixed(1);
  logger.info(`Game data: built in ${seconds} s, ${errors} database file errors (log: ${join(folder, 'build.log')})`);
  return JSON.parse(await readFile(join(folder, manifestFile), 'utf8')) as GameDataManifest;
}

/** Replace the pointer to the newest build in one rename, so a reader never sees a partial file. */
async function writePointer(store: string, fingerprint: string): Promise<void> {
  const temporary = join(store, `${gameDataPointerFile}.tmp`);
  await writeFile(temporary, JSON.stringify({ fingerprint }) + '\n');
  await rename(temporary, join(store, gameDataPointerFile));
}

/** Remove every store folder except the current build: older builds and abandoned or failed ones. */
async function pruneStore(store: string, fingerprint: string): Promise<void> {
  for (const entry of await readdir(store, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === fingerprint) continue;
    try {
      await rm(join(store, entry.name), { recursive: true, force: true, maxRetries: 3 });
    } catch (error) {
      logger.warn(`Game data: cannot remove the obsolete build ${join(store, entry.name)}`, error);
    }
  }
}

/** Copy a build's databases and manifest to a private folder, optionally with its build log. */
async function copySnapshot(folder: string, destination: string, includeBuildLog = false): Promise<void> {
  await mkdir(destination, { recursive: true });
  for (const file of snapshotFiles) await copyFile(join(folder, file), join(destination, file));
  if (includeBuildLog) await copyFile(join(folder, gameDataLogFile), join(destination, gameDataLogFile));
}

/**
 * Copy the game data for the current mods and game files into `destination`, building it first
 * when no complete build matches the inputs. The inputs are resolved after the lock is taken, and
 * the copy finishes before it is released, so a caller never sees a build that another launch is
 * replacing or pruning. A failed build throws a {@link GameDataError} and leaves the previous build
 * in place; it is never used for changed inputs.
 */
export async function ensureGameData(destination: string, options: GameDataStoreOptions = {}): Promise<GameDataSnapshot> {
  const store = options.store ?? gameDataStore();
  try {
    return await withStoreLock(store, async () => {
      const inputs = await resolveGameDataInputs(options.folders);
      const folder = join(store, inputs.fingerprint);
      let manifest = await publishedBuild(folder, inputs.fingerprint);
      if (manifest) logger.info(`Game data: up to date (${folder})`);
      else manifest = await publishBuild(store, inputs, folder);
      await writePointer(store, inputs.fingerprint);
      await copySnapshot(folder, destination, options.includeBuildLog);
      await pruneStore(store, inputs.fingerprint);
      return { fingerprint: inputs.fingerprint, manifest };
    });
  } catch (error) {
    throw new GameDataError(`Game data: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
