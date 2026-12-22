/**
 * @module agents/telemetry/archive-cleanup
 *
 * Deleting a seat's telemetry database once the game's archive holds it. The MCP server archives a
 * completed game and reports which seat files it copied; the seat deletes its file after closing it,
 * refreshing the archive copy first so writes made after the archive are kept.
 *
 * The steps match mcp-server/src/knowledge/helpers/database-files.ts: a guard folder and an attempt
 * ID file in the shared telemetry folder keep the two processes apart. Every SQLite connection this
 * process opens through this module is counted here and announced to other processes by a lease
 * file beside the database, so a file in use by any Vox Deorum process is never deleted.
 */

import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('ArchiveCleanup');

/** A working database and the archive copy that holds its contents. */
export interface ArchivedDatabase {
  source: string;
  archive: string;
}

/** A key that compares two paths to the same file: absolute, case folded on Windows. */
export function pathKey(file: string): string {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Open connections by path key. */
const openFiles = new Map<string, number>();
/** Files reserved for cleanup by path key; an open during the reservation invalidates it. */
const reservations = new Map<string, { invalidated: boolean }>();

/**
 * Lease files beside a database, `<file>.vd-open-<pid>-<id>`, one per open connection in any Vox
 * Agents process. The MCP server's cleanup reads the same names and writes the same removal marker.
 */
const leaseInfix = '.vd-open-';
/** The marker `<file>.vd-removing` exists only while a cleanup replaces the archive copy and deletes the file. */
const removalSuffix = '.vd-removing';
/** How long an open waits for another process to finish deleting the file. */
const removalWaitMs = 5000;
/** This process's leases still on disk, removed when the process exits. */
const ownLeases = new Set<string>();
process.once('exit', () => {
  for (const lease of ownLeases) {
    try {
      fs.rmSync(lease, { force: true });
    } catch {
      // A lease of an exited process is removed by the next cleanup that finds it.
    }
  }
});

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

/** Block the thread for a moment. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Announce an open of `file` to cleanup in every Vox Deorum process by writing a lease beside it,
 * then wait out a deletion that another process is completing, which takes milliseconds. A cleanup
 * that sees the lease keeps the file, including one that is rebuilding its archive copy right now.
 * When the lease cannot be written, as in a read-only folder, the file cannot be deleted there
 * either, so the open goes ahead without one.
 *
 * @returns the release, which removes the lease
 * @throws when another process is still deleting the file after {@link removalWaitMs}
 */
function leaseFile(file: string): () => void {
  const lease = `${path.resolve(file)}${leaseInfix}${process.pid}-${randomUUID()}`;
  try {
    fs.writeFileSync(lease, JSON.stringify({ pid: process.pid, host: os.hostname() }), { flag: 'wx' });
  } catch (error) {
    logger.debug(`Opening ${file} without a lease: ${String(error)}`);
    return () => undefined;
  }
  ownLeases.add(lease);
  const release = () => {
    if (!ownLeases.delete(lease)) return;
    try {
      fs.rmSync(lease, { force: true });
    } catch (error) {
      logger.warn(`Could not remove lease ${lease}; cleanup keeps ${file} until it is deleted: ${String(error)}`);
    }
  };
  const marker = path.resolve(file) + removalSuffix;
  const deadline = Date.now() + removalWaitMs;
  for (;;) {
    const holder = readHolder(marker);
    // A marker of this process is left over: its own deletions never yield while it exists.
    if (!holder || !holderAlive(holder) || (holder.pid === process.pid && holder.host === os.hostname())) break;
    if (Date.now() >= deadline) {
      release();
      throw new Error(`${file} is being deleted after its archive; open its archive copy, or delete ${marker} if no Vox Deorum service is running`);
    }
    pause(20);
  }
  return release;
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
 * Count one open of a file until the returned release runs, and lease it for other processes. An
 * open of a reserved file cancels that file's pending cleanup.
 */
export function trackPath(file: string): () => void {
  if (!file || file === ':memory:') return () => undefined;
  const key = pathKey(file);
  const releaseLease = leaseFile(file);
  const reservation = reservations.get(key);
  if (reservation) reservation.invalidated = true;
  openFiles.set(key, (openFiles.get(key) ?? 0) + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const count = (openFiles.get(key) ?? 1) - 1;
    if (count > 0) openFiles.set(key, count);
    else openFiles.delete(key);
    releaseLease();
  };
}

/**
 * Open a SQLite file with better-sqlite3, counted as open here and leased for other processes from
 * before the open until the connection closes.
 */
export function openTracked(file: string, options?: Database.Options): Database.Database {
  const release = trackPath(file);
  let sqlite: Database.Database;
  try {
    sqlite = new Database(file, options);
  } catch (error) {
    release();
    throw error;
  }
  const close = sqlite.close.bind(sqlite);
  sqlite.close = () => {
    const result = close();
    release();
    return result;
  };
  return sqlite;
}

/** Whether this process has the file open. */
export function isFileOpen(file: string): boolean {
  return openFiles.has(pathKey(file));
}

/** The folder in the shared telemetry tree that holds archive guards and attempt IDs. */
function guardFolder(telemetryRoot: string): string {
  return path.join(telemetryRoot, '.archive-guard');
}

/**
 * Take the exclusive archive guard for a game in the shared telemetry tree, which the MCP server
 * holds while it copies telemetry. Waits up to `timeoutMs` and never breaks a guard that might be
 * live.
 *
 * @returns a release function, or undefined when the guard stayed taken
 */
export async function acquireArchiveGuard(
  telemetryRoot: string,
  gameId: string,
  timeoutMs = 60000,
): Promise<(() => Promise<void>) | undefined> {
  const lock = path.join(guardFolder(telemetryRoot), `${gameId}.lock`);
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
    return (await fsp.readFile(path.join(guardFolder(telemetryRoot), `${gameId}.attempt`), 'utf8')).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** A repeat archive has started, or failed before it could retire the earlier permission. */
function supersessionPending(telemetryRoot: string, gameId: string): boolean {
  try {
    fs.statSync(path.join(guardFolder(telemetryRoot), `${gameId}.superseding`));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

/** Remove a file and its SQLite companions, ignoring the ones that are absent. */
async function removeTemporary(file: string): Promise<void> {
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    await fsp.rm(file + suffix, { force: true }).catch(() => undefined);
  }
}

/** Copy committed SQLite state into a self-contained temporary file next to `dest`. */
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
 * Replace the archive copy with the refreshed temporary copy and delete the source with its
 * companions, without yielding. The removal marker keeps new opens in other processes waiting, and
 * the leases are read after it is in place, so an open either shows up here or waits until the
 * file is gone. A reason from `check`, or a lease, keeps the source and the earlier copy. `check`
 * goes first because opens in this process hold leases too, and it names them as such.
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
    const reason = check?.() || (holders.length > 0
      ? `it is open in another Vox Deorum process (${holders.join(', ')})`
      : undefined);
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
    for (const suffix of ['-wal', '-shm']) {
      try {
        fs.rmSync(source + suffix, { force: true });
      } catch (error) {
        logger.warn(`Deleted ${source} but could not delete ${source}${suffix}: ${String(error)}`);
      }
    }
    logger.info(`Deleted archived telemetry database ${source}; its archive copy is ${archive}`);
    return true;
  } finally {
    releaseRemoval(source);
  }
}

/**
 * Refresh a closed seat database's archive copy and delete the seat database with its companions.
 * The file must not be open in this process or leased by another one; it is reserved while the
 * copy is rebuilt, and an open during that time, here or in another process, keeps it. `check`,
 * the reservation and the leases are tested synchronously right before the copy replaces the
 * archive and the source is removed. Any failure keeps the source and leaves the earlier archive
 * copy intact.
 *
 * @returns true when the source main file was removed
 */
export async function refreshArchiveAndRemove(
  database: ArchivedDatabase,
  check?: () => string | undefined,
): Promise<boolean> {
  const { source, archive } = database;
  const key = pathKey(source);
  if (openFiles.has(key) || reservations.has(key)) {
    logger.warn(`Keeping ${source}: it is still open in this process`);
    return false;
  }
  const holders = liveLeases(source);
  if (holders.length > 0) {
    logger.warn(`Keeping ${source}: it is open in another Vox Deorum process (${holders.join(', ')})`);
    return false;
  }
  const reservation = { invalidated: false };
  reservations.set(key, reservation);
  let temporary: string | undefined;
  try {
    try {
      temporary = await snapshotToTemporary(source, archive);
    } catch (error) {
      logger.warn(`Keeping ${source}: could not refresh its archive copy ${archive}: ${String(error)}`);
      return false;
    }
    return commitRemoval(database, temporary, () => reservation.invalidated || openFiles.has(key)
      ? 'it was opened while its archive copy was refreshed'
      : check?.());
  } finally {
    reservations.delete(key);
    if (temporary) await removeTemporary(temporary);
  }
}

/** Seat cleanups in this process, one at a time. */
let cleanupChain: Promise<unknown> = Promise.resolve();

/**
 * Clean up one closed seat database under the game's archive guard, if the archive attempt that
 * granted the permission is still the game's current one. Cleanups in this process run one at a
 * time. A taken guard, a missing or different attempt ID, or any failure keeps the file.
 *
 * @returns true when the seat database was deleted
 */
export function cleanUpSeatDatabase(
  telemetryRoot: string,
  gameId: string,
  attemptId: string,
  database: ArchivedDatabase,
  guardTimeoutMs?: number,
  check?: () => string | undefined,
): Promise<boolean> {
  const run = cleanupChain.then(async () => {
    const release = await acquireArchiveGuard(telemetryRoot, gameId, guardTimeoutMs);
    if (!release) {
      logger.warn(`Keeping ${database.source}: the archive guard for game ${gameId} is taken`);
      return false;
    }
    try {
      const current = await readArchiveAttempt(telemetryRoot, gameId);
      if (current !== attemptId || supersessionPending(telemetryRoot, gameId)) {
        logger.warn(`Keeping ${database.source}: the archive attempt that copied it is no longer current`);
        return false;
      }
      return await refreshArchiveAndRemove(database, () => supersessionPending(telemetryRoot, gameId)
        ? 'an archive supersession is pending' : check?.());
    } finally {
      await release();
    }
  }).catch((error) => {
    logger.warn(`Keeping ${database.source}: cleanup failed: ${String(error)}`);
    return false;
  });
  cleanupChain = run;
  return run;
}
