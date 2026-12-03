import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameEventNotification } from '../../../../src/agents/mcp/mcp-client.js';
import { NewspaperApplication } from '../../../../src/newspaper/application.js';
import { createInitialPublicationState } from '../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck, type EditorialCheckInput, type EditorialCheckResult } from '../../../../src/newspaper/editorial/check.js';
import type { NewspaperDelivery, NewspaperExportService } from '../../../../src/newspaper/export/service.js';
import { runLiveCheck } from '../../../../src/newspaper/live/check-job.js';
import { LiveNewspaperPublisher } from '../../../../src/newspaper/live/publisher.js';
import { computeRenderProfileForView } from '../../../../src/newspaper/renderer/layout.js';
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
      args: expect.objectContaining({ Script: expect.stringContaining('LuaEvents.VoxDeorumNewspaperRegister()') }),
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
    it('should check only due majors at the previous turn, using Epic game speed', async () => {
      mcp.respondWith('get-game-settings', structuredResult({
        Success: true, Result: { GameSpeed: 'Epic', MapSize: 'Small', StartEra: 'Ancient', MaxTurns: 750 },
      }));
      mcp.onTool('get-newspaper-evidence', ({ PlayerID, ...fields }) => structuredResult({
        request: { receiverPlayerID: PlayerID, ...fields },
        players: [], comparisons: { players: [], cities: [] }, events: [],
        cities: [0, 1].map(id => ({
          subjectID: id,
          source: { table: 'CityInformations', id, turn: 18, createdAt: 1 },
          access: { level: 'exact', source: 'sight' },
          values: { OwnerID: id, X: id ? 39 : 0, Y: 2 },
        })),
      }));
      mcp.onTool('get-newspaper-checkpoint', ({ PlayerID }) => PlayerID === 0 ? checkpoint(10, 7) : checkpoint(13, 7));
      await notify('GameSwitched', { gameID: 'epic-game' });
      expect(new Set(mcp.calls('get-newspaper-checkpoint').map(({ args }) => args.PlayerID))).toEqual(new Set([0, 1]));
      await round(19, 0);
      await round(18);
      expect(check).not.toHaveBeenCalled();
      await round(19);
      expect(check).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        campaignId: 'epic-game', timelineId: 'live', speedMultiplier: 1.5,
        receiver: { playerId: 0, label: 'Rome', civilizationId: 'Rome' },
        facts: expect.objectContaining({
          turn: 18, previous: 7, receiverId: 0,
          cities: expect.objectContaining({
            1: expect.objectContaining({ current: expect.objectContaining({
              distance: expect.objectContaining({ value: expect.objectContaining({ own: expect.objectContaining({ value: 1 }) }) }),
            }) }),
          }),
        }),
        context: expect.objectContaining({ playerNames: { 0: 'Rome' }, majorPlayerIds: [0] }),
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

    it('should keep checking when geometry is unavailable and cache settings once geometry returns', async () => {
      mcp.respondWith('get-players', structuredResult({ 0: firstPlayer }));
      mcp.respondWith('lua-executor', errorResult('fixture error'));
      await notify('GameSwitched', { gameID: 'campaign' });
      await round(5);
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args.CutoffTurn)).toEqual([4]);
      expect(mcp.calls('lua-executor')).toHaveLength(1);

      mcp.respondWith('lua-executor', structuredResult({
        Success: true, Result: { mapWidth: 40, mapHeight: 20, mapWrapX: true, mapWrapY: false },
      }));
      await round(10);
      expect(mcp.calls('lua-executor')).toHaveLength(2);
      await round(15);
      expect(mcp.calls('lua-executor')).toHaveLength(2);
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
      expect(checks.close).toHaveBeenCalledOnce();
      await Promise.all([oldRound, round(10)]);
      expect(checks.run).toHaveBeenNthCalledWith(2, expect.objectContaining({ gameId: 'new-game' }), expect.any(Object));
      expect(mcp.calls('save-newspaper-check').map(({ args }) => args)).toEqual([
        expect.objectContaining({ ExpectedGameID: 'new-game', CutoffTurn: 9 }),
      ]);
    });
  });

  describe('reader requests', () => {
    const open = { Kind: 'open', PlayerID: 63, Turn: 30, RequestID: 'open-request', PaperID: 1,
      IssueID: 'issue-1', ItemID: 'analysis-item', AsObserver: true };

    /** Return an archived edition whose paper differs from the observer's seat. */
    function foundIssue() {
      const document = createNewspaperIssue();
      document.receiver.playerId = 1;
      mcp.respondWith('get-newspaper-issue', structuredResult({
        PaperID: 1, IssueID: document.issueId, CutoffTurn: document.cutoff.turn, Document: document,
      }));
      return document;
    }

    it('should reply to a pure observer list while warmup is still pending and without rendering an issue', async () => {
      const request = { Kind: 'list', PlayerID: 63, Turn: 30, RequestID: 'list-request', PaperID: 1, AsObserver: true };
      mcp.respondWith('list-newspaper-issues', structuredResult({
        PaperID: 1, Papers: [{ PlayerID: 1, Name: 'Egypt', Own: false }],
        Issues: [{ IssueID: 'report', CutoffTurn: 19, Title: 'News', ItemCount: 2, LeadHeadline: 'Harbor closed' }],
      }));
      const warming = deferred();
      warm.mockReturnValueOnce(warming.promise);
      try {
        await notify('NewspaperRequest', { data: request });
        expect(warm).toHaveBeenCalledOnce();
        expect(render).not.toHaveBeenCalled();
      } finally {
        warming.resolve();
      }
      expect(mcp.calls('list-newspaper-issues')).toContainEqual({
        name: 'list-newspaper-issues', args: { ReaderID: 63, PaperID: 1, AsObserver: true },
      });
      expectReaderRegistration();
      expect(luaCalls()).toEqual([{
        Name: 'VoxDeorumNewspaperList', Args: ['list-request', {
          paperId: 1, papers: [{ playerId: 1, name: 'Egypt', own: false }],
          issues: [{ issueId: 'report', cutoffTurn: 19, title: 'News', itemCount: 2, leadHeadline: 'Harbor closed' }],
        }],
      }]);
    });

    it('should reply to a list tool error using the same request ID', async () => {
      mcp.respondWith('list-newspaper-issues', errorResult('fixture error'));
      await notify('NewspaperRequest', { data: { Kind: 'list', PlayerID: 0, Turn: 30, RequestID: 'failed-list' } });
      expect(mcp.calls('list-newspaper-issues')).toContainEqual({
        name: 'list-newspaper-issues', args: { ReaderID: 0 },
      });
      expect(luaCalls()).toEqual([{ Name: 'VoxDeorumNewspaperList', Args: ['failed-list', { error: expect.any(String) }] }]);
    });

    it('should fetch, prepare with the mod token, then render and deliver the requested paper', async () => {
      const document = foundIssue();
      await notify('GameSwitched', { gameID: 'campaign' });
      await notify('NewspaperRequest', { data: open });
      expect(mcp.calls('get-newspaper-issue')).toContainEqual({
        name: 'get-newspaper-issue', args: { ReaderID: 63, PaperID: 1, IssueID: document.issueId, AsObserver: true },
      });
      expectReaderRegistration();
      expect(render).toHaveBeenCalledExactlyOnceWith(document, expect.any(Function), computeRenderProfileForView(view));
      expect(luaCalls()).toEqual([
        { Name: 'VoxDeorumNewspaperPrepare', ExpectedGameID: 'campaign', Args: ['open-request', 1] },
        { Name: 'VoxDeorumNewspaperDeliver', ExpectedGameID: 'campaign', Args: ['open-request',
          expect.objectContaining({ issue: document, bundle: cached.bundle, assets: expect.any(Object), state: expect.any(Object) })] },
      ]);
    });

    it('should send OpenFailed to the original request if MCP refuses the fetch', async () => {
      mcp.respondWith('get-newspaper-issue', errorResult('fixture error'));
      await notify('NewspaperRequest', { data: open });
      expect(render).not.toHaveBeenCalled();
      expect(luaCalls()).toEqual([{ Name: 'VoxDeorumNewspaperOpenFailed', Args: ['open-request', expect.any(String)] }]);
    });

    it('should send OpenFailed instead of delivering when rendering fails after preparation', async () => {
      foundIssue();
      render.mockRejectedValueOnce(new Error('fixture renderer error'));
      await notify('NewspaperRequest', { data: open });
      expect(luaCalls()).toEqual([
        { Name: 'VoxDeorumNewspaperPrepare', Args: ['open-request', 1] },
        { Name: 'VoxDeorumNewspaperOpenFailed', Args: ['open-request', expect.any(String)] },
      ]);
    });

    it('should discard a render that finishes after the game switches', async () => {
      foundIssue();
      await notify('GameSwitched', { gameID: 'old-game' });
      const finishing = deferred();
      render.mockImplementationOnce(async (input, deliver) => {
        await finishing.promise;
        await deliver?.(input as ReturnType<typeof createNewspaperIssue>, cached);
        return cached;
      });
      const pending = notify('NewspaperRequest', { data: open });
      await vi.waitFor(() => expect(render).toHaveBeenCalledOnce());
      await notify('GameSwitched', { gameID: 'new-game' });
      finishing.resolve();
      await pending;
      expect(luaCalls()).toEqual([
        { Name: 'VoxDeorumNewspaperPrepare', ExpectedGameID: 'old-game', Args: ['open-request', 1] },
      ]);
    });
  });

  describe('lifecycle', () => {
    it('should subscribe without waiting for MCP and stop without disconnecting the shared client', async () => {
      await publisher.stop();
      mcp.connected = false;
      mcp.connect.mockReturnValueOnce(deferred().promise);
      publisher.start();
      expect(mcp.onNotification).toHaveBeenCalledTimes(2);
      expect(mcp.connect).toHaveBeenCalledOnce();
      await publisher.stop();
      expect(unsubscribe).toHaveBeenCalledTimes(2);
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
