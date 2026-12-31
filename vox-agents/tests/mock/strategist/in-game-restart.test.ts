/**
 * Tests for how StrategistSession (src/strategist/session/strategist-session.ts) handles a
 * reload or a new game started from inside Civ V, driven through MCP notifications:
 *
 * - The hang deadline after `DLLDisconnected` lasts three minutes, ends only at
 *   `DLLConnected`, and is retired by a newer disconnect, a process exit or shutdown.
 * - A new game ID in the same Civ V process is followed. If its seeds differ from the
 *   claim's fixed seeds it keeps playing, archives as `none` and releases the cell as
 *   incomplete. A different ID loaded by crash recovery keeps the strict seed check.
 * - After `PlayerLeftGame` the session waits for the next game without a deadline, and ends
 *   when Civ V closes. Without that notice, the deadline and crash recovery apply.
 *
 * MCP keeps one metadata store per game, so the mock does too: the test switches the
 * current store before sending `GameSwitched`, as MCP opens it before notifying. VoxPlayer
 * is replaced by a light stand-in so player replacement and loop starts are observable;
 * vox-civilization is mocked; the session's settle waits are instant.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from '../../helpers/deferred.js';
import { installMockMcpClient, structuredResult, textResult } from '../../helpers/mock-mcp-client.js';

/** Ordered record of metadata writes, player loop starts, turns passed to seats and Lua scripts, across games. */
const shared = vi.hoisted(() => ({
  events: [] as string[],
  warnings: [] as string[],
  players: [] as Array<{ playerID: number; gameID: string; aborted: boolean; executed: boolean }>,
}));

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

// Capture the session's warnings while keeping the real logger behavior.
vi.mock('../../../src/utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/utils/logger.js')>();
  return {
    ...actual,
    createLogger: (context: string, source?: string) => {
      const logger = actual.createLogger(context, source);
      if (context !== 'StrategistSession') return logger;
      const warn = logger.warn.bind(logger);
      logger.warn = ((message: unknown, ...rest: unknown[]) => {
        shared.warnings.push(String(message));
        return (warn as (...args: unknown[]) => unknown)(message, ...rest);
      }) as typeof logger.warn;
      return logger;
    },
  };
});

vi.mock('../../../src/game/vox-civilization.js', () => ({
  voxCivilization: {
    onGameExit: vi.fn(),
    onGameBound: vi.fn(),
    destroy: vi.fn(),
    killGame: vi.fn(async () => true),
    restoreLaunchSettings: vi.fn(async () => {}),
    updateSkipAnimations: vi.fn(async () => {}),
    setAiObserver: vi.fn(),
    setUseDX11: vi.fn(),
    getGameExecutable: vi.fn(() => 'CivilizationV_DX11.exe'),
    startGame: vi.fn(async () => true),
    isAttached: vi.fn(() => false),
  },
}));

/** The headless game server. It has no saved game yet. */
const server = vi.hoisted(() => ({
  prefix: 'VD-1', startGame: vi.fn(async () => true), onGameExit: vi.fn(), killGame: vi.fn(async () => true),
  hasCheckpoint: vi.fn(async () => false), close: vi.fn(async () => {}), destroy: vi.fn(),
}));
vi.mock('../../../src/game/standalone-host.js', () => ({
  StandaloneHost: class { constructor() { Object.assign(this, server); } },
}));

vi.mock('../../../src/agents/models/resolution.js', () => ({
  ensureModelsResolved: vi.fn(async () => undefined),
  selectModelReference: vi.fn((name: string) => name),
  selectEvaluatorReference: vi.fn(() => undefined),
  lacksMainModel: vi.fn(() => false),
}));

vi.mock('../../../src/knowledge/reference.js', () => ({
  writeGameReference: vi.fn(async () => {}),
}));

vi.mock('../../../src/strategist/seats/vox-player.js', () => ({
  /** Stand-in seat that records its game, whether its loop started and whether it was stopped. */
  VoxPlayer: class {
    playerID: number;
    gameID: string;
    aborted = false;
    executed = false;
    context = { registerTools: async () => {}, store: undefined, resetModelIdentity: () => {} };
    constructor(options: { playerID: number; gameID: string }) {
      this.playerID = options.playerID;
      this.gameID = options.gameID;
      shared.players.push(this);
    }
    execute() {
      this.executed = true;
      shared.events.push(`execute:${this.gameID}`);
    }
    abort() { this.aborted = true; }
    async dispose() {}
    whenClosed() { return Promise.resolve(); }
    setArchivePermission() {}
    revokeArchivePermission() {}
    notifyTurn(turn: number) { shared.events.push(`turn:${this.gameID}:${turn}`); }
    async setStrategistMark() { shared.events.push(`mark:${this.gameID}`); }
    setReportTimeline() {}
    handleConnectionLost() { shared.events.push(`lost:${this.gameID}`); }
    restoreQueuedTurn() {}
    releases = 0;
    async releaseOwedResume() { this.releases++; }
    clearStartupAcknowledgement() {}
    resetRefreshFailures() {}
    getContextId() { return undefined; }
  },
}));

// Make the session's settle waits instant; the hang deadline uses the global timer.
vi.mock('node:timers/promises', () => ({ setTimeout: () => Promise.resolve() }));

import { StrategistSession } from '../../../src/strategist/session/strategist-session.js';
import { voxCivilization } from '../../../src/game/vox-civilization.js';

