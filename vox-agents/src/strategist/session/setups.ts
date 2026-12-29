/**
 * @module strategist/session/setups
 *
 * The saved setups: one session config file each in the configs directory, and one small record of
 * when each was last played.
 */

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
  /** The current version of the setup a game was played with, by its present or a former name. */
  find(name: string): Promise<StrategistSessionConfig | undefined>;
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

/** The names a setup had before, or none when the field is missing or damaged. */
function formerNamesOf(setup: StrategistSessionConfig): string[] {
  return Array.isArray(setup.formerNames) ? setup.formerNames : [];
}

/** Remove fields that belong to a launch or to the list before a config is run or saved. */
export function cleanSessionConfig(
  config: SessionConfig & Partial<Pick<SessionConfigEntry, 'filename' | 'updatedAt' | 'lastPlayed'>>,
): SessionConfig {
  const { gameMode: _gameMode, filename: _filename, updatedAt: _updatedAt, lastPlayed: _lastPlayed, ...cleaned } = config;
  return cleaned;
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

/** Load every saved setup, newest file first. A file that cannot be used is left out and named in the log. */
export async function loadSetups(): Promise<SessionConfigEntry[]> {
  const dir = getConfigsDir();
  const files = await fs.access(dir).then(() => fs.readdir(dir), () => []);
  const lastPlayed = new Map(Object.entries(await readLastPlayed()));
  const entries = await Promise.all(files
    .filter(file => file.endsWith('.json') && !isRecordFile(file))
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
          ...config, name, type: 'strategist', filename, updatedAt: stats.mtime.toISOString(),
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
   * Find a setup by name. A setup that has the name now wins over one that used to.
   * One whose file cannot be used throws, so it is not mistaken for a deleted one.
   */
  async find(name) {
    const setups = await loadSetups();
    let setup = setups.find(entry => entry.name === name);
    if (!setup) {
      const files: string[] = await fs.readdir(getConfigsDir()).catch(() => []);
      if (files.includes(configFileName(name))) throw new Error(`${configFileName(name)} is not a readable setup`);
      setup = setups.find(entry => formerNamesOf(entry).includes(name));
    }
    return setup && cleanSessionConfig(setup) as StrategistSessionConfig;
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
 * Save a session config under a name. `previousName` is the name of the setup being changed, whose
 * file must still exist and is renamed when the name differs. Without it the setup is new and never
 * replaces another.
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
  if (renamed) {
    const old = JSON.parse(await fs.readFile(path.join(dir, previous), 'utf-8')) as StrategistSessionConfig;
    saved.formerNames = [...new Set([...formerNamesOf(saved), ...formerNamesOf(old), setupName(previous)])].filter(former => former !== saved.name);
  }

  // Write the whole file before touching the old one, so a full disk cannot lose the setup.
  const file = path.join(dir, filename);
  const draft = `${file}.tmp`;
  let moved = false;
  try {
    await fs.writeFile(draft, JSON.stringify(saved, null, 2), 'utf-8');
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
