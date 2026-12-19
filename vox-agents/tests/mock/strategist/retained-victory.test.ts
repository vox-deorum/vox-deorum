/**
 * Tests for how StrategistSession (src/strategist/session/strategist-session.ts) finishes a headless
 * game whose config has `retention`: it publishes only after a complete archive, after its seats
 * finished their snapshots and the host exited, and the game counts as complete, releasing its
 * seating cell as completed, only once publication succeeds. Without `retention` a victory counts
 * as before. The host, publication and summary are stand-ins; their own tests cover the files.
 */

import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { installMockMcpClient, structuredResult } from '../../helpers/mock-mcp-client.js';

const standalone = vi.hoisted(() => ({
  prefix: 'VD-1',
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
  discardAttemptFolder: vi.fn(async () => {}),
}));

vi.mock('../../../src/game/game-summary.js', () => ({
  buildGameSummary: vi.fn(async () => ({ gameID: 'G1' })),
}));

import { StrategistSession } from '../../../src/strategist/session/strategist-session.js';
import { discardAttemptFolder, publishRetainedGame } from '../../../src/game/retention.js';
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
function session(retention: object | undefined, seat: Record<string, unknown> = {}, player: object = { strategist: 'none-strategist' }) {
  const manager = { attachGameID: vi.fn(), releaseCell: vi.fn(async () => {}) };
  const s = new StrategistSession({
    name: 'self-play', type: 'strategist', production: 'none', autoPlay: true, gameMode: 'start',
    llmPlayers: { 7: player }, ...(retention ? { retention } : {}),
  } as any, manager as any, claim as any, true);
  (s as any).state = 'running';
  (s as any).gameID = 'G1';
  (s as any).activePlayers.set(7, {
    playerID: 7, abort: vi.fn(), setStrategistMark: vi.fn(async () => {}), setArchivePermission: vi.fn(() => true),
    revokeArchivePermission: vi.fn(), whenClosed: async () => {}, finishedSnapshot: snapshot, getContextId: () => 'G1-player-7',
    ...seat,
  });
  return { s, manager };
}

/** Deliver a victory and wait for the session's shutdown. */
async function win(s: StrategistSession, params = complete()): Promise<void> {
  await (s as any).handlePlayerVictory(params);
}

beforeEach(() => {
  const mcp = installMockMcpClient();
  mcp.respondWith('lua-executor', structuredResult({ Success: true }));
  mcp.respondWith('set-strategist', structuredResult(true));
  vi.clearAllMocks();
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
