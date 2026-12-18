/**
 * Archive utility for backing up game saves and database files
 */

import fs from 'fs/promises';
import path from 'path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { getDocumentsPath } from '../../utils/config.js';
import { createLogger } from '../../utils/logger.js';
import {
  pathKey, publishArchiveAttempt, replaceSnapshot, snapshotDatabase, supersedeArchiveAttempt, type ArchivedDatabase,
} from './database-files.js';

export { snapshotDatabase } from './database-files.js';

const logger = createLogger('Archive');
const execFileAsync = promisify(execFile);

/**
 * Information about a save file
 */
interface SaveFileInfo {
  path: string;
  name: string;
  modifiedTime: Date;
}

/**
 * Find the newest save file in Civilization V's autosave directory
 */
async function findLatestSaveFile(): Promise<SaveFileInfo | null> {
  const documentsPath = await getDocumentsPath();
  const savesPath = path.join(documentsPath, 'My Games', 'Sid Meier\'s Civilization 5', 'ModdedSaves', 'single', 'auto');
  try {
    // Check if directory exists
    try {
      await fs.access(savesPath);
    } catch (error) {
      logger.warn(`save directory does not exist: ${savesPath}`);
      return null;
    }

    // Read all files in the directory
    const files = await fs.readdir(savesPath);

    // Keep the candidate with the newest modified time; the first entry wins a tie
    let latest: SaveFileInfo | null = null;
    for (const file of files) {
      if (file.endsWith('.Civ5Save')) {
        const filePath = path.join(savesPath, file);
        const stats = await fs.stat(filePath);
        if (!latest || stats.mtime.getTime() > latest.modifiedTime.getTime()) {
          latest = {
            path: filePath,
            name: file,
            modifiedTime: stats.mtime
          };
        }
      }
    }

    if (latest) {
      logger.info(`Found latest save file: ${latest.name}`);
      return latest;
    }

    logger.warn(`No save files found`);
    return null;
  } catch (error) {
    logger.error(`Error finding latest save file:`, error);
    return null;
  }
}

/**
 * Whether a path exists, with errors swallowed into a plain boolean.
 */
