/**
 * Run-isolation tests for VoxPlayer (src/strategist/seats/vox-player.ts).
 *
 * Drives a couple of real strategist turns through VoxPlayer.execute() with the heavy edges stubbed
 * (timers, telemetry exporters, tool calls, and the strategist agent execution itself). Asserts the
 * Stage-2 contract: each turn opens its own root run via context.withRun() with run-local
 * turn/before/after overrides, the persistent event cursor lives on the player and advances after a
 * successful refresh (so each turn's `after` is the previous turn's `before`), and the context's
 * base strategist parameters are never mutated per turn (turn stays -1).
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { notifyRecordedTurn, recordedDecision } from '../../helpers/recorded-turn.js';

// Make the player's promise-based sleeps instant (turn polling + the post-shutdown settle wait).
// Tests can observe each sleep through `sleepHook.onSleep` to change state between polls.
const sleepHook = vi.hoisted(() => ({ onSleep: undefined as ((ms: number) => void) | undefined }));
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => {
    sleepHook.onSleep?.(ms);
    return Promise.resolve();
  }
}));

// Strategist triage is scripted per test; undefined means triage is off.
const triageMock = vi.hoisted(() => ({ verdict: undefined as string | undefined }));
vi.mock('../../../src/strategist/pacing/triage.js', () => ({
  runStrategistTriage: async () => triageMock.verdict,
}));

import { VoxPlayer } from '../../../src/strategist/seats/vox-player.js';
import { HumanDecisionBus } from '../../../src/strategist/seats/human-decision-bus.js';
import { VoxSpanExporter } from '../../../src/agents/telemetry/vox-exporter.js';
import { agentRegistry } from '../../../src/agents/runtime/agent-registry.js';
import { Strategist } from '../../../src/strategist/strategist.js';
import type { VoxContext } from '../../../src/agents/runtime/vox-context.js';
import { spanProcessor, sqliteExporter } from '../../../src/instrumentation.js';
import type { PlayerConfig } from '../../../src/types/config.js';
import type { StrategistParameters } from '../../../src/strategist/strategy-parameters.js';
import type { VoxRunOptions } from '../../../src/agents/runtime/vox-run.js';
import { makeStrategistParameters } from '../../helpers/fake-vox-context.js';
import { installMockMcpClient, textResult } from '../../helpers/mock-mcp-client.js';

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

const playerConfig: PlayerConfig = { strategist: 'simple-strategist', llms: {} } as PlayerConfig;
let mcp: ReturnType<typeof installMockMcpClient>;

/** A passive strategist under another name, to verify seats follow the declaration. */
class OtherPassiveStrategist extends Strategist {
  readonly name = 'other-passive-strategist';
  readonly displayName = 'Other passive strategist';
  readonly description = 'Passive strategist used by VoxPlayer tests';
  readonly controlsStrategy = false;

  public async getSystem(
    _parameters: StrategistParameters,
    _input: unknown,
    _context: VoxContext<StrategistParameters>
  ): Promise<string> {
    return '';
  }
}

agentRegistry.register(new OtherPassiveStrategist());

beforeEach(() => {
  mcp = installMockMcpClient();
  mcp.respondWith('set-metadata', textResult(true));
  mcp.respondWith('set-strategist', textResult(true));
  sleepHook.onSleep = undefined;
  triageMock.verdict = undefined;
  // Telemetry exporters: keep construction + shutdown cheap and offline.
  vi.spyOn(VoxSpanExporter.getInstance(), 'createContext').mockResolvedValue(undefined);
  vi.spyOn(VoxSpanExporter.getInstance(), 'closeContext').mockResolvedValue(undefined);
  vi.spyOn(spanProcessor, 'forceFlush').mockResolvedValue(undefined as never);
  vi.spyOn(sqliteExporter, 'forceFlush').mockResolvedValue(undefined as never);
});

