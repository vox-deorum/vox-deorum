/**
 * Tests for how StrategistSession (src/strategist/session/strategist-session.ts) finishes a headless
 * game whose config has `retention`: it publishes only after a complete archive, after its seats
 * finished their snapshots and the host exited, and the game counts as complete, releasing its
 * seating cell as completed, only once publication succeeds. Without `retention` a victory counts
 * as before. The host, publication and summary are stand-ins; their own tests cover the files.
 */

import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installMockMcpClient, structuredResult } from '../../helpers/mock-mcp-client.js';

const standalone = vi.hoisted(() => ({
  prefix: 'VD-1',
  startGame: vi.fn(async (): Promise<boolean> => true),
  hasCheckpoint: vi.fn(async () => true),
  onGameExit: vi.fn(),
  killGame: vi.fn(async () => true),
  close: vi.fn(async (requestClose: () => Promise<unknown>) => { await requestClose(); }),
  destroy: vi.fn(),
  retainedRuns: vi.fn(async () => ['run-1']),
  discardGameFiles: vi.fn(async () => {}),
}));

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

vi.mock('../../../src/game/vox-civilization.js', () => ({
  voxCivilization: { onGameExit: vi.fn(), onGameBound: vi.fn(), destroy: vi.fn(), killGame: vi.fn(async () => true) },
}));

vi.mock('../../../src/game/standalone-host.js', () => ({
  StandaloneHost: class {
    /** Share the host's spies across the test. */
    constructor() { Object.assign(this, standalone); }
  },
}));

vi.mock('../../../src/game/retention.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/game/retention.js')>(),
  publishRetainedGame: vi.fn(async () => {}),
  publishClaimedGame: vi.fn(async () => true),
  discardAttemptFolder: vi.fn(async () => {}),
}));

vi.mock('../../../src/game/game-summary.js', () => ({
  buildGameSummary: vi.fn(async () => ({ gameID: 'G1' })),
}));

vi.mock('../../../src/agents/models/resolution.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/agents/models/resolution.js')>(),
  ensureModelsResolved: vi.fn(async () => {}),
}));

import { StrategistSession } from '../../../src/strategist/session/strategist-session.js';
import { discardAttemptFolder, publishClaimedGame, publishRetainedGame, RecordingPublicationError } from '../../../src/game/retention.js';
import { buildGameSummary } from '../../../src/game/game-summary.js';
import { packageRoot } from '../../../src/portable/layout.js';

const snapshot = { source: '/telemetry/G1-player-7.db', archive: '/data/G1-archive-1/G1-player-7.db' };
const claim = { seatingMap: {}, rotation: 0, seedIndex: 0, claimedAt: 'now' };

/** A complete archive report for game G1 played by host VD-1. */
const complete = (data: Record<string, unknown> = {}) => ({
  event: 'PlayerVictory', playerID: 3, turn: 301,
  data: {
    gameID: 'G1', hostPrefix: 'VD-1', victoryType: 2, archiveSucceeded: true, archiveFolder: '/data/G1-archive-1',
    databasePath: '/data/G1-archive-1/G1_1.db', savePath: '/data/G1-archive-1/G1_2.Civ5Save', recordingPath: null,
    attemptId: 'a1', archivedTelemetry: [snapshot], ...data,
  },
});

/** A headless autoplay session bound to G1 with seat 7 (the built-in AI by default) that finished its snapshot. */
function session(retention: object | undefined, seat: Record<string, unknown> = {}, player: object = { strategist: 'none-strategist' }, named = false) {
  const manager = { attachGameID: vi.fn(), releaseCell: vi.fn(async () => {}), renewClaim: vi.fn(async () => true) };
  const activeClaim = named ? { ...claim, place: 0, attempt: 0 } : claim;
  const s = new StrategistSession({
    name: 'self-play', type: 'strategist', production: 'none', autoPlay: true, gameMode: 'start',
    llmPlayers: { 7: player }, ...(retention ? { retention } : {}),
  } as any, manager as any, activeClaim as any, true);
  (s as any).state = 'running';
  (s as any).gameID = 'G1';
  (s as any).activePlayers.set(7, {
    playerID: 7, abort: vi.fn(), setStrategistMark: vi.fn(async () => {}), setReportTimeline: vi.fn(), setArchivePermission: vi.fn(() => true),
    revokeArchivePermission: vi.fn(), whenClosed: async () => {}, finishedSnapshot: snapshot, getContextId: () => 'G1-player-7',
    ...seat,
  });
  return { s, manager, activeClaim };
}

