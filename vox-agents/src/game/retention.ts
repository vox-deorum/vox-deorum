/**
 * @module game/retention
 *
 * The optional `retention` section of a headless autoplay config: what each finished game keeps.
 * This module checks the section, checks MCP's report of the game's local archive, and publishes
 * the selected files with the game's summary into the config's archive folder.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { cp, copyFile, mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import type { RetentionConfig, StrategistSessionConfig } from '../types/config.js';
import type { ArchivedDatabase } from '../agents/telemetry/archive-cleanup.js';
import { errorMessage } from '../utils/errors.js';
import type { SeatingStateManager } from './seating/state.js';
import type { SeatingClaim } from './seating/types.js';
import { createLogger } from '../utils/logger.js';
import { copiedRunFiles } from './instance.js';

const logger = createLogger('retention');

export { copiedRunFiles };

/** A retention section with every default filled in. */
export type ResolvedRetention = Required<RetentionConfig>;

/** What `"retention": {}` keeps: the summary and the final save. */
export const retentionDefaults: ResolvedRetention = {
  gameDatabase: false, seatTelemetry: false, rlRecording: false, saves: 'final', logs: false,
};

/** Named workers without retention still need a complete private archive, without RL capture. */
export function fullArchiveRetention(): ResolvedRetention {
  return { ...retentionDefaults, gameDatabase: true, seatTelemetry: true };
}

/**
 * Fill in the defaults of a config's retention section.
 *
 * @throws naming the field, for a value that is not an object, an unknown field or a wrong value
 */
export function resolveRetention(value: unknown): ResolvedRetention {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('retention must be an object, such as {}');
  }
  const resolved = { ...retentionDefaults };
  for (const [key, setting] of Object.entries(value)) {
    if (key === 'saves') {
      if (setting !== 'final' && setting !== 'none') throw new Error('retention.saves must be "final" or "none"');
      resolved.saves = setting;
    } else if (key === 'logs') {
      if (typeof setting !== 'boolean' && setting !== 'dll') throw new Error('retention.logs must be true, false or "dll"');
      resolved.logs = setting;
    } else if (key === 'gameDatabase' || key === 'seatTelemetry' || key === 'rlRecording') {
      if (typeof setting !== 'boolean') throw new Error(`retention.${key} must be true or false`);
      resolved[key] = setting;
    } else {
      throw new Error(`retention.${key} is unknown; use gameDatabase, seatTelemetry, rlRecording, saves or logs`);
    }
  }
  return resolved;
}

/** Explain why a config's retention section cannot run on this host, or undefined when it can. */
export function retentionProblem(config: Pick<StrategistSessionConfig, 'retention'>, headless: boolean): string | undefined {
  if (config.retention === undefined) return undefined;
  if (!headless) {
    return 'retention applies only to headless autoplay. Run with --headless, or remove retention from the config.';
  }
  try {
    resolveRetention(config.retention);
  } catch (error) {
    return errorMessage(error);
  }
  return undefined;
}

/** MCP's report of a retained game's complete local archive, from its PlayerVictory notification. */
export interface RetainedArchive {
  gameID: string;
  /** The winning player. */
  winner: number;
  /** The victory turn. */
  turn: number;
  /** The victory type's numeric ID. */
  victoryType: number;
  /** The private attempt folder holding every copy below. */
  folder: string;
  /** The final game database snapshot. */
  database: string;
  /** The victory save copy, when saves are `final`. */
  save?: string;
  /** The recording ZIP, when recording is on. */
  recording?: string;
  attemptId: string;
  telemetry: ArchivedDatabase[];
}

/** The PlayerVictory fields this module reads. */
interface VictoryNotification {
  playerID: number;
  turn: number;
  data?: Record<string, unknown>;
}

/**
 * Check that a PlayerVictory notification reports a complete archive of this host's game with
 * every copy the retention asks for. A missing or false result is never a success.
 *
 * @returns the archive, or the reason it cannot be published
 */
export function checkRetainedArchive(
  params: VictoryNotification,
  expected: { gameID?: string; prefix: string; retention: ResolvedRetention },
): RetainedArchive | string {
  const data = params.data ?? {};
  const text = (key: string) => typeof data[key] === 'string' ? data[key] as string : undefined;
  if (data.gameID !== expected.gameID) return `the victory names game ${String(data.gameID)}, not ${expected.gameID}`;
  if (data.hostPrefix !== expected.prefix) return `the victory came from host ${String(data.hostPrefix)}, not ${expected.prefix}`;
  if (data.archiveSucceeded !== true) return 'MCP reported that the archive did not complete';
  const folder = text('archiveFolder');
  const database = text('databasePath');
  const attemptId = text('attemptId');
  if (!folder || !database || !attemptId) return 'the archive result lacks its folder, game database or attempt';
  const save = text('savePath');
  if (expected.retention.saves === 'final' && !save) return 'the archive result lacks the victory save';
  const recording = text('recordingPath');
  if (expected.retention.rlRecording && !recording) return 'the archive result lacks the RL recording';
  const telemetry = Array.isArray(data.archivedTelemetry)
    ? data.archivedTelemetry.filter((entry): entry is ArchivedDatabase =>
      typeof entry?.source === 'string' && typeof entry?.archive === 'string')
    : [];
  return {
    gameID: expected.gameID!, winner: params.playerID, turn: params.turn,
    victoryType: Number(data.victoryType), folder, database, save, recording, attemptId, telemetry,
  };
}

