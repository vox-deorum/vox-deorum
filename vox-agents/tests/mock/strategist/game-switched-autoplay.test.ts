/**
 * Tests for StrategistSession's autoplay reconciliation on game switch and
 * crash recovery (src/strategist/session/strategist-session.ts). Civ V serializes the
 * autoplay counter and slot statuses into saves, so handleGameSwitched must
 * align the engine with the session config in both directions: an interactive
 * (autoPlay: false) session loading/taking over an auto-playing game cancels
 * autoplay and hands seat 0 to the human; an autoplay session loading a human
 * save activates autoplay. The turn-0 fresh-start activation is unchanged.
 *
 * Driven entirely through the shared mcpClient fixture; vox-civilization is
 * mocked and timers are made instant.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';
import { deferred } from '../../helpers/deferred.js';
import { installMockMcpClient, textResult, structuredResult, errorResult } from '../../helpers/mock-mcp-client.js';

const modelMocks = vi.hoisted(() => ({
  ensureModelsResolved: vi.fn(async () => undefined),
  selectModelReference: vi.fn(),
  selectEvaluatorReference: vi.fn(),
}));

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

vi.mock('../../../src/game/vox-civilization.js', () => ({
  voxCivilization: {
    onGameExit: vi.fn(),
    onGameBound: vi.fn(),
    destroy: vi.fn(),
    killGame: vi.fn(async () => {}),
    restoreLaunchSettings: vi.fn(async () => {}),
    updateSkipAnimations: vi.fn(async () => {}),
    setAiObserver: vi.fn(),
    setUseDX11: vi.fn(),
    getGameExecutable: vi.fn(() => 'CivilizationV_DX11.exe'),
    startGame: vi.fn(async () => false),
    isAttached: vi.fn(() => false),
  },
}));

const standalone = vi.hoisted(() => ({
  prefix: 'test',
  onGameExit: vi.fn(),
  hasCheckpoint: vi.fn(async () => true),
  startGame: vi.fn(async () => true),
  killGame: vi.fn(async () => true),
  close: vi.fn(async (requestClose: () => Promise<unknown>) => { await requestClose(); }),
  destroy: vi.fn(),
}));

vi.mock('../../../src/game/standalone-host.js', () => ({
  StandaloneHost: class {
    /** Share launch and shutdown spies across the test session. */
    constructor() { Object.assign(this, standalone); }
  },
}));

vi.mock('../../../src/agents/models/resolution.js', () => ({
  ensureModelsResolved: modelMocks.ensureModelsResolved,
  selectModelReference: modelMocks.selectModelReference,
  selectEvaluatorReference: modelMocks.selectEvaluatorReference,
  lacksMainModel: () => false,
}));

// Make the session's settle waits instant (post-player-creation and strategic-view delays).
vi.mock('node:timers/promises', () => ({ setTimeout: () => Promise.resolve() }));

import { StrategistSession } from '../../../src/strategist/session/strategist-session.js';
import { agentRegistry } from '../../../src/agents/runtime/agent-registry.js';
import { voxCivilization } from '../../../src/game/vox-civilization.js';
import { VoxPlayer } from '../../../src/strategist/seats/vox-player.js';
import { VoxContext } from '../../../src/agents/runtime/vox-context.js';
import { VoxSpanExporter } from '../../../src/agents/telemetry/vox-exporter.js';
import { sqliteExporter } from '../../../src/instrumentation.js';
import { contextRegistry } from '../../../src/agents/runtime/context-registry.js';
import { WorkspaceStore } from '../../../src/agents/workspace/workspace-store.js';
import { hasGameReference, writeGameReference } from '../../../src/knowledge/reference.js';
import { config as rootConfig } from '../../../src/agents/config/load.js';
import {
  autoPlayTurnLimit,
  buildStrategicViewLua,
} from '../../../src/game/control-lua.js';

