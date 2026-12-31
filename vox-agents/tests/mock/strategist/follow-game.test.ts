/**
 * A portal session follows the game a player opens in Civ V: a game played with a saved setup
 * gets that setup back, and any other game gets the one Civ V was opened with.
 *
 * MCP is mocked with one metadata store per game. Seats are stand-ins that record who leads whom.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorResult, installMockMcpClient, structuredResult, textResult } from '../../helpers/mock-mcp-client.js';

const seats = vi.hoisted(() => [] as Array<{ gameID: string; playerID: number; strategist: string; aborted: boolean; turns: number[] }>);

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

vi.mock('../../../src/game/vox-civilization.js', () => ({
  voxCivilization: {
    onGameExit: vi.fn(), onGameBound: vi.fn(), destroy: vi.fn(), killGame: vi.fn(async () => true),
    restoreLaunchSettings: vi.fn(async () => {}), updateSkipAnimations: vi.fn(async () => {}),
    setAiObserver: vi.fn(), setUseDX11: vi.fn(), getGameExecutable: vi.fn(() => 'CivilizationV_DX11.exe'),
    startGame: vi.fn(async () => true), isAttached: vi.fn(() => false),
  },
}));

vi.mock('../../../src/agents/models/resolution.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/agents/models/resolution.js')>(),
  ensureModelsResolved: vi.fn(async () => undefined),
  selectModelReference: vi.fn((name: string) => name),
  selectEvaluatorReference: vi.fn(() => undefined),
  lacksMainModel: vi.fn(() => false),
}));

vi.mock('../../../src/knowledge/reference.js', () => ({ writeGameReference: vi.fn(async () => {}) }));

vi.mock('../../../src/game/recording/obs-manager.js', () => ({
  obsManager: { initialize: vi.fn(async () => true), setGameID: vi.fn(async () => {}), retargetGame: vi.fn(async () => {}) },
}));

vi.mock('../../../src/game/recording/production-controller.js', () => ({
  ProductionController: class {
    async start() {}
    async stop() {}
    async resume() {}
    async suspend() {}
  },
}));

vi.mock('../../../src/strategist/seats/vox-player.js', () => ({
  /** Stand-in seat that records its leader and whether it was stopped. */
  VoxPlayer: class {
    playerID: number;
    aborted = false;
    turns: number[] = [];
    context = { registerTools: async () => {}, store: undefined, resetModelIdentity: () => {} };
    constructor(options: { playerID: number; gameID: string; playerConfig: { strategist: string } }) {
      this.playerID = options.playerID;
      const seat = this as unknown as (typeof seats)[number];
      Object.assign(seat, { gameID: options.gameID, strategist: options.playerConfig.strategist });
      seats.push(seat);
    }
    async execute() {}
    abort() { this.aborted = true; }
    async dispose() { this.aborted = true; }
    async whenClosed() {}
    notifyTurn(turn: number, kind: string) { if (kind === 'done') this.turns.push(turn); }
    restoreQueuedTurn() {}
    async setStrategistMark() {}
    setReportTimeline() {}
    async releaseOwedResume() {}
    clearStartupAcknowledgement() {}
    resetRefreshFailures() {}
    handleConnectionLost() {}
    getContextId() { return undefined; }
  },
}));

vi.mock('node:timers/promises', () => ({ setTimeout: () => Promise.resolve() }));

import rootConfig from '../../../src/agents/config/load.js';
import { defaultConfig } from '../../../src/agents/config/defaults.js';
import * as resolution from '../../../src/agents/models/resolution.js';
import { writeGameReference } from '../../../src/knowledge/reference.js';
import { obsManager } from '../../../src/game/recording/obs-manager.js';
import { voxCivilization } from '../../../src/game/vox-civilization.js';
import { SeatingStateManager } from '../../../src/game/seating/state.js';
import { buildSeatingManagerOptions } from '../../../src/strategist/session/seating-options.js';
import { StrategistSession } from '../../../src/strategist/session/strategist-session.js';
import type { SetupLibrary } from '../../../src/strategist/session/setups.js';
import type { PlayerConfig, StrategistSessionConfig } from '../../../src/types/config.js';

let mcp: ReturnType<typeof installMockMcpClient>;
let stores: Map<string, Map<string, string>>;
let currentGame: string;
/** The major players in the open game, or undefined when the game never reports them. */
let majors: number[] | undefined;
let saved: Record<string, StrategistSessionConfig>;
let played: string[];
let launched: StrategistSession[] = [];

const llm: PlayerConfig = { strategist: 'simple-strategist' };
const builtIn: PlayerConfig = { strategist: 'none-strategist' };

/** A setup for a game someone plays, with changes. Its ID is its first name. */
function setup(name: string, llmPlayers: Record<number, PlayerConfig>, extra: Partial<StrategistSessionConfig> = {}): StrategistSessionConfig {
  return { id: name, name, type: 'strategist', autoPlay: false, llmPlayers, ...extra };
}

/** Saved setups held in memory. */
const library: SetupLibrary = {
  async find(id) { return Object.values(saved).find(entry => entry.id === id); },
  async recordPlayed(name) { played.push(name); },
};

beforeEach(() => {
  mcp = installMockMcpClient();
  seats.length = 0;
  stores = new Map();
  currentGame = 'none';
  majors = [0, 1, 2, 3];
  saved = {};
  played = [];
  answerTools();
  vi.mocked(voxCivilization.killGame).mockClear();
  vi.mocked(obsManager.initialize).mockClear();
  vi.mocked(ensureModelsResolved).mockReset().mockResolvedValue(undefined);
});

afterEach(async () => {
  for (const session of launched.splice(0)) await session.shutdown();
  vi.unstubAllEnvs();
});

/** Answer MCP's tools from the open game and its metadata. */
function answerTools(): void {
  mcp.respondWith('set-production-mode', textResult(true));
  mcp.onTool('lua-executor', args => structuredResult({
    Success: true, Result: String(args.Script).includes('IsEverAlive') ? majors : true,
  }));
  mcp.onTool('set-metadata', args => {
    if (args.ExpectedGameID !== undefined && args.ExpectedGameID !== currentGame) return errorResult(`Tool expected game ${args.ExpectedGameID}, but another one is open`);
    store(currentGame).set(String(args.Key), String(args.Value));
    return textResult(true);
  });
  mcp.onTool('get-metadata', args => textResult(store(currentGame).get(String(args.Key)) ?? ''));
}

/** MCP's answer to every call while it closes one game for the next. */
const closing = () => errorResult('The game is closing; try again once the next game is loaded.');

/** One game's metadata, created empty on first use. */
function store(gameID: string): Map<string, string> {
  if (!stores.has(gameID)) stores.set(gameID, new Map());
  return stores.get(gameID)!;
}

/** Set the seeds MCP reads from a game. */
const seed = (gameID: string, sync: string, map = '7') => store(gameID).set('syncRandSeed', sync).set('mapRandSeed', map);

/** Let every pending notification handler finish. */
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };

/** MCP announces a game, before it is ready for play. */
async function announce(gameID: string, turn = 0, startTurn = 0) {
  currentGame = gameID;
  mcp.emitNotification({ event: 'GameSwitched', gameID, turn, latestID: turn, data: { Timeline: gameID, startTurn } });
  await flush();
}

/** The player opens a game in Civ V. */
async function open(gameID: string, turn = 0, startTurn = 0) {
  await announce(gameID, turn, startTurn);
  mcp.emitNotification({ event: 'DLLConnected', gameID, turn, latestID: turn, data: { Timeline: gameID } });
  await flush();
}

/** Launch a session the way the portal does, or without setups the way the console does. */
async function launch(config: StrategistSessionConfig, setups: SetupLibrary | null = library) {
  const manager = new SeatingStateManager(buildSeatingManagerOptions(config));
  const claim = config.gameMode === 'start' ? await manager.claimNextCell() : null;
  const session = new StrategistSession(config, manager, claim, false, setups ?? undefined);
  launched.push(session);
  const failure = session.start().then(() => undefined, (error: Error) => error);
  await flush();
  return { session, failure };
}