/** The hang deadline the ticket specifies, independent of the production constant. */
const deadlineMs = 180_000;

/** One game's MCP metadata store: current values and every write in order. */
interface GameStore {
  values: Map<string, string>;
  writes: Array<[string, string]>;
}

let mcp: ReturnType<typeof installMockMcpClient>;
let stores: Map<string, GameStore>;
/** The game whose store MCP currently has open. */
let currentGame: string;
let connection: number;

/** The store for a game, created empty on first use. */
function storeOf(gameID: string): GameStore {
  let store = stores.get(gameID);
  if (!store) {
    store = { values: new Map(), writes: [] };
    stores.set(gameID, store);
  }
  return store;
}

/** Give a game the pregame sync seed Civ rolled for it. */
const seedGame = (gameID: string, seed: number) =>
  storeOf(gameID).values.set('syncRandSeed', String(seed)).set('mapRandSeed', String(seed));

/** Every value written to `key` in a game's store, in order. */
const writesOf = (gameID: string, key: string) =>
  storeOf(gameID).writes.filter(([k]) => k === key).map(([, v]) => v);

beforeEach(() => {
  mcp = installMockMcpClient();
  shared.events.length = 0;
  shared.warnings.length = 0;
  shared.players.length = 0;
  stores = new Map();
  currentGame = 'none';
  connection = 0;
  mcp.respondWith('set-production-mode', textResult(true));
  mcp.respondWith('set-strategist', textResult(true));
  mcp.onTool('lua-executor', (args) => {
    const script = String(args.Script);
    shared.events.push(script.includes('SetAIAutoPlay(') ? 'lua:autoplay' : 'lua:other');
    return structuredResult({ Success: true });
  });
  mcp.onTool('set-metadata', (args) => {
    const store = storeOf(currentGame);
    store.values.set(String(args.Key), String(args.Value));
    store.writes.push([String(args.Key), String(args.Value)]);
    shared.events.push(`set:${currentGame}:${String(args.Key)}=${String(args.Value)}`);
    return textResult(true);
  });
  mcp.onTool('get-metadata', (args) => textResult(storeOf(currentGame).values.get(String(args.Key)) ?? ''));
  vi.mocked(voxCivilization.killGame).mockReset().mockResolvedValue(true);
  vi.mocked(voxCivilization.startGame).mockClear();
  vi.mocked(voxCivilization.onGameExit).mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

/** Answer reads of the observed seeds only once `seeds` settles. */
const holdSeeds = (seeds: Promise<unknown>) => mcp.onTool('get-metadata', (args) =>
  String(args.Key).endsWith('RandSeed') ? seeds : textResult(storeOf(currentGame).values.get(String(args.Key)) ?? ''));

/** Let every pending notification handler run to completion. setImmediate is never faked here. */
const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve));
};

/** Emit one MCP notification and let the session handle it. */
async function notify(params: Record<string, unknown>) {
  if (params.event === 'DLLDisconnected') connection++;
  mcp.emitNotification({
    gameID: currentGame,
    latestID: Number(params.turn ?? 0) * 1_000_000 + 42,
    data: { Timeline: `${currentGame}-${connection}`, Steered: false },
    ...params,
  });
  await flush();
}

/** MCP opens the game's store, then reports the switch. */
async function switchTo(gameID: string, turn = 0) {
  currentGame = gameID;
  await notify({ event: 'GameSwitched', gameID, turn });
}

/** Start a session with a fixed seed-42 claim and bind it to game G1 (seed 42) at turn 5. */
async function startBound(options: { autoPlay?: boolean } = {}) {
  const claim = { seatingMap: {}, rotation: 0, seedIndex: 0, seeds: { sync: 42 } };
  const manager = {
    attachGameID: vi.fn(async () => {}),
    releaseCell: vi.fn(async () => {}),
  };
  const s = new StrategistSession({
    name: 'seed-42-experiment',
    type: 'strategist',
    gameMode: 'start',
    production: 'none',
    autoPlay: options.autoPlay ?? false,
    llmPlayers: { 1: { strategist: 'none-strategist' } },
  } as any, manager as any, claim as any);
  const started = s.start().catch(() => undefined);
  await flush();
  seedGame('G1', 42);
  await switchTo('G1', 5);
  await notify({ event: 'DLLConnected' });
  expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G1' });
  const exitGame = vi.mocked(voxCivilization.onGameExit).mock.calls.at(-1)![0] as (code: number | null) => Promise<void>;
  const exit = (code: number | null) => { connection++; return exitGame(code); };
  vi.mocked(voxCivilization.startGame).mockClear();
  return { s, started, claim, manager, exit };
}

/** Seats created for a game ID. */
const seatsFor = (gameID: string) => shared.players.filter((p) => p.gameID === gameID);
/** The session's pending hang deadline, if any. */
const pendingDeadline = (s: StrategistSession) => (s as any).reconnectTimer;
const useClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

