import fs from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkRetainedArchive, discardAttemptFolder, fullArchiveRetention, publishClaimedGame, publishRecording, publishRetainedGame,
  RecordingPublicationError, resolveRetention, retentionDefaults, retentionProblem, type ResolvedRetention, type RetainedArchive,
} from '../../../src/game/retention.js';
import { SeatingStateManager } from '../../../src/game/seating/state.js';

// Pass file opens through, so one test can fail the flush after the recording's bytes were written.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: vi.fn(actual.open) };
});

let root: string;
let attempt: string;
let destination: string;
let run: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd-retention-'));
  attempt = join(root, 'data', 'G1-archive-1234');
  destination = join(root, 'archive', 'self-play');
  run = join(root, 'runs', 'vd-abc');
  await mkdir(attempt, { recursive: true });
  await mkdir(join(run, 'Logs'), { recursive: true });
  for (const name of ['G1_1.db', 'G1-player-7.db', 'G1_2.Civ5Save', 'G1.zip']) await writeFile(join(attempt, name), name);
  await writeFile(join(run, 'server.log'), 'log');
  await writeFile(join(run, 'Logs', 'Lua.log'), 'lua');
  // Copied assets that pruning could not remove, such as a database Windows kept locked.
  await mkdir(join(run, 'cache'));
  await writeFile(join(run, 'cache', 'stats.db'), 'cache');
  await writeFile(join(run, 'Civ5DebugDatabase.db'), 'assets');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

/** A complete archive report for game G1 with every optional copy present. */
function archive(): RetainedArchive {
  return {
    gameID: 'G1', winner: 3, turn: 301, victoryType: 2, folder: attempt, attemptId: 'a1',
    database: join(attempt, 'G1_1.db'), save: join(attempt, 'G1_2.Civ5Save'), recording: join(attempt, 'G1.zip'),
    telemetry: [{ source: join(root, 'telemetry', 'G1-player-7.db'), archive: join(attempt, 'G1-player-7.db') }],
  };
}

/** Publish game G1 with the given options and its one seat and run folder. */
const publish = (retention: ResolvedRetention, report = archive()) => publishRetainedGame({
  archive: report, retention, destination, seats: [join(attempt, 'G1-player-7.db')], runDirs: [run], summary: { gameID: 'G1' },
});

/** Every file below the destination, with forward slashes. */
async function published(): Promise<string[]> {
  const entries = await readdir(destination, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isFile())
    .map(entry => join(entry.parentPath, entry.name).slice(destination.length + 1).replaceAll('\\', '/')).sort();
}

describe('retention settings', () => {
  it('fills the defaults: summary and final save only', () => {
    expect(resolveRetention({})).toEqual({ gameDatabase: false, seatTelemetry: false, rlRecording: false, saves: 'final', logs: false });
    expect(resolveRetention({ gameDatabase: true, saves: 'none' })).toEqual({ ...retentionDefaults, gameDatabase: true, saves: 'none' });
  });

  it('names the field of a wrong value or an unknown option', () => {
    expect(() => resolveRetention({ saves: 'all' })).toThrow(/retention\.saves/);
    expect(() => resolveRetention({ logs: 'yes' })).toThrow(/retention\.logs/);
    expect(() => resolveRetention({ gameDB: true })).toThrow(/retention\.gameDB/);
    expect(() => resolveRetention([])).toThrow(/object/);
  });

  it('accepts retention only for headless runs and leaves configs without it alone', () => {
    expect(retentionProblem({}, false)).toBeUndefined();
    expect(retentionProblem({ retention: {} }, true)).toBeUndefined();
    expect(retentionProblem({ retention: {} }, false)).toMatch(/--headless/);
    expect(retentionProblem({ retention: { saves: 'all' } as any }, true)).toMatch(/retention\.saves/);
  });
});