async function pathExists(target: string): Promise<boolean> {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Publish one finalized DLL recording through the recording archive script.
 * On success the published package is the canonical copy, so the game's
 * source capture folder is deleted. Absent or failed archives leave the
 * source alone, and a source-removal failure only logs a warning.
 */
async function archiveRawCaptureRecording(
  gameId: string,
  sourceRoot: string,
  rawRoot: string,
): Promise<{ status: 'ok' | 'absent' | 'failed'; detail?: string }> {
  const resolvedSourceRoot = path.resolve(sourceRoot);
  const resolvedRawRoot = path.resolve(rawRoot);
  if (!await pathExists(resolvedSourceRoot)) {
    logger.debug(`No capture recording for raw package ${gameId}`);
    return { status: 'absent' };
  }

  try {
    await fs.mkdir(resolvedRawRoot, { recursive: true });
    const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../');
    const scriptPath = path.join(repositoryRoot, 'scripts', 'maintenance', 'archive-raw.mjs');
    await execFileAsync(process.execPath, [scriptPath, resolvedSourceRoot, resolvedRawRoot], {
      cwd: repositoryRoot,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    return { status: 'failed', detail: String(error) };
  }

  // Move the source aside first so a deletion that stops partway cannot leave an
  // incomplete recording under the game ID for a later archive run to package.
  const removingRoot = path.join(path.dirname(resolvedSourceRoot), `.${gameId}.${Date.now()}.removing`);
  try {
    await fs.rename(resolvedSourceRoot, removingRoot);
    await fs.rm(removingRoot, { recursive: true, force: true });
    logger.debug(`Removed capture source folder for raw package ${gameId}`);
  } catch (error) {
    logger.warn(`Failed to remove capture source folder for game ${gameId}: ${String(error)}`);
  }
  return { status: 'ok' };
}

/** The game whose data an archive attempt copies, captured by the store that owns it. */
export interface ArchiveAttempt {
  gameId: string;
  /** The archive folder name under `archive/`. */
  experiment: string;
  /** The absolute path of the open game database. */
  databasePath: string;
  /** The shared Vox Agents telemetry folder. Defaults to {@link defaultTelemetryRoot}. */
  telemetryRoot?: string;
  /** How long to wait for the telemetry archive guard. */
  guardTimeoutMs?: number;
  /**
   * Whether the caller already took the game's archive guard and removed the earlier attempt ID
   * (true), tried and could not (false), or leaves that to this attempt (unset).
   */
  guardHeld?: boolean;
  /**
   * Whether the game being archived is still the one loaded in Civ V. Checked before the latest
   * autosave is chosen and again after it is copied; when it fails the attempt fails, so another
   * game's autosave never stands in for this one.
   */
  isLiveGame?: () => Promise<boolean>;
}

/** What one successful archive attempt copied. Only copies that succeeded are listed. */
export interface ArchiveResult {
  savePath: string;
  /** The game database and its copy, when the copy succeeded. */
  database?: ArchivedDatabase;
  /** Seat telemetry databases and their copies, for copies that succeeded and may be cleaned up. */
  telemetry: ArchivedDatabase[];
  /** The attempt ID that seat cleanup must match, published when `telemetry` is not empty. */
  attemptId?: string;
}

/** The Vox Agents telemetry folder, next to the MCP server's working folder. */
export function defaultTelemetryRoot(): string {
  return path.resolve('..', 'vox-agents', 'telemetry');
}

/** Escape a string for use inside a regular expression. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Seat telemetry database names, `<gameId>-player-<N>.db`, of any game. */
const seatShaped = /-player-\d+\.db$/;

/**
 * Copy the game's telemetry databases into the archive folder. Seat databases are published
 * exclusively: files from different strategist folders that would land on the same archive name are
 * skipped and kept, and an existing archive copy is never overwritten. Returns the copies of this
 * game's exact seat files, which their owners may clean up. Other files, such as a
 * `.telepathist.db`, replace their earlier copy as before and are never cleaned up.
 */
async function archiveTelemetry(gameId: string, telemetryRoot: string, archivePath: string): Promise<ArchivedDatabase[]> {
  const seats: ArchivedDatabase[] = [];
  try {
    await fs.access(telemetryRoot);
  } catch {
    logger.error(`Telemetry directory not found or inaccessible: ${telemetryRoot}`);
    return seats;
  }

  const files = await fs.readdir(telemetryRoot, { recursive: true });
  const seatName = new RegExp(`^${escapeRegExp(gameId)}-player-\\d+\\.db$`);
  // Group by archive destination first, so two strategist folders cannot overwrite each other.
  const byDestination = new Map<string, string[]>();
  for (const file of files) {
    const name = path.basename(file);
    if (!name.startsWith(gameId) || !name.endsWith('.db')) continue;
    const key = pathKey(path.join(archivePath, name));
    byDestination.set(key, [...byDestination.get(key) ?? [], path.join(telemetryRoot, file)]);
  }

  let copied = 0;
  for (const sources of byDestination.values()) {
    if (!seatShaped.test(path.basename(sources[0]))) {
      for (const file of sources) {
        const source = path.resolve(file);
        try {
          await replaceSnapshot(source, path.resolve(archivePath, path.basename(source)));
          copied++;
          logger.info(`Archived telemetry file: ${source}`);
        } catch (error) {
          logger.warn(`Could not copy telemetry file: ${source}`, error);
        }
      }
      continue;
    }
    if (sources.length > 1) {
      logger.warn(`Skipping telemetry files that share one archive name; all are kept: ${sources.join(', ')}`);
      continue;
    }
    const source = path.resolve(sources[0]);
    const dest = path.resolve(archivePath, path.basename(source));
    try {
      await snapshotDatabase(source, dest);
      copied++;
      logger.info(`Archived telemetry file: ${source}`);
      if (seatName.test(path.basename(source))) seats.push({ source, archive: dest });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        logger.warn(`Telemetry archive ${dest} already exists; it is kept and ${source} is not deleted`);
      } else {
        logger.warn(`Could not copy telemetry file: ${source}`, error);
      }
    }
  }
  if (copied > 0) logger.info(`Archived ${copied} telemetry files`);
  else logger.warn(`No telemetry files archived for game ID: ${gameId}`);
  return seats;
}

/**
 * Archive the latest game save, game database, telemetry, and capture recording to an experiment
 * folder. The attempt holds the game's archive guard in the shared telemetry folder throughout, so
 * Vox Agents cannot clean up a seat while it is copied, and replaces the game's attempt ID: a new
 * ID only when seat copies succeeded. Returns null when the attempt failed; then nothing may be
 * deleted.
 */
export async function archiveGameData(attempt: ArchiveAttempt): Promise<ArchiveResult | null> {
  const { gameId, experiment } = attempt;
  const telemetryRoot = attempt.telemetryRoot ?? defaultTelemetryRoot();
  if (!gameId) {
    logger.error('No game ID available');
    return null;
  }
  const guard = attempt.guardHeld === undefined
    ? await supersedeArchiveAttempt(telemetryRoot, gameId, attempt.guardTimeoutMs)
    : { held: attempt.guardHeld, release: async () => undefined };
  let saveDest: string | undefined;
  try {
    // Find the latest save file, only while this game is still the live one
    if (attempt.isLiveGame && !await attempt.isLiveGame()) {
      logger.error(`Game ${gameId} is no longer loaded in Civ V; its autosave cannot be identified, so the archive fails`);
      return null;
    }
    const latestSave = await findLatestSaveFile();
    if (!latestSave) {
      logger.error('No save file found to archive');
      return null;
    }

    // Create the archive directory
    const archivePath = path.resolve('archive', experiment);
    await fs.mkdir(archivePath, { recursive: true });
    logger.info(`Created archive directory: ${archivePath}`);

    // Copy the save file
    const saveFileName = `${gameId}_${Date.now()}.Civ5Save`;
    saveDest = path.join(archivePath, saveFileName);
    await fs.copyFile(latestSave.path, saveDest);
    if (attempt.isLiveGame && !await attempt.isLiveGame()) {
      logger.error(`Game ${gameId} stopped being the live game while its autosave was copied, so the archive fails`);
      await fs.rm(saveDest, { force: true });
      return null;
    }
    logger.info(`Archived save file: ${saveFileName}`);

    // Copy the database file
    let database: ArchivedDatabase | undefined;
    const dbSource = path.resolve(attempt.databasePath);
    const dbDest = path.join(archivePath, `${gameId}_${Date.now()}.db`);
    try {
      await snapshotDatabase(dbSource, dbDest);
      database = { source: dbSource, archive: dbDest };
      logger.info(`Archived database file: ${dbDest}`);
    } catch (error) {
      logger.warn(`Database file not found or could not be copied: ${dbSource}`, error);
    }

    // Copy telemetry only under the guard, so a seat cleanup never runs during the copy.
    let telemetry: ArchivedDatabase[] = [];
    if (guard.held) {
      try {
        telemetry = await archiveTelemetry(gameId, telemetryRoot, archivePath);
      } catch (error) {
        logger.error(`Could not archive telemetry for game ${gameId}:`, error);
      }
    } else {
      logger.warn(`Skipping telemetry archive for game ${gameId}: its archive guard is taken`);
    }

    // Publish the finalized DLL recording through the recording archive script,
    // which also clears the game's capture folder once the package is published.
    try {
      const documentsPath = await getDocumentsPath();
      const sourceRoot = path.join(documentsPath, 'My Games', 'Sid Meier\'s Civilization 5', 'VoxDeorumRL', gameId);
      const rawPackage = await archiveRawCaptureRecording(gameId, sourceRoot, archivePath);
      if (rawPackage.status === 'ok') {
        logger.info(`Raw capture package archived for game ${gameId}`);
      } else if (rawPackage.status === 'failed') {
        logger.warn(`Failed to archive raw capture package for game ${gameId}: ${rawPackage.detail ?? 'unknown error'}`);
      }
    } catch (error) {
      logger.warn('Capture recording archival failed unexpectedly:', error);
    }

    let attemptId: string | undefined;
    if (telemetry.length > 0) {
      try {
        attemptId = await publishArchiveAttempt(telemetryRoot, gameId);
      } catch (error) {
        logger.warn(`Could not publish the archive attempt for game ${gameId}; telemetry files are kept: ${String(error)}`);
        telemetry = [];
      }
    }

    logger.info(`Successfully archived game data for experiment: ${experiment}`);
    return { savePath: saveDest, database, telemetry, attemptId };
  } catch (error) {
    logger.error('Error archiving game data:', error);
    return null;
  } finally {
    await guard.release();
  }
}
