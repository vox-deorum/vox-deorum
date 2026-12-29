import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SeatingClaim } from '../../../../src/game/seating/types.js';
import { SeatingStateManager } from '../../../../src/game/seating/state.js';
import type { StrategistSessionConfig } from '../../../../src/types/config.js';
import { runStrategistLoop } from '../../../../src/strategist/session/loop.js';

const events: unknown[] = [];
const outcomes: Array<'success' | 'retry' | 'fatal' | 'unsafe' | 'quit'> = [];
let root: string;

beforeEach(async () => {
  events.length = 0;
  outcomes.length = 0;
  root = await mkdtemp(join(tmpdir(), 'vd-loop-'));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

vi.mock('../../../../src/strategist/session/strategist-session.js', () => ({
  StrategistSession: class {
    private readonly outcome = outcomes.shift() ?? 'success';
    succeeded = false;
    retryableFailure = this.outcome === 'retry';
    playerQuit = this.outcome === 'quit';

    /** Capture the launch mode before the loop changes it for the next game. */
    constructor(config: StrategistSessionConfig, private manager: SeatingStateManager, private claim: SeatingClaim | null, headless: boolean) {
      events.push({ mode: config.gameMode, claim, headless });
    }

    /** Simulate a completed game, or one that the player quit. */
    async start() {
      if (this.outcome !== 'success' && this.outcome !== 'quit') throw new Error(this.outcome);
    }

    /** Mark shutdown so a second launch cannot sneak in before cleanup. */
    async shutdown() {
      events.push('shutdown');
      if (this.claim?.place === undefined) return;
      if (this.outcome === 'success') {
        const gameID = `G${this.claim.place}-${this.claim.attempt}`;
        await this.manager.attachGameID(this.claim, gameID);
        await mkdir(this.manager.stagingDir(this.claim), { recursive: true });
        const summary = `${gameID}.json`;
        await writeFile(join(this.manager.stagingDir(this.claim), summary), gameID);
        this.succeeded = await this.manager.publishGame(this.claim, gameID, summary);
      } else {
        await this.manager.releaseCell(this.claim, false);
        if (this.outcome === 'unsafe') throw new Error('child not stopped');
      }
    }
  },
}));

it('keeps headless selected when a loaded game is followed by a fresh seeded game', async () => {
  await runStrategistLoop({
    config: {
      name: 'self-play',
      type: 'strategist',
      autoPlay: true,
      gameMode: 'load',
      repetition: 2,
      randomSeeds: { sync: 12, map: 34 },
      llmPlayers: { 7: { strategist: 'none-strategist' } },
    },
    headless: true,
    experimentDir: join(root, 'ignored-for-load'),
    maxRepetitions: 2,
  });

  expect(events).toEqual([
    { mode: 'load', claim: null, headless: true },
    'shutdown',
    {
      mode: 'start',
      claim: expect.objectContaining({ seatingMap: { 7: 7 }, seeds: { sync: 12, map: 34 } }),
      headless: true,
    },
    'shutdown',
  ]);
});

/** Named worker options use the configured count for the whole experiment. */
function named(repetition: number | 'auto', maxRepetitions: number) {
  const config: StrategistSessionConfig = {
    name: 'self-play', type: 'strategist', autoPlay: true, gameMode: 'start',
    repetition, randomSeeds: [{ sync: 12 }, { map: 34 }], randomizeSeating: 0,
    llmPlayers: { 1: { strategist: 'none-strategist' } },
  };
  return { config, headless: true, maxRepetitions, experimentDir: root };
}

it('retries a failed place with a fresh session until the shared numeric count is published', async () => {
  outcomes.push('retry', 'success', 'success');
  await runStrategistLoop(named(2, 2));
  expect(events).toEqual([
    { mode: 'start', claim: expect.objectContaining({ place: 0, attempt: 0 }), headless: true },
    'shutdown',
    { mode: 'start', claim: expect.objectContaining({ place: 0, attempt: 1 }), headless: true },
    'shutdown',
    { mode: 'start', claim: expect.objectContaining({ place: 1, attempt: 0 }), headless: true },
    'shutdown',
  ]);
  const state = JSON.parse(await readFile(join(root, 'seating.json'), 'utf8'));
  expect(state.places).toMatchObject({ 0: { status: 'completed', failureCount: 1 }, 1: { status: 'completed' } });
  await runStrategistLoop(named(2, 2));
  expect(events).toHaveLength(6);
});

it('can publish every game beside the experiment state', async () => {
  vi.stubEnv('VD_AUTOPLAY_FLAT', '1');
  await runStrategistLoop(named(2, 2));
  expect(await readFile(join(root, 'G0-0.json'), 'utf8')).toBe('G0-0');
  expect(await readFile(join(root, 'G1-0.json'), 'utf8')).toBe('G1-0');
});

it('uses one seating by seed cycle for auto repetition', async () => {
  await runStrategistLoop(named('auto', Infinity));
  const state = JSON.parse(await readFile(join(root, 'seating.json'), 'utf8'));
  expect(Object.values(state.places)).toHaveLength(4);
  expect(Object.values(state.places)).toEqual(Array(4).fill(expect.objectContaining({ status: 'completed' })));
});

it.each([
  ['fatal', 'fatal'],
  ['unsafe', 'child not stopped'],
] as const)('does not claim another game after %s failure', async (outcome, error) => {
  outcomes.push(outcome);
  await expect(runStrategistLoop(named(2, 2))).rejects.toThrow(error);
  expect(events).toHaveLength(2);
  const state = JSON.parse(await readFile(join(root, 'seating.json'), 'utf8'));
  expect(state.places).toEqual({ 0: expect.objectContaining({ status: 'pending', failureCount: 1 }) });
});

/** Games from the dashboard, in the order their seats rotate. */
const dashboardGames = {
  config: {
    name: 'rotating', type: 'strategist', autoPlay: true, gameMode: 'start', randomizeSeating: true,
    llmPlayers: { 1: { strategist: 'none-strategist' } },
  } satisfies StrategistSessionConfig,
  maxRepetitions: 3,
  waitForSeats: false,
};
const cell: SeatingClaim = { rotation: 0, seedIndex: 0, seatingMap: { 1: 0 }, seeds: undefined, claimedAt: 'now' };

it('plays no further game once the player stops the current one', async () => {
  const claimNext = vi.spyOn(SeatingStateManager.prototype, 'claimNextCell').mockResolvedValue(cell);
  await runStrategistLoop({ ...dashboardGames, shouldStop: () => events.length > 0 });
  expect(events).toHaveLength(2);
  expect(claimNext).toHaveBeenCalledOnce();
});

it('plays no further game once the player quits Civ V, but goes on after a finished one', async () => {
  const claimNext = vi.spyOn(SeatingStateManager.prototype, 'claimNextCell').mockResolvedValue(cell);
  outcomes.push('success', 'quit');
  await runStrategistLoop(dashboardGames);
  expect(events.filter(event => event !== 'shutdown')).toHaveLength(2);
  expect(claimNext).toHaveBeenCalledTimes(2);
});

it('gives the seats back when the player stops while they are being claimed', async () => {
  let stopped = false;
  vi.spyOn(SeatingStateManager.prototype, 'claimNextCell').mockImplementation(async () => { stopped = true; return cell; });
  const giveBack = vi.spyOn(SeatingStateManager.prototype, 'cancelClaim').mockResolvedValue();
  await runStrategistLoop({ ...dashboardGames, shouldStop: () => stopped });
  expect(events).toEqual([]);
  expect(giveBack).toHaveBeenCalledWith(cell);
});

it('passes on whether to wait for seats that others hold, and why none was free', async () => {
  const claimNext = vi.spyOn(SeatingStateManager.prototype, 'claimNextCell').mockRejectedValue(new Error('all taken'));
  await expect(runStrategistLoop(dashboardGames)).rejects.toThrow('all taken');
  await expect(runStrategistLoop({ ...dashboardGames, waitForSeats: undefined })).rejects.toThrow('all taken');
  expect(claimNext.mock.calls).toEqual([[false], [undefined]]);
  expect(events).toEqual([]);
});

it('tells the player when a setup has no game left, but ends quietly after its last one', async () => {
  const claimNext = vi.spyOn(SeatingStateManager.prototype, 'claimNextCell').mockResolvedValue(null);
  await expect(runStrategistLoop(dashboardGames)).rejects.toThrow();
  await runStrategistLoop({ ...dashboardGames, waitForSeats: undefined });
  claimNext.mockResolvedValueOnce(cell);
  await runStrategistLoop(dashboardGames);
  expect(events).toHaveLength(2);
});