/** The files of one finished game ready to publish. */
export interface GamePublication {
  archive: RetainedArchive;
  retention: ResolvedRetention;
  /** Final snapshots of the game's seat telemetry databases. */
  seats: string[];
  /** The game server's run folders. Copied assets and caches are never published from them. */
  runDirs: string[];
  /** The game's summary, written last as `<gameID>.json` when retention is configured. */
  summary?: unknown;
  /** Where the recording goes instead of the destination, when the host has a recordings folder. */
  recordingsDir?: string;
}

/** A file selection and its destination (a staging folder for named experiments). */
export interface Publication extends GamePublication {
  destination: string;
}

/** A recording that could not be installed in the recordings folder. */
export class RecordingPublicationError extends Error {}

/** The SHA-256 of a file, read in chunks. */
async function fileHash(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Install a game's recording as `<gameID>.zip` in the recordings folder. The bytes land under a
 * `.partial` name, which readers of the folder ignore, and are renamed into place once flushed.
 * Publishing the same recording again succeeds. A different file under that name stays as it is.
 *
 * @throws {@link RecordingPublicationError} naming the file and cause
 */
export async function publishRecording(source: string, folder: string, gameID: string): Promise<void> {
  const target = join(folder, `${gameID}.zip`);
  const partial = `${target}.partial`;
  try {
    const existing = await stat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (existing) {
      if (existing.size === (await stat(source)).size && await fileHash(target) === await fileHash(source)) return;
      throw new Error('a different file already has that name');
    }
    try {
      await copyFile(source, partial);
      const handle = await open(partial, 'r+');
      try {
        await handle.sync();
      } finally {
        await handle.close();
      }
      // A game ID belongs to one launch on one worker, so nothing else claims the name meanwhile.
      await rename(partial, target);
    } catch (error) {
      await rm(partial, { force: true }).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    throw new RecordingPublicationError(`Could not publish the recording ${target}: ${errorMessage(error)}`);
  }
}

/**
 * Copy the selected files into the destination, keeping their archive names, then write the
 * summary if present by renaming a temporary file. Logs go under `<gameID>-logs/<run folder>`.
 * With a recordings folder, the recording goes there instead, just before the summary.
 * A target that already exists stops the publication before anything is written. On failure the
 * files copied so far are removed again and the error is thrown; the local copies stay where they
 * are. An installed recording is complete and stays.
 */
export async function publishRetainedGame(publication: Publication): Promise<void> {
  const { archive, retention, destination } = publication;
  const files: string[] = [];
  if (retention.gameDatabase) files.push(archive.database);
  if (retention.seatTelemetry) files.push(...publication.seats);
  if (retention.saves === 'final') files.push(archive.save!);
  const recordingsDir = retention.rlRecording ? publication.recordingsDir : undefined;
  if (retention.rlRecording && !recordingsDir) files.push(archive.recording!);

  const summaryPath = join(destination, `${archive.gameID}.json`);
  const temporary = `${summaryPath}.tmp`;
  const logs = join(destination, `${archive.gameID}-logs`);
  const published: string[] = [];
  try {
    // A game database that MCP reported but cannot be read cannot hold the summary's results either.
    await stat(archive.database);
    // Never replace a published file, so a rollback only ever removes what this call wrote.
    const copies = files.map(file => [file, join(destination, basename(file))] as const);
    for (const target of [...copies.map(([, target]) => target), ...(publication.summary !== undefined ? [summaryPath] : []), ...(retention.logs ? [logs] : [])]) {
      if (await stat(target).then(() => true, () => false)) throw new Error(`${target} already exists`);
    }
    await mkdir(destination, { recursive: true });
    for (const [file, target] of copies) {
      published.push(target);
      await copyFile(file, target);
    }
    if (retention.logs) {
      published.push(logs);
      for (const run of publication.runDirs) {
        // Copied assets that a locked file kept through pruning still stay out of the logs.
        await cp(run, join(logs, basename(run)), {
          recursive: true, filter: source => !copiedRunFiles.test(relative(run, source)),
        });
      }
    }
    if (recordingsDir) await publishRecording(archive.recording!, recordingsDir, archive.gameID);
    if (publication.summary !== undefined) {
      published.push(temporary);
      await writeFile(temporary, JSON.stringify(publication.summary, null, 2) + '\n');
      await rename(temporary, summaryPath);
    }
  } catch (error) {
    for (const target of published) await rm(target, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

/**
 * Stage only the selected publication using the manager's attempt-specific folder, then let
 * the manager check ownership and move the files under the shared lock. The summary or
 * game database goes last so a later worker can recognize a complete publication.
 */
export async function publishClaimedGame(
  publication: GamePublication,
  manager: Pick<SeatingStateManager, 'stagingDir' | 'publishGame'>,
  claim: SeatingClaim,
): Promise<boolean> {
  const destination = manager.stagingDir(claim);
  await mkdir(dirname(destination), { recursive: true });
  await mkdir(destination);
  try {
    await publishRetainedGame({ ...publication, destination });
    const { gameID, database } = publication.archive;
    const last = publication.summary === undefined ? basename(database) : `${gameID}.json`;
    return await manager.publishGame(claim, gameID, last);
  } finally {
    await rm(destination, { recursive: true, force: true }).catch(error => {
      logger.warn(`Could not remove staging folder ${destination}: ${errorMessage(error)}`);
    });
  }
}

/** Remove a retained game's private attempt folder, but only one MCP named for this game. */
export async function discardAttemptFolder(archive: RetainedArchive): Promise<void> {
  if (!basename(archive.folder).startsWith(`${archive.gameID}-archive-`)) {
    throw new Error(`${archive.folder} is not an archive attempt folder of game ${archive.gameID}`);
  }
  await rm(archive.folder, { recursive: true, force: true, maxRetries: 3 });
}
