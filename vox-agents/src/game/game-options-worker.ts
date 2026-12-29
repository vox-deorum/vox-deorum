/**
 * @module game/game-options-worker
 *
 * Builds the game's databases and reads the options from them, in a worker thread because the
 * builder hashes files and fills databases with blocking calls. Any message stops the build.
 */

import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { readModSelection, voxDeorumMods, type GameDataFolders } from '../gamedata/inputs.js';
import { ensureGameData } from '../gamedata/store.js';
import { gameplayFile, localizationFile } from '../portable/layout.js';
import { errorMessage } from '../utils/errors.js';
import { readGameOptions } from './game-options-reader.js';
import type { GameOptions } from './game-settings.js';

/** What to build and where to keep it. */
export interface GameOptionsJob {
  store: string;
  folders: GameDataFolders;
  /** A private folder for the finished databases. The parent removes it, since a worker can be ended at any point. */
  copy: string;
}
export type GameOptionsReply = { options: GameOptions } | { error: string };

const port = parentPort;
if (!port) throw new Error('The game options must be built in a worker thread.');

const stop = new AbortController();
port.once('message', () => stop.abort());
// Listening alone must not keep the finished worker alive.
port.unref();

/** Build or reuse the databases, then read them from a private copy that no other launch can prune. */
async function build({ store, folders, copy }: GameOptionsJob): Promise<GameOptions> {
  // Civ V's Mods menu may not list the mods yet, so name them.
  await ensureGameData(copy, { store, folders, selection: readModSelection() ?? voxDeorumMods, signal: stop.signal });
  return readGameOptions(join(copy, gameplayFile), join(copy, localizationFile));
}

port.postMessage(await build(workerData as GameOptionsJob).then(
  (options): GameOptionsReply => ({ options }),
  (error): GameOptionsReply => ({ error: errorMessage(error) }),
));