describe('VoxPlayer strategist mark', () => {
  it('restores a missing mark before a no-picture refresh fails and resumes the held seat', async () => {
    const player = new VoxPlayer({
      playerID: 1, slot: '1', playerConfig, gameID: 'no-picture', initialTurn: 10,
      humanDecisionBus: new HumanDecisionBus()
    });
    const calls: string[] = [];
    mcp.onTool('set-strategist', () => { calls.push('mark'); return textResult(true); });
    vi.spyOn(player.context, 'callTool').mockImplementation(async name => {
      calls.push(name);
      if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
      if (name === 'get-decision-reports') return { isError: true, error: 'NO_PICTURE' } as never;
      return {} as never;
    });
    const execute = vi.spyOn(player.context, 'execute').mockResolvedValue(undefined);
    sleepHook.onSleep = ms => { if (ms === 10) player.abort(); };
    notifyRecordedTurn(player, 10, 'done', false);
    await player.execute();
    expect(calls.filter(name => ['mark', 'get-decision-reports', 'pause-game', 'resume-game'].includes(name)))
      .toEqual(['mark', 'resume-game', 'pause-game', 'mark', 'get-decision-reports', 'resume-game']);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([
    { strategist: 'simple-strategist', failFirstMark: false },
    { strategist: 'simple-strategist', failFirstMark: true },
  ])('should finish two turns for $strategist (first mark fails: $failFirstMark)', async ({ strategist, failFirstMark }) => {
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig: { ...playerConfig, strategist, pacing: { everyTurns: 3 } },
      gameID: 'game-mark',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    });
    const calls: string[] = [];
    // Record both mark attempts, even when the first write fails.
    mcp.onTool('set-strategist', () => {
      calls.push('set-strategist');
      if (failFirstMark && mcp.calls('set-strategist').length === 1) throw new Error('Mark write failed');
      return textResult(true);
    });

    let optionsReads = 0;
    // Log tool calls that bracket the startup and per-turn mark attempts.
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) => {
      if (name === 'resume-game' || name === 'get-decision-reports' || name === 'keep-status-quo') calls.push(name);
      if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
      if (name === 'get-decision-reports') return recordedDecision(params, { 'get-options': { IsStrategist: ++optionsReads === 1 } }) as never;
      return {} as never;
    });
    vi.spyOn(player.context, 'execute').mockResolvedValue(undefined);

    const turnErrors: unknown[] = [];
    const withRun = player.context.withRun.bind(player.context);
    // Advance after the first successful turn; abort after the second turn or any error.
    vi.spyOn(player.context, 'withRun').mockImplementation((options: VoxRunOptions<StrategistParameters>, cb) =>
      withRun(options, cb as never)
        .catch(error => {
          turnErrors.push(error);
          throw error;
        })
        .finally(() => {
          if (!turnErrors.length && options.overrides?.turn === 1) notifyRecordedTurn(player, 2, 'done', false);
          else player.abort();
        }));
    // End the loop if it ever polls for an unqueued turn, even if a run never opened.
    sleepHook.onSleep = (ms) => {
      if (ms === 10) player.abort();
    };

    notifyRecordedTurn(player, 1);
    await player.execute();

    const marks = ['set-strategist'];
    expect(turnErrors).toEqual([]);
    expect(calls).toEqual([
      ...marks, 'resume-game',
      'get-decision-reports', 'resume-game',
      ...marks, 'get-decision-reports', 'keep-status-quo', 'resume-game',
    ]);
    expect(mcp.calls('set-strategist').map(call => call.args)).toEqual(
      [...marks, ...marks].map(() => ({ PlayerID: 1, Active: true })),
    );
  });
});

describe('VoxPlayer none-strategist seat', () => {
  it('passes turns without holding the game, refreshing, marking or deciding, and labels the seat once', async () => {
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig: { ...playerConfig, strategist: 'none-strategist', mode: 'Flavor' },
      gameID: 'game-none',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    });
    const tools: string[] = [];
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name) => {
      tools.push(name);
      return {} as never;
    });
    const execute = vi.spyOn(player.context, 'execute').mockResolvedValue(undefined);
    // Queue the next turn each time the loop goes idle, then stop after turn 3.
    let turn = 1;
    sleepHook.onSleep = (ms) => {
      if (ms !== 10) return;
      if (turn < 3) notifyRecordedTurn(player, ++turn);
      else player.abort();
    };

    notifyRecordedTurn(player, 1);
    await player.execute();

    expect(player.context.getBaseParameters()?.mode).toBe('Strategy');
    // Only the startup resume reaches the game.
    expect(tools).toEqual(['resume-game']);
    expect(execute).not.toHaveBeenCalled();
    expect(mcp.calls('set-strategist')).toEqual([]);
    const labels = mcp.calls('set-metadata').map(call => call.args as { Key: string; Value: string })
      .filter(args => /^(strategist|model)-/.test(args.Key));
    expect(labels).toMatchObject([
      { Key: 'strategist-1', Value: 'none-strategist' },
      { Key: 'model-1', Value: 'VPAI' },
    ]);
    // A seat that stops after the player opened another game must not write into that one.
    const written = mcp.calls('set-metadata').map(call => call.args);
    expect(written.some(args => args.Key === 'inputTokens-1')).toBe(true);
    for (const args of written) expect(args.ExpectedGameID).toEqual(expect.any(String));
  });
});