describe('checkRetainedArchive', () => {
  /** A victory notification as MCP sends it for a retained game. */
  const victory = (data: Record<string, unknown> = {}) => ({
    playerID: 3, turn: 301,
    data: {
      gameID: 'G1', hostPrefix: 'VD-1', victoryType: 2, archiveSucceeded: true, archiveFolder: attempt,
      databasePath: join(attempt, 'G1_1.db'), savePath: join(attempt, 'G1_2.Civ5Save'), recordingPath: null,
      attemptId: 'a1', archivedTelemetry: archive().telemetry, ...data,
    },
  });
  const expected = { gameID: 'G1', prefix: 'VD-1', retention: retentionDefaults };

  it('accepts a complete archive of this host and game', () => {
    expect(checkRetainedArchive(victory(), expected)).toMatchObject({
      gameID: 'G1', winner: 3, turn: 301, victoryType: 2, save: join(attempt, 'G1_2.Civ5Save'), recording: undefined,
    });
  });

  it('refuses a failed, partial or foreign archive', () => {
    expect(checkRetainedArchive(victory({ archiveSucceeded: false }), expected)).toMatch(/did not complete/);
    expect(checkRetainedArchive(victory({ archiveSucceeded: undefined }), expected)).toMatch(/did not complete/);
    expect(checkRetainedArchive(victory({ savePath: null }), expected)).toMatch(/victory save/);
    expect(checkRetainedArchive(victory(), { ...expected, retention: { ...retentionDefaults, rlRecording: true } })).toMatch(/recording/);
    expect(checkRetainedArchive(victory({ hostPrefix: 'VD-2' }), expected)).toMatch(/host/);
    expect(checkRetainedArchive(victory({ gameID: 'G2' }), expected)).toMatch(/game/);
  });

  it('needs no save copy when saves are none', () => {
    expect(checkRetainedArchive(victory({ savePath: null }), { ...expected, retention: { ...retentionDefaults, saves: 'none' } }))
      .toMatchObject({ save: undefined });
  });
});

describe('publishRetainedGame', () => {
  it('publishes only the summary and the final save by default', async () => {
    await publish(retentionDefaults);
    expect(await published()).toEqual(['G1.json', 'G1_2.Civ5Save']);
    expect(JSON.parse(await readFile(join(destination, 'G1.json'), 'utf8'))).toEqual({ gameID: 'G1' });
  });

  it.each([
    [{ gameDatabase: true, saves: 'none' as const }, ['G1.json', 'G1_1.db']],
    [{ seatTelemetry: true, saves: 'none' as const }, ['G1-player-7.db', 'G1.json']],
    [{ gameDatabase: true, seatTelemetry: true, rlRecording: true }, ['G1-player-7.db', 'G1.json', 'G1.zip', 'G1_1.db', 'G1_2.Civ5Save']],
    [{ logs: true, saves: 'none' as const }, ['G1-logs/vd-abc/Logs/Lua.log', 'G1-logs/vd-abc/server.log', 'G1.json']],
  ])('publishes each requested artifact on its own, and never copied assets: %o', async (options, files) => {
    await publish({ ...retentionDefaults, ...options });
    expect(await published()).toEqual(files);
  });

  it('leaves no summary or partial copies when the final copy fails, and keeps the local files', async () => {
    const report = { ...archive(), save: join(attempt, 'missing.Civ5Save') };
    await expect(publish({ ...retentionDefaults, gameDatabase: true, logs: true }, report)).rejects.toThrow();
    expect(await published()).toEqual([]);
    expect((await readdir(attempt)).sort()).toEqual(['G1-player-7.db', 'G1.zip', 'G1_1.db', 'G1_2.Civ5Save']);
    expect(await readdir(run)).toContain('server.log');
  });

  it('refuses to replace a file already in the archive folder and leaves it in place', async () => {
    await mkdir(destination, { recursive: true });
    await writeFile(join(destination, 'G1_2.Civ5Save'), 'earlier');
    await expect(publish({ ...retentionDefaults, gameDatabase: true })).rejects.toThrow(/already exists/);
    expect(await published()).toEqual(['G1_2.Civ5Save']);
    expect(await readFile(join(destination, 'G1_2.Civ5Save'), 'utf8')).toBe('earlier');
  });

  it('removes only an attempt folder named for its game', async () => {
    const other = join(root, 'data', 'G2-archive-1');
    await mkdir(other);
    await expect(discardAttemptFolder({ ...archive(), folder: other })).rejects.toThrow();
    await discardAttemptFolder(archive());
    expect(await readdir(join(root, 'data'))).toEqual(['G2-archive-1']);
  });
});