/** Hold the next write of a game's reference, the last step before its seats are ready. */
function holdPreparation() {
  let release!: (error?: Error) => void;
  vi.mocked(writeGameReference).mockImplementationOnce(() => new Promise((resolve, reject) => {
    release = error => error ? reject(error) : resolve(undefined as never);
  }));
  return (error?: Error) => release(error);
}

/** Who leads each player in a game, for the seats still running. */
const leaders = (gameID: string) => Object.fromEntries(seats
  .filter(seat => seat.gameID === gameID && !seat.aborted).map(seat => [seat.playerID, seat.strategist]));

const { ensureModelsResolved } = resolution;

/** The setup Civ V is opened with, with a number of LLM leaders. */
const jumpIn = (count: number) => setup('Opened', Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, llm])), { gameMode: 'wait' });

describe('following the game a player opens', () => {
  it('gives a new game the setup Civ V was opened with, and remembers it', async () => {
    const { session } = await launch(jumpIn(2));
    await open('new');
    expect(leaders('new')).toEqual({ 1: 'simple-strategist', 2: 'simple-strategist', 3: 'none-strategist' });
    expect(store('new').get('experiment')).toBe('Opened');
    expect(store('new').get('setup')).toBe('Opened');
    expect(played).toEqual(['Opened']);
    await session.shutdown();
  });

  it('gives a game its own setup in the current version, seated where it was', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'edited' }, 2: builtIn });
    store('old').set('setup', 'Friday').set('seatingSetup', 'Friday').set('seatingMap', '{"1":3,"2":1}');
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    expect(leaders('old')).toEqual({ 1: 'none-strategist', 2: 'none-strategist', 3: 'edited' });
    expect(session.getStatus()).toMatchObject({ state: 'running', config: { name: 'Friday', gameMode: 'wait' } });
    expect(store('old').get('setup')).toBe('Friday');
    expect(played).toEqual(['Friday']);
    expect(saved.Friday.llmPlayers).toEqual({ 1: { strategist: 'edited' }, 2: builtIn });
    await session.shutdown();
  });

  it('finds a renamed setup', async () => {
    saved.Saturday = setup('Saturday', { 1: llm }, { id: 'Friday' });
    store('old').set('setup', 'Friday').set('experiment', 'Friday');
    const { session } = await launch(jumpIn(3));
    await open('old', 10);
    expect(leaders('old')).toEqual({ 1: 'simple-strategist', 2: 'none-strategist', 3: 'none-strategist' });
    expect(session.getStatus().config.name).toBe('Saturday');
    expect(store('old').get('setup')).toBe('Friday');
    expect(store('old').get('experiment')).toBe('Saturday');
    await session.shutdown();
  });

  it.each([
    ['a deleted setup', { setup: 'Deleted', experiment: 'Deleted', seatingMap: '{"1":3}' }],
    ['a setup that was only recorded by its name', { setup: '', experiment: 'Friday' }],
    ['no Vox Deorum record', {}],
  ])('gives a loaded game with %s the setup Civ V was opened with, and keeps it', async (_case, metadata) => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } }, { id: 'friday-id' });
    for (const [key, value] of Object.entries(metadata)) store('old').set(key, value);
    const { session } = await launch(jumpIn(1));
    await open('old', 120);
    expect(leaders('old')).toEqual({ 1: 'simple-strategist', 2: 'none-strategist', 3: 'none-strategist' });
    expect(store('old').get('setup')).toBe('Opened');
    await session.shutdown();

    saved.Opened = jumpIn(1);
    const later = await launch(setup('Other', { 1: { strategist: 'other' } }, { gameMode: 'wait' }));
    await open('old', 121);
    expect(leaders('old')[1]).toBe('simple-strategist');
    await later.session.shutdown();
  });

  it('leaves a game the person played alone when its setup now plays every civilization itself', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
    store('old').set('setup', 'Friday');
    const first = await launch(jumpIn(1));
    await open('old', 84);
    await first.session.shutdown();

    saved.Friday = setup('Friday', { 0: llm, 1: llm }, { autoPlay: true });
    seats.length = 0;
    const { failure } = await launch(jumpIn(1));
    await open('old', 90);
    expect((await failure)?.message).toContain('Friday');
    expect(seats).toEqual([]);
    expect(store('old').get('setup')).toBe('Friday');
  });

  it.each([
    ['an old save that may be the person\'s', 60, {}, false],
    ['a save they only watched', 60, { autoPlay: 'true' }, true],
    ['a new game', 0, {}, true],
  ])('after a watched game, handles %s', async (_case, turn, metadata, watched) => {
    const { session, failure } = await launch(setup('Stream', { 0: llm, 1: llm }, { gameMode: 'start', autoPlay: true }));
    await open('first');
    seats.length = 0;
    for (const [key, value] of Object.entries(metadata)) store('second').set(key, value);
    await open('second', turn);
    if (watched) expect(leaders('second')).toMatchObject({ 0: 'simple-strategist', 1: 'simple-strategist' });
    else {
      expect((await failure)?.message).toContain('Stream');
      expect(seats).toEqual([]);
    }
    await session.shutdown();
  });

  it('reports how many games the launch plays, whatever the loaded setup says', async () => {
    saved.Friday = setup('Friday', { 1: llm }, { repetition: 3 });
    store('old').set('setup', 'Friday');
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    expect((session.getStatus().config as StrategistSessionConfig).repetition).toBeUndefined();
    await session.shutdown();
  });

  it('returns to the setup Civ V was opened with for a new game after a loaded one', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
    store('old').set('setup', 'Friday');
    const { session } = await launch(jumpIn(3));
    await open('old', 84);
    expect(leaders('old')[1]).toBe('friday');
    await open('new');
    expect(leaders('old')).toEqual({});
    expect(leaders('new')).toEqual({ 1: 'simple-strategist', 2: 'simple-strategist', 3: 'simple-strategist' });
    await session.shutdown();
  });

  it('runs a game without seats, so its leaders have no diplomat', async () => {
    const { session } = await launch(setup('Opened', {}, { gameMode: 'wait' }));
    await open('new');
    expect(leaders('new')).toEqual({});
    expect(session.getPlayerAssignments()).toEqual({});
    expect(session.getStatus().state).toBe('running');
    await session.shutdown();
  });

  describe('tactical difficulty', () => {
    /** The tactics scripts sent for a game. */
    const tactics = (gameID: string) => mcp.calls('lua-executor').map(call => String(call.args.Script))
      .filter(script => script.includes('SetStrategistTactics(') && script.includes(JSON.stringify(gameID)));
    /** Answer a tactics script, and every other script as usual. */
    const answerTactics = (answer: () => object) => mcp.onTool('lua-executor', args => structuredResult(
      String(args.Script).includes('SetStrategistTactics(') ? answer()
        : { Success: true, ...(String(args.Script).includes('IsEverAlive') ? { Result: majors } : {}) }));
    const accept = () => ({ Success: true, Result: true });
    const chosen = () => ({ ...jumpIn(1), game: { tacticalSearchDifficulty: 'HANDICAP_DEITY' } });

    beforeEach(() => answerTactics(accept));

    it('comes from the opened setup in a new game and from its own setup in a loaded one', async () => {
      saved.Friday = setup('Friday', { 1: { ...llm, searchDifficulty: 'Warlord' } }, { game: { tacticalSearchDifficulty: 'Emperor' } });
      store('old').set('setup', 'Friday').set('seatingSetup', 'Friday').set('seatingMap', '{"1":2}');
      const { session } = await launch(chosen());
      await open('new');
      expect(tactics('new')).toEqual([expect.stringContaining('"HANDICAP_DEITY"')]);
      await open('old', 84);
      expect(tactics('old')).toEqual([expect.stringContaining('"HANDICAP_EMPEROR", false, {{nil, nil}, {nil, nil}, {nil, "HANDICAP_WARLORD"}}')]);
      expect(session.getStatus().state).toBe('running');
      await session.shutdown();
    });

    it('is sent again when the player reloads the same save, and not when a notice repeats', async () => {
      const { session } = await launch(chosen());
      await open('game', 10);
      const connected = { event: 'DLLConnected', gameID: 'game', turn: 10, latestID: 10 };
      mcp.emitNotification({ ...connected, data: { Timeline: 'game' } });
      await flush();
      expect(tactics('game')).toHaveLength(1);
      mcp.emitNotification({ event: 'DLLDisconnected', gameID: 'game', turn: 10, latestID: 10 });
      mcp.emitNotification({ ...connected, data: { Timeline: 'reloaded' } });
      await flush();
      expect(tactics('game')).toHaveLength(2);
      expect(seats.filter(seat => seat.gameID === 'game' && seat.playerID === 1)).toHaveLength(1);
      await session.shutdown();
    });

    it('comes back when the player loads the game again after a crash', async () => {
      const { session } = await launch(chosen());
      await open('game', 10);
      await vi.mocked(voxCivilization.onGameExit).mock.calls.at(-1)![0](1);
      mcp.emitNotification({ event: 'DLLConnected', gameID: 'game', turn: 10, latestID: 10, data: { Timeline: 'again' } });
      await flush();
      expect(tactics('game')).toHaveLength(2);
      expect(session.getStatus().state).toBe('running');
      await session.shutdown();
    });

    it('stops the session but leaves the game open when the game refuses it', async () => {
      answerTactics(() => ({ Success: false, Error: { Message: 'Unknown difficulty' } }));
      const { session, failure } = await launch(chosen());
      await open('new');
      expect((await failure)?.message).toContain('Unknown difficulty');
      expect(leaders('new')).toEqual({});
      expect(voxCivilization.killGame).not.toHaveBeenCalled();
      await session.shutdown();
    });

    it('names the setup whose level does not exist', async () => {
      saved.Friday = setup('Friday', { 1: llm }, { game: { tacticalSearchDifficulty: 'Hard' } });
      store('old').set('setup', 'Friday');
      const { session, failure } = await launch(jumpIn(1));
      await open('old', 84);
      expect((await failure)?.message).toMatch(/Friday.*Hard/);
      expect(voxCivilization.killGame).not.toHaveBeenCalled();
      await session.shutdown();
    });

    /** Hold the answer to the next tactics script, and accept later ones. */
    const holdTactics = () => {
      let release!: (answer: object) => void;
      const held = new Promise<object>(resolve => { release = resolve; });
      let first = true;
      mcp.onTool('lua-executor', async args => {
        const script = String(args.Script);
        if (!script.includes('SetStrategistTactics(')) return structuredResult({ Success: true, Result: script.includes('IsEverAlive') ? majors : true });
        const answer = first ? held : accept();
        first = false;
        return structuredResult(await answer as Record<string, unknown>);
      });
      return release;
    };
    const drop = () => mcp.emitNotification({ event: 'DLLDisconnected', turn: -1, latestID: -1 });
    /** The same game connects under a new timeline. */
    const connect = (timeline: string) => mcp.emitNotification({ event: 'DLLConnected', gameID: 'game', turn: 10, latestID: 10, data: { Timeline: timeline } });

    it('is sent once for overlapping notices, and again when the game unloads before it answers', async () => {
      const { session } = await launch(chosen());
      await open('game', 10);
      const release = holdTactics();
      drop();
      connect('second');
      connect('second');
      await flush();
      expect(tactics('game')).toHaveLength(2);
      drop();
      connect('third');
      release(accept());
      await flush();
      expect(tactics('game')).toHaveLength(3);
      connect('third');
      await flush();
      expect(tactics('game')).toHaveLength(3);
      await session.shutdown();
    });

    it.each(['webui', ''])('is sent after the MCP connection drops during a reload (launch mode: %j)', async mode => {
      vi.stubEnv('VD_LAUNCH_MODE', mode);
      const { session } = await launch(chosen());
      await open('game', 10);
      mcp.onTool('lua-executor', () => { mcp.emitConnectionLost(); throw new Error('Not connected to MCP server'); });
      drop();
      connect('reloaded');
      await flush();
      mcp.onTool('lua-executor', args => structuredResult({
        Success: true, Result: String(args.Script).includes('SetStrategistTactics(') ? true : { turn: 10, paused: false, alive: { 1: true, 2: true, 3: true } },
      }));
      mcp.respondWith('get-report-context', structuredResult({ GameID: 'game', Timeline: 'reloaded' }));
      const before = tactics('game').length;
      mcp.emitReconnected();
      await flush();
      expect(tactics('game')).toHaveLength(before + 1);
      expect(session.getStatus()).toMatchObject({ state: 'running', verifyingGame: false });
      await session.shutdown();
    });

    it('is sent when the player reloaded the save while the services were away', async () => {
      vi.stubEnv('VD_LAUNCH_MODE', 'webui');
      const { session } = await launch(chosen());
      await open('game', 10);
      mcp.emitConnectionLost();
      mcp.onTool('lua-executor', args => structuredResult({
        Success: true, Result: String(args.Script).includes('SetStrategistTactics(') ? true : { turn: 10, paused: false, alive: { 1: true, 2: true, 3: true } },
      }));
      mcp.respondWith('get-report-context', structuredResult({ GameID: 'game', Timeline: 'reloaded' }));
      mcp.emitReconnected();
      await flush();
      expect(tactics('game')).toHaveLength(2);
      expect(session.getStatus()).toMatchObject({ state: 'running', verifyingGame: false });
      await session.shutdown();
    });

    it('is cleared from a game that stayed open when the player goes back to the same as the difficulty', async () => {
      const first = await launch(chosen());
      await open('game', 10);
      await first.session.shutdown();
      vi.mocked(voxCivilization.isAttached).mockReturnValue(true);
      try {
        const { session } = await launch(jumpIn(1));
        await open('game', 10);
        expect(tactics('game')).toHaveLength(2);
        expect(tactics('game')[1]).toContain('SetStrategistTactics(-1, 0, nil, nil, nil, nil, false)');
        expect(session.getStatus().state).toBe('running');
        await session.shutdown();
      } finally {
        vi.mocked(voxCivilization.isAttached).mockReturnValue(false);
      }
    });

    it.each(['webui', ''])('lets a crashed game play on from an earlier turn when the MCP connection drops during its recovery (launch mode: %j)', async mode => {
      vi.stubEnv('VD_LAUNCH_MODE', mode);
      const { session } = await launch(chosen());
      await open('game', 10);
      await vi.mocked(voxCivilization.onGameExit).mock.calls.at(-1)![0](1);
      mcp.onTool('lua-executor', () => { mcp.emitConnectionLost(); throw new Error('Not connected to MCP server'); });
      connect('again');
      await flush();
      expect(session.getStatus().state).toBe('recovering');
      mcp.onTool('lua-executor', args => structuredResult({
        Success: true, Result: String(args.Script).includes('SetStrategistTactics(') ? true : { turn: 6, paused: false, alive: { 1: true, 2: true, 3: true } },
      }));
      mcp.respondWith('get-report-context', structuredResult({ GameID: 'game', Timeline: 'again' }));
      mcp.emitReconnected();
      await flush();
      expect(session.getStatus().state).toBe('running');
      await session.shutdown();
    });

    it('waits for the next game when the player left before it was sent', async () => {
      const { session } = await launch(chosen());
      let checked!: () => void;
      vi.mocked(ensureModelsResolved).mockReturnValueOnce(new Promise<undefined>(resolve => { checked = () => resolve(undefined); }) as never);
      await announce('first');
      drop();
      await flush();
      answerTactics(() => ({ Success: false, Error: { Message: 'the DLL is not connected' } }));
      checked();
      await flush();
      expect(tactics('first')).toHaveLength(1);
      expect(session.getStatus().state).not.toBe('error');
      answerTactics(accept);
      await open('second');
      expect(leaders('second')[1]).toBe('simple-strategist');
      await session.shutdown();
    });

    it('leaves the next game open when the player replaces a launched one while it is being sent', async () => {
      const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start', game: { tacticalSearchDifficulty: 'Deity' } }));
      const release = holdTactics();
      await open('first');
      await announce('second');
      release({ Success: true, Result: false });
      await open('second');
      expect(session.getStatus()).toMatchObject({ state: 'running', gameID: 'second' });
      expect(tactics('second')).toHaveLength(1);
      expect(voxCivilization.killGame).not.toHaveBeenCalled();
      await session.shutdown();
    });

    it('keeps all launch tactics when a crashed game comes back from a save without its ID', async () => {
      seed('first', '5');
      seed('again', '5');
      const { session } = await launch(setup('Weekend', { 0: { ...llm, difficulty: 'Immortal', tacticalInference: true }, 1: llm },
        { gameMode: 'start', autoPlay: true, game: { difficulty: 'Prince' } }));
      answerTactics(() => ({ Success: true, Result: true }));
      await open('first');
      await vi.mocked(voxCivilization.onGameExit).mock.calls.at(-1)![0](1);
      await open('again');
      const call = (gameID: string) => tactics(gameID).map(script => script.match(/SetStrategistTactics\((.*?\}\})\)/)![1]);
      expect(call('first')[0]).toContain('HANDICAP_IMMORTAL');
      expect(call('again')).toEqual(call('first'));
      await session.shutdown();
    });

    it('goes on with the next game when the player leaves while it is being sent', async () => {
      const { session } = await launch(chosen());
      const release = holdTactics();
      await open('first');
      await announce('second');
      release({ Success: true, Result: false });
      await open('second');
      expect(session.getStatus()).toMatchObject({ state: 'running', gameID: 'second' });
      expect(leaders('first')).toEqual({});
      expect(tactics('second')).toHaveLength(1);
      await session.shutdown();
    });
  });

  it('ignores tactical and difficulty settings that only a new game can use', async () => {
    saved.Friday = setup('Friday', { 1: { ...llm, tacticalInference: true, difficulty: 'Deity' } }, { randomSeeds: { sync: 5 } });
    store('old').set('setup', 'Friday').set('syncRandSeed', '9');
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    expect(session.getStatus().state).toBe('running');
    expect(leaders('old')[1]).toBe('simple-strategist');
    const scripts = mcp.calls('lua-executor').map(call => String(call.args.Script));
    expect(scripts.join('\n')).not.toMatch(/tactical|handicap|difficulty/i);
    expect(store('old').has('configuredSyncRandSeed')).toBe(false);
    await session.shutdown();
  });

  it('starts OBS when the loaded setup streams', async () => {
    saved.Friday = setup('Friday', { 0: llm, 1: llm }, { autoPlay: true, production: 'livestream' });
    store('old').set('setup', 'Friday');
    const { session } = await launch(jumpIn(1));
    expect(obsManager.initialize).not.toHaveBeenCalled();
    await open('old', 84);
    expect(vi.mocked(obsManager.initialize).mock.calls[0]![0]).toBe('livestream');
    await session.shutdown();
  });

  it('stops with the setup named, and leaves the game open, when its models are not available', async () => {
    saved.Friday = setup('Friday', { 1: llm });
    store('old').set('setup', 'Friday');
    const { session, failure } = await launch(jumpIn(1));
    vi.mocked(ensureModelsResolved).mockRejectedValue(new Error('no such model'));
    await open('old', 84);
    expect((await failure)?.message).toContain('Friday');
    await session.shutdown();
    expect(leaders('old')).toEqual({});
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
  });

  it.each([
    ['its setup file is damaged', () => { library.find = async () => { throw new Error('Friday.json is damaged'); }; }],
    ['the game\'s record cannot be read', () => { mcp.onTool('get-metadata', () => errorResult('store is closed')); }],
  ])('keeps the link between a game and its setup when %s', async (_case, breakIt) => {
    const { find } = library;
    store('old').set('setup', 'Friday');
    const { session, failure } = await launch(jumpIn(1));
    breakIt();
    await open('old', 84);
    library.find = find;
    expect(await failure).toBeInstanceOf(Error);
    expect(store('old').get('setup')).toBe('Friday');
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await session.shutdown();
  });

  it('stops and leaves the game open when its players cannot be prepared', async () => {
    const { session, failure } = await launch(jumpIn(1));
    vi.mocked(writeGameReference).mockRejectedValueOnce(new Error('store is locked'));
    await open('old', 84);
    expect((await failure)?.message).toContain('store is locked');
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await session.shutdown();
  });

  it('loads a game whose setup works when the opened one does not', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday', llms: { default: 'works' } } });
    store('old').set('setup', 'Friday');
    vi.mocked(ensureModelsResolved).mockImplementation(async (_references, llms) => {
      if (llms?.default === 'gone') throw new Error('no such model');
    });
    const { session } = await launch(setup('Opened', { 1: { ...llm, llms: { default: 'gone' } } }, { gameMode: 'wait' }));
    await open('old', 84);
    expect(leaders('old')[1]).toBe('friday');
    await session.shutdown();
  });

  it('stops and leaves the game open when its setup cannot be recorded', async () => {
    mcp.onTool('set-metadata', args => args.Key === 'setup' ? errorResult('store is read-only') : textResult(true));
    const { session, failure } = await launch(jumpIn(1));
    await open('new');
    expect((await failure)?.message).toContain('store is read-only');
    expect(leaders('new')).toEqual({});
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await session.shutdown();
  });

  it('leaves the record of a game alone when its players cannot be prepared', async () => {
    store('old').set('setup', 'Deleted').set('experiment', 'Deleted').set('seatingMap', '{"1":3}').set('seatingRotation', '2');
    const before = new Map(store('old'));
    const { session, failure } = await launch(jumpIn(2));
    vi.mocked(writeGameReference).mockRejectedValueOnce(new Error('store is locked'));
    await open('old', 84);
    expect(await failure).toBeInstanceOf(Error);
    expect(store('old')).toEqual(before);
    await session.shutdown();
  });

  it.each([
    ['with unused seats', { 1: llm, 3: llm }, 0],
    ['with an entry for the person', { 0: llm, 1: llm, 3: llm }, 0],
    ['with an odd player count', { 1: llm, 2: llm }, 7],
  ])('keeps the seating of a rotating setup %s, so its cycle still recognizes the game', async (_case, llmPlayers, randomizeSeating) => {
    const name = `Rotating ${_case}`;
    saved[name] = setup(name, llmPlayers, { randomizeSeating });
    const { configsDir } = rootConfig;
    rootConfig.configsDir = await mkdtemp(join(tmpdir(), 'vd-follow-'));
    try {
      const manager = new SeatingStateManager(buildSeatingManagerOptions(saved[name]));
      const claim = (await manager.claimNextCell())!;
      store('old').set('setup', name).set('seatingSetup', name).set('seatingMap', JSON.stringify(claim.seatingMap))
        .set('seatingRotation', String(claim.rotation)).set('seatingSeedIndex', '0');
      const { session } = await launch(jumpIn(1));
      await open('old', 84);
      for (const [slot, playerID] of Object.entries(claim.seatingMap)) {
        if (playerID !== 0) expect(leaders('old')[playerID]).toBe(llmPlayers[Number(slot) as 1].strategist);
      }
      await session.shutdown();

      const seatingMap = JSON.parse(store('old').get('seatingMap')!) as Record<string, number>;
      expect(await manager.claimMatchingCell({ seatingMap, rotation: Number(store('old').get('seatingRotation')) }))
        .toMatchObject({ rotation: claim.rotation, seatingMap: claim.seatingMap });
    } finally {
      await rm(rootConfig.configsDir, { recursive: true, force: true });
      rootConfig.configsDir = configsDir;
    }
  });

  it('gives each seat its own player when a watched setup is changed to one the person plays', async () => {
    saved.Friday = setup('Friday', { 0: llm, 1: { strategist: 'friday' } });
    majors = [0, 1];
    store('old').set('setup', 'Friday').set('seatingSetup', 'Friday').set('seatingMap', '{"0":1,"1":0}');
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    expect(leaders('old')).toEqual({ 1: 'friday' });
    expect(JSON.parse(store('old').get('seatingMap')!)).toEqual({ 0: 0, 1: 1 });
    await session.shutdown();
  });

  it('stops and leaves the game open when the game never reports its players', async () => {
    majors = undefined;
    const { session, failure } = await launch(jumpIn(1));
    await open('new');
    expect(await failure).toBeInstanceOf(Error);
    await session.shutdown();
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
  });
});

