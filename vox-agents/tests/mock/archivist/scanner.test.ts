/**
 * Tests for the Archivist archive scanner.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanArchive } from '../../../src/archivist/pipeline/scanner.js';

let tempDir: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    tempDir = undefined;
  }
});

/** Create a minimal game DB with one LLM-controlled player. */
function createGameDb(dbPath: string): void {
  const db = new Database(dbPath);
  db.exec('CREATE TABLE FlavorChanges (ID INTEGER PRIMARY KEY, Key INTEGER, IsLatest INTEGER)');
  db.prepare('INSERT INTO FlavorChanges (Key, IsLatest) VALUES (0, 1)').run();
  db.close();
}

/** Create a temp archive containing one experiment and force its file enumeration order. */
function createArchive(fileOrder: string[]): { archivePath: string; experimentPath: string } {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-scanner-'));
  const experimentPath = path.join(tempDir, 'experiment');
  fs.mkdirSync(experimentPath);

  const telemetryFile = 'game-player-0.db';
  for (const file of fileOrder) {
    if (file === telemetryFile) {
      fs.writeFileSync(path.join(experimentPath, file), '');
    } else {
      createGameDb(path.join(experimentPath, file));
    }
  }

  const originalReaddirSync = fs.readdirSync;
  vi.spyOn(fs, 'readdirSync').mockImplementation(((target: fs.PathLike, options?: unknown) => {
    if (path.resolve(String(target)) === experimentPath && options === undefined) {
      return [...fileOrder];
    }
    return (originalReaddirSync as (path: fs.PathLike, options?: unknown) => unknown)(target, options);
  }) as typeof fs.readdirSync);

  return { archivePath: tempDir, experimentPath };
}

describe('scanArchive game database selection', () => {
  it.each([
    ['newest first', ['game_200.db', 'game_100.db', 'game-player-0.db'], 'game_200.db'],
    ['oldest first', ['game-player-0.db', 'game_100.db', 'game_200.db'], 'game_200.db'],
    ['longer timestamp first', ['game_1000.db', 'game_200.db', 'game-player-0.db'], 'game_1000.db'],
  ])('selects the latest timestamp when files are enumerated %s', async (_label, fileOrder, expected) => {
    const { archivePath, experimentPath } = createArchive(fileOrder);

    const entries = await scanArchive(archivePath);

    expect(entries).toHaveLength(1);
    expect(entries[0].gameId).toBe('game');
    expect(entries[0].gameDbPath).toBe(path.join(experimentPath, expected));
  });
});