describe('VoxPlayer passive strategist declared under another name', () => {
  it('uses the passive path, Strategy mode, the VPAI label and no mark writes', async () => {
    const player = new VoxPlayer({
      playerID: 4,
      slot: '4',
      playerConfig: { ...playerConfig, strategist: 'other-passive-strategist', mode: 'Flavor' },
      gameID: 'game-passive',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    });
    const tools: string[] = [];
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name) => {
      tools.push(name);
      return {} as never;
    });
    const execute = vi.spyOn(player.context, 'execute').mockResolvedValue(undefined);
    let turn = 1;
    sleepHook.onSleep = (ms) => {
      if (ms !== 10) return;
      if (turn < 3) notifyRecordedTurn(player, ++turn);
      else player.abort();
    };

    notifyRecordedTurn(player, 1);
    await player.execute();
    await player.setStrategistMark(true);
    await player.setStrategistMark(false);

    expect(player.context.getBaseParameters()?.mode).toBe('Strategy');
    expect(tools).toEqual(['resume-game']);
    expect(execute).not.toHaveBeenCalled();
    expect(mcp.calls('set-strategist')).toEqual([]);
    const labels = mcp.calls('set-metadata').map(call => call.args as { Key: string; Value: string })
      .filter(args => /^(strategist|model)-/.test(args.Key));
    expect(labels).toMatchObject([
      { Key: 'strategist-4', Value: 'other-passive-strategist' },
      { Key: 'model-4', Value: 'VPAI' },
    ]);
  });
});