describe('reconnect deadline', () => {
  it('starts normal desktop recovery when the game stays unavailable after service repair', async () => {
    const { s, started } = await startBound();
    vi.stubEnv('VD_LAUNCH_MODE', 'strategist');
    vi.useFakeTimers({ toFake: ['Date'] });
    mcp.emitConnectionLost();
    mcp.onTool('get-report-context', () => {
      vi.setSystemTime(Date.now() + deadlineMs + 1);
      throw new Error('Game unavailable');
    });
    mcp.emitReconnected();
    await vi.waitFor(() => expect(voxCivilization.killGame).toHaveBeenCalledOnce());
    await s.shutdown();
    await started;
  });

  it('refuses another game after managed transport loss without touching the desktop', async () => {
    const { s, started } = await startBound();
    vi.stubEnv('VD_LAUNCH_MODE', 'strategist');
    mcp.emitConnectionLost();
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 7 });
    mcp.respondWith('get-report-context', structuredResult({ GameID: 'G2', Timeline: 'new' }));
    mcp.emitReconnected();
    await flush();
    expect(s.getStatus().state).toBe('error');
    expect(shared.events).not.toContain('turn:G1:7');
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it('releases only a live held turn after checking the replacement service', async () => {
    const { s, started } = await startBound();
    vi.stubEnv('VD_LAUNCH_MODE', 'strategist');
    mcp.emitConnectionLost();
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 7 });
    expect(shared.events).not.toContain('turn:G1:7');
    mcp.respondWith('get-report-context', structuredResult({ GameID: 'G1', Timeline: 'G1-0' }));
    mcp.respondWith('lua-executor', structuredResult({ Success: true, Result: { turn: 7, paused: false, alive: { 1: true } } }));
    mcp.emitReconnected();
    await flush();
    expect(shared.events.filter(event => event === 'turn:G1:7')).toHaveLength(1);
    await s.shutdown();
    await started;
  });

  it('should keep the reported slow restart that reports the new game first and is ready just before three minutes', async () => {
    const { s, started } = await startBound();
    seedGame('G2', 42);
    useClock();

    await notify({ event: 'DLLDisconnected' });
    // The old 60-second limit passes; MCP then reports the new game but is still setting up.
    await vi.advanceTimersByTimeAsync(60_000);
    await switchTo('G2');
    await vi.advanceTimersByTimeAsync(deadlineMs - 60_000 - 1);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await notify({ event: 'DLLConnected' });
    await vi.advanceTimersByTimeAsync(10 * 60_000);

    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' });
    expect(seatsFor('G2')[0].executed).toBe(true);
    await s.shutdown();
    await started;
  });

  it('should cancel a pending deadline on shutdown', async () => {
    const { s, started } = await startBound();
    useClock();

    await notify({ event: 'DLLDisconnected' });
    expect(pendingDeadline(s)).toBeDefined();
    await s.shutdown();

    expect(pendingDeadline(s)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await started;
  });

  it('should kill once at three minutes and relaunch through the process-exit handler', async () => {
    const { s, started, exit } = await startBound();
    // Killing the process makes Civ V exit, which reaches the session's exit handler.
    vi.mocked(voxCivilization.killGame).mockImplementation(async () => {
      void exit(1);
      return true;
    });
    useClock();

    await notify({ event: 'DLLDisconnected' });
    await vi.advanceTimersByTimeAsync(deadlineMs - 1);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await flush();
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);

    expect(voxCivilization.killGame).toHaveBeenCalledTimes(1);
    expect(voxCivilization.startGame).toHaveBeenCalledTimes(1);
    expect(voxCivilization.startGame).toHaveBeenCalledWith('LoadGame.lua', false, { sync: 42 }, undefined);
    expect(s.getStatus().state).toBe('recovering');
    await s.shutdown();
    await started;
  });

  it('should keep the original deadline when only GameSwitched arrives', async () => {
    const { s, started } = await startBound();
    seedGame('G2', 42);
    useClock();

    await notify({ event: 'DLLDisconnected' });
    await vi.advanceTimersByTimeAsync(100_000);
    await switchTo('G2');
    expect(seatsFor('G2')).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(deadlineMs - 100_000 - 1);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(voxCivilization.killGame).toHaveBeenCalledTimes(1);
    await s.shutdown();
    await started;
  });

  it('should let only the latest disconnect kill the game', async () => {
    const { s, started } = await startBound();
    useClock();

    await notify({ event: 'DLLDisconnected' });
    await vi.advanceTimersByTimeAsync(100_000);
    await notify({ event: 'DLLConnected' });
    await vi.advanceTimersByTimeAsync(50_000);
    await notify({ event: 'DLLDisconnected' });
    // The first deadline would have ended here.
    await vi.advanceTimersByTimeAsync(deadlineMs - 1);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(voxCivilization.killGame).toHaveBeenCalledTimes(1);
    await s.shutdown();
    await started;
  });

  it('should retire the deadline when the process exits, even after recovery resumes play', async () => {
    const { s, started, exit } = await startBound();
    useClock();

    await notify({ event: 'DLLDisconnected' });
    await exit(1);
    expect(pendingDeadline(s)).toBeUndefined();
    expect(voxCivilization.startGame).toHaveBeenCalledTimes(1);
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
    await notify({ event: 'DLLConnected' });
    expect(s.getStatus().state).toBe('running');
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);

    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });
});

