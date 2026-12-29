/**
 * @module game/game-options
 *
 * What the setup editor can offer, read from the player's own game. Civ V's cache matches the last
 * game and comes first. Without a usable one, the dashboard builds the same data once from the
 * installed files, in the background, as soon as Vox Agents starts.
 */

import { execFile } from 'node:child_process';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { Worker } from 'node:worker_threads';
import { processManager } from '../agents/runtime/process-manager.js';
import type { GameDataFolders } from '../gamedata/inputs.js';
import { gameplayFile, isPortable, localizationFile, packageRoot, portableLayout, serverFiles } from '../portable/layout.js';
import type { GameOptionsState } from '../types/api.js';
import { errorMessage } from '../utils/errors.js';
import { createLogger } from '../utils/logger.js';
import { getCiv5UserFilePath } from './civ5-user-files.js';
import { readGameOptions } from './game-options-reader.js';
import type { GameOptionsJob, GameOptionsReply } from './game-options-worker.js';
import type { GameOptions } from './game-settings.js';
import { getStandaloneFolders } from './standalone-config.js';

export type { CivilizationOption, GameOption, GameOptions, SizeOption } from './game-settings.js';

const logger = createLogger('GameOptions');

/** Civ V's cache folder, found once because Windows needs a separate program to name it. */
let cacheFolder: Promise<string> | undefined;
/** The last cache files read and the last usable options from them. */
const cache: { version?: string; options?: GameOptions } = {};
let built: GameOptions | undefined;
let preparing = false;
let problem = 'Vox Deorum has not read your game yet.';

/** Find Civ V's cache folder, looking again after a failure. */
function findCacheFolder(): Promise<string> {
  return cacheFolder ??= getCiv5UserFilePath('cache').catch(error => {
    cacheFolder = undefined;
    throw error;
  });
}

/** Describe the files' current contents by their times and sizes. */
async function versionOf(files: readonly string[]): Promise<string> {
  return (await Promise.all(files.map(file => stat(file)))).map(file => `${file.mtimeMs}/${file.size}`).join(' ');
}

/**
 * Read Civ V's cache if its files changed since the last call. While Civ V rewrites it, or runs
 * without the mods, the options of the last modded game stay.
 */
async function readCache(): Promise<GameOptions | undefined> {
  try {
    const folder = await findCacheFolder();
    const files = [join(folder, gameplayFile), join(folder, localizationFile)] as const;
    const version = await versionOf(files);
    if (version === cache.version) return cache.options;
    try {
      const options = readGameOptions(...files);
      // Civ V may have replaced the files in between, so what was read may be mixed. Read them again next time.
      if (await versionOf(files) !== version) return cache.options;
      cache.options = options;
    } catch (error) {
      // A locked file is still being written, so read it again next time.
      if (String((error as { code?: string }).code).startsWith('SQLITE_BUSY')) return cache.options;
      logger.info(`Civ V's cache has no usable game options: ${errorMessage(error)}`);
    }
    cache.version = version;
  } catch (error) {
    logger.debug('Civ V has no cache to read game options from', error);
  }
  return cache.options;
}

/** Find Civ V's folder from Vox Deorum's installer, else from the VP64 installer. */
async function findGameFolder(): Promise<string> {
  try {
    const { stdout } = await promisify(execFile)('reg', ['query', 'HKCU\\Software\\Vox Deorum', '/v', 'GameDir'], { windowsHide: true });
    const folder = /GameDir\s+REG_SZ\s+(.+)/.exec(stdout)?.[1]?.trim();
    if (folder) return folder;
  } catch (error) {
    logger.debug("Vox Deorum's installer did not record the game folder", error);
  }
  return (await getStandaloneFolders()).gameDir;
}

/** Find what a build needs: a checkout's own server, or the one installed with the mods. */
async function findBuildFolders(): Promise<GameDataFolders | undefined> {
  if (isPortable()) return undefined;
  /** Whether a folder has the server. */
  const hasServer = (folder: string) => access(join(folder, serverFiles.executable)).then(() => true, () => false);
  const userDir = dirname(await findCacheFolder());
  for (const binDir of [portableLayout().bin, join(userDir, 'MODS', '(1) Community Patch', 'VP64')]) {
    if (await hasServer(binDir)) return { gameDir: await findGameFolder(), userDir, binDir };
  }
  return undefined;
}

/** Start the worker without the main thread's debugger or instrumentation, from source or compiled code. */
function startWorker(job: GameOptionsJob): Worker {
  const options = { workerData: job, execArgv: [] };
  if (import.meta.url.endsWith('.js')) return new Worker(new URL('./game-options-worker.js', import.meta.url), options);
  const entry = new URL('./game-options-worker.ts', import.meta.url).href;
  return new Worker(`import(${JSON.stringify(import.meta.resolve('tsx/esm/api'))}).then(({ tsImport }) =>
    tsImport(${JSON.stringify(entry)}, ${JSON.stringify(import.meta.url)}));`, { ...options, eval: true });
}

/** Build the game's data in a worker and return its options. Shutdown stops the worker and its server. */
export async function buildGameOptions(job: Omit<GameOptionsJob, 'copy'>): Promise<GameOptions> {
  const copy = await mkdtemp(join(tmpdir(), 'vox-deorum-options-'));
  const worker = startWorker({ ...job, copy });
  worker.unref();
  const cleaned = new Promise(resolve => worker.once('exit', resolve))
    .then(() => rm(copy, { recursive: true, force: true, maxRetries: 3 }))
    .catch(error => { logger.warn(`Could not remove ${copy}`, error); });
  processManager.register('game-options', async () => {
    // Let the worker end its server first, which outlives a terminated thread.
    worker.postMessage('stop');
    await Promise.race([cleaned, delay(1000)]);
    await worker.terminate();
    await cleaned;
  });
  return new Promise((resolve, reject) => {
    worker.once('message', (reply: GameOptionsReply) => {
      if ('options' in reply) resolve(reply.options);
      else reject(new Error(reply.error));
    });
    worker.once('error', reject);
    worker.once('exit', code => reject(new Error(`Reading the game's files stopped early (code ${code}).`)));
  });
}

/**
 * Get the options ready in the background: from Civ V's cache, else by building the game's data.
 * Never throws, so a failure leaves the dashboard running with the reason to show.
 */
export async function prepareGameOptions(): Promise<void> {
  preparing = true;
  try {
    if (await readCache()) return;
    const folders = await findBuildFolders();
    if (!folders) {
      problem = 'Vox Deorum found no game data on this computer.';
      logger.info(problem);
      return;
    }
    // A store of its own: a store keeps one build, and headless games build from other mods.
    built = await buildGameOptions({ store: join(packageRoot, 'temp', 'gamedata-options'), folders });
  } catch (error) {
    problem = errorMessage(error).replace(/^Game data: /, '');
    if (!processManager.isShuttingDown) logger.warn(`Could not read the game options: ${problem}`);
  } finally {
    preparing = false;
  }
}

/** Report the options or the state of the startup work. Rereads Civ V's cache if it changed, and never starts a build. */
export async function getGameOptionsState(): Promise<GameOptionsState> {
  const options = await readCache() ?? built;
  if (options) return { state: 'ready', options };
  return preparing ? { state: 'building' } : { state: 'unavailable', reason: problem };
}