let mcp: ReturnType<typeof installMockMcpClient>;
beforeEach(() => {
  mcp = installMockMcpClient();
  modelMocks.ensureModelsResolved.mockClear();
  modelMocks.selectModelReference.mockReset();
  modelMocks.selectEvaluatorReference.mockReset();
  mcp.respondWith('set-metadata', textResult(true));
  mcp.respondWith('pause-game', textResult(true));
  mcp.respondWith('lua-executor', structuredResult({ Success: true }));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Construct a session past the start() ceremony: production 'none' no-ops all
 * OBS paths, an empty llmPlayers map skips VoxPlayer creation, and a seedless
 * claim short-circuits seed verification. handleGameSwitched bails while
 * 'stopped', so tests begin from 'starting' as a real launch would.
 */
function session(autoPlay: boolean) {
  const config = {
    name: 'test',
    type: 'strategist',
    production: 'none',
    autoPlay,
    gameMode: 'start',
    llmPlayers: {},
  } as any;
  const manager = { attachGameID: vi.fn(async () => {}) } as any;
  const claim = { seatingMap: {}, rotation: 0, seedIndex: 0 } as any;
  const s = new StrategistSession(config, manager, claim);
  (s as any).state = 'starting';
  return s;
}

/** Deliver a GameSwitched; `startTurn` is the game's first turn as MCP reports it (later eras start past 0). */
const gameSwitched = (s: StrategistSession, turn: number, gameID = 'G1', startTurn?: number) =>
  (s as any).handleGameSwitched({ gameID, turn, ...(startTurn === undefined ? {} : { data: { gameID, startTurn } }) }) as Promise<void>;

const luaScripts = () => mcp.calls('lua-executor').map((c) => String(c.args.Script));
/** The full argument objects for every lua-executor call, including target. */
const luaCalls = () => mcp.calls('lua-executor').map((c) => c.args);

describe('strategist session startup', () => {
  /** Start a session without seats so only host and notification behavior is exercised. */
  async function launch(headless = true, game?: { tacticalInference: 1; tacticalDecoder?: string; tacticalBeamSelection?: string }) {
    mcp.respondWith('lua-executor', structuredResult({ Success: true, Result: true }));
    mcp.respondWith('set-production-mode', textResult(true));
    if (!headless) vi.mocked(voxCivilization.startGame).mockResolvedValueOnce(true);
    const manager = { attachGameID: vi.fn(), releaseCell: vi.fn() };
    const s = new StrategistSession({
      name: 'recovery', type: 'strategist', gameMode: 'start', game, autoPlay: headless, llmPlayers: {},
    }, manager as any, { seatingMap: {}, rotation: 0, seedIndex: 0, claimedAt: 'trivial' }, headless);
    const started = s.start();
    await vi.waitFor(() => expect(mcp.connect).toHaveBeenCalled());
    return { s, manager, started };
  }

  it.each([true, false])('applies tactics before releasing play (headless: %s)', async headless => {
    const { s, started } = await launch(headless, { tacticalInference: 1 });
    try {
      await gameSwitched(s, 0);
      const scripts = luaScripts();
      const applied = scripts.findIndex(script => script.includes('SetStrategistTactics('));
      expect(applied).toBeGreaterThanOrEqual(0);
      expect(scripts.findIndex(script => script.includes('SetPausePlayer(-1)'))).toBeGreaterThan(applied);
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('reapplies tactics once before resuming the same checkpoint', async () => {
    const { s, started } = await launch(true,
      { tacticalInference: 1, tacticalDecoder: 'outcome-beam', tacticalBeamSelection: 'quality' });
    try {
      await gameSwitched(s, 4);
      await standalone.onGameExit.mock.calls.at(-1)![0](1);
      await (s as any).handleDLLConnected({ gameID: 'G1' });
      const applied = luaScripts().filter(script => script.includes('SetStrategistTactics('));
      expect(applied).toHaveLength(2);
      expect(applied[0]).toContain('nil, "quality")');
      expect(applied[0]).toEqual(applied[1]);
      expect(luaScripts().at(-1)).toContain('SetPausePlayer(-1)');
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('leaves launch tactics behind when a desktop restart is later recovered', async () => {
    const { s, started } = await launch(false, { tacticalInference: 1 });
    try {
      await gameSwitched(s, 0, 'G1');
      await gameSwitched(s, 0, 'G2');
      (s as any).state = 'recovering';
      await (s as any).handleDLLConnected({ gameID: 'G2' });

      expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' });
      const applied = luaScripts().filter(script => script.includes('SetStrategistTactics('));
      expect(applied).toEqual([expect.stringContaining('"G1"')]);
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('stops desktop setup before unpause if the DLL refuses tactics', async () => {
    const { s, started } = await launch(false, { tacticalInference: 1 });
    mcp.respondWith('lua-executor', structuredResult({ Success: true, Result: false }));
    const rejected = expect(started).rejects.toThrow();
    await gameSwitched(s, 0);
    await rejected;
    expect(luaScripts().some(script => script.includes('SetPausePlayer(-1)'))).toBe(false);
    await s.shutdown();
  });

  it('reports the named refusal and never resumes', async () => {
    const { s, started } = await launch(false, { tacticalInference: 1 });
    mcp.respondWith('lua-executor', structuredResult({ Success: false,
      Error: { Code: 'LUA_EXECUTION_ERROR', Message: "tacticalDecoder unknown decoder 'outcme'" } }));
    const rejected = expect(started).rejects.toThrow(/unknown decoder 'outcme'/);
    await gameSwitched(s, 0);
    await rejected;
    expect(luaScripts().some(script => script.includes('SetPausePlayer(-1)'))).toBe(false);
    await s.shutdown();
  });

  it('reports failed standalone shutdown after archiving and still releases all resources', async () => {
    const { s, manager, started } = await launch();
    await gameSwitched(s, 0);
    standalone.close.mockRejectedValueOnce(new Error('child still running'));
    standalone.destroy.mockClear();
    mcp.disconnect.mockClear();
    mcp.emitNotification({ event: 'PlayerVictory', gameID: 'G1', turn: 301, playerID: 7 });
    await expect(started).rejects.toThrow(/child still running/);
    expect(standalone.destroy).toHaveBeenCalledOnce();
    expect(mcp.disconnect).toHaveBeenCalledOnce();
    expect(manager.releaseCell).toHaveBeenCalledWith(expect.anything(), true);
  });

  it('continues listening after a desktop transition fails', async () => {
    const { s, started } = await launch(false);
    try {
      mcp.onTool('lua-executor', () => {
        const error = new Error('desktop disconnected');
        mcp.emitToolError({ toolName: 'lua-executor', error });
        throw error;
      });
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'G1', turn: 0 });
      await vi.waitFor(() => expect(luaScripts()).toHaveLength(1));
      mcp.respondWith('lua-executor', structuredResult({ Success: true }));
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'G2', turn: 0 });
      await vi.waitFor(() => expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' }));
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it.each([true, false])('retries a fresh standalone game only before its first checkpoint (checkpoint: %s)', async (checkpoint) => {
    const { s, manager, started } = await launch();
    try {
      await gameSwitched(s, 0);
      standalone.hasCheckpoint.mockResolvedValueOnce(checkpoint);
      await standalone.onGameExit.mock.calls.at(-1)![0](1);
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'G2', turn: 0 });
      if (checkpoint) {
        await expect(started).rejects.toThrow(/G2/);
        expect(s.getStatus()).toMatchObject({ state: 'error', gameID: 'G1' });
        expect(manager.attachGameID).toHaveBeenCalledOnce();
      } else {
        await vi.waitFor(() => expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' }));
        expect(manager.attachGameID).toHaveBeenCalledTimes(2);
      }
    } finally {
      await s.shutdown();
    }
    if (!checkpoint) await started;
  });

  it('retries a fresh later-era standalone game that crashed before its first checkpoint', async () => {
    const { s, started } = await launch();
    try {
      // A later start era begins the game at turn 101, past the absolute turn-1 limit.
      await gameSwitched(s, 101, 'G1', 101);
      standalone.hasCheckpoint.mockResolvedValueOnce(false);
      standalone.startGame.mockClear();
      await standalone.onGameExit.mock.calls.at(-1)![0](1);
      expect(standalone.startGame).toHaveBeenCalledWith('StartGame.lua', false, undefined, expect.anything());
    } finally {
      await s.shutdown();
    }
    await started;
  });

  it('fails the session without a recovery start when the game cannot be confirmed stopped', async () => {
    const { s, started } = await launch();
    await gameSwitched(s, 3);
    standalone.startGame.mockClear();
    standalone.onGameExit.mock.calls.at(-1)![0](null, new Error('Cannot confirm that the Wine game stopped'));
    await expect(started).rejects.toThrow(/Cannot confirm/);
    expect(standalone.startGame).not.toHaveBeenCalled();
    expect(standalone.hasCheckpoint).not.toHaveBeenCalled();
  });

  it('should join an already loaded game after production setup when MCP is already connected', async () => {
    vi.mocked(voxCivilization.startGame).mockResolvedValueOnce(true);
    const productionReady = deferred();
    /** Hold production setup so the initial GameSwitched can arrive before it finishes. */
    mcp.onTool('set-production-mode', () => productionReady.promise);
    mcp.respondWith('get-metadata', textResult(''));
    // The publisher already connected. The server only reports the loaded game on a new connection.
    mcp.connect.mockImplementationOnce(async () => {
      if (mcp.connected) return;
      mcp.connected = true;
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'loaded-game', turn: 42 });
    });
    const claim = { seatingMap: {}, rotation: 0, seedIndex: 0 };
    const manager = {
      claimMatchingCell: vi.fn().mockResolvedValue(claim),
      attachGameID: vi.fn().mockResolvedValue(undefined),
      releaseCell: vi.fn().mockResolvedValue(undefined),
    };
    const s = new StrategistSession({
      name: 'test', type: 'strategist', gameMode: 'wait', production: 'none', autoPlay: false, llmPlayers: {},
    }, manager as any, null);

    const started = s.start();
    try {
      await vi.waitFor(() => expect(mcp.callTool).toHaveBeenCalledWith('set-production-mode', { enabled: false }));
      expect(s.getStatus().state).toBe('starting');
      expect(manager.claimMatchingCell).not.toHaveBeenCalled();
      productionReady.resolve();
      await vi.waitFor(() => expect(s.getStatus()).toMatchObject({
        state: 'running', gameID: 'loaded-game', turn: 42,
      }));
      expect(manager.attachGameID).toHaveBeenCalledWith(claim, 'loaded-game');
      // A game the session did not start from its settings keeps whatever request it already has.
      expect(mcp.calls('set-metadata').map(call => call.args.Key)).not.toContain('requestedGameSettings');
    } finally {
      productionReady.resolve();
      await s.shutdown();
      await started;
    }
  });
});

describe('handleGameSwitched autoplay reconciliation', () => {
  it('interactive load/takeover: clears the override, cancels autoplay, returns seat 0', async () => {
    const s = session(false);
    await gameSwitched(s, 214);

    const scripts = luaScripts();
    expect(scripts).toHaveLength(1);
    // The mixed override, LoadScreenClose and autoplay script stays one client call.
    expect(luaCalls()[0].Target).toBe('client');
    const script = scripts[0];
    // Override (cleared — no human-strategist seat) must precede LoadScreenClose.
    expect(script.indexOf('Game.SetObserverUIOverridePlayer(-1)')).toBeGreaterThanOrEqual(0);
    expect(script.indexOf('Game.SetObserverUIOverridePlayer(-1)')).toBeLessThan(
      script.indexOf('Events.LoadScreenClose()')
    );
    expect(script).toContain('if Game.GetAIAutoPlay() > 0 then');
    expect(script).toContain('Game.SetAIAutoPlay(0, 0);');
    expect(script).toContain('elseif Game.GetActivePlayer() ~= 0 then');
    // Interactive sessions never enter strategic view.
    expect(script).not.toContain('ToggleStrategicView');
  });

  it('autoplay load: activates autoplay only if the save has it off, then enters strategic view', async () => {
    const s = session(true);
    await gameSwitched(s, 214);

    // The strategic-view switch runs detached, so wait for it to be sent.
    await vi.waitFor(() => expect(luaScripts()).toHaveLength(2));
    const scripts = luaScripts();
    expect(scripts[0]).toContain('if Game.GetAIAutoPlay() == 0 then');
    expect(scripts[0]).toContain(`Game.SetAIAutoPlay(${autoPlayTurnLimit}, -1);`);
    expect(scripts[1]).toBe(buildStrategicViewLua(false));
    expect(luaCalls().map((call) => call.Target)).toEqual(['client', 'client']);
  });

  it('autoplay fresh start (turn 0): activates autoplay and enters strategic view', async () => {
    const s = session(true);
    await gameSwitched(s, 0);

    await vi.waitFor(() => expect(luaScripts()).toHaveLength(2));
    const scripts = luaScripts();
    expect(scripts[0]).toContain(`Game.SetAIAutoPlay(${autoPlayTurnLimit}, -1);`);
    // The turn-0 branch activates unconditionally — no reconcile guard.
    expect(scripts[0]).not.toContain('if Game.GetAIAutoPlay()');
    expect(scripts[1]).toBe(buildStrategicViewLua(true));
    expect(luaCalls().map((call) => call.Target)).toEqual(['client', 'client']);
  });

  it('treats a later-era game at its start turn as a fresh start', async () => {
    const s = session(true);
    await gameSwitched(s, 101, 'G1', 101);

    await vi.waitFor(() => expect(luaScripts()).toHaveLength(2));
    const scripts = luaScripts();
    expect(scripts[0]).toContain(`Game.SetAIAutoPlay(${autoPlayTurnLimit}, -1);`);
    expect(scripts[0]).not.toContain('if Game.GetAIAutoPlay()');
    expect(scripts[1]).toBe(buildStrategicViewLua(true));
  });

  it('treats a later-era save past its start turn as a loaded game', async () => {
    const s = session(true);
    await gameSwitched(s, 120, 'G1', 101);

    await vi.waitFor(() => expect(luaScripts()).toHaveLength(2));
    const scripts = luaScripts();
    expect(scripts[0]).toContain('if Game.GetAIAutoPlay() == 0 then');
    expect(scripts[1]).toBe(buildStrategicViewLua(false));
  });

  it('should finish the game switch when the strategic-view call never answers', async () => {
    const strategicView = buildStrategicViewLua(true);
    mcp.onTool('lua-executor', (args) =>
      args.Script === strategicView ? new Promise(() => {}) : structuredResult({ Success: true })
    );
    const s = session(true);
    const obsCall = vi.spyOn(s as any, 'obsCall');

    await gameSwitched(s, 0);

    // Steps after the switch still ran, and the switch itself was attempted.
    expect(obsCall).toHaveBeenCalledWith('startProduction', expect.any(Function));
    await vi.waitFor(() => expect(luaScripts()).toContain(strategicView));
  });

  it('should warn and carry on when the strategic-view call fails', async () => {
    const strategicView = buildStrategicViewLua(true);
    mcp.onTool('lua-executor', (args) =>
      args.Script === strategicView
        ? structuredResult({ Success: false, Error: { Code: 'LUA_EXECUTION_ERROR', Message: 'boom' } })
        : structuredResult({ Success: true })
    );
    const s = session(true);
    const obsCall = vi.spyOn(s as any, 'obsCall');

    await expect(gameSwitched(s, 0)).resolves.toBeUndefined();
    expect(obsCall).toHaveBeenCalledWith('startProduction', expect.any(Function));
    await vi.waitFor(() => expect(luaScripts()).toContain(strategicView));
  });

  it('ignores a repeated GameSwitched for the same game', async () => {
    const s = session(false);
    await gameSwitched(s, 214);
    const before = mcp.calls('lua-executor').length;

    await gameSwitched(s, 215);
    expect(mcp.calls('lua-executor')).toHaveLength(before);
  });
});

describe('model preflight', () => {
  it('preflights reachable support and diplomacy agents without resolving unused seat overrides', async () => {
    const overrides = {
      'selected-strategist': 'openai/strategist',
      'simple-briefer': 'openai/simple-briefer',
      diplomat: 'openai/diplomat',
      'specialized-briefer': 'openai/specialized-briefer',
      'diplomatic-analyst': 'openai/diplomatic-analyst',
      negotiator: 'openai/negotiator',
      'unused-agent': 'openai/unused',
    };
    const agents = {
      'selected-strategist': { modelSize: 'small', modelDependencies: ['simple-briefer'] },
      'simple-briefer': { modelSize: 'small' },
      diplomat: { modelSize: 'default', modelDependencies: ['specialized-briefer', 'diplomatic-analyst'], usesSeatNegotiator: true },
      'specialized-briefer': { modelSize: 'small' },
      'diplomatic-analyst': { modelSize: 'small' },
      negotiator: { modelSize: 'default' },
    };
    modelMocks.selectModelReference.mockImplementation((name) => overrides[name as keyof typeof overrides]);
    vi.spyOn(agentRegistry, 'get').mockImplementation((name) => agents[name as keyof typeof agents] as never);
    vi.spyOn(agentRegistry, 'has').mockImplementation((name) => name in agents);
    vi.mocked(voxCivilization.startGame).mockResolvedValue(false);

    const s = new StrategistSession({
      name: 'preflight',
      type: 'strategist',
      autoPlay: false,
      gameMode: 'start',
      llmPlayers: { 1: { strategist: 'selected-strategist', llms: overrides } },
    }, {} as never, null);

    await expect(s.start()).rejects.toThrow('Failed to start Civilization V');

    for (const name of ['selected-strategist', 'simple-briefer', 'diplomat', 'specialized-briefer', 'diplomatic-analyst', 'negotiator']) {
      for (const tier of ['small', 'default', 'large']) {
        expect(modelMocks.selectModelReference).toHaveBeenCalledWith(name, tier, overrides);
      }
    }
    expect(modelMocks.selectModelReference).not.toHaveBeenCalledWith('unused-agent', expect.anything(), overrides);
    // Triage off everywhere: no evaluator lookup is needed.
    expect(modelMocks.selectEvaluatorReference).not.toHaveBeenCalled();
    expect(modelMocks.ensureModelsResolved).toHaveBeenCalledWith([
      'openai/strategist',
      'openai/simple-briefer',
      'openai/diplomat',
      'openai/specialized-briefer',
      'openai/diplomatic-analyst',
      'openai/negotiator',
    ], overrides, expect.any(Set));
  });

  it('preflights the strategist evaluator for pacing triage but skips other agents without a triage hook', async () => {
    const llms = { 'selected-strategist': 'openai/strategist' };
    modelMocks.selectModelReference.mockImplementation((name: string, size?: string) =>
      (size === 'small' || size === 'large') ? `${name}.${size}` : llms[name as keyof typeof llms] ?? name);
    modelMocks.selectEvaluatorReference.mockImplementation(() => 'evaluator');
    vi.spyOn(agentRegistry, 'get').mockImplementation((name) => (
      name === 'selected-strategist' ? { modelSize: 'default' } : undefined) as never);
    vi.mocked(voxCivilization.startGame).mockResolvedValue(false);

    const s = new StrategistSession({
      name: 'hookless-triage-preflight',
      type: 'strategist',
      autoPlay: false,
      gameMode: 'start',
      triage: true,
      llmPlayers: { 1: { strategist: 'selected-strategist', llms } },
    }, {} as never, null);

    await expect(s.start()).rejects.toThrow('Failed to start Civilization V');

    // Pacing triages the strategist; the hookless diplomat stand-in is never looked up.
    expect(modelMocks.selectEvaluatorReference).toHaveBeenCalledTimes(1);
    expect(modelMocks.selectEvaluatorReference).toHaveBeenCalledWith('selected-strategist', llms);
    expect(modelMocks.ensureModelsResolved).toHaveBeenCalledWith([
      'selected-strategist.small',
      'openai/strategist',
      'selected-strategist.large',
      'evaluator',
      'diplomat.small',
      'diplomat',
      'diplomat.large',
    ], llms, expect.any(Set));
  });

  it('preflights the evaluator reference for a hooked agent the seat triage lists', async () => {
    const llms = { diplomat: 'openai/diplomat' };
    modelMocks.selectModelReference.mockImplementation((name: string, size?: string) =>
      (size === 'small' || size === 'large') ? `${name}.${size}` : `${name}-ref`);
    modelMocks.selectEvaluatorReference.mockImplementation((name: string) =>
      name === 'diplomat' ? 'diplomat.evaluator' : undefined);
    vi.spyOn(agentRegistry, 'get').mockImplementation((name) => (
      name === 'diplomat' ? { modelSize: 'default', triage: vi.fn() } : undefined) as never);
    vi.mocked(voxCivilization.startGame).mockResolvedValue(false);

    const s = new StrategistSession({
      name: 'diplomat-triage-preflight',
      type: 'strategist',
      autoPlay: false,
      gameMode: 'start',
      // The seat setting wins over the session's, so only this seat's diplomat triages.
      triage: false,
      llmPlayers: { 1: { strategist: 'null-strategist', triage: ['diplomat'], llms } },
    }, {} as never, null);

    await expect(s.start()).rejects.toThrow('Failed to start Civilization V');

    expect(modelMocks.selectEvaluatorReference).toHaveBeenCalledTimes(1);
    expect(modelMocks.selectEvaluatorReference).toHaveBeenCalledWith('diplomat', llms);
    expect(modelMocks.ensureModelsResolved).toHaveBeenCalledWith([
      'null-strategist.small',
      'null-strategist-ref',
      'null-strategist.large',
      'diplomat.small',
      'diplomat-ref',
      'diplomat.large',
      'diplomat.evaluator',
    ], llms, expect.any(Set));
  });

  it('omits the evaluator reference when the triaged agent has no evaluator registered', async () => {
    const llms = {};
    modelMocks.selectModelReference.mockImplementation((name: string, size?: string) =>
      (size === 'small' || size === 'large') ? `${name}.${size}` : `${name}-ref`);
    modelMocks.selectEvaluatorReference.mockReturnValue(undefined);
    vi.spyOn(agentRegistry, 'get').mockImplementation((name) => (
      name === 'diplomat' ? { modelSize: 'default', triage: vi.fn() } : undefined) as never);
    vi.mocked(voxCivilization.startGame).mockResolvedValue(false);

    const s = new StrategistSession({
      name: 'triage-without-evaluator',
      type: 'strategist',
      autoPlay: false,
      gameMode: 'start',
      triage: ['diplomat'],
      llmPlayers: { 1: { strategist: 'null-strategist', llms } },
    }, {} as never, null);

    await expect(s.start()).rejects.toThrow('Failed to start Civilization V');

    expect(modelMocks.selectEvaluatorReference).toHaveBeenCalledWith('diplomat', llms);
    expect(modelMocks.ensureModelsResolved).toHaveBeenCalledWith([
      'null-strategist.small',
      'null-strategist-ref',
      'null-strategist.large',
      'diplomat.small',
      'diplomat-ref',
      'diplomat.large',
    ], llms, expect.any(Set));
  });

  it('rejects a seat role that is not an agent name before launching the game', async () => {
    modelMocks.selectModelReference.mockImplementation((name: string) => name);
    vi.spyOn(agentRegistry, 'get').mockImplementation(() => undefined as never);
    vi.mocked(voxCivilization.startGame).mockClear();

    const s = new StrategistSession({
      name: 'object-diplomat',
      type: 'strategist',
      autoPlay: false,
      gameMode: 'start',
      llmPlayers: { 1: { strategist: 'null-strategist', diplomat: { options: { triage: true } } as never } },
    }, {} as never, null);

    await expect(s.start()).rejects.toThrow('llmPlayers.1.diplomat');
    expect(voxCivilization.startGame).not.toHaveBeenCalled();
  });

  it('rejects a malformed triage setting before launching the game', async () => {
    vi.mocked(voxCivilization.startGame).mockClear();

    const s = new StrategistSession({
      name: 'invalid-triage',
      type: 'strategist',
      autoPlay: false,
      gameMode: 'start',
      llmPlayers: { 1: { strategist: 'null-strategist', triage: 'diplomat' as never } },
    }, {} as never, null);

    await expect(s.start()).rejects.toThrow('llmPlayers.1.triage');
    expect(voxCivilization.startGame).not.toHaveBeenCalled();
  });

  it('should reject an invalid seat prompt folder before launching the game', async () => {
    vi.mocked(voxCivilization.startGame).mockClear();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-prompts-'));
    fs.writeFileSync(path.join(dir, 'not-a-built-in.md'), 'Unknown\n');

    try {
      const s = new StrategistSession({
        name: 'invalid-prompts',
        type: 'strategist',
        autoPlay: false,
        gameMode: 'start',
        llmPlayers: { 1: { strategist: 'null-strategist', prompts: dir } },
      }, {} as never, null);

      await expect(s.start()).rejects.toThrow('not-a-built-in.md');
      expect(voxCivilization.startGame).not.toHaveBeenCalled();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('game settings launch configuration', () => {
  /** The settings object passed to the latest desktop launch. */
  const launchedSettings = () => vi.mocked(voxCivilization.startGame).mock.lastCall![3];
  /** Every requestedGameSettings record the session wrote, parsed. */
  const requests = () => mcp.calls('set-metadata')
    .filter(call => call.args.Key === 'requestedGameSettings')
    .map(call => JSON.parse(String(call.args.Value)));

  /** Start a seatless session whose launch succeeds, and wait until it listens for game events. */
  async function launch(config: Record<string, unknown> = {}, headless = false) {
    mcp.respondWith('lua-executor', structuredResult({ Success: true, Result: true }));
    mcp.respondWith('set-production-mode', textResult(true));
    mcp.respondWith('get-game-settings', structuredResult({ GameSpeed: 'Quick' }));
    if (!headless) vi.mocked(voxCivilization.startGame).mockClear().mockResolvedValueOnce(true);
    const manager = { attachGameID: vi.fn(), releaseCell: vi.fn() };
    const s = new StrategistSession({
      name: 'settings', type: 'strategist', gameMode: 'start', autoPlay: true, llmPlayers: {}, ...config,
    } as any, manager as any, { seatingMap: {}, rotation: 0, seedIndex: 0, claimedAt: 'trivial' }, headless);
    const started = s.start();
    await vi.waitFor(() => expect(mcp.connect).toHaveBeenCalled());
    return { s, started };
  }

  it.each([undefined, 'Assets/Maps/Continents.lua'])('resolves and forwards mapScript %j on initial launch', async mapScript => {
    const s = session(false);
    s.config.mapScript = mapScript;
    vi.mocked(voxCivilization.startGame).mockClear().mockResolvedValue(false);

    await expect(s.start()).rejects.toThrow();

    expect(voxCivilization.startGame).toHaveBeenCalledWith('StartGame.lua', false, undefined, expect.objectContaining({ majors: 8 }));
    expect(launchedSettings().mapScript).toBe(mapScript);
  });

  it('stops before launching when a setting is invalid', async () => {
    const s = session(false);
    s.config.game = { speed: 'Fast' };
    vi.mocked(voxCivilization.startGame).mockClear();

    await expect(s.start()).rejects.toThrow('game.speed "Fast" is not one of Quick, Standard, Epic, Marathon');

    expect(voxCivilization.startGame).not.toHaveBeenCalled();
  });

  it('does not resolve or pass settings when loading a save', async () => {
    const s = session(false);
    s.config.gameMode = 'load';
    s.config.game = { speed: 'Fast' };
    vi.mocked(voxCivilization.startGame).mockClear().mockResolvedValue(false);

    await expect(s.start()).rejects.toThrow('Failed to start Civilization V');

    expect(voxCivilization.startGame).toHaveBeenCalledWith('LoadGame.lua', false, undefined, undefined);
  });

  it('keeps civilizations on their player index when seating rotates', async () => {
    const s = session(false);
    s.config.game = { civilizations: { 1: 'CIVILIZATION_ROME' } };
    // The controller from config slot 1 plays seat 2; Rome stays at seat 1.
    (s as any).seatingClaim = { seatingMap: { 1: 2, 2: 1 }, rotation: 1, seedIndex: 0 };
    vi.mocked(voxCivilization.startGame).mockClear().mockResolvedValue(false);

    await expect(s.start()).rejects.toThrow();

    expect(launchedSettings().civilizations).toEqual([{ seat: 1, type: 'CIVILIZATION_ROME' }]);
  });

  it('passes the same settings object to a turn-zero retry as to the first launch', async () => {
    const s = session(false);
    s.config.game = { speed: 'Quick', civilizations: { 3: 'CIVILIZATION_ROME' } };
    vi.mocked(voxCivilization.startGame).mockClear().mockResolvedValue(false);
    await expect(s.start()).rejects.toThrow();
    const first = launchedSettings();

    (s as any).state = 'starting';
    vi.mocked(voxCivilization.startGame).mockClear().mockResolvedValue(true);
    await (s as any).handleGameExit(1);

    expect(voxCivilization.startGame).toHaveBeenCalledWith('StartGame.lua', false, undefined, first);
    expect(launchedSettings()).toBe(first);
  });

  it('passes no settings when crash recovery loads the latest save', async () => {
    const s = session(false);
    s.config.game = { speed: 'Quick' };
    (s as any).gameSettings = {};
    (s as any).state = 'running';
    vi.mocked(voxCivilization.startGame).mockClear().mockResolvedValue(true);

    await (s as any).handleGameExit(1);

    expect(voxCivilization.startGame).toHaveBeenCalledWith('LoadGame.lua', false, undefined, undefined);
  });

  it('restores the launch settings once the game is in', async () => {
    const s = session(true);
    vi.mocked(voxCivilization.restoreLaunchSettings).mockClear();

    await gameSwitched(s, 0);

    expect(voxCivilization.restoreLaunchSettings).toHaveBeenCalledTimes(1);
  });

  it('records the launch request and observes the settings on the first binding, before autoplay starts', async () => {
    const { s, started } = await launch({ game: { difficulty: 'King', cityStates: 8 } });
    try {
      await gameSwitched(s, 0, 'G1');

      expect(requests()).toEqual([expect.objectContaining({
        host: 'desktop', majors: 8, difficulty: 'HANDICAP_KING', cityStates: 8, seaLevel: 'SEALEVEL_MEDIUM',
      })]);
      const names = mcp.callLog.map(call => call.name);
      expect(names).toContain('get-game-settings');
      expect(names.indexOf('get-game-settings')).toBeLessThan(names.lastIndexOf('lua-executor'));
      expect(mcp.calls('get-game-settings')[0].args).toEqual({});

      // A new game started from inside Civ V was not started from these settings.
      await gameSwitched(s, 0, 'G2');
      expect(requests()).toHaveLength(1);
      expect(mcp.calls('get-game-settings')).toHaveLength(2);
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('writes the request only into the game it bound, so a game MCP switched to first never receives it', async () => {
    const { s, started } = await launch({ game: { speed: 'Quick' } });
    // MCP already serves the player's restart (G2) when the first switch writes its record.
    const writtenToG2: string[] = [];
    mcp.onTool('set-metadata', (args) => {
      if (args.ExpectedGameID !== undefined && args.ExpectedGameID !== 'G2') {
        return errorResult(`set-metadata expected game ${String(args.ExpectedGameID)}, but the store belongs to game G2`);
      }
      writtenToG2.push(String(args.Key));
      return textResult(true);
    });
    try {
      await gameSwitched(s, 0, 'G1');
      expect(mcp.calls('set-metadata').filter(call => call.args.Key === 'requestedGameSettings')
        .map(call => call.args.ExpectedGameID)).toEqual(['G1']);
      await gameSwitched(s, 0, 'G2');
      expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' });
      expect(writtenToG2).not.toContain('requestedGameSettings');
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('keeps playing when the settings cannot be observed', async () => {
    const { s, started } = await launch();
    try {
      mcp.failWith('get-game-settings', 'not ready');
      await gameSwitched(s, 0, 'G1');
      expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G1' });
      expect(luaScripts().some(script => script.includes('Game.SetAIAutoPlay'))).toBe(true);
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('records no request after attaching to a running game', async () => {
    vi.mocked(voxCivilization.isAttached).mockReturnValueOnce(true);
    const { s, started } = await launch({ game: { speed: 'Quick' } });
    try {
      await gameSwitched(s, 0, 'G1');
      expect(requests()).toEqual([]);
      expect(mcp.calls('get-game-settings')).toHaveLength(1);
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('records no request when crash recovery binds a game from the latest save', async () => {
    const { s, started } = await launch({ game: { speed: 'Quick' } });
    try {
      // The first launch crashes after it reached play; recovery loads the latest save.
      (s as any).state = 'running';
      vi.mocked(voxCivilization.startGame).mockResolvedValueOnce(true);
      await (s as any).handleGameExit(1);
      await gameSwitched(s, 5, 'G1');
      expect(requests()).toEqual([]);
    } finally {
      await s.shutdown();
      await started;
    }
  });

  it('records the request again for a fresh headless retry, and only once per game', async () => {
    const { s, started } = await launch({ game: { speed: 'Epic' } }, true);
    try {
      await gameSwitched(s, 0, 'G1');
      standalone.hasCheckpoint.mockResolvedValueOnce(false);
      standalone.startGame.mockClear();
      await standalone.onGameExit.mock.calls.at(-1)![0](1);
      expect(standalone.startGame).toHaveBeenCalledWith('StartGame.lua', false, undefined, expect.objectContaining({ speed: 'GAMESPEED_EPIC' }));
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'G2', turn: 0 });
      await vi.waitFor(() => expect(s.getStatus()).toMatchObject({ state: 'running', gameID: 'G2' }));
      expect(requests()).toEqual([
        expect.objectContaining({ host: 'headless', speed: 'GAMESPEED_EPIC' }),
        expect.objectContaining({ host: 'headless', speed: 'GAMESPEED_EPIC' }),
      ]);
    } finally {
      await s.shutdown();
    }
    await started;
  });

  // -1 follows a stopped game; null comes from a game that could not be stopped.
  it.each([-1, null])('fails the session without a relaunch and restores config.ini when the desktop refuses a civilization (exit %s)', async code => {
    const { started } = await launch({ game: { civilizations: { 1: 'CIVILIZATION_RMOE' } } });
    vi.mocked(voxCivilization.startGame).mockClear();
    vi.mocked(voxCivilization.restoreLaunchSettings).mockClear();

    vi.mocked(voxCivilization.onGameExit).mock.calls.at(-1)![0](code, new Error('game.civilizations[1]: CIVILIZATION_RMOE is unknown'));

    await expect(started).rejects.toThrow('game.civilizations[1]: CIVILIZATION_RMOE is unknown');
    expect(voxCivilization.startGame).not.toHaveBeenCalled();
    expect(voxCivilization.restoreLaunchSettings).toHaveBeenCalled();
  });
});

describe('requestVoluntaryGameShutdown', () => {
  it('stops autoplay on the gameplay default and closes the game on client', async () => {
    const s = session(true);

    await (s as any).requestVoluntaryGameShutdown();

    expect(luaCalls()).toEqual([
      { Script: 'Game.SetAIAutoPlay(-1);' },
      { Script: 'Events.UserRequestClose();', Target: 'client' },
    ]);
    expect(voxCivilization.killGame).toHaveBeenCalled();
  });
});

describe('recoverGame', () => {
  it('re-issues the unified non-fresh transition after a crash relaunch', async () => {
    const s = session(false);
    (s as any).state = 'recovering';
    await (s as any).recoverGame();

    const scripts = luaScripts();
    expect(scripts).toHaveLength(1);
    expect(luaCalls()[0].Target).toBe('client');
    const script = scripts[0];
    // Same ordering invariant as handleGameSwitched: override before
    // LoadScreenClose (the mod's screen-bar gate re-evaluates on that event),
    // autoplay reconcile last.
    expect(script.indexOf('Game.SetObserverUIOverridePlayer(-1)')).toBeGreaterThanOrEqual(0);
    expect(script.indexOf('Game.SetObserverUIOverridePlayer(-1)')).toBeLessThan(
      script.indexOf('Events.LoadScreenClose()')
    );
    expect(script).toContain('Game.SetAIAutoPlay(0, 0);');
    expect((s as any).state).toBe('running');
  });

  it('is a no-op outside the recovering state', async () => {
    const s = session(false);
    await (s as any).recoverGame();
    expect(luaScripts()).toHaveLength(0);
  });
});

describe('handleDLLConnected', () => {
  it('should finish crash recovery even if the DLL is already marked connected', async () => {
    const s = session(false);
    await (s as any).handleDLLConnected({});
    (s as any).state = 'recovering';

    await (s as any).handleDLLConnected({});

    expect(s.getStatus().state).toBe('running');
    expect(luaScripts()).toHaveLength(1);
  });

  it('should reset event dedup only once per disconnected-to-connected transition', async () => {
    const s = session(false);
    const resetEventDedup = vi.spyOn((s as any).ingameBridge, 'resetEventDedup');

    await (s as any).handleDLLConnected({});
    await (s as any).handleDLLConnected({});
    expect(resetEventDedup).toHaveBeenCalledOnce();

    (s as any).dllConnected = false;
    await (s as any).handleDLLConnected({});
    expect(resetEventDedup).toHaveBeenCalledTimes(2);
  });

  it('should clear each player\'s startup acknowledgement and refresh failures only on a disconnected-to-connected transition', async () => {
    const s = session(false);
    const clearStartupAcknowledgement = vi.fn();
    const resetRefreshFailures = vi.fn();
    (s as any).activePlayers.set(0, { clearStartupAcknowledgement, resetRefreshFailures, setStrategistMark: vi.fn() });

    await (s as any).handleDLLConnected({});
    await (s as any).handleDLLConnected({});
    expect(clearStartupAcknowledgement).toHaveBeenCalledOnce();
    expect(resetRefreshFailures).toHaveBeenCalledOnce();

    (s as any).dllConnected = false;
    await (s as any).handleDLLConnected({});
    expect(clearStartupAcknowledgement).toHaveBeenCalledTimes(2);
    expect(resetRefreshFailures).toHaveBeenCalledTimes(2);
  });
});

describe('handleGameSwitched player preparation', () => {
  const referenceTools = ['get-technology', 'get-policy', 'get-building', 'get-project', 'get-unit'];
  let telemetryDir: string;
  let savedTelemetryDir: string | undefined;
  let execute: ReturnType<typeof vi.spyOn>;
  /** Whether the seat store held the reference when each loop started. */
  let referenceAtStart: boolean[];
  /** Players a session started, closed after each test. */
  const preparedPlayers: VoxPlayer[] = [];
  /** IDs of every context registered during a test. */
  let registeredContexts: string[];
  /** The folder each context ID registered through the spied `createContext`. */
  const folders = new Map<string, string>();

  beforeEach(() => {
    savedTelemetryDir = rootConfig.telemetryDir;
    telemetryDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vox-prepare-'));
    rootConfig.telemetryDir = telemetryDir;
    folders.clear();
    vi.spyOn(VoxSpanExporter.getInstance(), 'createContext').mockImplementation(async (id, folder) => { folders.set(id, folder); });
    vi.spyOn(sqliteExporter, 'getDatabasePath').mockImplementation((id: string) => path.join(telemetryDir, folders.get(id) ?? 'unknown', `${id}.db`));
    vi.spyOn(VoxSpanExporter.getInstance(), 'closeContext').mockResolvedValue(undefined);
    vi.spyOn(VoxContext.prototype, 'registerTools').mockResolvedValue(undefined);
    registeredContexts = [];
    const register = contextRegistry.register.bind(contextRegistry);
    vi.spyOn(contextRegistry, 'register').mockImplementation((context) => {
      registeredContexts.push(context.id);
      register(context);
    });
    referenceAtStart = [];
    execute = vi.spyOn(VoxPlayer.prototype, 'execute').mockImplementation(async function (this: VoxPlayer) {
      referenceAtStart.push(this.context.store !== undefined && hasGameReference(this.context.store));
    });
    // The stubbed loops never close their seats, so report them closed.
    vi.spyOn(VoxPlayer.prototype, 'whenClosed').mockResolvedValue(undefined);
    vi.mocked(voxCivilization.killGame).mockClear();
    for (const tool of referenceTools) {
      mcp.respondWith(tool, structuredResult({ Count: 2, Items: [{ Type: `${tool}-A`, Name: 'Alpha' }, { Type: `${tool}-B`, Name: 'Beta' }] }));
    }
  });

  afterEach(() => {
    // Close every store the session left open so the temporary folder can be removed.
    for (const player of preparedPlayers) player.closeStore();
    preparedPlayers.length = 0;
    rootConfig.telemetryDir = savedTelemetryDir as string;
    try {
      fs.rmSync(telemetryDir, { recursive: true, force: true });
    } catch {
      // A store left open by a failed test can keep the folder locked on Windows.
    }
  });


  /** A session with two seats, both file-enabled unless `files` is false. */
  function preparedSession(files: boolean, strategist = 'simple-strategist') {
    const s = new StrategistSession({
      name: 'prepare',
      type: 'strategist',
      production: 'none',
      // Only a watched game or the human strategist has a leader on seat 0.
      autoPlay: strategist !== 'human-strategist',
      gameMode: 'start',
      files: files ? 'write' : false,
      llmPlayers: { 0: { strategist }, 1: { strategist: 'simple-strategist' } },
    } as any, { attachGameID: vi.fn(async () => {}) } as any, { seatingMap: {}, rotation: 0, seedIndex: 0 } as any);
    (s as any).state = 'starting';
    return s;
  }

  /** The seat's telemetry database path under its strategist folder. */
  function seatDbPath(gameID: string, playerID: number, strategist: string): string {
    return path.join(telemetryDir, strategist, `${gameID}-player-${playerID}.db`);
  }

  /** The registered contexts still in the registry. */
  function liveContexts(): string[] {
    return registeredContexts.filter((id) => contextRegistry.get(id) !== undefined);
  }

  /** Remember the players a session started, for cleanup. */
  function rememberPlayers(s: StrategistSession): void {
    preparedPlayers.push(...(s as any).activePlayers.values());
  }

  it('keeps standalone paused until the seat is ready and closes on archived victory', async () => {
    vi.mocked(voxCivilization.updateSkipAnimations).mockClear();
    vi.mocked(voxCivilization.startGame).mockClear();
    standalone.startGame.mockClear();
    standalone.close.mockClear();
    mcp.respondWith('lua-executor', structuredResult({ Success: true, Result: true }));
    mcp.respondWith('set-production-mode', textResult(true));
    const ready = deferred();
    execute.mockImplementation(async (onReady: () => void) => {
      await ready.promise;
      onReady();
    });
    const s = new StrategistSession({
      name: 'self-play', type: 'strategist', gameMode: 'start', autoPlay: true,
      llmPlayers: { 7: { strategist: 'none-strategist' } },
    }, { attachGameID: vi.fn(), releaseCell: vi.fn() } as any,
    { seatingMap: { 7: 7 }, rotation: 0, seedIndex: 0, claimedAt: 'trivial' }, true);
    const started = s.start();
    try {
      await vi.waitFor(() => expect(mcp.connect).toHaveBeenCalled());
      expect(standalone.startGame).toHaveBeenCalled();
      expect(voxCivilization.startGame).not.toHaveBeenCalled();
      expect(voxCivilization.updateSkipAnimations).not.toHaveBeenCalled();
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'G-headless', turn: 0 });
      await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce());
      rememberPlayers(s);
      const resume = expect.stringContaining('Game.SetPausePlayer(-1)');
      expect(luaScripts()).not.toContainEqual(resume);
      ready.resolve();
      await vi.waitFor(() => expect(luaScripts()).toContainEqual(resume));
      expect(standalone.close).not.toHaveBeenCalled();
      mcp.emitNotification({ event: 'PlayerVictory', gameID: 'G-headless', turn: 301, playerID: 7 });
      await started;
      expect(standalone.close).toHaveBeenCalledOnce();
      expect(luaScripts()).toContainEqual(expect.stringContaining('Events.UserRequestClose()'));
    } finally {
      ready.resolve();
      await s.shutdown();
    }
  });

  it('should restore each active mark on reconnect and attempt every clear during shutdown', async () => {
    const s = preparedSession(false);
    await (s as any).handleDLLConnected({});
    await gameSwitched(s, 10, 'G-mark');
    rememberPlayers(s);
    mcp.respondWith('set-strategist', textResult(true));

    (s as any).dllConnected = false;
    await (s as any).handleDLLConnected({});
    await (s as any).handleDLLConnected({});
    expect(mcp.calls('set-strategist').map(call => call.args)).toEqual([
      { PlayerID: 0, Active: true },
      { PlayerID: 1, Active: true },
    ]);

    mcp.onTool('set-strategist', ({ PlayerID }) => {
      if (PlayerID === 0) throw new Error('DLL disconnected');
      return textResult(true);
    });
    mcp.callLog = [];
    await s.shutdown();

    expect(mcp.calls('set-strategist').map(call => call.args)).toEqual([
      { PlayerID: 0, Active: false },
      { PlayerID: 1, Active: false },
    ]);
    expect(mcp.disconnect).toHaveBeenCalledOnce();
  });

  it('should leave marks alone on a game switch and exclude none-strategist on reconnect and shutdown', async () => {
    const s = preparedSession(false, 'none-strategist');
    await gameSwitched(s, 10, 'G-old');
    rememberPlayers(s);
    mcp.respondWith('set-strategist', textResult(true));
    await (s as any).handleDLLConnected({});
    await gameSwitched(s, 10, 'G-new');
    rememberPlayers(s);
    await s.shutdown();

    expect(mcp.calls('set-strategist').map(call => call.args)).toEqual([
      { PlayerID: 1, Active: true },
      { PlayerID: 1, Active: false },
    ]);
  });

  it('should shut down when a strategist mark clear never answers', async () => {
    const s = preparedSession(false, 'none-strategist');
    await gameSwitched(s, 10, 'G-frozen');
    rememberPlayers(s);
    const clear = deferred<ReturnType<typeof textResult>>();
    mcp.respondWith('set-strategist', clear.promise);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const shuttingDown = s.shutdown();
    try {
      await vi.advanceTimersByTimeAsync(3000);
      expect(mcp.calls('set-strategist').map(call => call.args)).toEqual([{ PlayerID: 1, Active: false }]);
      expect(mcp.disconnect).toHaveBeenCalledOnce();
      expect(s.getStatus().state).toBe('stopped');
      await shuttingDown;
    } finally {
      clear.resolve(textResult(true));
      vi.useRealTimers();
      await shuttingDown;
    }
  });

  it('should write the reference once with four calls before any loop starts', async () => {
    const s = preparedSession(true);
    await gameSwitched(s, 10, 'G-prep');
    rememberPlayers(s);

    for (const tool of referenceTools) {
      expect(mcp.calls(tool)).toHaveLength(1);
      expect(mcp.calls(tool)[0].args).toEqual({ MaxResults: 5000, Detailed: true });
    }
    expect(execute).toHaveBeenCalledTimes(2);
    expect(referenceAtStart).toEqual([true, true]);
    expect((s as any).state).toBe('running');
  });

  it('should make no reference calls when no seat has files enabled', async () => {
    const s = preparedSession(false);
    await gameSwitched(s, 10, 'G-prep');
    rememberPlayers(s);

    for (const tool of referenceTools) expect(mcp.calls(tool)).toHaveLength(0);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(referenceAtStart).toEqual([false, false]);
  });

  it('should skip the reference calls when an earlier session already wrote it to every seat', async () => {
    for (const playerID of [0, 1]) {
      const store = WorkspaceStore.open(seatDbPath('G-prep', playerID, 'simple-strategist'));
      await writeGameReference([store]);
      store.close();
    }
    mcp.callLog = [];
    const s = preparedSession(true);
    await gameSwitched(s, 10, 'G-prep');
    rememberPlayers(s);

    for (const tool of referenceTools) expect(mcp.calls(tool)).toHaveLength(0);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(referenceAtStart).toEqual([true, true]);
  });

  it('should replace stale references before starting any player loop', async () => {
    for (const playerID of [0, 1]) {
      const store = WorkspaceStore.open(seatDbPath('G-prep', playerID, 'simple-strategist'));
      store.commit({ kind: 'reference', turn: null, author: 'host', changes: [{ path: 'reference/units.md', type: 'file', content: 'stale' }] });
      store.close();
    }
    const s = preparedSession(true);
    execute.mockImplementation(async function (this: VoxPlayer) {
      expect(this.context.store!.readFile('reference/.format-version')).toBeDefined();
      expect(this.context.store!.readFile('reference/units.md')).toBeUndefined();
      expect(this.context.store!.readFile('reference/units/ancient.md')).toBeDefined();
    });

    await gameSwitched(s, 10, 'G-prep');
    rememberPlayers(s);

    for (const tool of referenceTools) expect(mcp.calls(tool)).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('should put the session in error, start no loops, and release opened seats when the reference fails', async () => {
    mcp.respondWith('get-unit', structuredResult({ Count: 0, Items: [], Error: 'database not ready' }));
    const close = vi.spyOn(WorkspaceStore.prototype, 'close');
    const s = preparedSession(true);

    await gameSwitched(s, 10, 'G-prep');

    expect((s as any).state).toBe('error');
    expect(voxCivilization.killGame).toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect((s as any).activePlayers.size).toBe(0);
    expect(close).toHaveBeenCalledTimes(2);
    expect(registeredContexts).toHaveLength(2);
    expect(liveContexts()).toEqual([]);
    for (const playerID of [0, 1]) {
      const store = WorkspaceStore.open(seatDbPath('G-prep', playerID, 'simple-strategist'), { readonly: true });
      expect(hasGameReference(store)).toBe(false);
      store.close();
    }
  });

  it('should put the session in error, start no loops, and release opened seats when a store cannot open', async () => {
    const realOpen = WorkspaceStore.open.bind(WorkspaceStore);
    let opens = 0;
    vi.spyOn(WorkspaceStore, 'open').mockImplementation((dbPath, options) => {
      if (++opens === 2) throw new Error('SQLITE_CANTOPEN');
      return realOpen(dbPath, options);
    });
    const close = vi.spyOn(WorkspaceStore.prototype, 'close');
    const s = preparedSession(true);

    await gameSwitched(s, 10, 'G-prep');

    expect((s as any).state).toBe('error');
    expect(voxCivilization.killGame).toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
    expect(liveContexts()).toEqual([]);
    for (const tool of referenceTools) expect(mcp.calls(tool)).toHaveLength(0);
  });

  it('should start no loops and release prepared seats when the session stops during preparation', async () => {
    let answer!: () => void;
    const pending = new Promise<void>((resolve) => { answer = resolve; });
    mcp.onTool('get-unit', async () => {
      await pending;
      return structuredResult({ Count: 1, Items: [{ Type: 'UNIT_A', Name: 'Alpha' }] });
    });
    const close = vi.spyOn(WorkspaceStore.prototype, 'close');
    const s = preparedSession(true);

    const switching = gameSwitched(s, 10, 'G-prep');
    await vi.waitFor(() => expect(mcp.calls('get-unit')).toHaveLength(1));
    // What shutdown does before its first await.
    (s as any).state = 'stopping';
    (s as any).abortController.abort();
    answer();
    await switching;

    expect(execute).not.toHaveBeenCalled();
    expect((s as any).activePlayers.size).toBe(0);
    expect(close).toHaveBeenCalledTimes(2);
    expect(liveContexts()).toEqual([]);
  });

  it('should label the proactive human turn-0 notification as a startup notification', async () => {
    const notifyTurn = vi.spyOn(VoxPlayer.prototype, 'notifyTurn');
    const s = preparedSession(false, 'human-strategist');

    await gameSwitched(s, 0, 'G-prep');
    rememberPlayers(s);

    expect(notifyTurn).toHaveBeenCalledWith(0, 'startup');
  });

  it('should present the human opening decision for a later-era game at its start turn, and not after it', async () => {
    const notifyTurn = vi.spyOn(VoxPlayer.prototype, 'notifyTurn');
    const fresh = preparedSession(false, 'human-strategist');
    await gameSwitched(fresh, 101, 'G-era', 101);
    rememberPlayers(fresh);
    expect(notifyTurn).toHaveBeenCalledWith(101, 'startup');

    notifyTurn.mockClear();
    const loaded = preparedSession(false, 'human-strategist');
    await gameSwitched(loaded, 130, 'G-era-save', 101);
    rememberPlayers(loaded);
    expect(notifyTurn).not.toHaveBeenCalledWith(expect.anything(), 'startup');
  });
});
