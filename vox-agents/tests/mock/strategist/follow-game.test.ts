/**
 * A dashboard session follows the game a player opens in Civ V: a game played with a saved setup
 * gets that setup back, and any other game gets the leaders the session was launched with.
 *
 * MCP is mocked with one metadata store per game. Seats are stand-ins that record who leads whom.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { errorResult, installMockMcpClient, structuredResult, textResult } from '../../helpers/mock-mcp-client.js';

const seats = vi.hoisted(() => [] as Array<{ gameID: string; playerID: number; strategist: string; aborted: boolean }>);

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

vi.mock('../../../src/agents/models/resolution.js', () => ({
  ensureModelsResolved: vi.fn(async () => undefined),
  selectModelReference: vi.fn((name: string) => name),
  selectEvaluatorReference: vi.fn(() => undefined),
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
    context = { registerTools: async () => {}, store: undefined, resetModelIdentity: () => {} };
    constructor(options: { playerID: number; gameID: string; playerConfig: { strategist: string } }) {
      this.playerID = options.playerID;
      const seat = this as unknown as (typeof seats)[number];
      Object.assign(seat, { gameID: options.gameID, strategist: options.playerConfig.strategist });
      seats.push(seat);
    }
    async execute() {}
    abort() { this.aborted = true; }
    async dispose() {}
    async whenClosed() {}
    notifyTurn() {}
    async setStrategistMark() {}
    setReportTimeline() {}
    async releaseOwedResume() {}
    clearStartupAcknowledgement() {}
    resetRefreshFailures() {}
    getContextId() { return undefined; }
  },
}));

vi.mock('node:timers/promises', () => ({ setTimeout: () => Promise.resolve() }));

import { ensureModelsResolved } from '../../../src/agents/models/resolution.js';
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

const llm: PlayerConfig = { strategist: 'simple-strategist' };
const builtIn: PlayerConfig = { strategist: 'none-strategist' };

/** A config for a game someone plays, with changes. */
function setup(name: string, llmPlayers: Record<number, PlayerConfig>, extra: Partial<StrategistSessionConfig> = {}): StrategistSessionConfig {
  return { name, type: 'strategist', autoPlay: false, llmPlayers, ...extra };
}

/** Saved setups held in memory. Former names resolve like the ones on disk. */
const library: SetupLibrary = {
  async find(name) { return saved[name] ?? Object.values(saved).find(entry => entry.formerNames?.includes(name)); },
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
  mcp.respondWith('set-production-mode', textResult(true));
  mcp.onTool('lua-executor', args => structuredResult({
    Success: true, ...(String(args.Script).includes('IsEverAlive') ? { Result: majors } : {}),
  }));
  mcp.onTool('set-metadata', args => {
    if (args.ExpectedGameID !== undefined && args.ExpectedGameID !== currentGame) return errorResult('another game');
    store(currentGame).set(String(args.Key), String(args.Value));
    return textResult(true);
  });
  mcp.onTool('get-metadata', args => textResult(store(currentGame).get(String(args.Key)) ?? ''));
  vi.mocked(voxCivilization.killGame).mockClear();
  vi.mocked(obsManager.initialize).mockClear();
  vi.mocked(ensureModelsResolved).mockReset().mockResolvedValue(undefined);
});

/** One game's metadata, created empty on first use. */
function store(gameID: string): Map<string, string> {
  if (!stores.has(gameID)) stores.set(gameID, new Map());
  return stores.get(gameID)!;
}

/** Let every pending notification handler finish. */
const flush = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };

/** The player opens a game in Civ V. */
async function open(gameID: string, turn = 0) {
  currentGame = gameID;
  mcp.emitNotification({ event: 'GameSwitched', gameID, turn, latestID: turn, data: { Timeline: gameID } });
  await flush();
  mcp.emitNotification({ event: 'DLLConnected', gameID, turn, latestID: turn, data: { Timeline: gameID } });
  await flush();
}

/** Launch a session the way the dashboard does, or without setups the way the console does. */
async function launch(config: StrategistSessionConfig, setups: SetupLibrary | null = library) {
  const manager = new SeatingStateManager(buildSeatingManagerOptions(config));
  const claim = config.gameMode === 'start' ? await manager.claimNextCell() : null;
  const session = new StrategistSession(config, manager, claim, false, setups ?? undefined);
  const failure = session.start().then(() => undefined, (error: Error) => error);
  await flush();
  return { session, failure };
}

