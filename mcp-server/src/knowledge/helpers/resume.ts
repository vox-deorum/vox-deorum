import { mkdir, readdir, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { snapshotDatabase } from './database-files.js';

/** A missing file is normal. Surface unreadable history instead of starting over. */
async function modified(file: string): Promise<number | undefined> {
  try { return (await stat(file)).mtimeMs; }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return undefined;
  }
}

/** Pick the most recently written inactive campaign, including commits still in its WAL. */
async function previous(root: string, filename: string) {
  const sources = [];
  for (const entry of await readdir(dirname(root), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = join(dirname(root), entry.name);
    if (dir === root || await modified(join(dir, 'inactive')) === undefined) continue;
    const knowledge = join(dir, 'data', filename);
    const time = await modified(knowledge);
    if (time !== undefined) sources.push({ knowledge, telemetry: join(dir, 'telemetry'),
      time: Math.max(time, await modified(knowledge + '-wal') ?? 0) });
  }
  sources.sort((a, b) => b.time - a.time);
  sources.push({ knowledge: resolve('data', filename),
    telemetry: process.env.VD_LEGACY_TELEMETRY || resolve('../vox-agents/telemetry'), time: 0 });
  for (const source of sources) {
    if (await modified(source.knowledge) === undefined) continue;
    const db = new Database(source.knowledge, { readonly: true });
    try {
      if (!db.prepare("SELECT 1 FROM GameMetadata WHERE Key = 'victoryType'").get()) return source;
    } finally { db.close(); }
  }
  return undefined;
}

/** Find just the seat databases that belong to this campaign, preserving strategist paths. */
async function campaignSeats(folder: string, gameId: string): Promise<string[]> {
  if (await modified(folder) === undefined) return [];
  return (await readdir(folder, { recursive: true })).filter(file => {
    const name = basename(file);
    return name.startsWith(gameId) && /^-player-\d+\.db$/.test(name.slice(gameId.length));
  });
}

/** Stage every SQLite backup before publishing seats. The knowledge file commits the set last. */
export async function resumeCampaign(root: string, gameId: string): Promise<void> {
  if (!gameId || /[\\/:]/.test(gameId)) throw new Error('Invalid campaign ID');
  const filename = gameId + '.db';
  const target = join(root, 'data', filename);
  if (await modified(target) !== undefined) return;
  const stage = target + '.seeding';
  const interrupted = await modified(stage) !== undefined;
  const source = await previous(root, filename);
  if (!source) {
    if (interrupted) throw new Error(`Cannot retry resume of ${gameId}: previous campaign unavailable`);
    return;
  }
  // A crash between renames can leave seats from the previous attempt. Keep them hidden
  // until every one has been removed, even if cleanup itself fails.
  if (interrupted) {
    const telemetry = join(root, 'telemetry');
    for (const file of await campaignSeats(telemetry, gameId)) await rm(join(telemetry, file));
    await rm(stage, { recursive: true });
  }
  await mkdir(stage);
  try {
    const knowledge = join(stage, filename);
    await snapshotDatabase(source.knowledge, knowledge);
    const seats = await campaignSeats(source.telemetry, gameId);
    for (const file of seats) {
      const dest = join(stage, 'telemetry', file);
      await mkdir(dirname(dest), { recursive: true });
      await snapshotDatabase(join(source.telemetry, file), dest);
    }
    for (const file of seats) {
      const dest = join(root, 'telemetry', file);
      await mkdir(dirname(dest), { recursive: true });
      await rename(join(stage, 'telemetry', file), dest);
    }
    await rename(knowledge, target);
  } catch (error) {
    throw new Error(`Cannot resume ${gameId} from ${source.knowledge}: ${error}`, { cause: error });
  }
  await rm(stage, { recursive: true, force: true });
}