describe('report timelines', () => {
  it('should mark its players again when a missed reconnect is announced by GameSwitched first', async () => {
    const { s, started } = await startBound();
    const from = shared.events.length;
    // MCP names the game again to a client that replaced a lost one; the disconnect was never delivered.
    const data = { Timeline: 'G1-reloaded' };
    await notify({ event: 'GameSwitched', turn: 5, data });
    await notify({ event: 'DLLConnected', data });
    await notify({ event: 'DLLConnected', data });

    expect(shared.events.slice(from).filter((e) => e.startsWith('mark:'))).toEqual(['mark:G1']);
    await s.shutdown();
    await started;
  });

  it('should not mark players again for a new game after an earlier reconnect was only announced', async () => {
    const { s, started } = await startBound();
    await notify({ event: 'GameSwitched', turn: 5, data: { Timeline: 'G1-reloaded' } });
    seedGame('G2', 42);
    const from = shared.events.length;
    await switchTo('G2');
    await notify({ event: 'DLLConnected' });

    expect(shared.events.slice(from).filter((e) => e.startsWith('mark:'))).toEqual([]);
    await s.shutdown();
    await started;
  });

  it('should not deliver a late turn notice from the connection a reconnect replaced', async () => {
    const { s, started } = await startBound();
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
    await notify({ event: 'DLLDisconnected' });
    await notify({ event: 'DLLConnected' });
    const from = shared.events.length;

    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 7, data: { Timeline: 'G1-0', Steered: false } });
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 7 });

    expect(shared.events.slice(from).filter((e) => e.startsWith('turn:'))).toEqual(['turn:G1:7']);
    await s.shutdown();
    await started;
  });

  it('should cancel seats when the MCP transport drops and release their holds only on the same verified timeline', async () => {
    const { s, started } = await startBound();
    const [seat] = seatsFor('G1');
    const from = shared.events.length;
    const releases = seat.releases;

    mcp.emitConnectionLost();
    await flush();
    expect(shared.events.slice(from)).toEqual(['lost:G1']);

    // A reconnect that lands on another connection waits for that connection's own DLL notices.
    mcp.respondWith('get-report-context', structuredResult({ GameID: 'G1', Timeline: 'G1-other', CheckpointID: 6_000_042, EventID: 6_000_050 }));
    mcp.emitReconnected();
    await flush();
    expect(seat.releases).toBe(releases);

    // The same verified timeline releases the cancelled turn's hold and keeps taking its notices.
    mcp.respondWith('get-report-context', structuredResult({ GameID: 'G1', Timeline: 'G1-0', CheckpointID: 6_000_042, EventID: 6_000_050 }));
    mcp.emitReconnected();
    await flush();
    expect(seat.releases).toBe(releases + 1);
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 7 });
    expect(shared.events.slice(from).filter((e) => e.startsWith('turn:'))).toEqual(['turn:G1:7']);

    await s.shutdown();
    await started;
  });
});