describe('recordings folder', () => {
  let recordings: string;
  const retention = { ...retentionDefaults, rlRecording: true };

  beforeEach(async () => {
    recordings = join(root, 'recordings');
    await mkdir(recordings);
  });

  /** Publish game G1 into the archive folder with its recording going to the recordings folder. */
  const publishApart = () => publishRetainedGame({
    archive: archive(), retention, destination, seats: [], runDirs: [], summary: { gameID: 'G1' }, recordingsDir: recordings,
  });

  it.each([true, false])('keeps the ZIP out of a named experiment and its staging (flat=%s)', async flat => {
    const experiment = join(root, 'results', 'hard-ai');
    const manager = new SeatingStateManager({
      configName: 'self-play', configSlots: [7], totalSeats: 8, seedCount: 1, seedSets: [{ sync: 12, map: 34 }],
      experiment: { dir: experiment, repetition: 1, flat },
    });
    const claim = (await manager.claimNextCell())!;
    await manager.attachGameID(claim, 'G1');
    const selection = { archive: archive(), retention, seats: [], runDirs: [], summary: { gameID: 'G1' }, recordingsDir: recordings };
    expect(await publishClaimedGame(selection, manager, claim)).toBe(true);
    expect(await readdir(recordings)).toEqual(['G1.zip']);
    expect(await readFile(join(recordings, 'G1.zip'), 'utf8')).toBe('G1.zip');
    expect((await readdir(experiment, { recursive: true })).filter(file => file.includes('.zip'))).toEqual([]);
  });

  it('accepts the same recording again and never replaces a different one', async () => {
    await publishRecording(join(attempt, 'G1.zip'), recordings, 'G1');
    await publishRecording(join(attempt, 'G1.zip'), recordings, 'G1');
    await writeFile(join(recordings, 'G1.zip'), 'other!');
    await expect(publishApart()).rejects.toThrow(RecordingPublicationError);
    expect(await readFile(join(recordings, 'G1.zip'), 'utf8')).toBe('other!');
    expect(await readdir(recordings)).toEqual(['G1.zip']);
    expect(await published()).toEqual([]);
  });

  it('leaves no recording, partial or summary when the copy cannot be completed', async () => {
    vi.mocked(open).mockRejectedValueOnce(new Error('EIO: flush failed'));
    await expect(publishApart()).rejects.toThrow(/G1\.zip.*flush failed/);
    expect(await readdir(recordings)).toEqual([]);
    expect(await published()).toEqual([]);
  });

  it('keeps a complete recording when the game fails after it was published', async () => {
    // A folder where the summary's temporary file goes makes the step after the recording fail.
    await mkdir(join(destination, 'G1.json.tmp'), { recursive: true });
    await expect(publishApart()).rejects.toThrow();
    expect(await readdir(recordings)).toEqual(['G1.zip']);
    expect(await published()).toEqual([]);
  });
});