/** Deliver a victory and wait for the session's shutdown. */
async function win(s: StrategistSession, params = complete()): Promise<void> {
  await (s as any).handlePlayerVictory(params);
}

beforeEach(() => {
  const mcp = installMockMcpClient();
  mcp.respondWith('lua-executor', structuredResult({ Success: true }));
  mcp.respondWith('set-strategist', structuredResult(true));
  mcp.respondWith('set-production-mode', structuredResult(true));
  vi.clearAllMocks();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe('retained headless victory', () => {
  it('counts the game only after publishing the summary and files, then removes its local copies', async () => {
    const { s, manager } = session({});
    await win(s);
    expect(publishRetainedGame).toHaveBeenCalledWith(expect.objectContaining({
      destination: path.join(packageRoot, 'mcp-server', 'archive', 'self-play'),
      seats: [snapshot.archive], runDirs: ['run-1'], summary: { gameID: 'G1' },
    }));
    expect(standalone.close).toHaveBeenCalledBefore(vi.mocked(publishRetainedGame));
    expect(s.succeeded).toBe(true);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, true);
    expect(discardAttemptFolder).toHaveBeenCalledOnce();
    expect(standalone.discardGameFiles).toHaveBeenCalledOnce();
  });

  it('reports the model a playing seat runs, with its strategist\'s reasoning tier and the seat override', async () => {
    const { s } = session({}, {}, { strategist: 'simple-strategist', llms: { default: { provider: 'openai', name: 'seat-model' } } });
    await win(s);
    const input = vi.mocked(buildGameSummary).mock.calls[0]![0];
    expect(input.seats[7]).toMatchObject({ strategist: 'simple-strategist', model: 'openai/seat-model@medium' });
  });

  it('keeps every local file and releases the cell as failed when publication fails', async () => {
    vi.mocked(publishRetainedGame).mockRejectedValueOnce(new Error('ENOSPC: no space left on device'));
    const { s, manager } = session({});
    await win(s);
    expect(s.succeeded).toBe(false);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, false);
    expect(discardAttemptFolder).not.toHaveBeenCalled();
    expect(standalone.discardGameFiles).not.toHaveBeenCalled();
  });

  it.each([
    ['a failed archive', complete({ archiveSucceeded: false }), {}],
    ['a missing archive result', { event: 'PlayerVictory', playerID: 3, turn: 301, data: { gameID: 'G1', attemptId: null, archivedTelemetry: [] } }, {}],
    ['a seat MCP did not archive', complete(), { setArchivePermission: vi.fn(() => false) }],
    ['a seat that kept its telemetry', complete(), { finishedSnapshot: undefined }],
  ])('does not publish after %s', async (_case, params, seat) => {
    const { s, manager } = session({}, seat);
    await win(s, params as ReturnType<typeof complete>);
    expect(publishRetainedGame).not.toHaveBeenCalled();
    expect(s.succeeded).toBe(false);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, false);
    expect(standalone.discardGameFiles).not.toHaveBeenCalled();
  });

  it('does not publish a victory that arrives while no seat is running', async () => {
    const { s, manager } = session({});
    (s as any).activePlayers.clear();
    await win(s);
    expect(publishRetainedGame).not.toHaveBeenCalled();
    expect(s.succeeded).toBe(false);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, false);
  });

  it('counts a victory as before when the config has no retention', async () => {
    const { s, manager } = session(undefined);
    await win(s, { event: 'PlayerVictory', playerID: 3, turn: 301, data: { gameID: 'G1', attemptId: 'a1', archivedTelemetry: [] } } as any);
    expect(s.succeeded).toBe(true);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, true);
    expect(publishRetainedGame).not.toHaveBeenCalled();
    expect(standalone.retainedRuns).not.toHaveBeenCalled();
  });
});

