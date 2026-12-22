/**
 * SQLite file steps shared by the archive and the stores that own working databases: closed
 * snapshots, exclusive publication into the archive, and the refresh-then-delete step an owner runs
 * after it closes a database whose archive succeeded. Vox Agents keeps the same steps in
 * vox-agents/src/agents/telemetry/archive-cleanup.ts, and both use the same guard and attempt files
 * in the shared telemetry folder, and the same lease and removal files beside each database.
 */

import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('DatabaseFiles');

/** A working database and the archive copy that holds its contents. */
export interface ArchivedDatabase {
  source: string;
  archive: string;
}

/** The SQLite companion files that can sit next to a database. */
const sidecarSuffixes = ['-wal', '-shm'];

/** A key that compares two paths to the same file: absolute, case folded on Windows. */
export function pathKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Remove a file and its SQLite companions, ignoring the ones that are absent. */
async function removeTemporary(file: string): Promise<void> {
  for (const suffix of ['', '-journal', ...sidecarSuffixes]) {
    await fsp.rm(file + suffix, { force: true }).catch(() => undefined);
  }
}

/**
 * Copy an existing SQLite database into a new temporary file next to `dest`, through SQLite's
 * backup so rows still in the source's write-ahead log are included. The copy is switched to the
 * DELETE journal and closed, so it is one self-contained file. Returns the temporary path; on any
 * failure the temporary files are removed and the error is thrown.
 */
export async function snapshotToTemporary(source: string, dest: string): Promise<string> {
  // Leave room for SQLite journal suffixes under long Windows checkout paths.
  const temporary = path.join(path.dirname(dest), `${randomUUID()}.tmp`);
  try {
    const db = new Database(source, { readonly: true, fileMustExist: true });
    try {
      await db.backup(temporary);
    } finally {
      db.close();
    }
    const copy = new Database(temporary, { fileMustExist: true });
    try {
      const mode = copy.pragma('journal_mode = DELETE', { simple: true });
      if (String(mode).toLowerCase() !== 'delete') throw new Error(`Snapshot kept journal mode ${String(mode)}`);
    } finally {
      copy.close();
    }
    return temporary;
  } catch (error) {
    await removeTemporary(temporary);
    throw error;
  }
}

/**
 * Copy a SQLite database into one closed, self-contained file at `dest`. Publication is exclusive:
 * when `dest` already exists the copy fails with EEXIST and the existing file stays untouched.
 */
export async function snapshotDatabase(source: string, dest: string): Promise<void> {
  const temporary = await snapshotToTemporary(source, dest);
  try {
    await fsp.copyFile(temporary, dest, fs.constants.COPYFILE_EXCL);
  } finally {
    await removeTemporary(temporary);
  }
}

/** Copy a SQLite database into one closed, self-contained file at `dest`, replacing any earlier copy. */
export async function replaceSnapshot(source: string, dest: string): Promise<void> {
  const temporary = await snapshotToTemporary(source, dest);
  try {
    await fsp.rename(temporary, dest);
  } finally {
    await removeTemporary(temporary);
  }
}

/**
 * Lease files beside a database, `<file>.vd-open-<pid>-<id>`, one per connection Vox Agents opens
 * through its SQLite helpers or workspace store, in any of its processes. A database with a lease
 * of a running process is never deleted.
 */
const leaseInfix = '.vd-open-';
/** The marker `<file>.vd-removing` exists only while a cleanup replaces the archive copy and deletes the file. */
const removalSuffix = '.vd-removing';

/** The process that wrote a lease or removal marker. */
interface Holder {
  pid: number;
  host: string;
}

/** Compare file names as the platform does. */
function fold(name: string): string {
  return process.platform === 'win32' ? name.toLowerCase() : name;
}