describe('new game ID in the same session', () => {
  it('should follow a player restart with different seeds and write only the ungrouped experiment before play resumes', async () => {
    const { s, started, manager } = await startBound({ autoPlay: true });
    const [oldSeat] = seatsFor('G1');
    // The new game's store already carries a grouping, for example from an earlier run.
    storeOf('G2').values.set('experiment', 'old-grouping');
    seedGame('G2', 99);
    const mark = shared.events.length;

    await switchTo('G2');

    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' });
    expect(oldSeat.aborted).toBe(true);
    expect(seatsFor('G2')).toHaveLength(1);
    expect(seatsFor('G2')[0].executed).toBe(true);
    expect(manager.attachGameID).toHaveBeenLastCalledWith(expect.anything(), 'G2');
    expect(writesOf('G2', 'experiment')).toEqual(['none']);
    expect(writesOf('G2', 'seedMismatch')).toEqual([expect.stringMatching(/sync expected 42, observed 99/)]);
    // Only the launched game carries the requested settings; the player's restart was not started from them.
    expect(writesOf('G1', 'requestedGameSettings').map(value => JSON.parse(value)))
      .toEqual([expect.objectContaining({ host: 'desktop', majors: 2 })]);
    expect(writesOf('G2', 'requestedGameSettings')).toEqual([]);
    expect(shared.warnings.some((w) => w.includes('42') && w.includes('99'))).toBe(true);
    // The grouping is in place before the new seat's loop starts and before autoplay resumes.
    const after = shared.events.slice(mark);
    const experimentWrite = after.indexOf('set:G2:experiment=none');
    expect(experimentWrite).toBeGreaterThanOrEqual(0);
    expect(experimentWrite).toBeLessThan(after.indexOf('execute:G2'));
    expect(experimentWrite).toBeLessThan(after.indexOf('lua:autoplay'));
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it('should keep the strict seed check when crash recovery loads that game', async () => {
    const { s, started, exit } = await startBound();
    seedGame('G2', 99);

    await exit(1);
    await switchTo('G2');

    expect(s.getStatus().state).toBe('error');
    expect(seatsFor('G2')).toHaveLength(0);
    expect(voxCivilization.killGame).toHaveBeenCalledTimes(1);
    await started;
  });

  it('should keep recovery strict when a turn arrives before the switch and readiness during verification', async () => {
    const { s, started, exit } = await startBound({ autoPlay: true });
    const mark = shared.events.length;
    await exit(1);
    // The relaunched seed-99 autosave was already autoplaying: MCP forwards a turn
    // before it has checked the game ID. It must neither resume play nor reach the old seat.
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
    expect(s.getStatus().state).toBe('recovering');
    expect(shared.events.slice(mark)).toEqual([]);
    const seeds = deferred<ReturnType<typeof textResult>>();
    holdSeeds(seeds.promise);

    currentGame = 'G2';
    mcp.emitNotification({ event: 'GameSwitched', gameID: 'G2', turn: 0 });
    await flush();
    expect(mcp.calls('get-metadata').length).toBeGreaterThan(0);
    await notify({ event: 'DLLConnected' });
    seeds.resolve(textResult(99));
    await flush();

    expect(s.getStatus().state).toBe('error');
    expect(seatsFor('G2')).toHaveLength(0);
    const after = shared.events.slice(mark);
    expect(after).not.toContain('execute:G2');
    expect(after.filter((e) => e.startsWith('lua:') || e.startsWith('turn:'))).toEqual([]);
    await started;
  });

  it('should send no autoplay transition when readiness arrives before a different-seed recovery is verified', async () => {
    const { s, started, exit } = await startBound({ autoPlay: true });
    const mark = shared.events.length;
    await exit(1);
    expect(s.getStatus().state).toBe('recovering');
    // Hold the switch at the seed read, while the session is still recovering.
    const seeds = deferred<ReturnType<typeof textResult>>();
    holdSeeds(seeds.promise);

    currentGame = 'G2';
    mcp.emitNotification({ event: 'GameSwitched', gameID: 'G2', turn: 1 });
    await flush();
    expect(mcp.calls('get-metadata').length).toBeGreaterThan(0);
    // A turn arrives, then readiness, then another turn, all before verification.
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 1 });
    await notify({ event: 'DLLConnected' });
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 1 });
    expect(shared.events.slice(mark).filter((e) => e.startsWith('lua:') || e.startsWith('turn:'))).toEqual([]);
    seeds.resolve(textResult(99));
    await flush();

    expect(s.getStatus().state).toBe('error');
    expect(seatsFor('G2')).toHaveLength(0);
    const after = shared.events.slice(mark);
    expect(after.filter((e) => e.startsWith('lua:') || e.startsWith('turn:'))).toEqual([]);
    expect(after).not.toContain('execute:G2');
    await started;
  });

  it('should resume a matching different-ID recovery through the switch after verification', async () => {
    const { s, started, exit } = await startBound({ autoPlay: true });
    const mark = shared.events.length;
    await exit(1);
    const seeds = deferred<ReturnType<typeof textResult>>();
    holdSeeds(seeds.promise);

    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 1 });
    currentGame = 'G2';
    mcp.emitNotification({ event: 'GameSwitched', gameID: 'G2', turn: 1 });
    await flush();
    await notify({ event: 'DLLConnected' });
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 2 });
    expect(shared.events.slice(mark).filter((e) => e.startsWith('lua:') || e.startsWith('turn:'))).toEqual([]);
    seeds.resolve(textResult(42));
    await flush();

    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' });
    expect(seatsFor('G2')[0].executed).toBe(true);
    const after = shared.events.slice(mark);
    // One transition, sent by the switch after the seat loop started.
    expect(after.filter((e) => e === 'lua:autoplay')).toHaveLength(1);
    expect(after.indexOf('execute:G2')).toBeLessThan(after.indexOf('lua:autoplay'));
    // The latest held turn goes to the new seat after the switch finishes, none to the old one.
    expect(after.filter((e) => e.startsWith('turn:'))).toEqual(['turn:G2:2']);
    expect(after.indexOf('lua:autoplay')).toBeLessThan(after.indexOf('turn:G2:2'));
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it('should still resume a same-ID recovery when readiness arrives and then deliver the held turn', async () => {
    const { s, started, exit } = await startBound({ autoPlay: true });
    await exit(1);
    const mark = shared.events.length;

    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 5 });
    await switchTo('G1', 5);
    expect(shared.events.slice(mark)).toEqual([]);
    expect(s.getStatus().state).toBe('recovering');
    await notify({ event: 'DLLConnected' });

    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G1' });
    const after = shared.events.slice(mark);
    expect(after.filter((e) => e === 'lua:autoplay')).toHaveLength(1);
    expect(after.filter((e) => e.startsWith('turn:'))).toEqual(['turn:G1:5']);
    expect(after.indexOf('lua:autoplay')).toBeLessThan(after.indexOf('turn:G1:5'));
    // Later turns pass straight through.
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
    expect(shared.events.at(-1)).toBe('turn:G1:6');
    await s.shutdown();
    await started;
  });

  it('should fail the session when the first game has different seeds', async () => {
    const manager = { attachGameID: vi.fn(async () => {}), releaseCell: vi.fn(async () => {}) };
    const s = new StrategistSession({
      name: 'seed-42-experiment', type: 'strategist', gameMode: 'start', production: 'none', autoPlay: false,
      llmPlayers: { 1: { strategist: 'none-strategist' } },
    } as any, manager as any, { seatingMap: {}, rotation: 0, seedIndex: 0, seeds: { sync: 42 } } as any);
    const started = s.start().catch(() => undefined);
    await flush();
    seedGame('G1', 99);
    await switchTo('G1');

    expect(s.getStatus().state).toBe('error');
    expect(shared.players).toHaveLength(0);
    expect(voxCivilization.killGame).toHaveBeenCalledTimes(1);
    await started;
  });

  it('should release the cell once as incomplete after winning a mismatched restart', async () => {
    const { s, started, claim, manager } = await startBound({ autoPlay: true });
    seedGame('G2', 99);
    await switchTo('G2');

    await notify({ event: 'PlayerVictory', playerID: 1, turn: 300 });
    await started;

    expect(s.getStatus().state).toBe('stopped');
    expect(writesOf('G2', 'experiment')).toEqual(['none']);
    expect(manager.releaseCell).toHaveBeenCalledTimes(1);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, false);
  });

  it('should keep a mismatched game unclassified after a same-ID recovery and release it incomplete', async () => {
    const { s, started, claim, manager, exit } = await startBound({ autoPlay: true });
    seedGame('G2', 99);
    await switchTo('G2');
    const seat = seatsFor('G2')[0];

    // Crash recovery reloads G2: MCP repeats the same ID, then reports readiness.
    await exit(1);
    await switchTo('G2');
    await notify({ event: 'DLLConnected' });
    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' });
    expect(seat.aborted).toBe(false);
    expect(seatsFor('G2')).toHaveLength(1);

    await notify({ event: 'PlayerVictory', playerID: 1, turn: 300 });
    await started;

    expect(writesOf('G2', 'experiment')).toEqual(['none']);
    expect(manager.releaseCell).toHaveBeenCalledTimes(1);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, false);
  });

  it('should restore normal grouping and completion after a later matching restart', async () => {
    const { started, claim, manager } = await startBound({ autoPlay: true });
    seedGame('G2', 99);
    await switchTo('G2');
    seedGame('G3', 42);
    await switchTo('G3');

    expect(writesOf('G3', 'experiment')).toEqual(['seed-42-experiment']);
    await notify({ event: 'PlayerVictory', playerID: 1, turn: 300 });
    await started;

    expect(manager.releaseCell).toHaveBeenCalledTimes(1);
    expect(manager.releaseCell).toHaveBeenCalledWith(claim, true);
  });

  it('should treat a player switch after a same-ID recovery as a player restart', async () => {
    const { s, started, exit } = await startBound();
    await exit(1);
    // Recovery reloads G1: MCP repeats the same ID, then reports readiness.
    await switchTo('G1', 5);
    await notify({ event: 'DLLConnected' });
    expect(s.getStatus().state).toBe('running');

    seedGame('G2', 99);
    await switchTo('G2');

    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' });
    expect(seatsFor('G2')[0].executed).toBe(true);
    expect(writesOf('G2', 'experiment')).toEqual(['none']);
    await s.shutdown();
    await started;
  });
});

