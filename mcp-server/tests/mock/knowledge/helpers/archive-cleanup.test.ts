/**
 * Tests for archiving databases that are still open and deleting them after their owners close
 * them (src/knowledge/helpers/archive.ts and database-files.ts). Uses real WAL databases, and real
 * Vox Agents readers in a separate process for the cross-process cases.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockEnv = vi.hoisted(() => ({ documentsPath: '' }));

vi.mock('../../../../src/utils/config.js', () => ({
  getDocumentsPath: vi.fn(async () => mockEnv.documentsPath),
}));

import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { archiveGameData } from '../../../../src/knowledge/helpers/archive.js';
import { resumeCampaign } from '../../../../src/knowledge/helpers/resume.js';
import {
  acquireArchiveGuard, readArchiveAttempt, refreshArchiveAndRemove,
} from '../../../../src/knowledge/helpers/database-files.js';
import { holdDatabase } from '../../../../../vox-agents/tests/helpers/hold-database-process.js';
import { importingSeat, resolveTelemetry } from '../../../../../vox-agents/src/agents/telemetry/roots.js';

const gameId = 'game-7';
const originalCwd = process.cwd();
const openDbs: Database.Database[] = [];
let root: string;
let workDir: string;
let telemetryRoot: string;
let archiveDir: string;
let savesDir: string;

/** Open a WAL database with one table, keeping writes in the WAL until it closes. */
function openWriter(file: string): Database.Database {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  openDbs.push(db);
  db.pragma('journal_mode = WAL');
  db.pragma('wal_autocheckpoint = 0');
  db.exec('CREATE TABLE IF NOT EXISTS rows (label TEXT)');
  return db;
}

/** Append a row to a database. */
function write(db: Database.Database, label: string): void {
  db.prepare('INSERT INTO rows (label) VALUES (?)').run(label);
}

/** Read every label from a closed database. */
function labels(file: string): string[] {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return db.prepare('SELECT label FROM rows ORDER BY rowid').pluck().all() as string[];
  } finally {
    db.close();
  }
}

/** Archive this test's game. */
function archive(options: { guardTimeoutMs?: number } = {}) {
  return archiveGameData({
    gameId, experiment: 'exp', databasePath: path.join(workDir, 'data', `${gameId}.db`), telemetryRoot, ...options,
  });
}

/** Whether a file exists. */
const exists = (file: string) => fs.existsSync(file);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'vox-archive-cleanup-'));
  workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  process.chdir(workDir);
  telemetryRoot = path.join(root, 'vox-agents', 'telemetry');
  archiveDir = path.join(workDir, 'archive', 'exp');
  mockEnv.documentsPath = path.join(root, 'documents');
  savesDir = path.join(mockEnv.documentsPath, 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single', 'auto');
  fs.mkdirSync(savesDir, { recursive: true });
  fs.writeFileSync(path.join(savesDir, 'auto.Civ5Save'), 'SAVE');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  for (const db of openDbs.splice(0)) if (db.open) db.close();
  process.chdir(originalCwd);
  fs.rmSync(root, { recursive: true, force: true });
});

it('imports committed WAL rows from the legacy installation only after every seat can be copied', async () => {
  vi.stubEnv('VD_LEGACY_TELEMETRY', telemetryRoot);
  const current = path.join(root, 'instances', 'current');
  fs.mkdirSync(path.join(current, 'data'), { recursive: true });
  const knowledge = openWriter(path.join(workDir, 'data', gameId + '.db'));
  knowledge.exec('CREATE TABLE GameMetadata (Key TEXT)');
  write(knowledge, 'event');
  const seat = path.join('simple', gameId + '-player-1.db');
  write(openWriter(path.join(telemetryRoot, seat)), 'note');
  const broken = path.join(telemetryRoot, 'simple', gameId + '-player-2.db');
  fs.writeFileSync(broken, 'invalid database');
  // Simulate MCP stopping after the first seat rename but before committing knowledge.
  vi.stubEnv('VD_INSTANCE_DIR', current);
  const target = path.join(current, 'data', gameId + '.db');
  const local = path.join(current, 'telemetry');
  fs.mkdirSync(target + '.seeding');
  fs.mkdirSync(path.join(local, 'simple'), { recursive: true });
  fs.writeFileSync(path.join(local, seat), 'uncommitted');
  expect(importingSeat(local, path.basename(seat))).toBe(true);
  await expect(resumeCampaign(current, gameId)).rejects.toThrow();
  expect(importingSeat(local, path.basename(seat))).toBe(true);
  expect(resolveTelemetry(local, seat)).toBeUndefined();
  expect(exists(target)).toBe(false);
  expect(exists(path.join(current, 'telemetry', seat))).toBe(false);
  fs.rmSync(broken);
  await resumeCampaign(current, gameId);
  expect(resolveTelemetry(local, seat)).toBe(path.join(local, seat));
  expect(labels(target)).toEqual(['event']);
  expect(labels(path.join(current, 'telemetry', seat))).toEqual(['note']);
});