/** Who leads each player in a game, for the seats still running. */
const leaders = (gameID: string) => Object.fromEntries(seats
  .filter(seat => seat.gameID === gameID && !seat.aborted).map(seat => [seat.playerID, seat.strategist]));

/** Leaders chosen in the launch dialog, without a saved setup. */
const jumpIn = (count: number) => setup('', Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, llm])), { gameMode: 'wait' });

describe('following the game a player opens', () => {
  it('gives a new game the chosen leaders, without a setup to come back to', async () => {
    const { session } = await launch(jumpIn(2));
    await open('new');
    expect(leaders('new')).toEqual({ 1: 'simple-strategist', 2: 'simple-strategist', 3: 'none-strategist' });
    expect(store('new').get('experiment')).toBe('none');
    expect(store('new').get('setup')).toBe('');
    expect(played).toEqual([]);
    await session.shutdown();
  });

  it('gives a game its own setup in the current version, seated where it was', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'edited' }, 2: builtIn });
    store('old').set('experiment', 'Friday').set('seatingMap', '{"1":3,"2":1}');
    const { session } = await launch(jumpIn(1));
    await open('old', 84);
    expect(leaders('old')).toEqual({ 1: 'none-strategist', 2: 'none-strategist', 3: 'edited' });
    expect(session.getStatus()).toMatchObject({ state: 'running', config: { name: 'Friday', gameMode: 'wait' } });
    expect(store('old').get('setup')).toBe('Friday');
    expect(played).toEqual(['Friday']);
    expect(saved.Friday.llmPlayers).toEqual({ 1: { strategist: 'edited' }, 2: builtIn });
    await session.shutdown();
  });

  it('finds a renamed setup and stores its new name', async () => {
    saved.Saturday = setup('Saturday', { 1: llm }, { formerNames: ['Friday'] });
    store('old').set('setup', 'Friday').set('experiment', 'none');
    const { session } = await launch(jumpIn(3));
    await open('old', 10);
    expect(leaders('old')).toEqual({ 1: 'simple-strategist', 2: 'none-strategist', 3: 'none-strategist' });
    expect(store('old').get('setup')).toBe('Saturday');
    await session.shutdown();
  });

  it.each([
    ['a deleted setup', { setup: 'Deleted', experiment: 'Deleted', seatingMap: '{"1":3}' }],
    ['no Vox Deorum record', {}],
  ])('gives a loaded game with %s the chosen leaders', async (_case, metadata) => {
    for (const [key, value] of Object.entries(metadata)) store('old').set(key, value);
    const { session } = await launch(jumpIn(1));
    await open('old', 120);
    expect(leaders('old')).toEqual({ 1: 'simple-strategist', 2: 'none-strategist', 3: 'none-strategist' });
    expect(store('old').get('setup')).toBe('');
    await session.shutdown();
  });

  it('returns to the chosen leaders for a new game after a loaded one', async () => {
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
    const { session } = await launch(setup('', {}, { gameMode: 'wait' }));
    await open('new');
    expect(leaders('new')).toEqual({});
    expect(session.getPlayerAssignments()).toEqual({});
    expect(session.getStatus().state).toBe('running');
    await session.shutdown();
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

  it('loads a game whose setup works when the leaders chosen last do not', async () => {
    saved.Friday = setup('Friday', { 1: { strategist: 'friday', llms: { default: 'works' } } });
    store('old').set('setup', 'Friday');
    vi.mocked(ensureModelsResolved).mockImplementation(async (_references, llms) => {
      if (llms?.default === 'gone') throw new Error('no such model');
    });
    const { session } = await launch(setup('', { 1: { ...llm, llms: { default: 'gone' } } }, { gameMode: 'wait' }));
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

  it('stops and leaves the game open when the game never reports its players', async () => {
    majors = undefined;
    const { session, failure } = await launch(jumpIn(1));
    await open('new');
    expect(await failure).toBeInstanceOf(Error);
    await session.shutdown();
    expect(voxCivilization.killGame).not.toHaveBeenCalled();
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

it('keeps the launched config for every game without saved setups, as the console does', async () => {
  store('old').set('setup', 'Friday').set('experiment', 'Friday');
  saved.Friday = setup('Friday', { 1: { strategist: 'friday' } });
  const { session } = await launch(setup('Console', { 1: llm, 7: llm }, { gameMode: 'wait' }), null);
  await open('old', 84);
  expect(leaders('old')).toEqual({ 1: 'simple-strategist', 7: 'simple-strategist' });
  await session.shutdown();
});
