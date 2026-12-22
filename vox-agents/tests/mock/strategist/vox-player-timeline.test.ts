/**
 * Timeline tests for VoxPlayer (src/strategist/seats/vox-player.ts): reloads, startup notifications,
 * busy reloads, turn recording, and the seat store's lifecycle.
 *
 * The loop runs for real with instant timers. Each time it goes idle it takes the next scripted
 * step (usually a turn notification) and stops when the script runs out. Tool calls and the
 * strategist execution are stubbed. File-enabled seats open real stores in a temporary telemetry
 * folder, and a stand-in recorder commits one `turn` commit per recorded turn.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notifyRecordedTurn, recordedDecision } from '../../helpers/recorded-turn.js';

const sleepHook = vi.hoisted(() => ({ onSleep: undefined as (() => void) | undefined }));
vi.mock('node:timers/promises', () => ({
  setTimeout: () => {
    sleepHook.onSleep?.();
    return Promise.resolve();
  }
}));

vi.mock('../../../src/strategist/pacing/triage.js', () => ({
  runStrategistTriage: async () => undefined,
}));

import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { VoxPlayer } from '../../../src/strategist/seats/vox-player.js';
import { VoxContext } from '../../../src/agents/runtime/vox-context.js';
import { mcpClient } from '../../../src/agents/mcp/mcp-client.js';
import { wrapMCPTool } from '../../../src/agents/tools/mcp-tools.js';
import { HumanDecisionBus } from '../../../src/strategist/seats/human-decision-bus.js';
import { VoxSpanExporter } from '../../../src/agents/telemetry/vox-exporter.js';
import { spanProcessor, sqliteExporter } from '../../../src/instrumentation.js';
import { config } from '../../../src/agents/config/load.js';
import { WorkspaceStore } from '../../../src/agents/workspace/workspace-store.js';
import { turnEventWindow, type StrategistParameters } from '../../../src/strategist/strategy-parameters.js';
import type { PlayerConfig } from '../../../src/types/config.js';
import type { VoxRunOptions } from '../../../src/agents/runtime/vox-run.js';
import { makeStrategistParameters } from '../../helpers/fake-vox-context.js';

/** What the strategist saw when it ran on a turn. */
interface Decision {
  turn: number;
  workingMemory: Record<string, string>;
  lastDecisionTurn?: number;
  fromTurn?: number;
  cachedTurns: number[];
}

let telemetryDir: string;
let savedTelemetryDir: string | undefined;
/** The folder each context ID registered through the spied `createContext`. */
const folders = new Map<string, string>();

beforeEach(() => {
  sleepHook.onSleep = undefined;
  savedTelemetryDir = config.telemetryDir;
  telemetryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-timeline-'));
  config.telemetryDir = telemetryDir;
  folders.clear();
  vi.spyOn(VoxSpanExporter.getInstance(), 'createContext').mockImplementation(async (id, folder) => { folders.set(id, folder); });
  vi.spyOn(sqliteExporter, 'getDatabasePath').mockImplementation((id: string) => path.join(telemetryDir, folders.get(id) ?? 'unknown', `${id}.db`));
  vi.spyOn(VoxSpanExporter.getInstance(), 'closeContext').mockResolvedValue(undefined);
  vi.spyOn(spanProcessor, 'forceFlush').mockResolvedValue(undefined as never);
  vi.spyOn(sqliteExporter, 'forceFlush').mockResolvedValue(undefined as never);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  config.telemetryDir = savedTelemetryDir as string;
  try {
    fs.rmSync(telemetryDir, { recursive: true, force: true });
  } catch {
    // A store left open by a failed test can keep the folder locked on Windows.
  }
});

/** Build a seat. `files` turns on the seat store and the stand-in recorder. */
function makeSeat(options: { gameID: string; initialTurn: number; files?: boolean; everyTurns?: number; strategist?: string; failRecord?: (turn: number) => boolean }) {
  const playerConfig = {
    strategist: options.strategist ?? 'simple-strategist',
    llms: {},
    files: options.files ? 'write' : false,
    pacing: { everyTurns: options.everyTurns ?? 1 },
  } as PlayerConfig;
  const player = new VoxPlayer({
    playerID: 1,
    slot: '1',
    playerConfig,
    gameID: options.gameID,
    initialTurn: options.initialTurn,
    humanDecisionBus: new HumanDecisionBus(),
  });

  const callTool = vi.spyOn(player.context, 'callTool').mockImplementation(async (name, _args, params) =>
    (name === 'get-game-settings' ? makeStrategistParameters().metadata :
      name === 'get-report-context' ? { GameID: options.gameID, Timeline: 'recorded-0', CheckpointID: -1, EventID: 17 } : name === 'get-decision-reports' ? recordedDecision(params) : {}) as never);

  // Per-turn side effects run while the strategist decides on that turn.
  const duringDecision = new Map<number, () => void | Promise<void>>();
  const decisions: Decision[] = [];
  const execute = vi.spyOn(player.context, 'execute').mockImplementation(async () => {
    const parameters = player.context.currentParameters!;
    decisions.push({
      turn: parameters.turn,
      workingMemory: { ...parameters.workingMemory },
      lastDecisionTurn: parameters.lastDecisionTurn,
      fromTurn: parameters._decisionEventWindow?.fromTurn,
      cachedTurns: Object.keys(parameters.gameStates).map(Number),
    });
    await duringDecision.get(parameters.turn)?.();
  });

  // Each turn's run-local overrides, in order.
  const runs: Array<Partial<StrategistParameters>> = [];
  const realWithRun = player.context.withRun.bind(player.context);
  vi.spyOn(player.context, 'withRun').mockImplementation((runOptions: VoxRunOptions<StrategistParameters>, cb) => {
    if (runOptions.overrides?.turn !== undefined) runs.push(runOptions.overrides);
    return realWithRun(runOptions, cb as never);
  });

  // The stand-in recorder commits one turn commit to the real store.
  const recordTurn = vi.fn((parameters: StrategistParameters) => {
    if (options.failRecord?.(parameters.turn)) throw new Error(`record failed for turn ${parameters.turn}`);
    return player.context.store!.commit({
      kind: 'turn',
      turn: parameters.turn,
      author: 'host',
      changes: [{ path: `records/turn-${parameters.turn}/players.md`, type: 'file', content: `turn ${parameters.turn}` }],
    });
  });
  const records = vi.spyOn(player.context, 'records').mockReturnValue({ recordTurn } as never);

  return { player, callTool, execute, decisions, duringDecision, runs, recordTurn, records };
}

