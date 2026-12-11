/**
 * Tests for the database snapshot in the archive utility (src/knowledge/helpers/archive.ts).
 * Each copy must hold every committed row, including rows still in the source's write-ahead
 * log, and be one readable file with no sidecars.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../../src/server.js', () => ({
  knowledgeManager: {},
}));

import Database from 'better-sqlite3';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { snapshotDatabase } from '../../../../src/knowledge/helpers/archive.js';

const tempDirs: string[] = [];
const openDbs: Database.Database[] = [];

/** Create a temp directory that is removed after each test. */
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-archive-db-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const db of openDbs.splice(0)) if (db.open) db.close();
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('snapshotDatabase', () => {
  it('copies committed rows that are still only in the open source WAL', async () => {
    const dir = makeTempDir();
    const source = path.join(dir, 'game-player-0.db');
    const dest = path.join(dir, 'copy.db');
    const writer = new Database(source);
    openDbs.push(writer);
    writer.pragma('journal_mode = WAL');
    writer.pragma('wal_autocheckpoint = 0');
    writer.exec('CREATE TABLE spans (id INTEGER PRIMARY KEY, name TEXT)');
    const insert = writer.prepare('INSERT INTO spans (name) VALUES (?)');
    insert.run('turn-1');
    insert.run('turn-2');

    await snapshotDatabase(source, dest);

    expect(fs.existsSync(`${dest}-wal`)).toBe(false);
    expect(fs.existsSync(`${dest}-shm`)).toBe(false);
    insert.run('turn-3');
    expect(writer.prepare('SELECT COUNT(*) FROM spans').pluck().get()).toBe(3);

    const copy = new Database(dest, { readonly: true });
    openDbs.push(copy);
    expect(copy.prepare('SELECT name FROM spans ORDER BY id').pluck().all()).toEqual(['turn-1', 'turn-2']);
  });

  it('fails for a missing source without creating it', async () => {
    const dir = makeTempDir();
    const source = path.join(dir, 'missing.db');

    await expect(snapshotDatabase(source, path.join(dir, 'copy.db'))).rejects.toThrow();
    expect(fs.existsSync(source)).toBe(false);
  });
});