describe('VoxPlayer per-turn root runs', () => {
  it('opens one root per turn with run-local turn/before/after, advances the event cursor, and never mutates the base turn', async () => {
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig,
      gameID: 'game-runs',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    });

    // All MCP tool calls (pause/resume/set-metadata/keep-status-quo + the decision report fetch)
    // resolve to a non-error stand-in so the real ensureGameState/refreshGameState path succeeds.
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) =>
      (name === 'get-game-settings' ? makeStrategistParameters().metadata : name === 'get-decision-reports' ? recordedDecision(params) : {}) as never);
    // Stub the strategist execution itself — we only care about the surrounding run wiring.
    const decisionMarkers: Array<unknown> = [];
    const execute = vi.spyOn(player.context, 'execute').mockImplementation(async () => {
      decisionMarkers.push(player.context.currentParameters?._decisionEventWindow);
    });

    // Capture each turn's withRun overrides and pump the next turn (then stop) once the turn settles.
    const overridesSeen: Array<Partial<StrategistParameters>> = [];
    const realWithRun = player.context.withRun.bind(player.context);
    vi.spyOn(player.context, 'withRun').mockImplementation((options: VoxRunOptions<StrategistParameters>, cb) => {
      overridesSeen.push(options.overrides ?? {});
      return realWithRun(options, cb as never).then((result) => {
        if (overridesSeen.length === 1) {
          notifyRecordedTurn(player, 2); // queue a second turn once turn 1 has settled (running=false)
        } else {
          player.abort(true); // stop the loop after the second turn
        }
        return result;
      });
    });

    notifyRecordedTurn(player, 1);
    await player.execute();

    // Two roots, one per turn, each with run-local overrides.
    expect(overridesSeen).toHaveLength(2);
    expect(overridesSeen[0]).toEqual({ turn: 1, before: 1_999_999, after: 0, checkpointID: 1_999_999, timeline: 'recorded-0' });
    // Turn 2's `after` is turn 1's `before`: the event cursor advanced after turn 1's refresh.
    expect(overridesSeen[1]).toEqual({ turn: 2, before: 2_999_999, after: 1_999_999, checkpointID: 2_999_999, timeline: 'recorded-0' });

    // The strategist ran once per turn.
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls.every((c) => c[0] === 'simple-strategist')).toBe(true);
    expect(decisionMarkers).toHaveLength(2);
    expect(decisionMarkers.every((marker) => marker === player.context.getBaseParameters()?._decisionEventWindow)).toBe(true);
    // Successful decisions release the shared pending floor for the next turn.
    expect(player.context.getBaseParameters()?._decisionEventWindow).toEqual({ fromTurn: 3 });
    expect(player.context.getBaseParameters()?.lastDecisionTurn).toBe(2);

    // The context's base parameters were never mutated per turn — turn is purely run-local.
    expect(player.context.getBaseParameters()?.turn).toBe(-1);
  });

  it('should keep the pending event floor when cancellation arrives as execution settles', async () => {
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig,
      gameID: 'game-cancel-floor',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    });
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) =>
      (name === 'get-game-settings' ? makeStrategistParameters().metadata : name === 'get-decision-reports' ? recordedDecision(params) : {}) as never);
    vi.spyOn(player.context, 'execute').mockImplementation(async () => {
      player.abort();
    });
    notifyRecordedTurn(player, 1);

    await player.execute();

    expect(player.context.getBaseParameters()?._decisionEventWindow).toEqual({ fromTurn: 0 });
    expect(player.context.getBaseParameters()?.lastDecisionTurn).toBeUndefined();
  });

  it('should retain a pending turning point across overflowed turns until it leaves the cache window', async () => {
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig,
      gameID: 'game-pending-events',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    });
    let eventFetches = 0;
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) => {
      if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
      if (name === 'get-decision-reports') {
        eventFetches++;
        return recordedDecision(params, { 'get-events': eventFetches === 1 ? { '1': [{ Type: 'DeclareWar' }] } : {} }) as never;
      }
      return {} as never;
    });
    // The full pending window each turn's first attempt saw, by turn.
    const firstWindows = new Map<number, unknown>();
    vi.spyOn(player.context, 'execute').mockImplementation(async (...args) => {
      const parameters = player.context.currentParameters!;
      if (!firstWindows.has(parameters.turn)) {
        firstWindows.set(parameters.turn, structuredClone(parameters.gameStates[parameters.turn]?.mergedEvents));
      }
      (args[4] as (() => void) | undefined)?.();
    });

    let turnsStarted = 0;
    const realWithRun = player.context.withRun.bind(player.context);
    vi.spyOn(player.context, 'withRun').mockImplementation((options: VoxRunOptions<StrategistParameters>, cb) =>
      realWithRun(options, cb as never).then((result) => {
        turnsStarted++;
        if (turnsStarted < 12) notifyRecordedTurn(player, turnsStarted + 1);
        else player.abort(true);
        return result;
      }));

    notifyRecordedTurn(player, 1);
    await player.execute();

    // With the default cache of 10 turns, turn 1 stays pending through turn 10 and is then released.
    const base = player.context.getBaseParameters()!;
    expect(firstWindows.size).toBe(12);
    for (const [turn, window] of firstWindows) {
      expect(window, `turn ${turn}`).toEqual(turn <= 10 ? { '1': [{ Type: 'DeclareWar' }] } : {});
    }
    expect(base._decisionEventWindow).toEqual({ fromTurn: 3 });
    expect(base.lastDecisionTurn).toBeUndefined();
    expect(base.gameStates[1]).toBeUndefined();
  });

});

