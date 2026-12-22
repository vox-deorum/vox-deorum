import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameEventNotification } from '../../../../src/agents/mcp/mcp-client.js';
import { NewspaperApplication } from '../../../../src/newspaper/application.js';
import { createInitialPublicationState } from '../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck, type EditorialCheckInput, type EditorialCheckResult } from '../../../../src/newspaper/editorial/check.js';
import type { NewspaperDelivery, NewspaperExportService } from '../../../../src/newspaper/export/service.js';
import { runLiveCheck } from '../../../../src/newspaper/live/check-job.js';
import { LiveNewspaperPublisher } from '../../../../src/newspaper/live/publisher.js';
import { deferred } from '../../../helpers/deferred.js';
import { errorResult, installMockMcpClient, structuredResult } from '../../../helpers/mock-mcp-client.js';
import { createNewspaperBundle, createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});
vi.mock('../../../../src/newspaper/editorial/check.js', () => ({ runEditorialCheck: vi.fn() }));

const view = { width: 1140, height: 558, zoom: 1 };
const check = vi.mocked(runEditorialCheck);
const firstPlayer = { Civilization: 'Rome', Leader: 'Augustus', IsMajor: true };
const secondPlayer = { Civilization: 'Egypt', Leader: 'Ramesses', TeamID: 1, IsMajor: true };

/** Return the same checkpoint shape MCP uses for a saved or unstarted paper. */
function checkpoint(lastCheckTurn: number | null, reportingThroughTurn: number | null = null) {
  return structuredResult({
    LastCheckTurn: lastCheckTurn,
    Checkpoint: lastCheckTurn === null ? null : {
      ...createInitialPublicationState(), lastCheckTurn, reportingThroughTurn,
    },
  });
}

/** Serve evidence with two cities at either edge of a 40-column map, so only a wrapping map puts them one tile apart. */
function edgeCityEvidence({ PlayerID, ...fields }: Record<string, unknown>) {
  return structuredResult({
    request: { receiverPlayerID: PlayerID, ...fields },
    players: [], comparisons: { players: [], cities: [] }, events: [],
    cities: [0, 1].map(id => ({
      subjectID: id,
      source: { table: 'CityInformations', id, turn: 1, createdAt: 1 },
      access: { level: 'exact', source: 'sight' },
      values: { OwnerID: id, X: id ? 39 : 0, Y: 2 },
    })),
  });
}

/** Read the distance from the receiver's nearest city to city 1 that one editorial check saw. */
function distanceSeen(input: EditorialCheckInput): unknown {
  const city = input.facts.cities[1] as { current?: { distance?: { value?: { own?: { value?: unknown } } } } };
  return city.current?.distance?.value?.own?.value;
}

/** Simulate a publishing or skipping editor while preserving its input state and cutoff. */
function editorialResult(input: EditorialCheckInput, status: 'published' | 'skipped'): EditorialCheckResult {
  const { cutoffTurn } = input.evidence.request;
  const state = { ...input.state, lastCheckTurn: cutoffTurn };
  const decision = {
    cutoffTurn, status, evidenceRequest: input.evidence.request, checkId: String(cutoffTurn),
    configurationId: 'fixture', configurationSnapshot: {}, seed: 'fixture', editor: 'heuristic' as const,
    candidateScores: [], selectedVariants: {}, designId: null, layouts: {}, evidence: [],
    feedback: { revision: 'fixture', windowItemIds: [], votes: {}, tagCounts: {}, seriesAdjustments: {}, tagAdjustments: {},
      coefficients: { series: 0, tag: 0, bound: 0, window: 0 } },
    diplomacyInference: [], triggerAudit: [],
    coverage: { turn: cutoffTurn, status, printedFloor: null, rules: {}, templates: {}, candidates: [] },
  };
  if (status === 'skipped') return { status, state, decision, reason: 'fixture' };
  return { status, state: { ...state, reportingThroughTurn: cutoffTurn }, decision, issue: {
    ...createNewspaperIssue(), issueId: `paper-${input.receiver.playerId}-${cutoffTurn}`,
    campaignId: input.campaignId, timelineId: input.timelineId, receiver: input.receiver,
    cutoff: { turn: cutoffTurn, label: String(cutoffTurn) },
  } };
}

