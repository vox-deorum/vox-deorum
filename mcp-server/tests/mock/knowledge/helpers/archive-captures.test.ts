/**
 * Tests for capture-recording publication in the archive utility
 * (src/knowledge/helpers/archive.ts). A finalized recording is published through
 * the recording archive script as a ZIP of the game's files, skipping derived
 * training data; a failed package keeps the source and any earlier ZIP in place.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Mutable state shared with the hoisted vi.mock factories below. */
const mockEnv = vi.hoisted(() => ({ documentsPath: '', gameId: 'game-1', failRawArchive: false }));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    execFile: vi.fn((...args: any[]) => {
      const callback = args.at(-1) as (error: Error | null, stdout?: string, stderr?: string) => void;
      if (mockEnv.failRawArchive) {
        callback(new Error('raw archive forced to fail by the test'));
        return {};
      }
      return actual.execFile(...args);
    }),
  };
});

vi.mock('../../../../src/utils/config.js', () => ({
  getDocumentsPath: vi.fn(async () => mockEnv.documentsPath),
}));

import Database from 'better-sqlite3';
import fs from 'fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import os from 'os';
import path from 'path';
import { archiveGameData, archiveRetainedGameData } from '../../../../src/knowledge/helpers/archive.js';

const streamPath = 'segments/player-0/turn-3/world-1/stream.bin';
const streamBytes = Buffer.from([1, 2, 3, 4]);

/** Write one file (creating parent directories) under a root. */
async function writeFileUnder(root: string, relativePath: string, content: string | Buffer): Promise<void> {
  const filePath = path.join(root, relativePath);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content);
}

/** Write a finalized recording tree, including derived training data the package must skip. */
async function writeRecording(root: string): Promise<void> {
  await writeFileUnder(root, 'baselines/static/static-1.bin', 'STATIC');
  await writeFileUnder(root, streamPath, streamBytes);
  await writeFileUnder(root, 'tactical-training/train.bin', 'TRAIN');
}