describe('a player who leaves the game', () => {
  /** The mod reports how the player leaves the current game, at turn 5 unless given. */
  const leave = (reason: 'menu' | 'load' | 'quit', turn = 5) =>
    notify({ event: 'PlayerLeftGame', playerID: -1, turn, latestID: turn * 1_000_000 + 50,
      data: { Reason: reason, Timeline: `${currentGame}-${connection}` } });

  /** Leave for the main menu, where the DLL is not connected. */
  async function goToMenu(turn?: number) {
    await leave('menu', turn);
    await notify({ event: 'DLLDisconnected' });
  }

  /** The turn notices that reached a seat since `from`. */
  const turnsSince = (from: number) => shared.events.slice(from).filter(event => event.startsWith('turn:'));

  it.each([['a new game', 'G2'], ['the same game', 'G1']])('can stay at the main menu for any time and then play %s', async (_case, next) => {
    const { s, started } = await startBound();
    seedGame('G2', 99);
    useClock();

    await goToMenu();
    await vi.advanceTimersByTimeAsync(deadlineMs * 10);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    expect(s.getStatus()).toMatchObject({ state: 'running', playerLeft: 'menu' });

    // MCP reports a switch only when the game changed.
    if (next === 'G2') await switchTo('G2');
    await notify({ event: 'DLLConnected' });
    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: next });
    expect(s.getStatus().playerLeft).toBeUndefined();
    expect(seatsFor(next)).toEqual([expect.objectContaining({ executed: true, aborted: false })]);
    const from = shared.events.length;
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
    expect(turnsSince(from)).toEqual([`turn:${next}:6`]);

    // The notice covered only the game that was left.
    await notify({ event: 'DLLDisconnected' });
    await vi.advanceTimersByTimeAsync(deadlineMs);
    expect(voxCivilization.killGame).toHaveBeenCalledOnce();
    await s.shutdown();
    await started;
  });

  it('can load another save, and a crash after that is recovered', async () => {
    const { s, started, exit } = await startBound();
    useClock();
    await leave('load');
    await notify({ event: 'DLLDisconnected' });
    expect(s.getStatus().playerLeft).toBe('load');
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await notify({ event: 'DLLConnected' });

    await exit(1);
    expect(voxCivilization.startGame).toHaveBeenCalledOnce();
    expect(s.getStatus().state).toBe('recovering');
    expect(s.getStatus().playerLeft).toBeUndefined();
    await s.shutdown();
    await started;
  });

  it('stops a deadline that is already running', async () => {
    const { s, started } = await startBound();
    useClock();
    await notify({ event: 'DLLDisconnected' });
    await leave('menu');
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it.each([
    ['a game', () => leave('quit')],
    ['a game, before the connection drops', async () => { await leave('load'); await leave('quit'); }],
    ['the main menu', () => goToMenu()],
  ])('ends the session without an error by quitting from %s', async (_case, go) => {
    const { s, started, claim, manager, exit } = await startBound();
    await go();
    await exit(-1);
    await started;

    expect(s.getStatus().state).toBe('stopped');
    expect(s.getStatus().error).toBeUndefined();
    expect(s.playerQuit).toBe(true);
    expect(voxCivilization.startGame).not.toHaveBeenCalled();
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(claim, false);
  });

  it('plays on, with the deadline and recovery, once a later turn shows that a load failed', async () => {
    const { s, started, exit } = await startBound();
    useClock();
    // A connection that came without its timeline, as when Vox Deorum joins a running game.
    await notify({ event: 'DLLDisconnected' });
    await notify({ event: 'DLLConnected', data: {} });
    const from = shared.events.length;
    await leave('load');
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 5 });
    expect(s.getStatus().playerLeft).toBe('load');
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
    expect(s.getStatus().playerLeft).toBeUndefined();
    expect(turnsSince(from)).toEqual(['turn:G1:5', 'turn:G1:6']);

    await notify({ event: 'DLLDisconnected' });
    await vi.advanceTimersByTimeAsync(deadlineMs);
    expect(voxCivilization.killGame).toHaveBeenCalledOnce();
    await exit(1);
    expect(voxCivilization.startGame).toHaveBeenCalledOnce();
    await s.shutdown();
    await started;
  });

  it.each(['menu', 'quit'] as const)('is not taken back by a turn that ends while the game closes after %s', async (reason) => {
    const { s, started } = await startBound();
    useClock();
    await leave(reason);
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
    await notify({ event: 'DLLDisconnected' });
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    expect(s.getStatus().playerLeft).toBe(reason);
    await s.shutdown();
    await started;
  });

  it('is not taken back by turns that were played before', async () => {
    const { s, started } = await startBound();
    useClock();
    const late = { event: 'PlayerDoneTurn', playerID: 1, data: { Timeline: 'G1-0', Steered: false } };
    await leave('load');
    await notify({ ...late, turn: 5 });
    expect(s.getStatus().playerLeft).toBe('load');
    await notify({ event: 'DLLDisconnected' });
    await notify({ ...late, turn: 5 });
    expect(s.getStatus().playerLeft).toBe('load');

    // The player opens an earlier game and leaves it before MCP has reported it. IDs of the two games do not compare.
    currentGame = 'G2';
    await leave('load', 2);
    await notify({ ...late, turn: 5 });
    expect(s.getStatus().playerLeft).toBe('load');

    // The same after they load it again and MCP has reported it.
    await notify({ event: 'DLLDisconnected' });
    await switchTo('G2', 2);
    await notify({ event: 'DLLConnected' });
    expect(s.getStatus().playerLeft).toBeUndefined();
    await leave('load', 2);
    await notify({ event: 'DLLDisconnected' });
    await notify({ ...late, turn: 5 });
    expect(s.getStatus().playerLeft).toBe('load');
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it('keeps Civ V open when a call for the game that was left fails', async () => {
    const { s, started } = await startBound();
    await goToMenu();
    mcp.emitToolError({ toolName: 'get-players', error: new Error('request timed out') });
    await flush();
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it.each([
    ['while the services restart at the menu', async () => {
      await leave('menu');
      mcp.emitConnectionLost();
    }],
    ['by loading its save while the services restart', async () => {
      await leave('load');
      mcp.emitConnectionLost();
    }],
    ['during the check after a restart', async () => {
      mcp.emitConnectionLost();
      await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 7, data: { Timeline: 'G1-restarted', Steered: false } });
      const check = deferred<ReturnType<typeof structuredResult>>();
      mcp.onTool('get-report-context', () => check.promise);
      mcp.emitReconnected();
      await flush();
      await leave('menu', 7);
      check.resolve(structuredResult({ GameID: 'G1', Timeline: 'G1-restarted' }));
    }],
  ])('goes on with the next game when they left %s', async (_case, go) => {
    const { s, started } = await startBound();
    seedGame('G2', 99);
    vi.stubEnv('VD_LAUNCH_MODE', 'webui');
    mcp.onTool('get-report-context', () => { throw new Error('No game'); });
    const from = shared.events.length;
    await go();
    await flush();
    expect(s.getStatus().verifyingGame).toBe(false);
    mcp.emitReconnected();
    await flush();
    expect(s.getStatus()).toMatchObject({ state: 'running', verifyingGame: false, playerLeft: expect.any(String) });

    // The old connection's end was never reported, and a new client learns of the game only through a notice
    // that a turn can overtake. Turns do not name their game, and this game is further on.
    currentGame = 'G2';
    connection++;
    mcp.onTool('get-report-context', () => structuredResult({ GameID: 'G2', Timeline: `G2-${connection}` }));
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 80, gameID: undefined });
    expect(turnsSince(from)).toEqual([]);
    await notify({ event: 'GameSwitched', turn: 0, data: { gameID: 'G2', startTurn: 0 } });
    expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2', verifyingGame: false });
    expect(s.getStatus().playerLeft).toBeUndefined();
    expect(seatsFor('G2')).toEqual([expect.objectContaining({ executed: true, aborted: false })]);
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 81 });
    expect(turnsSince(from)).toEqual(['turn:G2:80', 'turn:G2:81']);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it.each(['menu', 'load'] as const)('goes on with the same game after %s when a turn is the only sign of it', async (reason) => {
    const { s, started } = await startBound();
    const from = shared.events.length;
    await leave(reason);
    await notify({ event: 'DLLDisconnected' });
    // MCP lost its event stream meanwhile. It verifies the reloaded game without announcing it, and cannot answer at first.
    const turn = { event: 'PlayerDoneTurn', playerID: 1, gameID: undefined };
    mcp.onTool('get-report-context', () => { throw new Error('No verified game'); });
    // A chat can name the connection to the session before a turn does.
    s.acceptReportTimeline(`G1-${connection}`);
    await notify({ ...turn, turn: 3 });
    expect(s.getStatus().playerLeft).toBe(reason);
    expect(turnsSince(from)).toEqual([]);
    mcp.onTool('get-report-context', () => structuredResult({ GameID: 'G1', Timeline: `G1-${connection}` }));
    await notify({ ...turn, turn: 4 });
    expect(s.getStatus().playerLeft).toBeUndefined();
    expect(turnsSince(from)).toEqual(['turn:G1:3', 'turn:G1:4']);
    await s.shutdown();
    await started;
  });

  it('is not confused by a turn from a connection that never announced its end', async () => {
    const { s, started } = await startBound();
    const from = shared.events.length;
    await goToMenu();
    mcp.onTool('get-report-context', () => { throw new Error('No verified game'); });
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 3 });
    connection++;
    mcp.onTool('get-report-context', () => structuredResult({ GameID: 'G1', Timeline: `G1-${connection}` }));
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 4 });
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 5 });
    expect(turnsSince(from)).toEqual(['turn:G1:4', 'turn:G1:5']);
    await s.shutdown();
    await started;
  });

  it.each([
    ['a lookup of the game', async () => {
      const lookup = deferred<ReturnType<typeof structuredResult>>();
      mcp.onTool('get-report-context', () => lookup.promise);
      await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6 });
      await leave('menu', 6);
      lookup.resolve(structuredResult({ GameID: 'G1', Timeline: `G1-${connection}` }));
      await flush();
    }],
    ['the late announcement of its connection', async () => {
      await leave('menu', 6);
      await notify({ event: 'DLLConnected' });
    }],
  ])('stays at the menu when they leave again before %s arrives', async (_case, go) => {
    const { s, started } = await startBound();
    useClock();
    await leave('load');
    await notify({ event: 'DLLDisconnected' });
    await go();
    expect(s.getStatus().playerLeft).toBe('menu');
    await notify({ event: 'DLLDisconnected' });
    await vi.advanceTimersByTimeAsync(deadlineMs * 2);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await s.shutdown();
    await started;
  });

  it('drops the turns held for a check when they reload the same game', async () => {
    const { s, started } = await startBound();
    vi.stubEnv('VD_LAUNCH_MODE', 'webui');
    const from = shared.events.length;
    mcp.emitConnectionLost();
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 7, data: { Timeline: 'G1-restarted', Steered: false } });
    await leave('load', 7);
    await notify({ event: 'DLLConnected', data: { Timeline: 'G1-reloaded' } });
    await notify({ event: 'PlayerDoneTurn', playerID: 1, turn: 6, data: { Timeline: 'G1-reloaded', Steered: false } });
    expect(turnsSince(from)).toEqual(['turn:G1:6']);
    await s.shutdown();
    await started;
  });

  it('still counts a win when they leave the end screen before the archive is done', async () => {
    const { s, started, claim, manager } = await startBound();
    await goToMenu();
    await notify({ event: 'PlayerVictory', playerID: 0, turn: 5 });
    await started;
    await s.shutdown();
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(claim, true);
    expect(s.playerQuit).toBe(false);
  });

  it.each([['arrives', true], ['never arrives', false]])('waits after quitting a won game for its victory notice, which %s', async (_case, arrives) => {
    const { s, started, claim, manager, exit } = await startBound();
    storeOf('G1').values.set('victoryPlayerID', '0');
    useClock();
    await leave('quit');
    await notify({ event: 'DLLDisconnected' });
    const ended = exit(0);
    await flush();
    expect(s.getStatus().state).toBe('running');
    if (arrives) await notify({ event: 'PlayerVictory', playerID: 0, turn: 5 });
    else await vi.advanceTimersByTimeAsync(60_000);
    await ended;
    await started;
    await s.shutdown();
    expect(manager.releaseCell).toHaveBeenCalledExactlyOnceWith(claim, arrives);
    expect(voxCivilization.startGame).not.toHaveBeenCalled();
    expect(s.playerQuit).toBe(true);
  });

  it('changes nothing in a headless game', async () => {
    const manager = { attachGameID: vi.fn(async () => {}), releaseCell: vi.fn(async () => {}) };
    const s = new StrategistSession({
      type: 'strategist', gameMode: 'start', autoPlay: true, llmPlayers: { 1: { strategist: 'none-strategist' } },
    } as any, manager as any, { seatingMap: {}, rotation: 0, seedIndex: 0 } as any, true);
    const started = s.start().catch(() => undefined);
    await flush();
    await leave('menu');
    expect(s.getStatus().playerLeft).toBeUndefined();
    expect(pendingDeadline(s)).toBeDefined();
    server.startGame.mockClear();
    await server.onGameExit.mock.calls.at(-1)![0](1);
    expect(server.startGame).toHaveBeenCalledOnce();
    await s.shutdown();
    await started;
  });
});