describe('VoxPlayer strategist triage', () => {
  /** Run a seat that decides every third turn, optionally with a research wait on one turn. */
  async function runTurns(turns: number, waitingTurn?: number) {
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig: { ...playerConfig, pacing: { everyTurns: 3 } } as PlayerConfig,
      gameID: 'game-triage',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    });
    const callTool = vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) => {
      if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
      if (name === 'get-decision-reports') {
        return recordedDecision(params, { 'get-options': { IsStrategist: true, Waiting: params.turn === waitingTurn ? ['Research'] : undefined } }) as never;
      }
      return {} as never;
    });
    const decisionTurns: number[] = [];
    const execute = vi.spyOn(player.context, 'execute').mockImplementation(async () => {
      decisionTurns.push(player.context.currentParameters!.turn);
    });
    let turnsRun = 0;
    const realWithRun = player.context.withRun.bind(player.context);
    vi.spyOn(player.context, 'withRun').mockImplementation((options: VoxRunOptions<StrategistParameters>, cb) =>
      realWithRun(options, cb as never).then((result) => {
        turnsRun++;
        if (turnsRun < turns) notifyRecordedTurn(player, turnsRun + 1);
        else player.abort(true);
        return result;
      }));

    notifyRecordedTurn(player, 1);
    await player.execute();
    return { callTool, execute, decisionTurns };
  }

  it('should skip an off-cadence turn when triage says nothing changed', async () => {
    triageMock.verdict = 'skip';

    const { callTool, execute } = await runTurns(2);

    // Turn 1 is scheduled and decides anyway; turn 2 is off-cadence and skips.
    expect(execute).toHaveBeenCalledTimes(1);
    expect(callTool).toHaveBeenCalledWith('keep-status-quo', expect.objectContaining({ Rationale: '[skipped]' }), expect.anything());
  });

  it('should decide on an off-cadence turn with a waiting choice even when triage would skip', async () => {
    triageMock.verdict = 'skip';

    const { decisionTurns } = await runTurns(3, 2);

    expect(decisionTurns).toEqual([1, 2]);
  });

  it('should run a triaged turn on the tier triage picked', async () => {
    triageMock.verdict = 'large';

    const { execute } = await runTurns(1);

    expect(execute.mock.calls[0][5]).toMatchObject({ triage: { tier: 'large' } });
  });

  it('should leave the strategist on its own tier when triage is off', async () => {
    const { execute } = await runTurns(1);

    expect(execute.mock.calls[0][5]?.triage).toBeUndefined();
  });
});

describe('VoxPlayer session pause gate', () => {
  /**
   * Drive one queued turn through a paused session. `pauseResults` are the successive
   * pause-game results (later calls succeed). The session is resumed externally after
   * `resumeAfterSleeps` polls, at which point the held state is snapshotted.
   */
  async function runPausedTurn(pauseResults: unknown[], resumeAfterSleeps: number, seatConfig: PlayerConfig = playerConfig) {
    const session = { paused: true, isPaused() { return this.paused; } };
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig: seatConfig,
      gameID: 'game-paused',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
      session: session as never,
    });

    const results = [...pauseResults];
    const pauseCalls = () => callTool.mock.calls.filter((c) => c[0] === 'pause-game').length;
    const callTool = vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) =>
      (name === 'pause-game' ? (results.length > 0 ? results.shift() : true) :
        name === 'get-game-settings' ? makeStrategistParameters().metadata : name === 'get-decision-reports' ? recordedDecision(params) : {}) as never);
    vi.spyOn(player.context, 'execute').mockResolvedValue(undefined);

    const turnsRun: Array<number | undefined> = [];
    const realWithRun = player.context.withRun.bind(player.context);
    vi.spyOn(player.context, 'withRun').mockImplementation((options: VoxRunOptions<StrategistParameters>, cb) => {
      turnsRun.push(options.overrides?.turn);
      return realWithRun(options, cb as never).then((result) => {
        player.abort(true);
        return result;
      });
    });

    // Resume the session from outside after a fixed number of polls, recording what happened while held.
    let sleeps = 0;
    let whilePaused: { pauseCalls: number; turnsRun: number } | undefined;
    sleepHook.onSleep = () => {
      if (++sleeps === resumeAfterSleeps) {
        whilePaused = { pauseCalls: pauseCalls(), turnsRun: turnsRun.length };
        session.paused = false;
        return;
      }
      // A passive strategist opens no run to abort, so stop it when it idles after resuming.
      if (sleeps > resumeAfterSleeps) player.abort(true);
    };

    notifyRecordedTurn(player, 1);
    await player.execute();
    return { whilePaused, turnsRun };
  }

  it('should hold the seat once and keep the turn queued until the session resumes', async () => {
    const { whilePaused, turnsRun } = await runPausedTurn([], 10);

    // One hold across all ten polls, and no turn ran while paused.
    expect(whilePaused).toEqual({ pauseCalls: 1, turnsRun: 0 });
    // The held turn ran after resume.
    expect(turnsRun).toEqual([1]);
  });

  it('should retry a failed hold until it succeeds, then stop re-pausing', async () => {
    // A bridge failure (false) and a thrown call (undefined) before the hold succeeds.
    const { whilePaused, turnsRun } = await runPausedTurn([false, undefined], 10);

    expect(whilePaused).toEqual({ pauseCalls: 3, turnsRun: 0 });
    expect(turnsRun).toEqual([1]);
  });

  it('should release the held seat when the session stops while paused', async () => {
    const player = new VoxPlayer({
      playerID: 1, slot: '1', playerConfig, gameID: 'game-stopped', initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(), session: { isPaused: () => true } as never,
    });
    const calls: string[] = [];
    vi.spyOn(player.context, 'callTool').mockImplementation(async name => {
      calls.push(name);
      return true as never;
    });
    sleepHook.onSleep = () => { if (calls.includes('pause-game')) player.abort(false); };
    notifyRecordedTurn(player, 1);
    await player.execute();
    expect(calls.filter(name => name.endsWith('-game')).slice(-2)).toEqual(['pause-game', 'resume-game']);
  });

  it('should hold a passive strategist seat while the session is paused', async () => {
    const { whilePaused, turnsRun } = await runPausedTurn(
      [],
      10,
      { ...playerConfig, strategist: 'other-passive-strategist', mode: 'Flavor' },
    );

    expect(whilePaused).toEqual({ pauseCalls: 1, turnsRun: 0 });
    expect(turnsRun).toEqual([]);
  });
});