describe('live newspaper publisher', () => {
  let mcp: ReturnType<typeof installMockMcpClient>;
  let publisher: LiveNewspaperPublisher;
  let app: NewspaperApplication;
  let listener: (params: GameEventNotification) => void;
  const checks = {
    run: vi.fn(runLiveCheck),
    /** Allow checks to finish in process unless the test supplies cancellation. */
    close: vi.fn(async () => {}),
  };
  const unsubscribe = vi.fn();
  const cached = { key: 'a'.repeat(64), directory: 'cache/bundle', bundle: createNewspaperBundle() };
  const warm = vi.fn(async () => undefined as void);
  const render = vi.fn(async (input: unknown, deliver?: NewspaperDelivery) => {
    if (deliver) await deliver(input as ReturnType<typeof createNewspaperIssue>, cached);
    return cached;
  });

  /** Drive the same listener MCP calls and wait for all work initiated by this event. */
  async function notify(event: string, overrides: Partial<GameEventNotification> = {}) {
    await listener({ event, playerID: -1, turn: 0, latestID: 1, PlayerID: -1, Turn: 0, ...overrides });
  }

  /** Drive an end-of-round event whose recorded cutoff is one turn behind it. */
  function round(turn: number, playerID = 63) {
    return notify('PlayerDoneTurn', { turn, playerID });
  }

  /** Read the Lua arguments that reached the game transport, in order. */
  function luaCalls() {
    return mcp.calls('call-lua-function').map(({ args }) => args);
  }

  /** Check that delivery asked the mod to register its reader. */
  function expectReaderRegistration() {
    expect(mcp.calls('lua-executor')).toContainEqual({
      name: 'lua-executor',
      args: expect.objectContaining({
        Script: expect.stringContaining('LuaEvents.VoxDeorumNewspaperRegister()'),
        Target: 'client',
      }),
    });
  }

  beforeEach(() => {
    mcp = installMockMcpClient();
    mcp.onNotification.mockImplementation(handler => {
      listener = handler;
      return unsubscribe;
    });
    unsubscribe.mockClear();
    checks.run.mockReset();
    checks.close.mockReset();
    render.mockClear();
    warm.mockClear();
    check.mockReset().mockImplementation(async input => editorialResult(input, 'skipped'));
    mcp.respondWith('get-players', structuredResult({
      0: firstPlayer, 1: secondPlayer, 2: 'Defeated Major Civilization Greece',
      // get-players omits false fields, so a city-state has no IsMajor.
      22: { Civilization: 'Geneva', Leader: 'City State' }, 63: 'Barbarians',
    }));
    mcp.respondWith('get-game-settings', structuredResult({
      Success: true, Result: { GameSpeed: 'Standard', MapSize: 'Small', StartEra: 'Ancient', MaxTurns: 500 },
    }));
    mcp.respondWith('get-newspaper-checkpoint', checkpoint(null));
    mcp.onTool('get-newspaper-evidence', ({ PlayerID, ...fields }) => structuredResult({
      request: { receiverPlayerID: PlayerID, ...fields },
      players: [], cities: [], comparisons: { players: [], cities: [] }, events: [],
    }));
    mcp.respondWith('save-newspaper-check', structuredResult({ Saved: true }));
    mcp.onTool('lua-executor', ({ Script }) => structuredResult({
      Success: true, Result: String(Script).includes('Map.GetGridSize')
        ? { mapWidth: 40, mapHeight: 20, mapWrapX: true, mapWrapY: false }
        : true,
    }));
    mcp.onTool('call-lua-function', ({ Name, Args }) => {
      const result = Name === 'VoxDeorumNewspaperPrepare'
        ? { success: true, requestId: (Args as unknown[])[0], receiver: (Args as unknown[])[1], view }
        : { success: true };
      return structuredResult({ success: true, result });
    });
    app = new NewspaperApplication({
      url: () => 'http://localhost:7865',
      createRenderer: async () => ({ cacheRoot: 'cache', service: { exportIssue: render, warm } as unknown as NewspaperExportService }),
    });
    publisher = new LiveNewspaperPublisher(app, checks);
    publisher.start();
  });

  afterEach(() => publisher.stop());

  describe('rounds', () => {
    it.each([true, false])('restores the same newspaper game when DLL readiness precedes reconnect: %s', async early => {
      await notify('GameSwitched', { gameID: 'campaign' });
      const before = mcp.calls('get-players').length;
      mcp.emitConnectionLost();
      mcp.respondWith('get-report-context', early ? structuredResult({ GameID: 'campaign' }) : errorResult('NO_PICTURE'));
      mcp.emitReconnected();
      if (!early) await notify('DLLConnected');
      await vi.waitFor(() => expect(mcp.calls('get-players')).toHaveLength(before + 1));
      await notify('DLLConnected');
      expect(mcp.calls('get-players')).toHaveLength(before + 1);
    });

    it('waits for the first recorded roster without advancing publication schedules', async () => {
      mcp.respondWith('get-players', errorResult('NO_PICTURE: no recorded summaries'));
      await notify('GameSwitched', { gameID: 'fresh' });
      await round(8);
      expect(mcp.calls('get-newspaper-checkpoint')).toEqual([]);
      expect(mcp.calls('save-newspaper-check')).toEqual([]);
      mcp.respondWith('get-players', structuredResult({ _Turn: 8, 0: firstPlayer }));
      await round(9);
      expect(check).toHaveBeenCalledOnce();
      expect(mcp.calls('save-newspaper-check')).toEqual([{
        name: 'save-newspaper-check',
        args: expect.objectContaining({ PlayerID: 0, CutoffTurn: 8 })
      }]);
    });

    it('should check only due majors at the previous turn, using Epic game speed', async () => {
      mcp.respondWith('get-game-settings', structuredResult({
        Success: true, Result: { GameSpeed: 'Epic', MapSize: 'Small', StartEra: 'Ancient', MaxTurns: 750 },
      }));
      mcp.onTool('get-newspaper-checkpoint', ({ PlayerID }) => PlayerID === 0 ? checkpoint(10, 7) : checkpoint(13, 7));
      await notify('GameSwitched', { gameID: 'epic-game' });
      await round(19, 0);
      await round(18);
      expect(check).not.toHaveBeenCalled();
      // Epic stretches the five-turn interval by 1.5: player 0 (last checked on 10) is due at 18, player 1 (13) is not.
      await round(19);
      expect(check).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        campaignId: 'epic-game', timelineId: 'live', speedMultiplier: 1.5,
        receiver: { playerId: 0, label: 'Rome', civilizationId: 'Rome' },
      }));
      expect(mcp.calls('get-newspaper-evidence')).toEqual([{ name: 'get-newspaper-evidence', args: {
        PlayerID: 0, cutoffTurn: 18, previousCheckTurn: 7, historyFromTurn: -1,
      } }]);
    });

    it('should advance the schedule after a skip while keeping the reporting window open', async () => {
      mcp.onTool('get-newspaper-checkpoint', ({ PlayerID }) => PlayerID === 0 ? checkpoint(5, 3) : checkpoint(60));
      await notify('GameSwitched', { gameID: 'campaign' });
      await round(11);
      await round(12);
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args)).toEqual([{
        ExpectedGameID: 'campaign', PlayerID: 0, CutoffTurn: 10,
        Checkpoint: expect.objectContaining({ lastCheckTurn: 10, reportingThroughTurn: 3 }),
      }]);
      expect(luaCalls()).toEqual([]);
      await round(16);
      expect(mcp.calls('get-newspaper-evidence')).toContainEqual({
        name: 'get-newspaper-evidence',
        args: expect.objectContaining({ PlayerID: 0, cutoffTurn: 15, previousCheckTurn: 3 }),
      });
    });

    it('should leave a checkpoint at turn 60 untouched when the game is back at turn 30', async () => {
      mcp.respondWith('get-newspaper-checkpoint', checkpoint(60, 55));
      await notify('GameSwitched', { gameID: 'rewound' });
      await round(30);
      await round(61);
      expect(mcp.calls('get-newspaper-evidence')).toEqual([]);
      expect(check).not.toHaveBeenCalled();
      expect(mcp.calls('save-newspaper-check')).toEqual([]);
    });

    it('should resume publishing from the saved cutoff after an unknown checkpoint version', async () => {
      mcp.respondWith('get-players', structuredResult({ 0: firstPlayer }));
      const oldState = createInitialPublicationState({ frequencyStandardTurns: 20, llmEnabled: true });
      mcp.respondWith('get-newspaper-checkpoint', structuredResult({
        LastCheckTurn: 60,
        Checkpoint: {
          ...oldState, schemaVersion: oldState.schemaVersion + 1, lastCheckTurn: 60, reportingThroughTurn: 55,
          votes: { archived: 1 },
        },
      }));
      check.mockImplementation(async input => editorialResult(input, 'published'));
      await notify('GameSwitched', { gameID: 'campaign' });
      await round(30);
      await round(65);
      expect(mcp.calls('get-newspaper-evidence')).toEqual([]);
      await round(66);
      expect(mcp.calls('get-newspaper-evidence').map(({ args }) => args)).toEqual([
        expect.objectContaining({ PlayerID: 0, cutoffTurn: 65, previousCheckTurn: 60 }),
      ]);
      expect(check).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        state: expect.objectContaining({
          lastCheckTurn: 60, reportingThroughTurn: 60, votes: {},
          preferences: { frequencyStandardTurns: 5, llmEnabled: false },
        }),
      }));
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args)).toEqual([{
        ExpectedGameID: 'campaign', PlayerID: 0, CutoffTurn: 65,
        Checkpoint: expect.objectContaining({ lastCheckTurn: 65, reportingThroughTurn: 65 }),
        Issue: expect.objectContaining({ IssueID: 'paper-0-65' }),
      }]);
    });

    it('should keep checking without map geometry, use it once the game reports it and keep it after that', async () => {
      mcp.respondWith('get-players', structuredResult({ 0: firstPlayer }));
      mcp.onTool('get-newspaper-evidence', edgeCityEvidence);
      mcp.respondWith('lua-executor', errorResult('fixture error'));
      await notify('GameSwitched', { gameID: 'campaign' });
      await round(5);
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args.CutoffTurn)).toEqual([4]);

      mcp.respondWith('lua-executor', structuredResult({
        Success: true, Result: { mapWidth: 40, mapHeight: 20, mapWrapX: true, mapWrapY: false },
      }));
      await round(10);
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args.CutoffTurn)).toEqual([4, 9]);
      // Without geometry the map does not wrap, so the edge cities are 39 tiles apart; with it they are neighbours.
      expect(check.mock.calls.map(([input]) => distanceSeen(input))).toEqual([39, 1]);

      // Once read, the geometry is kept: a later failed read does not take the wrap away.
      mcp.respondWith('lua-executor', errorResult('fixture error'));
      await round(15);
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args.CutoffTurn)).toEqual([4, 9, 14]);
      expect(check.mock.calls.map(([input]) => distanceSeen(input))).toEqual([39, 1, 1]);
    });

    it('should finish each check before starting the next and announce saved issues together', async () => {
      const first = deferred();
      check.mockImplementation(async input => {
        if (input.receiver.playerId === 0) await first.promise;
        return editorialResult(input, 'published');
      });
      await notify('GameSwitched', { gameID: 'campaign' });
      const pending = round(5);
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
      expect(mcp.calls('save-newspaper-check')).toEqual([]);
      first.resolve();
      await pending;
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args)).toEqual(
        [0, 1].map(playerId => ({
          ExpectedGameID: 'campaign', PlayerID: playerId, CutoffTurn: 4,
          Checkpoint: expect.objectContaining({ lastCheckTurn: 4, reportingThroughTurn: 4 }),
          Issue: {
            IssueID: `paper-${playerId}-4`, Title: createNewspaperIssue().publication.title, ItemCount: 2,
            LeadHeadline: 'Front page report',
            Document: expect.objectContaining({ receiver: expect.objectContaining({ playerId }) }),
          },
        })),
      );
      expect(luaCalls()).toEqual([{
        Name: 'VoxDeorumNewspaperPublished', ExpectedGameID: 'campaign',
        Args: [[0, 1].map(playerId => ({ playerId, cutoffTurn: 4, issueId: `paper-${playerId}-4`, title: createNewspaperIssue().publication.title }))],
      }]);
      expectReaderRegistration();
    });

    it('should announce only the issues that were saved', async () => {
      check.mockImplementation(async input => editorialResult(input, 'published'));
      mcp.onTool('save-newspaper-check', ({ PlayerID }) => PlayerID === 0 ? errorResult('fixture error') : structuredResult({ Saved: true }));
      await notify('GameSwitched', { gameID: 'campaign' });
      await round(5);
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args.PlayerID)).toEqual([0, 1]);
      expect(luaCalls()).toEqual([{
        Name: 'VoxDeorumNewspaperPublished', ExpectedGameID: 'campaign',
        Args: [[{ playerId: 1, cutoffTurn: 4, issueId: 'paper-1-4', title: createNewspaperIssue().publication.title }]],
      }]);
    });

    it('should discard a running result and queued rounds when the game switches', async () => {
      const finishing = deferred();
      check.mockImplementationOnce(async input => {
        await finishing.promise;
        return editorialResult(input, 'published');
      });
      await notify('GameSwitched', { gameID: 'old-game' });
      const oldRound = round(20);
      await vi.waitFor(() => expect(check).toHaveBeenCalledTimes(1));
      const queuedRound = round(21);
      /** Serve the new game's saved checkpoint while the old editorial check is still running. */
      const readCheckpoint = vi.fn(() => checkpoint(60));
      mcp.onTool('get-newspaper-checkpoint', readCheckpoint);
      await notify('GameSwitched', { gameID: 'new-game' });
      expect(readCheckpoint).toHaveBeenCalledWith({ PlayerID: 0 });
      expect(readCheckpoint).toHaveBeenCalledWith({ PlayerID: 1 });
      finishing.resolve();
      await Promise.all([oldRound, queuedRound, round(30)]);
      expect(check).toHaveBeenCalledTimes(1);
      expect(mcp.calls('save-newspaper-check')).toEqual([]);
      expect(luaCalls()).toEqual([]);
    });

    it('should cancel the old check so a due check can start for the new game', async () => {
      mcp.respondWith('get-players', structuredResult({ 0: firstPlayer }));
      const cancelled = deferred();
      checks.run.mockImplementationOnce(async () => {
        await cancelled.promise;
        throw new Error('Cancelled fixture check');
      });
      await notify('GameSwitched', { gameID: 'old-game' });
      checks.close.mockClear().mockImplementationOnce(async () => { cancelled.resolve(); });
      const oldRound = round(5);
      await vi.waitFor(() => expect(checks.run).toHaveBeenCalledTimes(1));

      await notify('GameSwitched', { gameID: 'new-game' });
      await Promise.all([oldRound, round(10)]);
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args)).toEqual([
        expect.objectContaining({ ExpectedGameID: 'new-game', CutoffTurn: 9 }),
      ]);
    });
  });

  describe('lifecycle', () => {
    it('should subscribe without waiting for MCP and stop without disconnecting the shared client', async () => {
      await publisher.stop();
      expect(unsubscribe).toHaveBeenCalled();
      unsubscribe.mockClear();
      mcp.connected = false;
      mcp.connect.mockReturnValueOnce(deferred().promise);
      listener = undefined!;
      publisher.start();
      expect(listener).toBeTypeOf('function');
      await publisher.stop();
      expect(unsubscribe).toHaveBeenCalled();
      expect(mcp.disconnect).not.toHaveBeenCalled();
    });

    it('should wait for the check runner to close before finishing stop', async () => {
      const closed = deferred();
      checks.close.mockReturnValueOnce(closed.promise);
      const stopped = vi.fn();
      const stopping = publisher.stop().then(stopped);

      await Promise.resolve();
      expect(checks.close).toHaveBeenCalledOnce();
      expect(stopped).not.toHaveBeenCalled();
      closed.resolve();
      await stopping;
      expect(stopped).toHaveBeenCalledOnce();
    });
  });
});