/** Create a SQLite database holding one committed row. */
async function writeDatabase(dbPath: string, label: string): Promise<void> {
  await fs.mkdir(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec('CREATE TABLE rows (label TEXT)');
  db.prepare('INSERT INTO rows (label) VALUES (?)').run(label);
  db.close();
}

/** Read the single label stored in a database written by writeDatabase. */
function readDatabase(dbPath: string): string {
  const db = new Database(dbPath, { readonly: true });
  try {
    return db.prepare('SELECT label FROM rows').pluck().get() as string;
  } finally {
    db.close();
  }
}

describe('archiveGameData capture wiring', () => {
  const { gameId } = mockEnv;
  const experiment = 'exp-test';
  const originalCwd = process.cwd();
  let root: string;
  let workDir: string;
  let savesDir: string;
  let captureRoot: string;
  let archiveDir: string;
  let zipPath: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'vox-archive-captures-'));
    workDir = path.join(root, 'work');
    await fs.mkdir(workDir, { recursive: true });
    process.chdir(workDir);
    mockEnv.documentsPath = path.join(root, 'documents');
    mockEnv.failRawArchive = false;
    vi.mocked(execFile).mockClear();
    const civDir = path.join(mockEnv.documentsPath, 'My Games', "Sid Meier's Civilization 5");
    savesDir = path.join(civDir, 'ModdedSaves', 'single', 'auto');
    captureRoot = path.join(civDir, 'VoxDeorumRL', gameId);
    archiveDir = path.join(workDir, 'archive', experiment);
    zipPath = path.join(archiveDir, `${gameId}.zip`);
    await writeFileUnder(savesDir, 'auto.Civ5Save', 'SAVE');
  });

  /** Archive this test's game into an experiment folder. */
  function archive(name = experiment) {
    return archiveGameData({ gameId, experiment: name, databasePath: path.join(workDir, 'data', `${gameId}.db`) });
  }

  afterEach(async () => {
    vi.unstubAllEnvs();
    process.chdir(originalCwd);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('publishes the recording as a ZIP of game files and deletes the source folder', async () => {
    await writeRecording(captureRoot);
    const result = await archive();

    expect(result).not.toBeNull();
    const member = `${gameId}/${streamPath}`;
    const stdout = execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-c', [
      'import json, sys, zipfile',
      'with zipfile.ZipFile(sys.argv[1]) as z:',
      '    stream = z.getinfo(sys.argv[2])',
      '    print(json.dumps(dict(members=sorted(z.namelist()), stream=list(z.read(stream)),',
      '                          stored=stream.compress_type == zipfile.ZIP_STORED)))',
    ].join('\n'), zipPath, member], { encoding: 'utf8' });
    expect(JSON.parse(stdout)).toEqual({
      members: [`${gameId}/baselines/static/static-1.bin`, member],
      stream: [...streamBytes],
      stored: true,
    });
    expect(await fs.readdir(path.dirname(captureRoot))).toEqual([]);
    await expect(fs.access(result!.savePath)).resolves.toBeUndefined();
  });

  it('archives the latest save, game and telemetry databases without a capture ZIP', async () => {
    // The older save sorts first, so directory order cannot stand in for modification time.
    await writeFileUnder(savesDir, 'a-older.Civ5Save', 'OLDER');
    const older = new Date('2026-01-01');
    const newer = new Date('2026-01-02');
    await fs.utimes(path.join(savesDir, 'a-older.Civ5Save'), older, older);
    await fs.utimes(path.join(savesDir, 'auto.Civ5Save'), newer, newer);
    await writeDatabase(path.join(workDir, 'data', `${gameId}.db`), 'game');
    await writeDatabase(path.join(root, 'vox-agents', 'telemetry', `${gameId}-player-0.db`), 'telemetry');

    const result = await archive();

    expect(result).not.toBeNull();
    const { savePath, database, telemetry } = result!;
    expect([savePath, database!.archive, telemetry[0]!.archive].map((file) => path.dirname(path.resolve(file))))
      .toEqual([archiveDir, archiveDir, archiveDir]);
    await expect(fs.readFile(savePath, 'utf8')).resolves.toBe('SAVE');
    expect(readDatabase(database!.archive)).toBe('game');
    expect(readDatabase(telemetry[0]!.archive)).toBe('telemetry');
    await expect(fs.access(zipPath)).rejects.toMatchObject({ code: 'ENOENT' });

    await fs.writeFile(path.join(workDir, 'archive', 'blocked'), 'not a directory');
    expect(await archive('blocked')).toBeNull();
  });

  it('keeps the finalized source and the prior ZIP when packaging fails', async () => {
    mockEnv.failRawArchive = true;
    await writeRecording(captureRoot);
    await writeFileUnder(archiveDir, `${gameId}.zip`, 'PRIOR ZIP');

    const result = await archive();

    expect(result).not.toBeNull();
    expect(execFile).toHaveBeenCalledWith(process.execPath,
      [expect.stringMatching(/archive-raw\.mjs$/), captureRoot, archiveDir], expect.any(Object), expect.any(Function));
    await expect(fs.readFile(zipPath, 'utf8')).resolves.toBe('PRIOR ZIP');
    await expect(fs.readFile(path.join(captureRoot, streamPath))).resolves.toEqual(streamBytes);
    await expect(fs.readFile(result!.savePath, 'utf8')).resolves.toBe('SAVE');
  });

  it('packages requested capture from the host root and snapshots a game with saves disabled', async () => {
    const hostRoot = path.join(root, 'custom-captures');
    const databasePath = path.join(workDir, 'data', `${gameId}.db`);
    vi.stubEnv('VOX_RL_CAPTURE_ROOT', hostRoot);
    await writeRecording(path.join(hostRoot, gameId));
    await writeRecording(captureRoot);
    await writeDatabase(databasePath, 'game');
    await fs.rm(savesDir, { recursive: true });

    const result = await archiveRetainedGameData({ gameId, databasePath, recordingSettings: { mapType: 'Communitu_79a' } }, {
      prefix: 'VD-test-host', saves: 'none', rlRecording: true,
    });
    expect(result.complete).toBe(true);
    expect(result.save).toBeUndefined();
    expect(readDatabase(result.database!.archive)).toBe('game');
    expect(result.recording).toBe(path.join(result.folder!, `${gameId}.zip`));
    await expect(fs.access(result.recording!)).resolves.toBeUndefined();
    expect(execFile).toHaveBeenCalledWith(process.execPath,
      [expect.stringMatching(/archive-raw\.mjs$/), path.join(hostRoot, gameId), result.folder, '{"mapType":"Communitu_79a"}'],
      expect.any(Object), expect.any(Function));
    await expect(fs.access(path.join(hostRoot, gameId))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(fs.access(captureRoot)).resolves.toBeUndefined();
  });

  it('takes only private saves and recordings when the installed user folder has newer files', async () => {
    const installed = path.join(root, 'installed');
    const appData = path.join(root, 'localappdata');
    vi.stubEnv('LOCALAPPDATA', appData);
    vi.stubEnv('VD_INSTANCE_DIR', root);
    const captures = path.join(root, 'rl');
    const recording = path.join(captures, 'VD-test-host', gameId);
    vi.stubEnv('VOX_RL_CAPTURE_ROOT', captures);
    await writeFileUnder(appData, 'Vox Populi 64-bit patch/installer-folders.txt', `mygames\t${installed}\n`);
    const installedSaves = path.join(installed, 'ModdedSaves', 'single', 'auto');
    await writeFileUnder(installedSaves, 'AutoSave.Civ5Save', 'UNRELATED');
    await writeFileUnder(installedSaves, 'VD-test-host-Victory.Civ5Save', 'UNRELATED VICTORY');
    await writeRecording(path.join(installed, 'VoxDeorumRL', gameId));
    await fs.utimes(path.join(savesDir, 'auto.Civ5Save'), 1, 1);
    const latest = await archive();
    expect(await fs.readFile(latest!.savePath, 'utf8')).toBe('SAVE');
    const databasePath = path.join(workDir, 'data', `${gameId}.db`);
    await writeDatabase(databasePath, 'game');
    await writeRecording(recording);
    await writeFileUnder(savesDir, 'VD-test-host-Victory.Civ5Save', 'PRIVATE VICTORY');
    const result = await archiveRetainedGameData({ gameId, databasePath }, {
      prefix: 'VD-test-host', saves: 'final', rlRecording: true,
    });
    expect(result.complete).toBe(true);
    expect(await fs.readFile(result.save!, 'utf8')).toBe('PRIVATE VICTORY');
    await expect(fs.access(recording)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(path.join(installedSaves, 'VD-test-host-Victory.Civ5Save'), 'utf8')).toBe('UNRELATED VICTORY');
    expect(await fs.readFile(path.join(installed, 'VoxDeorumRL', gameId, streamPath))).toEqual(streamBytes);
  });
});