describe('VoxPlayer refresh failure pause', () => {
  /**
   * Run one turn per entry in `outcomes`: 'ok' refreshes normally, 'fail' makes get-decision-reports
   * fail, and 'abort' aborts the player during that failing refresh. `turns` gives each turn's
   * number (default 1, 2, ...), and `betweenTurns` runs before the next turn is queued. Returns
   * whether the session was paused after each turn.
   */
  async function runTurns(
    outcomes: Array<'ok' | 'fail' | 'abort'>,
    turns: number[] = outcomes.map((_, index) => index + 1),
    betweenTurns?: (player: VoxPlayer) => void
  ) {
    const session = { paused: false, isPaused() { return this.paused; }, pause() { this.paused = true; } };
    const player = new VoxPlayer({
      playerID: 1,
      slot: '1',
      playerConfig,
      gameID: 'game-refresh-failure',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
      session: session as never,
    });

    // Every turn refreshes once and ends with resume-game (after the loop marks itself idle,
    // on success and failure alike), so the turn's resume queues the next turn or stops.
    const pausedAfterTurn: boolean[] = [];
    let turnIndex = 0;
    let inTurn = false;
    vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) => {
      if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
      if (name === 'get-decision-reports') {
        inTurn = true;
        const outcome = outcomes[turnIndex];
        if (outcome === 'ok') return recordedDecision(params) as never;
        if (outcome === 'abort') player.abort();
        return undefined as never;
      }
      if (name === 'resume-game' && inTurn) {
        inTurn = false;
        pausedAfterTurn.push(session.paused);
        turnIndex++;
        if (turnIndex < outcomes.length) {
          betweenTurns?.(player);
          notifyRecordedTurn(player, turns[turnIndex]);
        } else player.abort(true);
      }
      return {} as never;
    });
    vi.spyOn(player.context, 'execute').mockResolvedValue(undefined);

    notifyRecordedTurn(player, turns[0]);
    await player.execute();
    return pausedAfterTurn;
  }

  it('should not pause the session after a single failed refresh', async () => {
    expect(await runTurns(['fail'])).toEqual([false]);
  });

  it('should pause the session on the second consecutive failed refresh', async () => {
    expect(await runTurns(['fail', 'fail'])).toEqual([false, true]);
  });

  it('should not pause when a successful refresh separates two failures', async () => {
    expect(await runTurns(['fail', 'ok', 'fail'])).toEqual([false, false, false]);
  });

  it('should not count a refresh that failed because the player was aborted', async () => {
    expect(await runTurns(['fail', 'abort'])).toEqual([false, false]);
  });

  it('should start counting again after a reload of the same game', async () => {
    // The second notification repeats turn 5, which the seat treats as a reload.
    expect(await runTurns(['fail', 'fail'], [5, 5])).toEqual([false, false]);
  });

  it('should start counting again after the DLL reconnects', async () => {
    expect(await runTurns(['fail', 'fail'], undefined, (player) => player.resetRefreshFailures())).toEqual([false, false]);
  });
});

describe('VoxPlayer seat settings', () => {
  it('names the seat slot when a seat setting is invalid', () => {
    expect(() => new VoxPlayer({
      playerID: 4,
      slot: '2',
      playerConfig: { ...playerConfig, prompts: '' as never },
      gameID: 'game-seat-settings',
      initialTurn: 0,
      humanDecisionBus: new HumanDecisionBus(),
    })).toThrow('llmPlayers.2.prompts');
  });
});