describe('named experiment publication', () => {
  /** Both workers use the same shared results directory, independently of the local archive. */
  function worker(flat = false) {
    return new SeatingStateManager({
      configName: 'self-play', configSlots: [7], totalSeats: 8,
      seedCount: 1, seedSets: [{ sync: 12, map: 34 }],
      experiment: { dir: join(root, 'results', 'hard-ai'), repetition: 1, flat },
    });
  }

  /** Build the selected publication from the fixture's final copies. */
  function selection(retention: ResolvedRetention, summary?: unknown) {
    return { archive: archive(), retention, seats: [join(attempt, 'G1-player-7.db')], runDirs: [run], summary };
  }

  it('omits recordings and summaries without retention even with capture in the environment', async () => {
    vi.stubEnv('VOX_RL_CAPTURE', '1');
    const manager = worker();
    const claim = (await manager.claimNextCell())!;
    await manager.attachGameID(claim, 'G1');
    destination = join(root, 'results', 'hard-ai', 'mcp-server', 'archive', 'self-play');
    expect(await publishClaimedGame(selection(fullArchiveRetention()), manager, claim)).toBe(true);
    expect(await published()).toEqual(['G1-player-7.db', 'G1_1.db', 'G1_2.Civ5Save']);
    const state = JSON.parse(await readFile(join(root, 'results', 'hard-ai', 'seating.json'), 'utf8'));
    expect(state.places[0].gameFile).toBe('mcp-server/archive/self-play/G1_1.db');
    expect(await worker().getCellStatusCounts()).toMatchObject({ completed: 1, inProgress: 0 });
    expect(await readdir(join(root, 'results', 'hard-ai', 'staging'))).toEqual([]);
  });

  it('publishes the retention selection and summary beside other games', async () => {
    const manager = worker();
    const claim = (await manager.claimNextCell())!;
    await manager.attachGameID(claim, 'G1');
    destination = join(root, 'results', 'hard-ai', 'mcp-server', 'archive', 'self-play');
    expect(await publishClaimedGame(selection(retentionDefaults, { gameID: 'G1' }), manager, claim)).toBe(true);
    expect(await published()).toEqual(['G1.json', 'G1_2.Civ5Save']);
    expect(await manager.claimNextCell()).toBeNull();
  });

  it.each([true, false])('retries after interruption before the last file (flat=%s)', async flat => {
    const manager = worker(flat);
    const claim = (await manager.claimNextCell())!;
    await manager.attachGameID(claim, 'G1');
    const experiment = join(root, 'results', 'hard-ai');
    destination = flat ? experiment : join(experiment, 'mcp-server', 'archive', 'self-play');
    const rename = fs.renameSync;
    // Fail only the final move, leaving a real save beside the missing summary.
    const interrupted = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (to === join(destination, 'G1.json')) throw new Error('interrupted');
      rename(from, to);
    });
    try {
      await expect(publishClaimedGame(selection(retentionDefaults, {}), manager, claim)).rejects.toThrow('interrupted');
    } finally {
      interrupted.mockRestore();
    }
    expect(await readFile(join(destination, 'G1_2.Civ5Save'), 'utf8')).toBe('G1_2.Civ5Save');
    await manager.releaseCell(claim, false);
    expect(await worker(flat).claimNextCell()).toMatchObject({ place: 0, attempt: 1 });
  });

  it('removes failed staging copies but leaves the private archive and any earlier publication alone', async () => {
    const manager = worker();
    const claim = (await manager.claimNextCell())!;
    await manager.attachGameID(claim, 'G1');
    const incomplete = selection(fullArchiveRetention());
    incomplete.archive.save = join(attempt, 'missing.Civ5Save');
    await expect(publishClaimedGame(incomplete, manager, claim)).rejects.toThrow();
    expect(await readdir(join(root, 'results', 'hard-ai', 'staging'))).toEqual([]);
    expect(await readdir(attempt)).toContain('G1_1.db');
    expect(await manager.getCellStatusCounts()).toMatchObject({ completed: 0, inProgress: 1 });
    await manager.releaseCell(claim, false);

    const peer = worker();
    const retry = (await peer.claimNextCell())!;
    await peer.attachGameID(retry, 'G1');
    expect(await publishClaimedGame(selection(retentionDefaults, { gameID: 'G1' }), peer, retry)).toBe(true);
    expect(await publishClaimedGame(selection(fullArchiveRetention()), manager, claim)).toBe(false);
    destination = join(root, 'results', 'hard-ai', 'mcp-server', 'archive', 'self-play');
    expect(await published()).toEqual(['G1.json', 'G1_2.Civ5Save']);
    expect(await readdir(join(root, 'results', 'hard-ai', 'staging'))).toEqual([]);
  });
});
