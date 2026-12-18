/**
 * Tests for seat telemetry cleanup (src/agents/telemetry/archive-cleanup.ts): a closed seat
 * database is deleted only under the game's archive guard with the current attempt ID, after its
 * archive copy is refreshed, and never while this or another Vox Deorum process has it open.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  acquireArchiveGuard, cleanUpSeatDatabase, isFileOpen, refreshArchiveAndRemove, type ArchivedDatabase,
} from '../../../../src/agents/telemetry/archive-cleanup.js';
import { openSqliteKysely, openSqliteKyselyReadonly } from '../../../../src/agents/telemetry/sqlite-helpers.js';
import { supersedeArchiveAttempt } from '../../../../../mcp-server/src/knowledge/helpers/database-files.js';
import { holdDatabase } from '../../../helpers/hold-database-process.js';
import { deferred } from '../../../helpers/deferred.js';
import { launchMockFixture } from '../../../helpers/launch-mock-fixture.mjs';

const gameId = 'game-3';
let root: string;
let database: ArchivedDatabase;

/** Append a row to a database through a tracked connection. */
function write(file: string, label: string): void {
  const { sqlite } = openSqliteKysely(file);
  try {
    sqlite.exec('CREATE TABLE IF NOT EXISTS rows (label TEXT)');
    sqlite.prepare('INSERT INTO rows (label) VALUES (?)').run(label);
  } finally {
    sqlite.close();
  }
}

/** Read every label from a database file. */
function labels(file: string): string[] {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return db.prepare('SELECT label FROM rows ORDER BY rowid').pluck().all() as string[];
  } finally {
    db.close();
  }
}

/** Publish the game's current attempt ID, as the MCP server does after a successful archive. */
function publishAttempt(id: string): void {
  fs.mkdirSync(path.join(root, '.archive-guard'), { recursive: true });
  fs.writeFileSync(path.join(root, '.archive-guard', `${gameId}.attempt`), id);
}

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-seat-cleanup-'));
  database = {
    source: path.join(root, 'simple-strategist', `${gameId}-player-0.db`),
    archive: path.join(root, 'archive', `${gameId}-player-0.db`),
  };
  fs.mkdirSync(path.dirname(database.source), { recursive: true });
  fs.mkdirSync(path.dirname(database.archive), { recursive: true });
  write(database.source, 'early');
  const source = new Database(database.source, { readonly: true });
  await source.backup(database.archive);
  source.close();
  write(database.source, 'late');
  publishAttempt('attempt-1');
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/** Whether the source or any of its sidecars remain. */
const sourceFiles = () => ['', '-wal', '-shm'].filter(suffix => fs.existsSync(database.source + suffix));

describe('cleanUpSeatDatabase', () => {
  it('refreshes the archive with late writes and deletes the seat database with its sidecars', async () => {
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(true);
    expect(sourceFiles()).toEqual([]);
    expect(labels(database.archive)).toEqual(['early', 'late']);
  });

  it.each([
    ['a later attempt replaced it', () => publishAttempt('attempt-2')],
    ['the attempt ID is missing', () => fs.rmSync(path.join(root, '.archive-guard', `${gameId}.attempt`))],
  ])('keeps the seat database when %s', async (_name, change) => {
    change();
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(false);
    expect(labels(database.source)).toEqual(['early', 'late']);
    expect(labels(database.archive)).toEqual(['early']);
  });

  it('keeps the seat database while the MCP server holds the guard to read it', async () => {
    const release = await acquireArchiveGuard(root, gameId);
    const reader = new Database(database.source, { readonly: true });
    try {
      expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database, 50)).toBe(false);
      expect(labels(database.source)).toEqual(['early', 'late']);
    } finally {
      reader.close();
      await release!();
    }
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(true);
  });

  it('rejects stale permission after a contended repeat fails to remove the old attempt ID', async () => {
    const release = await acquireArchiveGuard(root, gameId);
    const oldId = path.join(root, '.archive-guard', `${gameId}.attempt`);
    const rm = fsp.rm.bind(fsp);
    vi.spyOn(fsp, 'rm').mockImplementation(async (file, options) => {
      if (file === oldId) throw new Error('attempt file is locked');
      await rm(file, options);
    });
    try {
      const repeat = await supersedeArchiveAttempt(root, gameId, 0);
      expect(repeat.held).toBe(false);
      expect(fs.readFileSync(oldId, 'utf8')).toBe('attempt-1');
    } finally {
      await release!();
    }
    // The seat missed the failed repeat notification but still must keep its source.
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(false);
    expect(labels(database.source)).toEqual(['early', 'late']);
    expect(labels(database.archive)).toEqual(['early']);
  });

  it('keeps the seat database while a reader in this process holds it', async () => {
    const reader = openSqliteKyselyReadonly(database.source);
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(false);
    expect(labels(database.source)).toEqual(['early', 'late']);
    // Like the web routes: a query, then destroy, which closes the connection.
    await reader.db.selectFrom('rows' as never).selectAll().execute();
    await reader.db.destroy();
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(true);
  });

  it('counts a reader whose close failed until it actually closes', async () => {
    const close = Database.prototype.close;
    vi.spyOn(Database.prototype, 'close').mockImplementationOnce(() => { throw new Error('close failed'); })
      .mockImplementation(function (this: Database.Database) { return close.call(this); });
    const reader = openSqliteKyselyReadonly(database.source);
    expect(() => reader.sqlite.close()).toThrow('close failed');
    expect(isFileOpen(database.source)).toBe(true);
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(false);
    reader.sqlite.close();
    expect(isFileOpen(database.source)).toBe(false);
  });
});