describe('archive of open databases', () => {
  it('archives only the bound host in an ordinary batch with newer saves and similarly named games', async () => {
    vi.stubEnv('VD_INSTANCE_DIR', root);
    const databasePath = path.join(workDir, 'data', gameId + '.db');
    write(openWriter(databasePath), 'game A');
    write(openWriter(path.join(telemetryRoot, 'old', gameId + '-player-1.db')), 'seat A');
    write(openWriter(path.join(telemetryRoot, 'old', gameId + '1-player-1.db')), 'seat B');
    const slot = path.join(savesDir, 'VD-A-1.Civ5Save');
    fs.writeFileSync(slot, 'A');
    fs.utimesSync(slot, 1, 1);
    fs.writeFileSync(path.join(savesDir, 'VD-B-1.Civ5Save'), 'B');
    const result = await archiveGameData({ gameId, experiment: 'exp', databasePath, telemetryRoot, hostPrefix: 'VD-A' });
    expect(fs.readFileSync(result!.savePath, 'utf8')).toBe('A');
    expect(fs.readdirSync(archiveDir).filter(name => name.includes('-player-'))).toEqual([gameId + '-player-1.db']);
  });

  it('refreshes each archive with writes made after it and then deletes the closed source and sidecars', async () => {
    const gameDb = path.join(workDir, 'data', `${gameId}.db`);
    const seatDb = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-0.db`);
    const game = openWriter(gameDb);
    const seat = openWriter(seatDb);
    write(game, 'early');
    write(seat, 'early');

    const result = await archive();
    expect(result).not.toBeNull();
    expect(result!.database).toEqual({ source: gameDb, archive: expect.stringContaining(archiveDir) });
    expect(result!.telemetry).toEqual([{ source: seatDb, archive: path.join(archiveDir, `${gameId}-player-0.db`) }]);
    expect(result!.attemptId).toBe(await readArchiveAttempt(telemetryRoot, gameId));

    // The owners keep writing until they close.
    write(game, 'late');
    write(seat, 'late');
    expect(exists(`${gameDb}-wal`)).toBe(true);
    game.close();
    seat.close();

    for (const database of [result!.database!, result!.telemetry[0]!]) {
      expect(labels(database.archive)).toEqual(['early']);
      expect(await refreshArchiveAndRemove(database)).toBe(true);
      expect(labels(database.archive)).toEqual(['early', 'late']);
      for (const suffix of ['', '-wal', '-shm']) expect(exists(database.source + suffix)).toBe(false);
    }
    expect(fs.readdirSync(archiveDir).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('grants nothing when the attempt fails and clears the earlier attempt ID', async () => {
    const seatDb = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-0.db`);
    openWriter(seatDb).close();
    expect((await archive())!.attemptId).toBeDefined();

    fs.rmSync(savesDir, { recursive: true });
    expect(await archive()).toBeNull();
    expect(await readArchiveAttempt(telemetryRoot, gameId)).toBeUndefined();
    expect(exists(seatDb)).toBe(true);
  });

  it('leaves out copies that fail, conflict or would overwrite earlier history, keeping their sources', async () => {
    const broken = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-1.db`);
    fs.mkdirSync(path.dirname(broken), { recursive: true });
    fs.writeFileSync(broken, 'not a database');
    const twinA = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-2.db`);
    const twinB = path.join(telemetryRoot, 'briefed-strategist', `${gameId}-player-2.db`);
    write(openWriter(twinA), 'a');
    write(openWriter(twinB), 'b');
    const repeat = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-3.db`);
    const repeatWriter = openWriter(repeat);
    write(repeatWriter, 'fresh');
    fs.mkdirSync(archiveDir, { recursive: true });
    const earlier = path.join(archiveDir, `${gameId}-player-3.db`);
    write(openWriter(earlier), 'earlier history');
    for (const db of openDbs) db.close();
    const extra = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-0.telepathist.db`);
    openWriter(extra).close();

    const result = await archive();
    expect(result).not.toBeNull();
    // Only exact seat names can be cleaned up; the telepathist copy is archived but never granted.
    expect(result!.telemetry).toEqual([]);
    expect(result!.attemptId).toBeUndefined();
    expect(exists(path.join(archiveDir, `${gameId}-player-0.telepathist.db`))).toBe(true);
    expect(exists(path.join(archiveDir, `${gameId}-player-2.db`))).toBe(false);
    expect(labels(earlier)).toEqual(['earlier history']);
    for (const file of [broken, twinA, twinB, repeat, extra]) expect(exists(file)).toBe(true);
    expect(fs.readdirSync(archiveDir).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('replaces the copy of a non-seat database on a repeat archive but never an existing seat copy', async () => {
    const seatDb = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-0.db`);
    const summaries = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-0.telepathist.db`);
    const seat = openWriter(seatDb);
    const telepathist = openWriter(summaries);
    write(seat, 'first');
    write(telepathist, 'first summary');
    const first = await archive();
    const seatCopy = path.join(archiveDir, `${gameId}-player-0.db`);
    expect(first!.telemetry).toEqual([{ source: seatDb, archive: seatCopy }]);

    // The game is archived again after the player regenerated its summaries.
    write(seat, 'second');
    write(telepathist, 'regenerated summary');
    const second = await archive();
    expect(second).not.toBeNull();
    expect(second!.telemetry).toEqual([]);
    expect(second!.attemptId).toBeUndefined();
    expect(labels(seatCopy)).toEqual(['first']);
    expect(labels(path.join(archiveDir, `${gameId}-player-0.telepathist.db`))).toEqual(['first summary', 'regenerated summary']);
    expect(fs.readdirSync(archiveDir).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('skips telemetry while another process holds the guard', async () => {
    const seatDb = path.join(telemetryRoot, 'simple-strategist', `${gameId}-player-0.db`);
    openWriter(seatDb).close();
    const release = await acquireArchiveGuard(telemetryRoot, gameId);
    try {
      const result = await archive({ guardTimeoutMs: 50 });
      expect(result).not.toBeNull();
      expect(result!.telemetry).toEqual([]);
      expect(exists(path.join(archiveDir, `${gameId}-player-0.db`))).toBe(false);
    } finally {
      await release!();
    }
  });
});

describe('refreshArchiveAndRemove', () => {
  /** Archive one closed database with a late row added after the archive. */
  async function archivedSource() {
    const source = path.join(root, 'source.db');
    const archiveFile = path.join(root, 'archive.db');
    const db = openWriter(source);
    write(db, 'early');
    const temp = new Database(source, { readonly: true });
    await temp.backup(archiveFile);
    temp.close();
    write(db, 'late');
    db.close();
    return { source, archive: archiveFile };
  }

  it('keeps the source and the earlier copy when the refresh fails', async () => {
    const database = await archivedSource();
    fs.writeFileSync(database.source, 'corrupted');
    expect(await refreshArchiveAndRemove(database)).toBe(false);
    expect(exists(database.source)).toBe(true);
    expect(labels(database.archive)).toEqual(['early']);
    expect(fs.readdirSync(root).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps the source and the earlier copy when the final check refuses', async () => {
    const database = await archivedSource();
    expect(await refreshArchiveAndRemove(database, () => 'reopened')).toBe(false);
    expect(labels(database.source)).toEqual(['early', 'late']);
    expect(labels(database.archive)).toEqual(['early']);
  });

  it('keeps a game database and its sidecars while a Vox Agents newspaper replay reads it, then deletes them', async () => {
    const database = await archivedSource();
    const holder = await holdDatabase('replay', database.source);
    try {
      expect(await refreshArchiveAndRemove(database)).toBe(false);
      for (const suffix of ['', '-wal', '-shm']) expect(exists(database.source + suffix)).toBe(true);
      expect(labels(database.archive)).toEqual(['early']);
    } finally {
      await holder.release();
    }
    expect(await refreshArchiveAndRemove(database)).toBe(true);
    for (const suffix of ['', '-wal', '-shm']) expect(exists(database.source + suffix)).toBe(false);
    expect(labels(database.archive)).toEqual(['early', 'late']);
    expect(fs.readdirSync(root).filter(name => name.includes('.vd-'))).toEqual([]);
  }, 60000);

  it('keeps a game database that a Vox Agents reader opens while the archive copy is rebuilt', async () => {
    const database = await archivedSource();
    const backup = Database.prototype.backup;
    let entered!: () => void;
    let release!: () => void;
    const reached = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(Database.prototype, 'backup').mockImplementation(async function (this: Database.Database, dest, options) {
      if (this.name === database.source) {
        entered();
        await gate;
      }
      return backup.call(this, dest, options);
    });
    const cleanup = refreshArchiveAndRemove(database);
    await reached;
    const holder = await holdDatabase('replay', database.source);
    try {
      release();
      expect(await cleanup).toBe(false);
      for (const suffix of ['', '-wal', '-shm']) expect(exists(database.source + suffix)).toBe(true);
      expect(labels(database.archive)).toEqual(['early']);
    } finally {
      release();
      await holder.release();
    }
  }, 60000);

  it('keeps the sidecars when the main file cannot be deleted', async () => {
    const database = await archivedSource();
    // Another program holds the file with its sidecars when deletion starts.
    vi.spyOn(fs, 'unlinkSync').mockImplementation(() => {
      fs.writeFileSync(`${database.source}-wal`, '');
      fs.writeFileSync(`${database.source}-shm`, '');
      throw Object.assign(new Error('busy'), { code: 'EBUSY' });
    });
    expect(await refreshArchiveAndRemove(database)).toBe(false);
    for (const suffix of ['', '-wal', '-shm']) expect(exists(database.source + suffix)).toBe(true);
    // The refreshed copy already holds the late row.
    expect(labels(database.archive)).toEqual(['early', 'late']);
  });
});