describe('switching the game to another setup', () => {
  beforeEach(() => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
    saved.Weekend = setup('Weekend', { 1: { strategist: 'weekend' } });
    store('old').set('setup', 'Friday');
  });

  it('applies when the game is opened again, and changes only this game', async () => {
    store('other').set('setup', 'Friday');
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    expect(await session.switchSetup('old', 'Weekend')).toBe(true);
    expect(session.getStatus()).toMatchObject({ config: { name: 'Friday' }, nextSetup: 'Weekend' });
    expect(leaders('old')[1]).toBe('friday');
    await session.shutdown();

    const later = await launch(jumpIn(1));
    await open('old', 84);
    expect(leaders('old')[1]).toBe('weekend');
    expect(later.session.getStatus().nextSetup).toBeUndefined();
    await open('other', 10);
    expect(leaders('other')[1]).toBe('friday');
    await later.session.shutdown();
  });

  it('seats the leaders of the other setup from its own seats', async () => {
    store('old').set('seatingSetup', 'Friday').set('seatingMap', '{"1":3}');
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    expect(leaders('old')[3]).toBe('friday');
    await session.switchSetup('old', 'Weekend');
    await session.shutdown();
    seats.length = 0;
    const later = await launch(jumpIn(1));
    await open('old', 84);
    expect(leaders('old')).toMatchObject({ 1: 'weekend', 3: 'none-strategist' });
    await later.session.shutdown();
  });

  it('is taken back by choosing the setup in use', async () => {
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    await session.switchSetup('old', 'Weekend');
    expect(await session.switchSetup('old', 'Friday')).toBe(true);
    expect(session.getStatus().nextSetup).toBeUndefined();
    expect(store('old').get('setup')).toBe('Friday');
    await session.shutdown();
  });

  it('refuses a game that is not being played, and leaves both records alone', async () => {
    store('second').set('setup', 'Friday');
    const { session } = await launch(jumpIn(1));
    expect(await session.switchSetup('old', 'Weekend')).toBe(false);
    await open('old', 84);
    await open('second', 20);
    expect(await session.switchSetup('old', 'Weekend')).toBe(false);
    // The player is opening another game, which MCP already serves.
    currentGame = 'third';
    expect(await session.switchSetup('second', 'Weekend')).toBe(false);
    for (const game of ['old', 'second']) expect(store(game).get('setup')).toBe('Friday');
    expect(store('third').size).toBe(0);
    await session.shutdown();
  });

  it('keeps Civ V open when the switch cannot be stored', async () => {
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    mcp.onTool('set-metadata', () => errorResult('store is read-only'));
    await expect(session.switchSetup('old', 'Weekend')).rejects.toThrow('store is read-only');
    expect(session.getStatus()).toMatchObject({ state: 'running', nextSetup: undefined });
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await session.shutdown();
  });
});