/** Run the loop, taking one scripted step each time it goes idle, and stop when the steps run out. */
async function drive(player: VoxPlayer, steps: Array<() => void>): Promise<void> {
  sleepHook.onSleep = () => {
    const step = steps.shift();
    if (step) step();
    else player.abort(true);
  };
  await player.execute();
}

/** The seat's telemetry database path under its strategist folder. */
function seatDbPath(gameID: string, playerID: number, strategist: string): string {
  return path.join(telemetryDir, strategist, `${gameID}-player-${playerID}.db`);
}

/** Open the seat's store again after its loop closed it. */
function reopenStore(gameID: string): WorkspaceStore {
  return WorkspaceStore.open(seatDbPath(gameID, 1, 'simple-strategist'));
}

/** The turns `fetch` was called for, in order. */
function fetchedTurns(callTool: ReturnType<typeof makeSeat>['callTool'], tool: string): number[] {
  return callTool.mock.calls.filter((call) => call[0] === tool).map((call) => (call[2] as StrategistParameters).turn);
}

describe('VoxPlayer timeline', () => {
  it('keeps a paused turn through service verification and decides it once on resume', async () => {
    const { player, callTool, decisions } = makeSeat({ gameID: 'held', initialTurn: 5 });
    vi.stubEnv('VD_LAUNCH_MODE', 'strategist');
    let paused = true;
    player.context.session = { isPaused: () => paused, acceptReportTimeline: () => true } as never;
    let before = 0;
    await drive(player, [
      () => {
        before = fetchedTurns(callTool, 'resume-game').length;
        notifyRecordedTurn(player, 5);
      },
      () => {
        player.handleConnectionLost();
        player.restoreQueuedTurn(5, 'recorded-0', true);
        void player.releaseOwedResume();
      },
      () => {
        expect(fetchedTurns(callTool, 'resume-game')).toHaveLength(before);
        expect(decisions).toHaveLength(0);
        paused = false;
      },
    ]);
    expect(decisions.map(decision => decision.turn)).toEqual([5]);
    expect(fetchedTurns(callTool, 'resume-game').length).toBeGreaterThan(before);
  });

  describe('reloads', () => {
    it('should reset live state and decide on turn 50 when it follows turn 60 with the same player', async () => {
      const seat = makeSeat({ gameID: 'reload-live', initialTurn: 59, everyTurns: 5 });
      seat.duringDecision.set(59, () => {
        seat.player.context.getBaseParameters()!.workingMemory.plan = 'expand';
      });

      await drive(seat.player, [() => notifyRecordedTurn(seat.player, 59), () => notifyRecordedTurn(seat.player, 60), () => notifyRecordedTurn(seat.player, 50)]);

      // Turn 60 is a paced skip; turn 50 decides as a new session would.
      expect(seat.decisions.map((decision) => decision.turn)).toEqual([59, 50]);
      const reloaded = seat.decisions[1];
      expect(reloaded.workingMemory).toEqual({});
      expect(reloaded.lastDecisionTurn).toBeUndefined();
      expect(reloaded.fromTurn).toBe(50);
      // Turn 50 was fetched fresh, and the old timeline's states are gone.
      expect(fetchedTurns(seat.callTool, 'get-decision-reports')).toEqual([59, 60, 50]);
      expect(reloaded.cachedTurns).toEqual([50]);
      // The event cursor restarted at turn 50.
      expect(seat.runs.map((run) => run.after)).toEqual([
        turnEventWindow(59).after,
        turnEventWindow(59).before,
        turnEventWindow(50).after,
      ]);
    });

    it('should cancel a running chat so its note commits nothing, and rewind records and notes together', async () => {
      const gameID = 'reload-store';
      const seat = makeSeat({ gameID, initialTurn: 48, files: true });
      const store = seat.player.context.store!;
      let releaseChat!: () => void;
      let chat: Promise<unknown> | undefined;
      seat.duringDecision.set(49, () => {
        store.commit({ kind: 'notes', turn: 49, author: 'simple-strategist', changes: [{ path: 'game/turn-49.md', type: 'file', content: 'keep' }] });
      });
      seat.duringDecision.set(55, () => {
        store.commit({ kind: 'notes', turn: 55, author: 'simple-strategist', changes: [{ path: 'game/babylon.md', type: 'file', content: 'betrayed' }] });
      });
      seat.duringDecision.set(56, () => {
        // A long chat commits a note tagged with an older turn after later turns were recorded,
        // then starts another note that is still in flight when the reload arrives.
        store.commit({ kind: 'notes', turn: 49, author: 'diplomat', changes: [{ path: 'game/late.md', type: 'file', content: 'late' }] });
        const gate = new Promise<void>((resolve) => { releaseChat = resolve; });
        chat = seat.player.context.withRun({}, async (run) => {
          await gate;
          return store.commit({ kind: 'notes', turn: 56, author: 'diplomat', changes: [{ path: 'game/chat.md', type: 'file', content: 'chat' }], signal: run.signal });
        });
        // The reloaded turn 50 lets the cancelled chat try to commit.
        seat.duringDecision.set(50, () => releaseChat());
      });

      const steps = [49, 50, 51, 52, 53, 54, 55, 56, 50].map((turn) => () => { notifyRecordedTurn(seat.player, turn); });
      await drive(seat.player, steps);

      await expect(chat).rejects.toThrow();
      expect(seat.decisions.map((decision) => decision.turn)).toEqual([49, 50, 51, 52, 53, 54, 55, 56, 50]);
      const reopened = reopenStore(gameID);
      try {
        const files = [...reopened.manifest().keys()];
        expect(files).toContain('records/turn-49/players.md');
        expect(files).toContain('records/turn-50/players.md');
        expect(files).toContain('game/turn-49.md');
        expect(files).not.toContain('records/turn-55/players.md');
        expect(files).not.toContain('game/babylon.md');
        expect(files).not.toContain('game/late.md');
        expect(files).not.toContain('game/chat.md');
        // Discarded commits stay in history next to the reload.
        const history = reopened.history();
        expect(history.some((commit) => commit.kind === 'reload' && commit.turn === 50)).toBe(true);
        expect(history.filter((commit) => commit.kind === 'turn' && commit.turn === 55)).toHaveLength(1);
        expect(history.some((commit) => commit.author === 'diplomat' && commit.turn === 56)).toBe(false);
      } finally {
        reopened.close();
      }
    });

    it('should rewind a store that recorded later turns when a new session starts at turn 50', () => {
      const gameID = 'reload-new-session';
      const earlier = reopenStore(gameID);
      for (let turn = 48; turn <= 60; turn++) {
        earlier.commit({ kind: 'turn', turn, author: 'host', changes: [{ path: `records/turn-${turn}/players.md`, type: 'file', content: String(turn) }] });
      }
      earlier.close();

      const seat = makeSeat({ gameID, initialTurn: 50, files: true });
      const store = seat.player.context.store!;
      expect(store.lastRecordedTurn()).toBe(49);
      expect(store.history().some((commit) => commit.kind === 'reload' && commit.turn === 50)).toBe(true);
      seat.player.closeStore();
    });

    it('should not rewind for a briefing or note committed for turn N before turn N is processed', () => {
      const gameID = 'reload-early-briefing';
      const earlier = reopenStore(gameID);
      earlier.commit({ kind: 'turn', turn: 49, author: 'host', changes: [{ path: 'records/turn-49/players.md', type: 'file', content: '49' }] });
      earlier.commit({ kind: 'briefing', turn: 50, author: 'simple-briefer', changes: [{ path: 'records/turn-50/briefings/combined.md', type: 'file', content: 'early' }] });
      earlier.commit({ kind: 'notes', turn: 50, author: 'diplomat', changes: [{ path: 'game/early.md', type: 'file', content: 'early' }] });
      const head = earlier.head();
      earlier.close();

      const seat = makeSeat({ gameID, initialTurn: 50, files: true });
      expect(seat.player.context.store!.head()).toBe(head);
      seat.player.closeStore();
    });

    it('should fail the turn on a failed rewind and retry the original cut on the next turn', async () => {
      const seat = makeSeat({ gameID: 'reload-rewind-fails', initialTurn: 59, files: true });
      const rewind = vi.spyOn(seat.player.context.store!, 'rewind');

      await drive(seat.player, [
        () => notifyRecordedTurn(seat.player, 59),
        () => notifyRecordedTurn(seat.player, 60),
        () => {
          rewind.mockImplementationOnce(() => { throw new Error('disk I/O error'); });
          notifyRecordedTurn(seat.player, 50);
        },
        () => notifyRecordedTurn(seat.player, 51),
      ]);

      expect(rewind.mock.calls.map((call) => call[0])).toEqual([50, 50]);
      // Turn 50 was neither recorded nor decided, but the game was resumed.
      expect(seat.recordTurn.mock.calls.map((call) => call[0].turn)).toEqual([59, 60, 51]);
      expect(seat.decisions.map((decision) => decision.turn)).toEqual([59, 60, 51]);
      const resumedTurns = seat.callTool.mock.calls.filter((call) => call[0] === 'resume-game').length;
      expect(resumedTurns).toBeGreaterThanOrEqual(5);
      // Turn 51 fetched events from the start of turn 50.
      expect(seat.runs.at(-1)).toMatchObject({ turn: 51, after: turnEventWindow(50).after });
    });

    it('should retry a failed constructor rewind on the first processed turn', async () => {
      const rewind = vi.spyOn(WorkspaceStore.prototype, 'rewind').mockImplementationOnce(() => { throw new Error('locked'); });
      const seat = makeSeat({ gameID: 'reload-constructor-fails', initialTurn: 50, files: true });

      await drive(seat.player, [() => notifyRecordedTurn(seat.player, 50)]);

      expect(rewind.mock.calls.map((call) => call[0])).toEqual([50, 50]);
      expect(seat.decisions.map((decision) => decision.turn)).toEqual([50]);
    });

    it('should reset a files-disabled seat without any store calls', async () => {
      const open = vi.spyOn(WorkspaceStore, 'open');
      const rewind = vi.spyOn(WorkspaceStore.prototype, 'rewind');
      const seat = makeSeat({ gameID: 'reload-no-files', initialTurn: 59 });

      await drive(seat.player, [() => notifyRecordedTurn(seat.player, 59), () => notifyRecordedTurn(seat.player, 60), () => notifyRecordedTurn(seat.player, 50)]);

      expect(seat.decisions.map((decision) => decision.turn)).toEqual([59, 60, 50]);
      expect(seat.decisions[2].cachedTurns).toEqual([50]);
      expect(open).not.toHaveBeenCalled();
      expect(rewind).not.toHaveBeenCalled();
      expect(seat.records).not.toHaveBeenCalled();
      expect(seat.player.context.store).toBeUndefined();
    });
  });

  describe('ordered turn notifications', () => {
    it('should pass each turn of a backlog announced faster than it passes them, once and in order, and reload for an earlier save', async () => {
      const seat = makeSeat({ gameID: 'passive-backlog', initialTurn: 81, files: true, strategist: 'none-strategist' });
      const rewind = vi.spyOn(seat.player.context.store!, 'rewind');
      const realPassTurn = (seat.player as any).passTurn.bind(seat.player);
      const passTurn = vi.spyOn(seat.player as any, 'passTurn');
      // MCP announces turns 81 to 100 once each and in game order while it works through a
      // backlog. Turns 81 to 90 arrive before the seat takes any of them, and turns 91 to 100
      // while it passes turn 81 and writes its label. Then the game loads a turn 90 save on a new
      // connection and plays on.
      const notify = (turns: number[]) => { for (const turn of turns) notifyRecordedTurn(seat.player, turn); };
      const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => from + index);
      passTurn.mockImplementationOnce(async (turn: number, reloadTurn: number | undefined, checkpoint: unknown) => {
        notify(range(91, 100));
        return realPassTurn(turn, reloadTurn, checkpoint);
      });

      await drive(seat.player, [() => notify(range(81, 90)), () => notify([90, 91])]);

      const backlog = range(81, 100);
      expect(passTurn.mock.calls.map((call) => call[0])).toEqual([...backlog, 90, 91]);
      // Only the earlier save starts a new timeline, and play continues on it.
      expect(passTurn.mock.calls.map((call) => call[1])).toEqual([...backlog.map(() => undefined), 90, undefined]);
      expect(rewind.mock.calls.map((call) => call[0])).toEqual([90]);
      expect(seat.decisions).toEqual([]);
    });

    it('should drop turns still queued from a connection that a new one replaced, and ignore replays', async () => {
      const seat = makeSeat({ gameID: 'passive-reconnect', initialTurn: 81, strategist: 'none-strategist' });
      const realPassTurn = (seat.player as any).passTurn.bind(seat.player);
      const passTurn = vi.spyOn(seat.player as any, 'passTurn');
      const notice = (turn: number, timeline: string) =>
        seat.player.notifyTurn(turn, 'done', { checkpointID: turn * 1_000_000 + 999_999, timeline, steered: false });
      passTurn.mockImplementationOnce(async (turn: number, reloadTurn: number | undefined, checkpoint: unknown) => {
        // The game reconnects at turn 85 while turns 82 to 84 of the old connection wait.
        expect(notice(85, 'second')).toBe(true);
        // A same-ID replay is ignored. The session drops the old connection's late notices.
        expect(notice(85, 'second')).toBe(false);
        return realPassTurn(turn, reloadTurn, checkpoint);
      });

      await drive(seat.player, [() => { for (const turn of [81, 82, 83, 84]) notice(turn, 'first'); }]);

      expect(passTurn.mock.calls.map((call) => call[0])).toEqual([81, 85]);
    });
  });

  describe('store seeding', () => {
    it('should seed a switched strategist store from the seat file under the old strategist', () => {
      const gameID = 'seeded-store';
      const seatA = makeSeat({ gameID, initialTurn: 1, files: true });
      seatA.player.context.store!.commit({ kind: 'notes', turn: null, author: 'host', changes: [{ path: 'game/plan.md', type: 'file', content: 'keep me' }] });
      const head = seatA.player.context.store!.head();
      seatA.player.closeStore();

      const seatB = makeSeat({ gameID, initialTurn: 1, files: true, strategist: 'null-strategist' });
      const seeded = seatB.player.context.store!;
      expect(seeded.head()).toBe(head);
      expect(Buffer.from(seeded.readFile('game/plan.md')!).toString('utf8')).toBe('keep me');
      seatB.player.closeStore();
    });

    it('should bring the old strategist store up to date when the seat switches back', () => {
      const gameID = 'switched-back';
      const seatA = makeSeat({ gameID, initialTurn: 1, files: true });
      seatA.player.context.store!.commit({ kind: 'notes', turn: null, author: 'host', changes: [{ path: 'game/plan.md', type: 'file', content: 'first plan' }] });
      seatA.player.closeStore();

      const seatB = makeSeat({ gameID, initialTurn: 1, files: true, strategist: 'null-strategist' });
      const head = seatB.player.context.store!.commit({ kind: 'notes', turn: null, author: 'host', changes: [{ path: 'game/plan.md', type: 'file', content: 'revised plan' }] });
      seatB.player.closeStore();

      const resumed = makeSeat({ gameID, initialTurn: 1, files: true });
      const store = resumed.player.context.store!;
      expect(store.head()).toBe(head);
      expect(Buffer.from(store.readFile('game/plan.md')!).toString('utf8')).toBe('revised plan');
      resumed.player.closeStore();
    });
  });

  describe('startup notifications', () => {
    it('keeps events after the proactive bound and before its real notice for the next decision', async () => {
      const seat = makeSeat({ gameID: 'startup-events', initialTurn: 0 });
      const observed: unknown[] = [];
      const events = [{ ID: 10, Type: 'Opening' }, { ID: 30, Type: 'War' }, { ID: 1_000_020, Type: 'Peace' }];
      seat.callTool.mockImplementation(async (name, args, params) => {
        if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
        if (name === 'get-report-context') return { GameID: 'startup-events', Timeline: 'recorded-0', CheckpointID: -1, EventID: 17 } as never;
        if (name === 'get-events') return { events: events.filter(event => event.ID > Number(args.After) && event.ID <= Number(args.Before)) } as never;
        if (name === 'get-decision-reports') return recordedDecision(params, { 'get-events': { events: events.filter(event => event.ID > Number(args.After) && event.ID <= params.checkpointID!) } }) as never;
        return {} as never;
      });
      for (const turn of [0, 1]) seat.duringDecision.set(turn, () => {
        observed.push(seat.player.context.currentParameters!.gameStates[turn].mergedEvents);
      });
      seat.player.notifyTurn(0, 'startup');
      const notice = { timeline: 'recorded-0', checkpointID: 42, steered: true };
      await drive(seat.player, [
        () => { expect(seat.player.notifyTurn(0, 'done', notice)).toBe(false); },
        () => { expect(seat.player.notifyTurn(0, 'done', notice)).toBe(false); },
        () => seat.player.notifyTurn(1, 'done', { ...notice, checkpointID: 1_000_050 }),
      ]);
      expect(seat.decisions.map(decision => decision.turn)).toEqual([0, 1]);
      const fetches = seat.callTool.mock.calls.filter(call => ['get-events', 'get-decision-reports'].includes(call[0]));
      expect(fetches.map(call => call[1])).toEqual([
        { After: 0, Before: 17 },
        { PlayerID: 1, Mode: 'Flavor', After: 17 },
      ]);
      expect(observed).toEqual([{ 0: [events[0]] }, { 1: [events[1], events[2]] }]);
    });

    it.each(['queued', 'running', 'finished'] as const)(
      'should decide once and keep turn-0 notes when the real turn 0 arrives while %s',
      async (when) => {
        const gameID = `startup-${when}`;
        const seat = makeSeat({ gameID, initialTurn: 0, files: true });
        const rewind = vi.spyOn(seat.player.context.store!, 'rewind');
        seat.duringDecision.set(0, () => {
          seat.player.context.store!.commit({ kind: 'notes', turn: 0, author: 'human-strategist', changes: [{ path: 'game/opening.md', type: 'file', content: 'plan' }] });
          if (when === 'running') notifyRecordedTurn(seat.player, 0);
        });

        notifyRecordedTurn(seat.player, 0, 'startup');
        if (when === 'queued') notifyRecordedTurn(seat.player, 0);
        const steps = when === 'finished' ? [() => { notifyRecordedTurn(seat.player, 0); }, () => { notifyRecordedTurn(seat.player, 1); }] : [() => { notifyRecordedTurn(seat.player, 1); }];
        await drive(seat.player, steps);

        expect(seat.decisions.map((decision) => decision.turn)).toEqual([0, 1]);
        expect(rewind).not.toHaveBeenCalled();
        const reopened = reopenStore(gameID);
        try {
          expect(reopened.manifest().has('game/opening.md')).toBe(true);
        } finally {
          reopened.close();
        }
      },
    );

    it('should treat a repeated real turn 0 after the acknowledgement as a reload', async () => {
      const seat = makeSeat({ gameID: 'startup-repeat', initialTurn: 0, files: true });
      const rewind = vi.spyOn(seat.player.context.store!, 'rewind');

      notifyRecordedTurn(seat.player, 0, 'startup');
      await drive(seat.player, [() => notifyRecordedTurn(seat.player, 0), () => notifyRecordedTurn(seat.player, 0)]);

      expect(seat.decisions.map((decision) => decision.turn)).toEqual([0, 0]);
      expect(rewind.mock.calls.map((call) => call[0])).toEqual([0]);
    });

    it.each([true, false])(
      'restores the mark from an unsteered startup acknowledgement without a second decision (picture: %s)',
      async (picture) => {
        const seat = makeSeat({ gameID: `startup-mark-${picture}`, initialTurn: 0 });
        const eventReads: Record<string, unknown>[] = [];
        seat.callTool.mockImplementation(async (name, args, params) => {
          if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
          if (name === 'get-report-context') return { GameID: `startup-mark-${picture}`, Timeline: 'recorded-0', CheckpointID: -1, EventID: 17 } as never;
          if (name === 'get-events') eventReads.push(args);
          if (name === 'get-decision-reports') {
            eventReads.push({ ...args, Before: params.checkpointID });
            return recordedDecision(params) as never;
          }
          return {} as never;
        });
        const mark = vi.spyOn(seat.player, 'setStrategistMark').mockResolvedValue(undefined);
        // The capture failed to steer and, without a picture, recorded no checkpoint past the startup bound.
        const unsteered = { timeline: 'recorded-0', checkpointID: picture ? 40 : 17, steered: false };

        seat.player.notifyTurn(0, 'startup');
        await drive(seat.player, [
          () => { expect(seat.player.notifyTurn(0, 'done', unsteered)).toBe(false); },
          () => seat.player.notifyTurn(1, 'done', { timeline: 'recorded-0', checkpointID: 1_000_050, steered: true }),
        ]);

        expect(seat.decisions.map((decision) => decision.turn)).toEqual([0, 1]);
        // Once at seat start, once for the acknowledgement, never for the steered turn 1.
        expect(mark.mock.calls).toEqual([[true], [true]]);
        // The acknowledgement leaves the cursor at the startup bound.
        expect(eventReads.map((args) => [args.After, args.Before])).toEqual([[0, 17], [17, 1_000_050]]);
      },
    );

    it('should treat a recovered turn 0 as a reload after the acknowledgement is cleared on reconnection', async () => {
      const seat = makeSeat({ gameID: 'startup-reconnect', initialTurn: 0 });

      notifyRecordedTurn(seat.player, 0, 'startup');
      await drive(seat.player, [
        () => seat.player.clearStartupAcknowledgement(),
        () => notifyRecordedTurn(seat.player, 0),
      ]);

      expect(seat.decisions.map((decision) => decision.turn)).toEqual([0, 0]);
    });
  });

  describe('busy reloads', () => {
    it('should cancel the busy decision and cut at the lowest turn of the new connection', async () => {
      const gameID = 'busy-reload';
      const seat = makeSeat({ gameID, initialTurn: 58, files: true });
      const rewind = vi.spyOn(seat.player.context.store!, 'rewind');
      seat.duringDecision.set(60, () => {
        seat.player.context.getBaseParameters()!.workingMemory.plan = 'war';
        // A loaded save replays turns 55, 52, and 57 while turn 60 is still running.
        for (const turn of [55, 52, 57]) notifyRecordedTurn(seat.player, turn);
      });

      await drive(seat.player, [59, 60, 61].map((turn) => () => { notifyRecordedTurn(seat.player, turn); }));

      // The old decision is cancelled. Its replacement is queued without waiting for another turn.
      expect(seat.decisions.map((decision) => decision.turn)).toEqual([59, 60, 57, 61]);
      expect(rewind.mock.calls.map((call) => call[0])).toEqual([52]);
      expect(seat.runs[2]).toMatchObject({ turn: 57, after: turnEventWindow(52).after });
      const reloaded = seat.decisions[2];
      expect(reloaded.workingMemory).toEqual({});
      expect(reloaded.lastDecisionTurn).toBeUndefined();
      expect(reloaded.fromTurn).toBe(52);
      expect(reloaded.cachedTurns).toEqual([57]);
    });

    it('should not rewind for an ordinary forward notification dropped while busy', async () => {
      const seat = makeSeat({ gameID: 'busy-forward', initialTurn: 59, files: true });
      const rewind = vi.spyOn(seat.player.context.store!, 'rewind');
      seat.duringDecision.set(60, () => { notifyRecordedTurn(seat.player, 61); });

      await drive(seat.player, [60, 62].map((turn) => () => { notifyRecordedTurn(seat.player, turn); }));

      expect(seat.decisions.map((decision) => decision.turn)).toEqual([60, 62]);
      expect(rewind).not.toHaveBeenCalled();
      // Turn 62's refresh covers the dropped turn 61.
      expect(seat.runs.at(-1)).toMatchObject({ turn: 62, after: turnEventWindow(60).before });
    });
  });

  describe('turn records', () => {
    it('uses the actual end ID and fetches past a failed refresh without advancing the cursor', async () => {
      const seat = makeSeat({ gameID: 'fixed-events', initialTurn: 100 });
      const eventReads: Record<string, unknown>[] = [];
      const observed: unknown[] = [];
      const war = { ID: 100_000_041, Type: 'War' };
      seat.callTool.mockImplementation(async (name, args, params) => {
        if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
        if (name === 'get-decision-reports') {
          eventReads.push(args);
          if (params.turn === 101) return { isError: true, error: 'NO_PICTURE' } as never;
          return recordedDecision(params, { 'get-events': war.ID > Number(args.After) && war.ID <= params.checkpointID! ? { 100: [war] } : {} }) as never;
        }
        return {} as never;
      });
      const notice = (turn: number, checkpointID: number) => seat.player.notifyTurn(turn, 'done', { checkpointID, timeline: 'fixed', steered: true });
      for (const turn of [100, 102, 103]) seat.duringDecision.set(turn, () => {
        observed.push(seat.player.context.currentParameters!.gameStates[turn].mergedEvents);
      });
      await drive(seat.player, [
        () => notice(100, 100_000_040),
        () => notice(101, 101_000_042),
        () => notice(102, 102_000_043),
        () => notice(103, 103_000_044),
      ]);
      expect(seat.decisions.map(decision => decision.turn)).toEqual([100, 102, 103]);
      expect(eventReads).toEqual([
        { PlayerID: 1, Mode: 'Flavor', After: 100_000_000 },
        { PlayerID: 1, Mode: 'Flavor', After: 100_000_040 },
        { PlayerID: 1, Mode: 'Flavor', After: 100_000_040 },
        { PlayerID: 1, Mode: 'Flavor', After: 102_000_043 },
      ]);
      expect(observed).toEqual([{}, { 100: [war] }, {}]);
    });

    it('should record paced skips as well as decisions', async () => {
      const seat = makeSeat({ gameID: 'records-paced', initialTurn: 1, files: true, everyTurns: 3 });

      await drive(seat.player, [1, 2, 3, 4].map((turn) => () => { notifyRecordedTurn(seat.player, turn); }));

      expect(seat.decisions.map((decision) => decision.turn)).toEqual([1, 4]);
      expect(seat.recordTurn.mock.calls.map((call) => call[0].turn)).toEqual([1, 2, 3, 4]);
    });

    it('should fail the turn before its decision and keep the event cursor when recording fails', async () => {
      const seat = makeSeat({ gameID: 'records-fail', initialTurn: 1, files: true, failRecord: (turn) => turn === 2 });

      await drive(seat.player, [1, 2, 3].map((turn) => () => { notifyRecordedTurn(seat.player, turn); }));

      expect(seat.decisions.map((decision) => decision.turn)).toEqual([1, 3]);
      const statusQuoTurns = seat.callTool.mock.calls.filter((call) => call[0] === 'keep-status-quo');
      expect(statusQuoTurns).toHaveLength(0);
      // Turn 3 re-fetches the events turn 2 failed to record.
      expect(seat.runs.map((run) => run.after)).toEqual([
        turnEventWindow(1).after,
        turnEventWindow(1).before,
        turnEventWindow(1).before,
      ]);
    });

    it.each([false, true])('keeps a paced skip\'s events once across a forward reconnect (files: %s)', async (files) => {
      const gameID = `forward-${files}`;
      const seat = makeSeat({ gameID, initialTurn: 100, files, everyTurns: 2 });
      const events = [{ ID: 100_000_010, Type: 'Opening' }, { ID: 101_000_010, Type: 'Skipped' }, { ID: 102_000_010, Type: 'Later' }];
      const eventReads: Record<string, unknown>[] = [];
      const observed: unknown[] = [];
      seat.callTool.mockImplementation(async (name, args, params) => {
        if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
        if (name !== 'get-decision-reports') return {} as never;
        eventReads.push({ ...args, Before: params.checkpointID, Timeline: params.timeline });
        const slice: Record<number, unknown[]> = {};
        for (const event of events) {
          if (event.ID > Number(args.After) && event.ID <= params.checkpointID!) (slice[Math.floor(event.ID / 1_000_000)] ??= []).push(event);
        }
        return recordedDecision(params, { 'get-events': slice }) as never;
      });
      seat.duringDecision.set(102, () => {
        observed.push(seat.player.context.currentParameters!.gameStates[102].mergedEvents);
      });
      const notice = (turn: number, timeline: string) =>
        seat.player.notifyTurn(turn, 'done', { checkpointID: turn * 1_000_000 + 40, timeline, steered: true });

      // Turn 101 is a paced skip. The bridge then reconnects forward, so turn 102 arrives on a new timeline.
      await drive(seat.player, [() => notice(100, 'first'), () => notice(101, 'first'), () => notice(102, 'second')]);

      expect(seat.decisions.map((decision) => decision.turn)).toEqual([100, 102]);
      expect(eventReads.map((args) => [args.After, args.Before, args.Timeline])).toEqual([
        [100_000_000, 100_000_040, 'first'],
        [100_000_040, 101_000_040, 'first'],
        [101_000_040, 102_000_040, 'second'],
      ]);
      expect(observed).toEqual([{ 101: [events[1]], 102: [events[2]] }]);
      if (files) {
        expect(seat.recordTurn.mock.calls.map((call) => [call[0].turn, call[1].events])).toEqual([
          [100, { 100: [events[0]] }],
          [101, { 101: [events[1]] }],
          [102, { 102: [events[2]] }],
        ]);
      } else {
        expect(seat.recordTurn).not.toHaveBeenCalled();
      }
    });

    it('should close the seat store only after the loop stops', async () => {
      const seat = makeSeat({ gameID: 'records-close', initialTurn: 1, files: true });
      const store = seat.player.context.store!;
      const close = vi.spyOn(store, 'close');
      const shutdown = vi.spyOn(seat.player.context, 'shutdown');
      seat.duringDecision.set(1, () => { expect(close).not.toHaveBeenCalled(); });

      await drive(seat.player, [() => notifyRecordedTurn(seat.player, 1)]);

      expect(close).toHaveBeenCalledOnce();
      expect(shutdown.mock.invocationCallOrder[0]).toBeLessThan(close.mock.invocationCallOrder[0]);
      expect(seat.player.context.store).toBeUndefined();
    });
  });

  describe('connection changes', () => {
    /** The number of resume-game calls the seat has made. */
    const resumes = (seat: ReturnType<typeof makeSeat>) => seat.callTool.mock.calls.filter((call) => call[0] === 'resume-game').length;

    it('discards a late bundle when a newer own notice arrives during refresh', async () => {
      const seat = makeSeat({ gameID: 'superseded', initialTurn: 100, files: true });
      const notice = (turn: number, checkpointID: number) =>
        seat.player.notifyTurn(turn, 'done', { checkpointID, timeline: 'A', steered: true });
      seat.callTool.mockImplementation(async (name, _args, params) => {
        if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
        if (name === 'get-decision-reports') {
          if (params.turn === 100) notice(100, 100_000_050);
          return recordedDecision(params) as never;
        }
        return true as never;
      });
      await drive(seat.player, [() => notice(100, 100_000_040), () => notice(101, 101_000_040)]);
      expect(seat.recordTurn.mock.calls.map(([params]) => params.turn)).toEqual([101]);
      expect(seat.decisions.map(decision => decision.turn)).toEqual([101]);
      expect(seat.runs.at(-1)?.after).toBe(100_000_000);
      expect(seat.player.context.getBaseParameters()?.gameStates[100]).toBeUndefined();
    });

    it('rejects a reused own ID from the retired connection before recording or deciding', async () => {
      const seat = makeSeat({ gameID: 'reused', initialTurn: 100, files: true });
      const notice = (timeline: string) =>
        seat.player.notifyTurn(100, 'done', { checkpointID: 100_000_040, timeline, steered: true });
      seat.callTool.mockImplementation(async (name, _args, params) => {
        if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
        if (name === 'get-decision-reports') return recordedDecision({ ...params, timeline: 'A' }) as never;
        return true as never;
      });
      await drive(seat.player, [() => notice('A'), () => notice('B')]);
      expect(seat.recordTurn).toHaveBeenCalledTimes(1);
      expect(seat.decisions).toHaveLength(1);
      expect(seat.player.context.getBaseParameters()?.gameStates[100]).toBeUndefined();
      expect(resumes(seat)).toBe(2);
    });

    it('leaves the hold to the session when a report through the real wrapper meets a replaced connection', async () => {
      const seat = makeSeat({ gameID: 'mismatch', initialTurn: 100 });
      const context = seat.player.context;
      context.tools['get-decision-reports'] = wrapMCPTool({
        name: 'get-decision-reports', inputSchema: { type: 'object', properties: {} },
      } as Tool, context as never);
      const realCallTool = VoxContext.prototype.callTool;
      seat.callTool.mockImplementation(async (name, args, params) => {
        if (name === 'get-game-settings') return makeStrategistParameters().metadata as never;
        if (name === 'get-decision-reports') return realCallTool.call(context, name, args, params) as never;
        return (name === 'resume-game' ? true : {}) as never;
      });
      const wire = vi.spyOn(mcpClient, 'callTool').mockImplementation(async (name) => (name === 'get-decision-reports'
        ? { isError: true, content: [{ type: 'text', text: 'TIMELINE_MISMATCH: the game moved to another timeline.' }] }
        : { content: [{ type: 'text', text: 'true' }] }) as never);
      const notice = (turn: number, timeline: string) =>
        seat.player.notifyTurn(turn, 'done', { checkpointID: turn * 1_000_000 + 40, timeline, steered: true });

      await drive(seat.player, [
        () => notice(100, 'A'),
        () => {
          // Turn 100 failed without resuming the game the next timeline may already hold.
          expect(resumes(seat)).toBe(1);
          void seat.player.releaseOwedResume();
          void seat.player.releaseOwedResume();
        },
        () => {
          expect(resumes(seat)).toBe(2);
          wire.mockResolvedValue({ structuredContent: recordedDecision({ ...context.getBaseParameters()!, timeline: 'B', checkpointID: 101_000_040 }) } as never);
          notice(101, 'B');
        },
      ]);

      expect(wire.mock.calls.filter((call) => call[0] === 'get-decision-reports').map((call) => call[1]))
        .toEqual([{ PlayerID: 1, Mode: 'Flavor', After: 100_000_000 }, { PlayerID: 1, Mode: 'Flavor', After: 100_000_000 }]);
      expect(seat.decisions.map((decision) => decision.turn)).toEqual([101]);
      expect(resumes(seat)).toBe(3);
    });

    it('cancels a decision when the transport drops and accepts the same timeline afterwards', async () => {
      const seat = makeSeat({ gameID: 'transport-loss', initialTurn: 100 });
      seat.callTool.mockImplementation(async (name, _args, params) =>
        (name === 'get-game-settings' ? makeStrategistParameters().metadata : name === 'resume-game' ? true : name === 'get-decision-reports' ? recordedDecision(params) : {}) as never);
      let cancelled: boolean | undefined;
      seat.duringDecision.set(100, () => {
        seat.player.handleConnectionLost();
        cancelled = seat.player.context.currentSignal().aborted;
      });
      const notice = (turn: number) => seat.player.notifyTurn(turn, 'done', { checkpointID: turn * 1_000_000 + 40, timeline: 'A', steered: true });

      await drive(seat.player, [
        () => notice(100),
        () => {
          expect(resumes(seat)).toBe(1);
          expect(seat.callTool.mock.calls.some((call) => call[0] === 'keep-status-quo')).toBe(false);
          // The transport came back on the same verified timeline; its next notice is accepted.
          expect(notice(101)).toBe(true);
        },
      ]);

      expect(cancelled).toBe(true);
      expect(seat.decisions.map((decision) => decision.turn)).toEqual([100, 101]);
      // Turn 101 took over the cancelled turn's hold and released it once.
      expect(resumes(seat)).toBe(2);
    });
  });
});