describe('named headless victory', () => {
  it('publishes a complete private archive without retention or a summary', async () => {
    vi.stubEnv('VOX_RL_CAPTURE', '1');
    const { s, manager, activeClaim } = session(undefined, {}, undefined, true);
    await win(s, complete({}));
    expect(publishClaimedGame).toHaveBeenCalledWith(expect.objectContaining({
      retention: { gameDatabase: true, seatTelemetry: true, rlRecording: false, saves: 'final', logs: false },
      seats: [snapshot.archive], summary: undefined,
    }), manager, activeClaim);
    expect(standalone.close).toHaveBeenCalledBefore(vi.mocked(publishClaimedGame));
    expect(buildGameSummary).not.toHaveBeenCalled();
    expect(manager.releaseCell).not.toHaveBeenCalled();
    expect(s.succeeded).toBe(true);
    expect(discardAttemptFolder).toHaveBeenCalledOnce();
    expect(standalone.discardGameFiles).toHaveBeenCalledOnce();
  });

  it('requires the private result even for a named game with no retention section', async () => {
    const { s, manager, activeClaim } = session(undefined, {}, undefined, true);
    await win(s, complete({ archiveSucceeded: false }));
    expect(publishClaimedGame).not.toHaveBeenCalled();
    expect(s.succeeded).toBe(false);
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(activeClaim, false);
    expect(discardAttemptFolder).not.toHaveBeenCalled();
  });

  it('fails the game and the worker exit status when its recording cannot be published', async () => {
    vi.stubEnv('VD_RECORDINGS_DIR', '/recordings');
    vi.mocked(publishClaimedGame).mockRejectedValueOnce(new RecordingPublicationError('Could not publish the recording'));
    const { s, manager, activeClaim } = session({ rlRecording: true }, {}, undefined, true);
    const before = process.exitCode;
    try {
      await win(s, complete({ recordingPath: '/data/G1-archive-1/G1.zip' }));
      expect(publishClaimedGame).toHaveBeenCalledWith(expect.objectContaining({ recordingsDir: '/recordings' }), manager, activeClaim);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = before;
    }
    expect(s.succeeded).toBe(false);
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(activeClaim, false);
    expect(standalone.discardGameFiles).not.toHaveBeenCalled();
  });

  it('does not count a finished game when its shared claim is no longer owned', async () => {
    vi.mocked(publishClaimedGame).mockResolvedValueOnce(false);
    const { s, manager, activeClaim } = session({}, {}, undefined, true);
    await win(s);
    expect(publishClaimedGame).toHaveBeenCalledWith(expect.objectContaining({ summary: { gameID: 'G1' } }), manager, activeClaim);
    expect(s.succeeded).toBe(false);
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(activeClaim, false);
    expect(standalone.discardGameFiles).not.toHaveBeenCalled();
  });

  it('renews the same claim through launch, play, live recovery and shutdown, stopping on publication', async () => {
    vi.useFakeTimers();
    let finishLaunch!: (started: boolean) => void;
    standalone.startGame.mockImplementationOnce(async () => new Promise<boolean>(resolve => { finishLaunch = resolve; }));
    let finishClose!: () => void;
    standalone.close.mockImplementationOnce(async () => new Promise<void>(resolve => { finishClose = resolve; }));
    const { s, manager, activeClaim } = session({}, {}, undefined, true);
    const started = s.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(manager.renewClaim).toHaveBeenCalledExactlyOnceWith(activeClaim);
    finishLaunch(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(manager.renewClaim).toHaveBeenCalledTimes(2);

    // The checkpoint restart stays within this session and reuses its claim.
    await (s as any).handleGameExit(1);
    expect(standalone.startGame).toHaveBeenLastCalledWith('LoadGame.lua', false, undefined, undefined);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(manager.renewClaim).toHaveBeenCalledTimes(3);
    const ending = win(s);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.succeeded).toBe(false);
    expect(manager.renewClaim).toHaveBeenCalledTimes(4);
    finishClose();
    await ending;
    await started;
    expect(s.succeeded).toBe(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(manager.renewClaim).toHaveBeenCalledTimes(4);
  });

  it('keeps configuration validation fatal for named workers', async () => {
    const { s, manager, activeClaim } = session({}, {}, undefined, true);
    s.config.game = { speed: 'Fast' as any };
    await expect(s.start()).rejects.toThrow(/game.speed/);
    await s.shutdown();
    expect(standalone.startGame).not.toHaveBeenCalled();
    expect(s.retryableFailure).toBe(false);
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(activeClaim, false);
  });

  it('releases a failed claim once and stops if the host did not close', async () => {
    standalone.close.mockRejectedValueOnce(new Error('Wine did not stop'));
    const { s, manager, activeClaim } = session({}, {}, undefined, true);
    await expect(win(s)).rejects.toThrow(/Failed to close standalone game/);
    expect(publishClaimedGame).not.toHaveBeenCalled();
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(activeClaim, false);
    expect(s.retryableFailure).toBe(false);
    expect(standalone.discardGameFiles).not.toHaveBeenCalled();
  });
});