describe('cleanup across Vox Deorum processes', () => {
  /** Lease and removal files left beside the seat database. */
  const markers = () => fs.readdirSync(path.dirname(database.source)).filter(name => name.includes('.vd-'));

  it('keeps the seat database and its sidecars while a telepathist process reads it, then deletes them', async () => {
    const holder = await holdDatabase('telemetry', database.source);
    try {
      expect(sourceFiles()).toEqual(['', '-wal', '-shm']);
      expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(false);
      expect(sourceFiles()).toEqual(['', '-wal', '-shm']);
      expect(labels(database.archive)).toEqual(['early']);
    } finally {
      await holder.release();
    }
    expect(markers()).toEqual([]);
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(true);
    expect(sourceFiles()).toEqual([]);
    expect(labels(database.archive)).toEqual(['early', 'late']);
  }, 60000);

  it('keeps the seat database when another process opens it while the archive copy is rebuilt', async () => {
    const backup = Database.prototype.backup;
    const entered = deferred();
    const gate = deferred();
    vi.spyOn(Database.prototype, 'backup').mockImplementation(async function (this: Database.Database, dest, options) {
      if (this.name === database.source) {
        entered.resolve();
        await gate.promise;
      }
      return backup.call(this, dest, options);
    });
    const cleanup = cleanUpSeatDatabase(root, gameId, 'attempt-1', database);
    await entered.promise;
    const holder = await holdDatabase('telemetry', database.source);
    try {
      gate.resolve();
      expect(await cleanup).toBe(false);
      expect(sourceFiles()).toEqual(['', '-wal', '-shm']);
      expect(labels(database.archive)).toEqual(['early']);
    } finally {
      gate.resolve();
      await holder.release();
    }
  }, 60000);

  it('ignores a lease of an exited process on this host but keeps one from another host', async () => {
    const exited = launchMockFixture(() => spawnSync(process.execPath, ['-e', ''])).pid;
    const stale = `${database.source}.vd-open-${exited}-stale`;
    fs.writeFileSync(stale, JSON.stringify({ pid: exited, host: os.hostname() }));
    const remote = `${database.source}.vd-open-${process.pid}-remote`;
    fs.writeFileSync(remote, JSON.stringify({ pid: process.pid, host: `${os.hostname()}-container` }));
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(false);
    expect(fs.existsSync(stale)).toBe(false);
    fs.rmSync(remote);
    expect(await cleanUpSeatDatabase(root, gameId, 'attempt-1', database)).toBe(true);
    expect(markers()).toEqual([]);
  });
});

describe('refreshArchiveAndRemove', () => {
  it('keeps the source and the earlier copy when the source is reopened during the refresh', async () => {
    const refresh = refreshArchiveAndRemove(database);
    const reopened = openSqliteKyselyReadonly(database.source);
    expect(await refresh).toBe(false);
    reopened.sqlite.close();
    expect(labels(database.source)).toEqual(['early', 'late']);
    expect(labels(database.archive)).toEqual(['early']);
    expect(fs.readdirSync(path.dirname(database.archive)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });
});
