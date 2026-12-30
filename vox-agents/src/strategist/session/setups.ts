/**
 * @module strategist/session/setups
 *
 * The saved setups: one session config file each in the configs directory, and one small record of
 * when each was last played.
 */

import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fs from 'fs/promises';
import path from 'path';
import { getConfigsDir } from '../../agents/config/load.js';
import { namedGameSettings, type NamedGameSetting } from '../../game/game-settings.js';
import type { SessionConfigEntry } from '../../types/api.js';
import type { SessionConfig, StrategistSessionConfig } from '../../types/config.js';
import { errorMessage } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('Setups');

/** Holds an ISO 8601 timestamp for each setup name that a desktop game used. */
const lastPlayedFile = '.last-played.json';

/** A setup request the caller can correct, with the HTTP status that describes it. */
export class SetupError extends Error {
  constructor(readonly status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

/** What a session needs from the saved setups to follow the games a player opens. */
export interface SetupLibrary {
  /** The current version of the setup with this ID, which a game remembers. */
  find(id: string): Promise<StrategistSessionConfig | undefined>;
  /** Note that a game with this setup is being played now. */
  recordPlayed(name: string): Promise<void>;
}

/** Whether two setup names, with or without .json, stand for the same file. */
export function isSameSetup(left: string, right: string): boolean {
  return configFileName(left).toLowerCase() === configFileName(right).toLowerCase();
}

/** Turn a requested name into a safe file name with a .json extension. */
function configFileName(name: string): string {
  const sanitized = name.replace(/[/\\:*?"<>|]/g, '_');
  return sanitized.endsWith('.json') ? sanitized : `${sanitized}.json`;
}

/** The setup name a config file stands for. */
function setupName(filename: string): string {
  return filename.replace(/\.json$/, '');
}

/** Whether a JSON file in the folder is one of Vox Deorum's own records and not a setup. */
function isRecordFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower === lastPlayedFile || lower.endsWith('.seating.json');
}

/** Remove fields that belong to a launch or to the list before a config is run or saved. */
export function cleanSessionConfig(
  config: SessionConfig & Partial<Pick<SessionConfigEntry, 'filename' | 'updatedAt' | 'lastPlayed'>>,
): SessionConfig {
  const { gameMode: _gameMode, filename: _filename, updatedAt: _updatedAt, lastPlayed: _lastPlayed, ...cleaned } = config;
  return cleaned;
}

/** A listed setup as a session plays it, which still says which version of the file it is. */
function playable({ filename: _filename, lastPlayed: _lastPlayed, ...setup }: SessionConfigEntry): StrategistSessionConfig {
  return setup;
}

/** Read the last-played record. A missing or damaged one is empty. */
async function readLastPlayed(): Promise<Record<string, string>> {
  try {
    const record: unknown = JSON.parse(await fs.readFile(path.join(getConfigsDir(), lastPlayedFile), 'utf-8'));
    if (!record || typeof record !== 'object') return {};
    return Object.fromEntries(Object.entries(record).filter(([, time]) => typeof time === 'string'));
  } catch {
    return {};
  }
}

/** Change the last-played record. A failure only loses the date, so it is logged. */
async function updateLastPlayed(change: (record: Map<string, string>) => void): Promise<void> {
  try {
    const record = new Map(Object.entries(await readLastPlayed()));
    change(record);
    await fs.writeFile(path.join(getConfigsDir(), lastPlayedFile), JSON.stringify(Object.fromEntries(record), null, 2), 'utf-8');
  } catch (error) {
    logger.warn(`Could not update when setups were last played: ${errorMessage(error)}`);
  }
}

/** What makes a parsed setup file unusable in the list or a game, or undefined. */
function setupProblem({ llmPlayers, game, mapScript }: StrategistSessionConfig): string | undefined {
  if (!llmPlayers || typeof llmPlayers !== 'object') return 'llmPlayers is missing';
  for (const [seat, player] of Object.entries(llmPlayers)) {
    if (!/^\d+$/.test(seat) || !player || typeof player !== 'object') return `llmPlayers[${JSON.stringify(seat)}] is not a player`;
  }
  if (game !== undefined && (!game || typeof game !== 'object' || Array.isArray(game))) return 'game is not a list of settings';
  if ([mapScript, game?.mapScript].some(script => script !== undefined && typeof script !== 'string')) return 'mapScript is not a path';
  for (const field of Object.keys(namedGameSettings) as NamedGameSetting[]) {
    const value: unknown = game?.[field];
    const usable = field === 'victories' ? Array.isArray(value) && value.every(name => typeof name === 'string') : typeof value === 'string';
    if (value !== undefined && !usable) return `game.${field} is not a name`;
  }
  const civilizations: unknown = game?.civilizations;
  if (civilizations !== undefined && (!civilizations || typeof civilizations !== 'object' || Array.isArray(civilizations) ||
      Object.values(civilizations).some(name => typeof name !== 'string'))) return 'game.civilizations is not a list of names';
  return undefined;
}

/** An ID as a game can record it. Anything else in a file edited by hand counts as none. */
function usableId(id: unknown): string | undefined {
  return typeof id === 'string' && id ? id : undefined;
}

/** The setup with an ID. Two files with the same one are refused, because either could be the game's. */
function setupWithId(setups: SessionConfigEntry[], id: string): SessionConfigEntry | undefined {
  const [setup, copy] = setups.filter(entry => entry.id === id);
  if (copy) throw new SetupError(400, `${setup.filename} and ${copy.filename} have the same "id". Remove it from the copy.`);
  return setup;
}

/** The names of the files that can hold a setup. */
async function setupFiles(): Promise<string[]> {
  const files: string[] = await fs.readdir(getConfigsDir()).catch(() => []);
  return files.filter(file => file.endsWith('.json') && !isRecordFile(file));
}

/** Load every saved setup, newest file first. A file that cannot be used is left out and named in the log. */
export async function loadSetups(): Promise<SessionConfigEntry[]> {
  const dir = getConfigsDir();
  const lastPlayed = new Map(Object.entries(await readLastPlayed()));
  const entries = await Promise.all((await setupFiles())
    .map(async (filename): Promise<SessionConfigEntry | undefined> => {
      try {
        const file = path.join(dir, filename);
        const [content, stats] = await Promise.all([fs.readFile(file, 'utf-8'), fs.stat(file)]);
        const config = JSON.parse(content) as StrategistSessionConfig;
        if (config.type !== undefined && config.type !== 'strategist') return undefined;
        const problem = setupProblem(config);
        if (problem) {
          logger.warn(`Left out the setup file ${filename}: ${problem}`);
          return undefined;
        }
        const name = setupName(filename);
        const played = lastPlayed.get(name);
        return {
          ...config, id: usableId(config.id), name, type: 'strategist', filename, updatedAt: stats.mtime.toISOString(),
          ...(played === undefined ? {} : { lastPlayed: played }),
        };
      } catch (error) {
        logger.warn(`Failed to parse config file ${filename}:`, error);
        return undefined;
      }
    }));
  return entries.filter(entry => entry !== undefined).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/** The saved setups as a running session uses them. */
export const savedSetups: SetupLibrary = {
  /**
   * Find a setup by its ID. One whose file cannot be used throws, so it is not mistaken for a deleted one.
   */
  async find(id) {
    const setups = await loadSetups();
    const setup = setupWithId(setups, id);
    if (setup) return playable(setup);
    const listed = new Set(setups.map(entry => entry.filename));
    for (const file of await setupFiles()) {
      if (listed.has(file)) continue;
      const content = await fs.readFile(path.join(getConfigsDir(), file), 'utf-8').catch(() => undefined);
      if (content === undefined || content.includes(JSON.stringify(id))) throw new Error(`${file} is not a readable setup`);
    }
    return undefined;
  },
  /** Store the current time as the setup's last played time. */
  recordPlayed(name) {
    return updateLastPlayed(record => record.set(name, new Date().toISOString()));
  },
};

/** Refuse names that Vox Deorum uses itself: the group for games without a setup, and its own files. */
function checkSetupName(filename: string): void {
  if (filename.toLowerCase() === 'none.json' || isRecordFile(filename)) {
    throw new SetupError(400, `"${setupName(filename)}" is reserved. Choose another name.`);
  }
}

/** Move what Vox Deorum keeps beside a setup, its seating record and last-played time, to a new name. */
async function moveRecords(dir: string, oldName: string, newName: string): Promise<void> {
  await fs.rename(path.join(dir, `${oldName}.seating.json`), path.join(dir, `${newName}.seating.json`)).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') logger.warn(`Could not move the seating record of ${oldName}: ${errorMessage(error)}`);
  });
  await updateLastPlayed(record => {
    const played = record.get(oldName);
    record.delete(oldName);
    if (played !== undefined) record.set(newName, played);
  });
}

/** The last change to a setup file. Each one waits for it, so two dashboard tabs cannot overwrite each other. */
let lastChange: Promise<unknown> = Promise.resolve();

/** Run a change to the setup files after the ones before it. */
function inOrder<T>(change: () => Promise<T>): Promise<T> {
  const run = lastChange.then(change);
  lastChange = run.catch(() => {});
  return run;
}

/**
 * Read a saved setup to play it. One from before setups had an ID gets it now, so that its games find it again.
 *
 * @throws {SetupError} when there is no such setup or its file cannot be used
 */
export function openSetup(name: string): Promise<StrategistSessionConfig & { id: string }> {
  return inOrder(async () => {
    /** The setup with the name, or undefined. */
    const read = async () => {
      const setups = await loadSetups();
      const named = setups.find(entry => entry.name === name);
      if (named?.id) setupWithId(setups, named.id);
      return named;
    };
    let setup = await read();
    // Such a name stands for another file, which must not be overwritten.
    if (setup && setup.filename !== configFileName(name)) throw new SetupError(400, `Rename the file ${setup.filename} to use this setup.`);
    if (setup && !setup.id) {
      await writeSetupFile(name, setup, name);
      setup = await read();
    }
    if (!setup?.id) {
      if ((await setupFiles()).includes(configFileName(name))) throw new SetupError(400, `${configFileName(name)} is not a readable setup.`);
      throw new SetupError(404, `There is no setup named "${name}". Reload the page to see your current setups.`);
    }
    return { ...playable(setup), id: setup.id };
  });
}

/** What a setup does, without its identity, as its file would say it. */
function contentOf(config: SessionConfig): unknown {
  const { id: _id, name: _name, ...content } = cleanSessionConfig(config) as StrategistSessionConfig;
  return JSON.parse(JSON.stringify(content));
}

/**
 * Save what the player chose as a setup. The same choices use the setup that already has them, and a
 * taken name gets the first free number.
 */
export function saveChoices(name: string, config: SessionConfig): Promise<{ filename: string; path: string }> {
  return inOrder(async () => {
    const content = contentOf(config);
    const same = (await loadSetups()).find(entry => isDeepStrictEqual(contentOf(entry), content));
    if (same) return { filename: same.filename, path: path.join(getConfigsDir(), same.filename) };
    const taken = new Set((await setupFiles()).map(file => file.toLowerCase()));
    let free = name;
    for (let number = 2; taken.has(configFileName(free).toLowerCase()); number++) free = `${name} ${number}`;
    return writeSetupFile(free, config);
  });
}

/**
 * Save a session config under a name. `previousName` is the name of the setup being changed, whose
 * file must still exist and is renamed when the name differs. It keeps its ID, so its games still find it.
 * Without it the setup is new and never replaces another.
 *
 * @returns the file name and full path written
 * @throws {SetupError} for a reserved name, a missing previous setup or a name another setup has
 */
export function saveSetup(name: string, config: SessionConfig, previousName?: string): Promise<{ filename: string; path: string }> {
  return inOrder(() => writeSetupFile(name, config, previousName));
}

/** The work of {@link saveSetup}, once no other change is in progress. */
async function writeSetupFile(name: string, config: SessionConfig, previousName?: string): Promise<{ filename: string; path: string }> {
  const dir = getConfigsDir();
  const filename = configFileName(name);
  checkSetupName(filename);
  await fs.mkdir(dir, { recursive: true });

  const saved = { ...cleanSessionConfig(config), name: setupName(filename) } as StrategistSessionConfig;
  // The list would leave such a file out, and its saved games would lose their setup.
  const problem = (saved.type ?? 'strategist') === 'strategist' ? setupProblem(saved) : undefined;
  if (problem) throw new SetupError(400, `This setup cannot be saved: ${problem}`);
  const previous = previousName === undefined ? undefined : configFileName(previousName);
  const renamed = previous !== undefined && previous !== filename;
  const files: string[] = await fs.readdir(dir);
  if (previous !== undefined && (!files.includes(previous) || isRecordFile(previous))) {
    throw new SetupError(404, `"${setupName(previous)}" was renamed or deleted after you opened it, so your changes were not saved. Reload the page to see your current setups.`);
  }
  // Windows treats names that differ only in case as one file, so only the setup itself may match.
  if (files.some(file => file !== previous && file.toLowerCase() === filename.toLowerCase())) {
    throw new SetupError(409, `Another setup is named "${setupName(filename)}".`);
  }
  // The file decides, so a copy never shares the ID of the setup it came from.
  const old = previous === undefined ? undefined : JSON.parse(await fs.readFile(path.join(dir, previous), 'utf-8')) as StrategistSessionConfig;
  const id = usableId(old?.id) ?? randomUUID();
  const { id: _id, ...content } = saved;

  // Write the whole file before touching the old one, so a full disk cannot lose the setup.
  const file = path.join(dir, filename);
  const draft = `${file}.tmp`;
  let moved = false;
  try {
    // The ID comes first, so a file that was cut short still says whose it is.
    await fs.writeFile(draft, JSON.stringify({ id, ...content }, null, 2), 'utf-8');
    // Moving the old file also covers a change of case, which writing and deleting would lose.
    if (renamed) {
      await fs.rename(path.join(dir, previous), file);
      moved = true;
    }
    await fs.rename(draft, file);
  } catch (error) {
    if (moved) {
      await fs.rename(file, path.join(dir, previous!))
        .catch(undo => logger.error(`Could not give ${filename} its old name ${previous} back: ${errorMessage(undo)}`));
    }
    await fs.rm(draft, { force: true }).catch(() => {});
    throw error;
  }
  if (renamed) await moveRecords(dir, setupName(previous), saved.name);
  return { filename, path: file };
}

/**
 * Delete a saved setup and its seating record, so a new setup with the name starts its own cycle.
 * Its games stay and no longer find it.
 *
 * @returns the deleted file name
 * @throws {SetupError} when there is no such setup
 */
export function deleteSetup(name: string): Promise<string> {
  return inOrder(() => removeSetupFile(name));
}

/** The work of {@link deleteSetup}, once no other change is in progress. */
async function removeSetupFile(name: string): Promise<string> {
  const filename = configFileName(name);
  const file = path.join(getConfigsDir(), filename);
  const exists = !isRecordFile(filename) && await fs.access(file).then(() => true, () => false);
  if (!exists) throw new SetupError(404, `Config file not found: ${filename}`);
  await fs.unlink(file);
  await fs.rm(path.join(getConfigsDir(), `${setupName(filename)}.seating.json`), { force: true })
    .catch(error => logger.warn(`Could not delete the seating record of ${name}: ${errorMessage(error)}`));
  await updateLastPlayed(record => record.delete(setupName(filename)));
  return filename;
}