describe('a player who is quicker than Vox Deorum', () => {
  /** Hold the model check of the next switch until the returned function runs. */
  function holdSwitch() {
    let release!: () => void;
    vi.mocked(ensureModelsResolved).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(undefined); }));
    return () => release();
  }

  it('leaves the record of a game alone when another one is opened during its switch', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
    saved.Weekend = setup('Weekend', { 1: { strategist: 'weekend' } });
    store('first').set('setup', 'Friday');
    store('second').set('setup', 'Weekend');
    const { session } = await launch(jumpIn(1));
    const release = holdSwitch();
    await open('first', 84);
    await open('second', 20);
    expect(store('second').get('setup')).toBe('Weekend');
    release();
    await flush();
    expect(leaders('first')).toEqual({});
    expect(leaders('second')[1]).toBe('weekend');
    expect(store('second').get('setup')).toBe('Weekend');
    expect(played).toEqual(['Weekend']);
    await session.shutdown();
  });

  it('goes on with the open game when the one before it could not be used', async () => {
    const { session } = await launch(jumpIn(1));
    vi.mocked(ensureModelsResolved).mockImplementationOnce(async () => {
      currentGame = 'second';
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'second', turn: 0, latestID: 0, data: { Timeline: 'second' } });
      throw new Error('no such model');
    });
    await open('first');
    await flush();
    expect(session.getStatus().state).toBe('running');
    expect(leaders('second')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  it('goes on with the open game when the players of the one before it could not be prepared', async () => {
    const { session } = await launch(jumpIn(1));
    vi.mocked(writeGameReference).mockImplementationOnce(async () => {
      currentGame = 'second';
      mcp.emitNotification({ event: 'GameSwitched', gameID: 'second', turn: 0, latestID: 0, data: { Timeline: 'second' } });
      throw new Error('store is closed');
    });
    await open('first');
    await flush();
    expect(session.getStatus().state).toBe('running');
    expect(leaders('second')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  it.each([
    ['its setup is looked up', () => mcp.onTool('get-metadata', closing)],
    ['its players are read', () => mcp.onTool('lua-executor', closing)],
    ['its reference is written', () => {
      vi.mocked(writeGameReference).mockRejectedValueOnce(new Error('get-unit failed: No knowledge store was open when the operation began'));
    }],
    ['its setup is recorded', () => mcp.onTool('set-metadata', closing)],
  ])('waits for the next game when the first one closes while %s', async (_case, close) => {
    const { session } = await launch(jumpIn(1));
    close();
    await announce('first');
    expect(session.getStatus().state).not.toBe('error');
    expect(leaders('first')).toEqual({});
    expect(voxCivilization.killGame).not.toHaveBeenCalled();

    answerTools();
    await open('second');
    expect(session.getStatus().state).toBe('running');
    expect(leaders('second')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  it('brings back the leaders when the player reopens a game that closed during its switch', async () => {
    const { session } = await launch(jumpIn(1));
    mcp.onTool('get-metadata', closing);
    await announce('first');
    answerTools();
    await open('first');
    expect(leaders('first')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  it('retires the last game\'s leaders before it looks up the next setup', async () => {
    const { session } = await launch(jumpIn(1));
    await open('first');
    const release = holdSwitch();
    await open('second');
    expect(leaders('first')).toEqual({});
    release();
    await flush();
    await session.shutdown();
  });
});

describe('a session started from a setup', () => {
  it('stops when its place in the cycle cannot be stored, since nothing would try again', async () => {
    const attach = vi.spyOn(SeatingStateManager.prototype, 'attachGameID').mockRejectedValueOnce(new Error('lock timed out'));
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await open('first');
    expect((await failure)?.message).toContain('lock timed out');
    await session.shutdown();
    attach.mockRestore();
  });

  it('records only the seats a smaller game has', async () => {
    const { session } = await launch(setup('Weekend', { 1: llm, 2: llm, 7: llm }, { gameMode: 'start' }));
    majors = [0, 1, 2, 3, 4, 5, 6, 7];
    await open('first');
    majors = [0, 1, 2];
    await open('second');
    expect(JSON.parse(store('second').get('seatingMap')!)).toEqual({ 1: 1, 2: 2 });
    await session.shutdown();
  });

  it('follows a game the player loads from inside Civ V, then returns to its own setup', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
    store('old').set('setup', 'Friday');
    const { session } = await launch(setup('Weekend', { 1: llm, 2: llm, 7: builtIn }, { gameMode: 'start' }));
    await open('first');
    await open('old', 84);
    expect(leaders('old')).toEqual({ 1: 'friday', 2: 'none-strategist', 3: 'none-strategist' });
    await open('second');
    expect(leaders('second')).toEqual({ 1: 'simple-strategist', 2: 'simple-strategist', 3: 'none-strategist' });
    expect(store('second').get('setup')).toBe('Weekend');
    expect(played).toEqual(['Weekend', 'Friday', 'Weekend']);
    await session.shutdown();
  });

  it('keeps a setup for its game after a restart with other seeds leaves the experiment', async () => {
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start', randomSeeds: { sync: 42 } }));
    store('first').set('syncRandSeed', '42');
    await open('first');
    store('second').set('syncRandSeed', '7');
    await open('second');
    expect(store('second').get('experiment')).toBe('none');
    expect(store('second').get('setup')).toBe('Weekend');
    await session.shutdown();

    // Loading it later must not put it back into the experiment.
    saved.Weekend = setup('Weekend', { 1: llm }, { randomSeeds: { sync: 42 } });
    const later = await launch(jumpIn(2));
    await open('second', 30);
    expect(store('second').get('experiment')).toBe('none');
    expect(store('second').get('setup')).toBe('Weekend');
    await later.session.shutdown();
  });

  it('does not join a game that was opened while it started', async () => {
    vi.mocked(voxCivilization.isAttached).mockReturnValue(true);
    const start = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await open('open', 50);
    expect(await start.failure).toBeInstanceOf(Error);
    await start.session.shutdown();
    expect(store('open').size).toBe(0);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();

    // Loading a game is meant to join the open Civ V.
    const { session } = await launch(jumpIn(1));
    await open('open', 50);
    expect(session.getStatus().state).toBe('running');
    await session.shutdown();
    vi.mocked(voxCivilization.isAttached).mockReturnValue(false);
  });
});

describe('a crash', () => {
  /** End the game process the way a crash does. The session then relaunches Civ V. */
  async function crash() {
    const exit = vi.mocked(voxCivilization.onGameExit).mock.calls.at(-1)![0] as (code: number | null) => Promise<void>;
    await exit(1);
    await flush();
  }

  it.each([
    ['a setup', 60, { setup: 'Friday', experiment: 'Friday', seatingSetup: 'Friday', seatingMap: '{"1":3}', seatingRotation: '0' }],
    ['a setup and just as new', 0, { setup: 'Friday', experiment: 'Friday' }],
    ['no setup and just as new', 0, { setup: '', experiment: 'none', seatingMap: '{"1":1}' }],
    ['an older version and just as new', 1, { experiment: 'Friday' }],
  ])('leaves another game alone when the relaunch loads it, played with %s', async (_case, turn, record) => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
    for (const [key, value] of Object.entries(record)) store('other').set(key, value);
    // Only the record tells these games apart.
    seed('first', '5');
    seed('other', '5');
    const before = new Map(store('other'));
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await open('first');
    await crash();
    await open('other', turn);
    expect(await failure).toBeInstanceOf(Error);
    expect(store('other')).toEqual(before);
    expect(leaders('other')).toEqual({});
    expect(voxCivilization.killGame).toHaveBeenCalledOnce();
    expect(played).toEqual(['Weekend']);
    await session.shutdown();
  });

  it.each([
    ['in the middle', 120, 0],
    ['at the start of a later era', 100, 100],
  ])('leaves a game without a record alone when the relaunch loads it %s', async (_case, turn, startTurn) => {
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await open('first');
    await crash();
    await open('other', turn, startTurn);
    expect(await failure).toBeInstanceOf(Error);
    expect(store('other').size).toBe(0);
    expect(leaders('other')).toEqual({});
    expect(voxCivilization.killGame).toHaveBeenCalledOnce();
    await session.shutdown();
  });

  it('leaves another game alone when the crash came while the first one was being set up', async () => {
    store('other').set('setup', 'Friday');
    const before = new Map(store('other'));
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    const release = holdPreparation();
    await open('first');
    await crash();
    await open('other', 60);
    release();
    expect(await failure).toBeInstanceOf(Error);
    expect(store('other')).toEqual(before);
    expect(leaders('other')).toEqual({});
    await session.shutdown();
  });

  it('seats the leaders when the relaunch is ready before the switch it cut off ends', async () => {
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    const release = holdPreparation();
    await announce('first');
    await crash();
    mcp.emitNotification({ event: 'DLLConnected', turn: -1, latestID: -1, data: { Timeline: 'relaunched' } });
    await flush();
    release(new Error('the game ended'));
    await flush();
    expect(session.getStatus().state).toBe('running');
    expect(leaders('first')).toEqual({ 1: 'simple-strategist' });
    await session.shutdown();
  });

  it.each([
    ['other seeds', undefined, () => seed('other', '6')],
    ['another map than the setup leaves open', [{ sync: 5 }], () => seed('other', '5', '8')],
    ['other seeds than the setup fixes', [{ sync: 5, map: 7 }], () => seed('other', '6')],
    ['unknown seeds', undefined, () => undefined],
  ])('leaves a game without a record alone when it is just as new but has %s', async (_case, randomSeeds, record) => {
    seed('first', '5');
    record();
    const before = new Map(store('other'));
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start', randomSeeds }));
    await open('first');
    await crash();
    await open('other');
    expect(await failure).toBeInstanceOf(Error);
    expect(store('other')).toEqual(before);
    expect(leaders('other')).toEqual({});
    await session.shutdown();
  });

  it('tries again when the connection drops while it checks which game came back', async () => {
    seed('first', '5');
    seed('again', '5');
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await open('first');
    await crash();
    mcp.onTool('get-metadata', () => { mcp.emitConnectionLost(); throw new Error('Not connected to MCP server'); });
    await announce('again');
    expect(session.getStatus().state).not.toBe('error');
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    answerTools();
    await open('again');
    expect(leaders('again')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  it('plays the new game that replaces one that crashed while it was first being set up', async () => {
    seed('first', '5');
    seed('retry', '6');
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    let answer!: (result: unknown) => void;
    mcp.onTool('get-metadata', () => new Promise(resolve => { answer = resolve; }));
    await announce('first');
    vi.mocked(voxCivilization.startGame).mockClear();
    await crash();
    expect(vi.mocked(voxCivilization.startGame).mock.calls[0]![0]).toBe('StartGame.lua');
    answerTools();
    answer(textResult('5'));
    await open('retry');
    expect(session.getStatus()).toMatchObject({ state: 'running', gameID: 'retry' });
    expect(leaders('retry')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  let restoreTools: (() => void) | undefined;
  afterEach(() => {
    restoreTools?.();
    restoreTools = undefined;
  });

  /** Fail every seed read until the test ends, and report it as the MCP client does. Returns how many reads failed. */
  function failSeedReads(): () => number {
    let failed = 0;
    const answer = mcp.callTool.getMockImplementation()!;
    restoreTools = () => { mcp.callTool.mockImplementation(answer); };
    mcp.callTool.mockImplementation(async (name: string, args: Record<string, unknown> = {}, options?: { emitToolError?: boolean }) => {
      if (name !== 'get-metadata' || !String(args.Key).endsWith('RandSeed')) return answer(name, args);
      failed++;
      const error = new Error('request timed out');
      if (options?.emitToolError !== false) mcp.emitToolError({ toolName: name, error });
      throw error;
    });
    return () => failed;
  }

  it('keeps playing when the seeds of a game cannot be read', async () => {
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    const failedReads = failSeedReads();
    await open('first');
    expect(failedReads()).toBeGreaterThan(0);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    expect(session.getStatus()).toMatchObject({ state: 'running', gameID: 'first' });
    expect(leaders('first')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  it('closes the relaunched game to try again when it cannot tell which game came back', async () => {
    seed('first', '5');
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await open('first');
    await crash();
    const failedReads = failSeedReads();
    await announce('again');
    expect(failedReads()).toBeGreaterThan(0);
    expect(voxCivilization.killGame).toHaveBeenCalled();
    expect(leaders('again')).toEqual({});
    await session.shutdown();
  });

  it('leaves a game alone when the player opened Civ V before a crashed new game was started again', async () => {
    seed('first', '5');
    seed('other', '6');
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    let answer!: (result: unknown) => void;
    mcp.onTool('get-metadata', () => new Promise(resolve => { answer = resolve; }));
    await announce('first');
    const before = new Map(store('other'));
    vi.mocked(voxCivilization.isAttached).mockReturnValue(true);
    try {
      await crash();
      answerTools();
      answer(textResult('5'));
      await open('other');
      expect(await failure).toBeInstanceOf(Error);
      expect(voxCivilization.killGame).not.toHaveBeenCalled();
      expect(store('other')).toEqual(before);
      expect(leaders('other')).toEqual({});
    } finally {
      vi.mocked(voxCivilization.isAttached).mockReturnValue(false);
    }
    await session.shutdown();
  });

  it('does not close a Civ V the player opened again before the relaunch', async () => {
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await open('first');
    vi.mocked(voxCivilization.isAttached).mockReturnValue(true);
    await crash();
    await open('other', 60);
    expect(await failure).toBeInstanceOf(Error);
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    vi.mocked(voxCivilization.isAttached).mockReturnValue(false);
    await session.shutdown();
  });

  it('goes on when the crashed game comes back from a save without its ID', async () => {
    seed('first', '5');
    seed('again', '5');
    const { session } = await launch(setup('Weekend', { 0: llm, 1: llm }, { gameMode: 'start', autoPlay: true }));
    await open('first');
    await crash();
    await open('again');
    expect(session.getStatus()).toMatchObject({ state: 'running', gameID: 'again' });
    expect(leaders('again')).toEqual({ 0: 'simple-strategist', 1: 'simple-strategist' });
    expect(store('again').get('setup')).toBe('Weekend');
    await session.shutdown();
  });

  it('follows whatever game the player loads afterwards in wait mode', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
    store('other').set('setup', 'Friday');
    const { session } = await launch(jumpIn(1));
    await open('first');
    await crash();
    await open('other', 60);
    expect(leaders('other')[1]).toBe('friday');
    expect(store('other').get('setup')).toBe('Friday');
    await session.shutdown();
  });

  it('seats the leaders after the relaunch when it cut off their switch', async () => {
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    mcp.onTool('set-metadata', () => {
      const error = new Error('request timed out');
      mcp.emitToolError({ toolName: 'set-metadata', error });
      throw error;
    });
    await announce('first');
    expect(leaders('first')).toEqual({});
    await crash();
    answerTools();
    // MCP still has the game open, so it only announces the new connection.
    mcp.emitNotification({ event: 'DLLConnected', turn: -1, latestID: -1, data: { Timeline: 'relaunched' } });
    await flush();
    expect(session.getStatus().state).toBe('running');
    expect(leaders('first')).toEqual({ 1: 'simple-strategist' });
    expect(store('first').get('setup')).toBe('Weekend');
    await session.shutdown();
  });
});

describe('stopping before Civ V has started', () => {
  it('counts no failed attempt for a rotating setup', async () => {
    vi.mocked(ensureModelsResolved).mockReturnValueOnce(new Promise(() => {}) as never);
    const { configsDir } = rootConfig;
    rootConfig.configsDir = await mkdtemp(join(tmpdir(), 'vd-follow-'));
    try {
      const { session } = await launch(setup('Weekend', { 1: llm, 2: llm, 3: llm }, { gameMode: 'start', randomizeSeating: true }));
      await session.shutdown();
      const { cells } = JSON.parse(await readFile(join(rootConfig.configsDir, 'Weekend.seating.json'), 'utf-8'));
      expect(Object.values(cells).flatMap(row => Object.values(row as object))).toEqual([{ status: 'pending' }]);
    } finally {
      await rm(rootConfig.configsDir, { recursive: true });
      rootConfig.configsDir = configsDir;
    }
  });

  it('does not launch it once the session was stopped while its models were checked', async () => {
    let checked!: () => void;
    vi.mocked(ensureModelsResolved).mockReturnValueOnce(new Promise<undefined>(resolve => { checked = () => resolve(undefined); }) as never);
    vi.mocked(voxCivilization.startGame).mockClear();
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    await session.shutdown();
    checked();
    expect(await failure).toBeUndefined();
    expect(voxCivilization.startGame).not.toHaveBeenCalled();
  });

  it('lets a launch under way finish before it restores Civ V\'s settings', async () => {
    let started!: (bound: boolean) => void;
    vi.mocked(voxCivilization.startGame).mockReturnValueOnce(new Promise(resolve => { started = resolve; }));
    const { session, failure } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start' }));
    vi.mocked(voxCivilization.restoreLaunchSettings).mockClear();
    const stopped = session.shutdown();
    await flush();
    expect(voxCivilization.restoreLaunchSettings).not.toHaveBeenCalled();
    started(true);
    await stopped;
    expect(voxCivilization.restoreLaunchSettings).toHaveBeenCalled();
    expect(await failure).toBeUndefined();
  });
});

describe('a DLL that disconnects during a switch', () => {
  /** The DLL's pipe drops, as when the player leaves the game. */
  const drop = () => mcp.emitNotification({ event: 'DLLDisconnected', turn: -1, latestID: -1 });

  it('starts play again when the drop kept the first try from running', async () => {
    const { session } = await launch(setup('Weekend', { 0: llm, 1: llm }, { gameMode: 'start', autoPlay: true }));
    let started = 0;
    mcp.onTool('lua-executor', args => {
      if (!String(args.Script).includes('LoadScreenClose')) return structuredResult({ Success: true });
      if (++started > 1) return structuredResult({ Success: true });
      drop();
      return structuredResult({ Success: false });
    });
    await announce('first');
    expect(started).toBe(1);
    mcp.emitNotification({ event: 'DLLConnected', turn: -1, latestID: -1, data: { Timeline: 'reconnected' } });
    await flush();
    expect(started).toBe(2);
    expect(session.getStatus().state).toBe('running');
    expect(leaders('first')).toEqual({ 0: 'simple-strategist', 1: 'simple-strategist' });
    await session.shutdown();
  });

  it('waits for the next game when the player left while the seats were being prepared', async () => {
    const { session } = await launch(jumpIn(1));
    const release = holdPreparation();
    await open('first', 30);
    drop();
    await flush();
    mcp.onTool('set-metadata', () => errorResult('the DLL is not connected'));
    release(new Error('the DLL is not connected'));
    await flush();
    expect(session.getStatus().state).not.toBe('error');

    answerTools();
    await open('second', 12);
    expect(leaders('second')[1]).toBe('simple-strategist');
    await session.shutdown();
  });
});

describe('a lost MCP connection during a switch', () => {
  /** Every call fails the way it does while the client is disconnected. */
  const drop = () => {
    mcp.emitConnectionLost();
    for (const tool of ['get-metadata', 'set-metadata', 'lua-executor']) mcp.failWith(tool, 'Not connected to MCP server');
    throw new Error('Not connected to MCP server');
  };

  const moments: Array<[string, () => void]> = [
    ['its setup is looked up', () => mcp.onTool('get-metadata', drop)],
    ['its players are read', () => mcp.onTool('lua-executor', drop)],
    ['its reference is written', () => { vi.mocked(writeGameReference).mockImplementationOnce(async () => drop()); }],
    ['its setup is recorded', () => mcp.onTool('set-metadata', drop)],
  ];

  it.each(moments)('seats the leaders once MCP announces the game again, when lost while %s', async (_case, breakIt) => {
    const { session } = await launch(jumpIn(2));
    breakIt();
    await announce('game', 30);
    expect(leaders('game')).toEqual({});
    expect(session.getStatus().state).not.toBe('error');

    answerTools();
    mcp.respondWith('get-report-context', structuredResult({ GameID: 'game', Timeline: 'game' }));
    mcp.emitReconnected();
    mcp.emitNotification({ event: 'GameSwitched', gameID: 'game', turn: 30, latestID: 30, data: { startTurn: 0 } });
    await flush();
    expect(session.getStatus().state).toBe('running');
    expect(leaders('game')).toEqual({ 1: 'simple-strategist', 2: 'simple-strategist', 3: 'none-strategist' });
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
    await session.shutdown();
  });

  it.each(moments)('seats the leaders after Vox Deorum restarts its services, when lost while %s', async (_case, breakIt) => {
    vi.stubEnv('VD_LAUNCH_MODE', 'webui');
    const { session } = await launch(jumpIn(1));
    breakIt();
    await announce('game', 30);
    expect(leaders('game')).toEqual({});

    answerTools();
    const answer = (args: Record<string, unknown>) => structuredResult({
      Success: true, Result: String(args.Script).includes('IsEverAlive') ? majors : { turn: 31, paused: false, alive: {} },
    });
    mcp.onTool('lua-executor', answer);
    mcp.respondWith('get-report-context', structuredResult({ GameID: 'game', Timeline: 'restarted' }));
    mcp.emitReconnected();
    await flush();
    expect(session.getStatus()).toMatchObject({ state: 'running', verifyingGame: false });
    expect(leaders('game')[1]).toBe('simple-strategist');
    await session.shutdown();
  });

  it.each([
    ['before', 'finishes', undefined],
    ['before', 'fails', new Error('Not connected to MCP server')],
    ['after', 'finishes', undefined],
    ['after', 'fails', new Error('Not connected to MCP server')],
  ])('delivers a turn held %s the loss once when the switch then %s', async (moment, _ending, error) => {
    vi.stubEnv('VD_LAUNCH_MODE', 'webui');
    const { session } = await launch(jumpIn(1));
    const release = holdPreparation();
    await announce('game', 31);
    const endTurn = () => mcp.emitNotification({
      event: 'PlayerDoneTurn', gameID: 'game', playerID: 1, turn: 31, latestID: 31_000_042, data: { Timeline: 'game' },
    });
    if (moment === 'before') endTurn();
    await flush();
    mcp.emitConnectionLost();
    if (moment === 'after') endTurn();
    await flush();
    mcp.onTool('lua-executor', args => structuredResult({
      Success: true, Result: String(args.Script).includes('IsEverAlive') ? majors : { turn: 31, paused: false, alive: {} },
    }));
    mcp.respondWith('get-report-context', structuredResult({ GameID: 'game', Timeline: 'game' }));
    mcp.emitReconnected();
    await flush();
    release(error);
    await flush();
    expect(session.getStatus().state).toBe('running');
    expect(seats.filter(seat => seat.playerID === 1 && !seat.aborted).map(seat => seat.turns)).toEqual([[31]]);
    expect(seats.flatMap(seat => seat.turns)).toEqual([31]);
    await session.shutdown();
  });

  it('keeps the policy of a game the player opened, whose seeds may differ', async () => {
    const { session } = await launch(setup('Weekend', { 1: llm }, { gameMode: 'start', randomSeeds: { sync: 42 } }));
    store('first').set('syncRandSeed', '42');
    await open('first');
    store('second').set('syncRandSeed', '7');
    mcp.onTool('lua-executor', drop);
    await announce('second');
    expect(store('second').has('setup')).toBe(false);

    answerTools();
    await open('second');
    expect(session.getStatus().state).toBe('running');
    expect(store('second').get('experiment')).toBe('none');
    expect(leaders('second')[1]).toBe('simple-strategist');
    await session.shutdown();
  });
});

describe('the seat of a person who plays', () => {
  it.each([
    ['player 0 in a game they play', { 1: llm }, false, 0],
    ['none in a game they watch', { 0: llm, 1: llm }, true, undefined],
    ['the human strategist\'s', { 0: llm, 2: { strategist: 'human-strategist' } }, true, 2],
  ])('is %s', async (_case, llmPlayers, autoPlay, expected) => {
    const { session } = await launch(setup('Weekend', llmPlayers, { gameMode: 'start', autoPlay }));
    await open('new');
    expect(session.getPersonSeat()).toBe(expected);
    await session.shutdown();
  });

  it('gets no leader in a new game, even when the setup has an entry for it', async () => {
    const { session } = await launch(setup('Weekend', { 0: llm, 1: llm, 2: builtIn }, { gameMode: 'start' }));
    await open('new');
    expect(leaders('new')).toEqual({ 1: 'simple-strategist', 2: 'none-strategist' });
    expect(session.getPlayerAssignments()).not.toHaveProperty('0');
    await session.shutdown();
  });

  it('counts as a player when the game is set up', async () => {
    const { session } = await launch(setup('Weekend', { 0: llm }, { gameMode: 'start' }));
    expect(vi.mocked(voxCivilization.startGame).mock.calls.at(-1)![3]).toMatchObject({ majors: 2 });
    await session.shutdown();
  });

  it.each([
    ['a watched game', { 0: llm, 1: llm }, true, 'simple-strategist'],
    ['a person who sets strategy', { 0: { strategist: 'human-strategist' }, 1: llm }, false, 'human-strategist'],
  ])('keeps its leader in %s', async (_case, llmPlayers, autoPlay, expected) => {
    const { session } = await launch(setup('Weekend', llmPlayers, { gameMode: 'start', autoPlay }));
    await open('new');
    expect(leaders('new')[0]).toBe(expected);
    await session.shutdown();
  });
});

it('keeps the launched config for every game without saved setups, as the console does', async () => {
  store('old').set('setup', 'Friday').set('experiment', 'Friday');
  saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
  const { session } = await launch(setup('Console', { 1: llm, 7: llm }, { gameMode: 'wait' }), null);
  await open('old', 84);
  expect(leaders('old')).toEqual({ 1: 'simple-strategist', 7: 'simple-strategist' });
  await session.shutdown();
});

describe('without a Main AI', () => {
  const mocked = ['ensureModelsResolved', 'selectModelReference', 'selectEvaluatorReference', 'lacksMainModel'] as const;
  const originalLlms = rootConfig.llms;

  // Check the seats for real, with only the shipped embedder and one saved model.
  beforeEach(async () => {
    const actual = await vi.importActual<typeof resolution>('../../../src/agents/models/resolution.js');
    for (const name of mocked) vi.mocked(resolution[name] as (...args: unknown[]) => unknown).mockImplementation(actual[name] as never);
    rootConfig.llms = { ...defaultConfig.llms, own: { provider: 'openai', name: 'own' } };
  });
  afterEach(() => {
    rootConfig.llms = originalLlms;
    vi.mocked(resolution.selectModelReference).mockImplementation(name => name);
    vi.mocked(resolution.selectEvaluatorReference).mockImplementation(() => undefined);
    vi.mocked(resolution.lacksMainModel).mockImplementation(() => false);
  });

  const seatsWithoutModel = { 1: builtIn, 2: { strategist: 'null-strategist' } };
  const ownModel: PlayerConfig = { ...llm, llms: { default: 'own' } };

  /** Open a game with these players, in a session's own setup or in one that the game brings. */
  async function play(from: string, players: Record<number, PlayerConfig>) {
    if (from === 'the launch') {
      const run = await launch(setup('Opened', players, { gameMode: 'wait' }), null);
      await open('new');
      return { ...run, game: 'new' };
    }
    saved.Friday = setup('Friday', players);
    store('old').set('setup', 'Friday');
    const run = await launch(setup('Opened', { 1: builtIn }, { gameMode: 'wait' }));
    await open('old', 84);
    return { ...run, game: 'old' };
  }

  describe.each(['the launch', 'the saved game'])('with the setup of %s', from => {
    it('plays with leaders that need no model, and an LLM leader with its own', async () => {
      const { session, game } = await play(from, { ...seatsWithoutModel, 3: ownModel });
      expect(session.getStatus().state).toBe('running');
      expect(leaders(game)).toMatchObject({ 1: 'none-strategist', 2: 'null-strategist', 3: 'simple-strategist' });
      await session.shutdown();
    });

    it('stops an LLM leader without a model, saying what to do', async () => {
      const { failure } = await play(from, { ...seatsWithoutModel, 3: llm });
      expect((await failure)?.message).toContain(resolution.noMainModelMessage);
    });

    it('still checks the models a built-in leader names itself', async () => {
      const { failure } = await play(from, { 1: { ...builtIn, llms: { diplomat: 'misspelled' } } });
      expect((await failure)?.message).toContain('misspelled');
    });
  });
});
