/**
 * Archive utility for backing up game saves and database files
 */

import fs from 'fs/promises';
import path from 'path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { getDocumentsPath } from '../../utils/config.js';
import { createLogger } from '../../utils/logger.js';
import {
  pathKey, publishArchiveAttempt, replaceSnapshot, snapshotDatabase, supersedeArchiveAttempt, type ArchivedDatabase, type HeldArchiveGuard,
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

/** Civilization V's per-user folder under Documents, shared with the standalone host. */
async function civ5UserFolder(): Promise<string> {
  return path.join(await getDocumentsPath(), 'My Games', 'Sid Meier\'s Civilization 5');
}

/** The modded single-player autosave folder, where the standalone host also writes its saves. */
async function autosaveFolder(): Promise<string> {
  return path.join(await civ5UserFolder(), 'ModdedSaves', 'single', 'auto');
}

/**
 * Find the newest save file in Civilization V's autosave directory
 */
async function findLatestSaveFile(prefix?: string): Promise<SaveFileInfo | null> {
  const savesPath = await autosaveFolder();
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
      if (prefix && (!file.startsWith(prefix) || !/^-(\d+|Victory)\.Civ5Save$/.test(file.slice(prefix.length)))) continue;
      if (file.endsWith('.Civ5Save')) {
        const filePath = path.join(savesPath, file);
        const stats = await fs.stat(filePath);
        if (!stats.isFile() || !stats.size) continue;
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
  recordingSettings?: Record<string, string>,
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
    const args = [scriptPath, resolvedSourceRoot, resolvedRawRoot];
    if (recordingSettings) args.push(JSON.stringify(recordingSettings));
    await execFileAsync(process.execPath, args, {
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
  /** The verified host for an ordinary headless archive. */
  hostPrefix?: string;
  /** Settings reported by the game, when available. */
  recordingSettings?: Record<string, string>;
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

/**
 * What a standalone host asked to keep from its game, read live from its `host.lua` probe. Only a
 * host whose session config has `retention` sets these.
 */
export interface HostRetention {
  /** The host's unique save prefix, such as `VD-<uuid>`. */
  prefix: string;
  /** `final` copies the host's victory save; `none` copies no save. */
  saves: 'final' | 'none';
  /** Whether the host enabled DLL capture and wants its recording packaged. */
  rlRecording: boolean;
}

/** What one archive attempt for a retained game copied into its own local folder. */
export interface RetainedArchiveResult {
  /** The attempt's folder beside the working game database. */
  folder?: string;
  /** Whether every copy the host asked for succeeded, before the store's final refresh. */
  complete: boolean;
  /** The copy of the host's victory save. */
  save?: string;
  /** The game database and its copy, when the copy succeeded. */
  database?: ArchivedDatabase;
  /** Seat telemetry databases and their copies, for copies that succeeded and may be cleaned up. */
  telemetry: ArchivedDatabase[];
  /** The attempt ID that the database and seat cleanup must match. */
  attemptId?: string;
  /** The packaged recording, `<gameId>.zip`. */
  recording?: string;
}

/** The Vox Agents telemetry folder, next to the MCP server's working folder. */
export function defaultTelemetryRoot(): string {
  if (process.env.VD_INSTANCE_DIR) return path.join(process.env.VD_INSTANCE_DIR, 'telemetry');
  return path.resolve('..', 'vox-agents', 'telemetry');
}

/** The standalone host uses a private Documents folder for isolated runs, or the installer-selected folder on ordinary Windows launches. */
async function standaloneUserFolder(): Promise<string> {
  if (process.env.VD_ISOLATED_RUN_DIR || process.env.VD_INSTANCE_DIR) return civ5UserFolder();
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    const settings = path.join(process.env.LOCALAPPDATA, 'Vox Populi 64-bit patch', 'installer-folders.txt');
    try {
      const contents = await fs.readFile(settings, 'utf8');
      const userDir = contents.match(/^mygames\t(.+)$/m)?.[1]?.trim();
      if (userDir) return userDir;
    } catch (error) {
      logger.debug(`Could not read standalone user folder: ${String(error)}`);
    }
  }
  return civ5UserFolder();
}

/** The root the DLL writes recordings under: `VOX_RL_CAPTURE_ROOT`, as the standalone host passes it, or its default. */
async function captureRoot(): Promise<string> {
  const root = process.env.VOX_RL_CAPTURE_ROOT;
  return root ? path.resolve(root) : path.join(await standaloneUserFolder(), 'VoxDeorumRL');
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
 * `.telepathist.db`, replace their earlier copy as before and are never cleaned up; `seatsOnly`
 * leaves them out.
 */
async function archiveTelemetry(gameId: string, telemetryRoot: string, archivePath: string, seatsOnly = false): Promise<{ seats: ArchivedDatabase[]; complete: boolean }> {
  const seats: ArchivedDatabase[] = [];
  let complete = true;
  try {
    await fs.access(telemetryRoot);
  } catch {
    logger.error(`Telemetry directory not found or inaccessible: ${telemetryRoot}`);
    return { seats, complete: false };
  }

  const files = await fs.readdir(telemetryRoot, { recursive: true });
  const seatName = new RegExp(`^${escapeRegExp(gameId)}-player-\\d+\\.db$`);
  // Group by archive destination first, so two strategist folders cannot overwrite each other.
  const byDestination = new Map<string, string[]>();
  for (const file of files) {
    const name = path.basename(file);
    if (!name.startsWith(gameId) || !name.endsWith('.db')) continue;
    if (process.env.VD_INSTANCE_DIR && !/^(?:-(?:[^-]+-)?\d+)?(?:\.telepathist)?\.db$/.test(name.slice(gameId.length))) continue;
    if (seatsOnly && !seatName.test(name)) continue;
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
      complete = false;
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
      complete = false;
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        logger.warn(`Telemetry archive ${dest} already exists; it is kept and ${source} is not deleted`);
      } else {
        logger.warn(`Could not copy telemetry file: ${source}`, error);
      }
    }
  }
  if (copied > 0) logger.info(`Archived ${copied} telemetry files`);
  else logger.warn(`No telemetry files archived for game ID: ${gameId}`);
  return { seats, complete };
}

/** Take the attempt's archive guard, unless its caller already took it or tried. */
async function attemptGuard(attempt: Omit<ArchiveAttempt, 'experiment'>, telemetryRoot: string): Promise<HeldArchiveGuard> {
  return attempt.guardHeld === undefined
    ? await supersedeArchiveAttempt(telemetryRoot, attempt.gameId, attempt.guardTimeoutMs)
    : { held: attempt.guardHeld, release: async () => undefined };
}

/** Where one attempt copies a game's databases and recording. */
interface GameFileCopy {
  gameId: string;
  databasePath: string;
  /** Settings reported by the game, when available. */
  recordingSettings?: Record<string, string>;
  telemetryRoot: string;
  archivePath: string;
  /** Whether the attempt holds the game's archive guard; telemetry is copied only then. */
  guardHeld: boolean;
  /** The game's capture folder to package, if any. */
  captureSource?: () => Promise<string>;
  /** Copy only the game's seat telemetry databases. */
  seatsOnly?: boolean;
}

/** What copying a game's databases and recording produced. Only copies that succeeded are listed. */
interface CopiedGameFiles {
  database?: ArchivedDatabase;
  telemetry: ArchivedDatabase[];
  /** Whether all matching telemetry files were copied under the guard. */
  telemetryCopied: boolean;
  /** The published recording package. */
  recording?: string;
}

/**
 * Copy the game database, the game's telemetry and, when a capture folder is given, its finalized
 * recording into the archive folder.
 * A failed copy is logged and left out of the result.
 */
async function copyGameFiles(copy: GameFileCopy): Promise<CopiedGameFiles> {
  const { gameId, telemetryRoot, archivePath } = copy;

  // Copy the database file
  let database: ArchivedDatabase | undefined;
  const dbSource = path.resolve(copy.databasePath);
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
  let telemetryCopied = false;
  if (copy.guardHeld) {
    try {
      const result = await archiveTelemetry(gameId, telemetryRoot, archivePath, copy.seatsOnly);
      telemetry = result.seats;
      telemetryCopied = result.complete;
    } catch (error) {
      logger.error(`Could not archive telemetry for game ${gameId}:`, error);
    }
  } else {
    logger.warn(`Skipping telemetry archive for game ${gameId}: its archive guard is taken`);
  }

  // Publish the finalized DLL recording through the recording archive script,
  // which also clears the game's capture folder once the package is published.
  let recording: string | undefined;
  if (copy.captureSource) {
    try {
      const rawPackage = await archiveRawCaptureRecording(gameId, await copy.captureSource(), archivePath, copy.recordingSettings);
      if (rawPackage.status === 'ok') {
        recording = path.join(archivePath, `${gameId}.zip`);
        logger.info(`Raw capture package archived for game ${gameId}`);
      } else if (rawPackage.status === 'failed') {
        logger.warn(`Failed to archive raw capture package for game ${gameId}: ${rawPackage.detail ?? 'unknown error'}`);
      }
    } catch (error) {
      logger.warn('Capture recording archival failed unexpectedly:', error);
    }
  }

  return { database, telemetry, telemetryCopied, recording };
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
  const guard = await attemptGuard(attempt, telemetryRoot);
  let saveDest: string | undefined;
  try {
    // Find the latest save file, only while this game is still the live one
    if (attempt.isLiveGame && !await attempt.isLiveGame()) {
      logger.error(`Game ${gameId} is no longer loaded in Civ V; its autosave cannot be identified, so the archive fails`);
      return null;
    }
    const latestSave = await findLatestSaveFile(attempt.hostPrefix);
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

    const copies = await copyGameFiles({
      gameId, databasePath: attempt.databasePath, telemetryRoot, archivePath,
      guardHeld: guard.held,
      recordingSettings: attempt.recordingSettings,
      captureSource: async () => process.env.VD_INSTANCE_DIR && attempt.hostPrefix
        ? path.join(await captureRoot(), attempt.hostPrefix, gameId)
        : path.join(await civ5UserFolder(), 'VoxDeorumRL', gameId),
    });
    const { database } = copies;
    let { telemetry } = copies;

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

/**
 * Archive an opted-in standalone game into its own local attempt folder. Every requested copy
 * must succeed; a missing victory save never falls back to another save or prevents the other
 * copies. The session checks the expected seats and finishes their snapshots separately.
 */
export async function archiveRetainedGameData(
  attempt: Omit<ArchiveAttempt, 'experiment'>,
  retention: HostRetention,
): Promise<RetainedArchiveResult> {
  const { gameId, databasePath } = attempt;
  const telemetryRoot = attempt.telemetryRoot ?? defaultTelemetryRoot();
  const result: RetainedArchiveResult = { complete: false, telemetry: [] };
  const guard = await attemptGuard(attempt, telemetryRoot);
  try {
    if (attempt.isLiveGame && !await attempt.isLiveGame()) return result;
    const folder = path.join(path.dirname(path.resolve(databasePath)), `${gameId}-archive-${randomUUID()}`);
    await fs.mkdir(folder);
    result.folder = folder;

    if (retention.saves === 'final') {
      try {
        const source = path.join(await standaloneUserFolder(), 'ModdedSaves', 'single', 'auto', `${retention.prefix}-Victory.Civ5Save`);
        const dest = path.join(folder, `${gameId}_${Date.now()}.Civ5Save`);
        await fs.copyFile(source, dest);
        result.save = dest;
      } catch (error) {
        logger.warn(`Could not archive victory save for host ${retention.prefix}:`, error);
      }
    }
    const copies = await copyGameFiles({
      gameId, databasePath, telemetryRoot, archivePath: folder, guardHeld: guard.held,
      seatsOnly: true,
      recordingSettings: attempt.recordingSettings,
      captureSource: retention.rlRecording ? async () =>
        path.join(await captureRoot(), process.env.VD_INSTANCE_DIR ? retention.prefix : '', gameId) : undefined,
    });
    result.database = copies.database;
    result.recording = copies.recording;
    // Only a current, guarded attempt may grant cleanup permission, even for a partial archive.
    if ((attempt.isLiveGame && !await attempt.isLiveGame()) || !guard.held) return result;
    result.attemptId = await publishArchiveAttempt(telemetryRoot, gameId);
    result.telemetry = copies.telemetry;
    result.complete = !!copies.database && copies.telemetryCopied
      && (retention.saves === 'none' || !!result.save)
      && (!retention.rlRecording || !!result.recording);
  } catch (error) {
    logger.error(`Could not archive retained game ${gameId}:`, error);
  } finally {
    await guard.release();
  }
  return result;
}