/** Read the holder recorded in a lease or marker; undefined when the file is gone. */
function readHolder(file: string): Holder | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    return { pid: -1, host: '' };
  }
  try {
    const holder = JSON.parse(text) as Holder;
    return typeof holder.pid === 'number' && typeof holder.host === 'string' ? holder : { pid: -1, host: '' };
  } catch {
    // Still being written, or damaged: counted as live.
    return { pid: -1, host: '' };
  }
}

/**
 * Whether a holder may still be running. Only a process on this host that no longer exists is
 * known to be gone; another host, such as another container sharing the folder, always counts.
 */
function holderAlive(holder: Holder): boolean {
  if (holder.host !== os.hostname() || holder.pid <= 0) return true;
  try {
    process.kill(holder.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Leases on `file` held by processes that may still be running. A lease left by a process on this
 * host that has exited is removed. An unreadable folder counts as a holder.
 */
function liveLeases(file: string): string[] {
  const folder = path.dirname(path.resolve(file));
  const prefix = fold(path.basename(file) + leaseInfix);
  let names: string[];
  try {
    names = fs.readdirSync(folder).filter(name => fold(name).startsWith(prefix));
  } catch (error) {
    return [`${folder} (${String(error)})`];
  }
  const live: string[] = [];
  for (const name of names) {
    const lease = path.join(folder, name);
    const holder = readHolder(lease);
    if (!holder) continue;
    if (holderAlive(holder)) {
      live.push(lease);
      continue;
    }
    try {
      fs.rmSync(lease, { force: true });
      logger.info(`Removed lease ${lease} left by process ${holder.pid}, which has exited`);
    } catch {
      live.push(lease);
    }
  }
  return live;
}

/** Create the removal marker of `file`, replacing one left by an exited process. Returns false when it is taken. */
function claimRemoval(file: string): boolean {
  const marker = path.resolve(file) + removalSuffix;
  for (let tries = 0; tries < 2; tries++) {
    try {
      fs.writeFileSync(marker, JSON.stringify({ pid: process.pid, host: os.hostname() }), { flag: 'wx' });
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') return false;
    }
    const holder = readHolder(marker);
    if (holder && holderAlive(holder) && !(holder.pid === process.pid && holder.host === os.hostname())) return false;
    fs.rmSync(marker, { force: true });
  }
  return false;
}

/** Remove the removal marker of `file`. */
function releaseRemoval(file: string): void {
  const marker = path.resolve(file) + removalSuffix;
  try {
    fs.rmSync(marker, { force: true });
  } catch (error) {
    logger.error(`Could not remove ${marker}; opens of that path wait for it. Delete it: ${String(error)}`);
  }
}

/**
 * Replace the archive copy with the refreshed temporary copy and delete the source with its
 * companions, without yielding. The removal marker keeps new Vox Agents opens waiting, and the
 * leases are read after it is in place, so an open either shows up here or waits until the file is
 * gone. A lease, or a reason from `check`, keeps the source and the earlier copy. The main file
 * goes first, so a failed removal never strips the companions of a database that is still there.
 *
 * @returns true when the source main file was removed
 */
function commitRemoval(database: ArchivedDatabase, temporary: string, check?: () => string | undefined): boolean {
  const { source, archive } = database;
  if (!claimRemoval(source)) {
    logger.warn(`Keeping ${source}: another cleanup is deleting it, or ${source}${removalSuffix} was left behind`);
    return false;
  }
  try {
    const holders = liveLeases(source);
    const reason = holders.length > 0 ? `it is open in another Vox Deorum process (${holders.join(', ')})` : check?.();
    if (reason) {
      logger.warn(`Keeping ${source}: ${reason}`);
      return false;
    }
    try {
      fs.renameSync(temporary, archive);
    } catch (error) {
      logger.warn(`Keeping ${source}: could not replace its archive copy ${archive}: ${String(error)}`);
      return false;
    }
    try {
      fs.unlinkSync(source);
    } catch (error) {
      logger.warn(`Could not delete archived database ${source}; it and its companion files are kept: ${String(error)}`);
      return false;
    }
    for (const suffix of sidecarSuffixes) {
      try {
        fs.rmSync(source + suffix, { force: true });
      } catch (error) {
        logger.warn(`Deleted ${source} but could not delete ${source}${suffix}: ${String(error)}`);
      }
    }
    logger.info(`Deleted archived working database ${source}; its archive copy is ${archive}`);
    return true;
  } finally {
    releaseRemoval(source);
  }
}

/**
 * Delete a closed working database whose archive copy succeeded, after refreshing that copy with
 * whatever was written since the archive. A database another Vox Deorum process has open, or opens
 * while the copy is rebuilt, is kept. The copy is rebuilt into a temporary file first; if that
 * fails the source is kept and the earlier copy stays intact. `check` runs synchronously right
 * before the copy replaces the archive and the source is removed, so nothing in this process can
 * open the source in between; returning a reason keeps the source.
 *
 * @returns true when the source main file was removed
 */
export async function refreshArchiveAndRemove(
  database: ArchivedDatabase,
  check?: () => string | undefined,
): Promise<boolean> {
  const { source, archive } = database;
  const holders = liveLeases(source);
  if (holders.length > 0) {
    logger.warn(`Keeping ${source}: it is open in another Vox Deorum process (${holders.join(', ')})`);
    return false;
  }
  let temporary: string;
  try {
    temporary = await snapshotToTemporary(source, archive);
  } catch (error) {
    logger.warn(`Keeping ${source}: could not refresh its archive copy ${archive}: ${String(error)}`);
    return false;
  }

  try {
    return commitRemoval(database, temporary, check);
  } finally {
    await removeTemporary(temporary);
  }
}

/** The folder in the shared telemetry tree that holds archive guards and attempt IDs. */
function guardFolder(telemetryRoot: string): string {
  return path.join(telemetryRoot, '.archive-guard');
}

/** The folder whose existence is a game's archive guard. */
function guardLock(telemetryRoot: string, gameId: string): string {
  return path.join(guardFolder(telemetryRoot), `${gameId}.lock`);
}

/** The file holding a game's current archive attempt ID. */
function attemptFile(telemetryRoot: string, gameId: string): string {
  return path.join(guardFolder(telemetryRoot), `${gameId}.attempt`);
}

/**
 * Take the exclusive archive guard for a game in the shared telemetry tree. The guard is a folder
 * created atomically, so it also excludes Vox Agents in another process. Waits up to `timeoutMs`
 * for a holder to finish and never breaks a guard that might be live.
 *
 * @returns a release function, or undefined when the guard stayed taken
 */
export async function acquireArchiveGuard(
  telemetryRoot: string,
  gameId: string,
  timeoutMs = 60000,
): Promise<(() => Promise<void>) | undefined> {
  const lock = guardLock(telemetryRoot, gameId);
  await fsp.mkdir(guardFolder(telemetryRoot), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await fsp.mkdir(lock);
      return async () => {
        await fsp.rm(lock, { recursive: true, force: true }).catch((error) => {
          logger.warn(`Could not release archive guard ${lock}: ${String(error)}`);
        });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    if (Date.now() >= deadline) {
      logger.warn(`Archive guard ${lock} is still taken. If neither the MCP server nor Vox Agents is running, delete that folder.`);
      return undefined;
    }
    await sleep(200);
  }
}

/** Read a game's current archive attempt ID, or undefined when it is missing or unreadable. */
export async function readArchiveAttempt(telemetryRoot: string, gameId: string): Promise<string | undefined> {
  try {
    return (await fsp.readFile(attemptFile(telemetryRoot, gameId), 'utf8')).trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether this attempt still grants cleanup permission. Check synchronously immediately before
 * removing a working database, while holding the archive guard. A supersession marker is enough
 * to revoke permission even before the next attempt takes the guard.
 */
export function isCurrentArchiveAttempt(telemetryRoot: string, gameId: string, attemptId: string): boolean {
  try {
    fs.statSync(path.join(guardFolder(telemetryRoot), `${gameId}.superseding`));
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return false;
  }
  try {
    return fs.readFileSync(attemptFile(telemetryRoot, gameId), 'utf8').trim() === attemptId;
  } catch {
    return false;
  }
}

/**
 * Remove a game's archive attempt ID, so permission from an earlier attempt can no longer be used.
 * Removal is atomic, and a brief sharing conflict on Windows is retried.
 */
export async function clearArchiveAttempt(telemetryRoot: string, gameId: string): Promise<void> {
  for (let tries = 1; ; tries++) {
    try {
      await fsp.rm(attemptFile(telemetryRoot, gameId), { force: true });
      return;
    } catch (error) {
      if (tries >= 5) throw error;
      await sleep(200);
    }
  }
}

/** The archive guard of a game, taken or not, as {@link supersedeArchiveAttempt} returns it. */
export interface HeldArchiveGuard {
  /** Whether the caller holds the guard and may copy telemetry and publish a new attempt. */
  held: boolean;
  /** Release the guard, when it is held and may be released. */
  release: () => Promise<void>;
}

/**
 * Start a new archive attempt for a game: take its archive guard and remove the earlier attempt's
 * ID, so a seat that misses the next notification cannot act on the old one. The caller keeps the
 * guard until it publishes its own attempt. When the old ID cannot be removed, the guard is never
 * released, so no seat can use the old ID; the log says how to recover once both services stop.
 * When the guard stays taken by someone else, the old ID is still removed if possible and the
 * attempt grants no telemetry permission.
 */
export async function supersedeArchiveAttempt(
  telemetryRoot: string,
  gameId: string,
  timeoutMs = 60000,
): Promise<HeldArchiveGuard> {
  const notHeld: HeldArchiveGuard = { held: false, release: async () => undefined };
  // Announce supersession before waiting for a seat that may already hold the guard.
  // A failed attempt leaves this marker behind, including when the old ID cannot be removed.
  const marker = path.join(guardFolder(telemetryRoot), `${gameId}.superseding`);
  try {
    await fsp.mkdir(marker, { recursive: true });
  } catch (error) {
    logger.error(`Could not mark archive supersession for ${gameId}: ${String(error)}`);
  }
  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireArchiveGuard(telemetryRoot, gameId, timeoutMs);
  } catch (error) {
    logger.warn(`Could not take the archive guard for game ${gameId}: ${String(error)}`);
  }
  try {
    await clearArchiveAttempt(telemetryRoot, gameId);
  } catch (error) {
    const file = attemptFile(telemetryRoot, gameId);
    if (release) {
      logger.error(`Could not remove the earlier archive attempt ${file}: ${String(error)}. Its archive guard stays taken so no seat acts on it; `
        + `with the MCP server and Vox Agents stopped, delete that file and ${guardLock(telemetryRoot, gameId)}.`);
    } else {
      logger.error(`Could not remove the earlier archive attempt ${file} while its archive guard is taken: ${String(error)}. `
        + 'Delete that file once the MCP server and Vox Agents are stopped.');
    }
    return notHeld;
  }
  if (!release) return notHeld;
  return { held: true, release: async () => {
    // The earlier ID was removed under the guard. A newly published ID, if any, is now usable.
    try {
      await fsp.rmdir(marker);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        logger.warn(`Could not clear archive supersession marker ${marker}: ${String(error)}; telemetry is kept`);
      }
    } finally {
      await release();
    }
  } };
}

/** Publish a new random archive attempt ID for a game and return it. */
export async function publishArchiveAttempt(telemetryRoot: string, gameId: string): Promise<string> {
  const id = randomUUID();
  await fsp.mkdir(guardFolder(telemetryRoot), { recursive: true });
  await fsp.writeFile(attemptFile(telemetryRoot, gameId), id, 'utf8');
  return id;
}
