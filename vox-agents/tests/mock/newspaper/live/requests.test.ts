import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GameEventNotification } from '../../../../src/agents/mcp/mcp-client.js';
import { NewspaperApplication } from '../../../../src/newspaper/application.js';
import type { NewspaperDelivery, NewspaperExportService } from '../../../../src/newspaper/export/service.js';
import { LiveNewspaperPublisher } from '../../../../src/newspaper/live/publisher.js';
import { deferred } from '../../../helpers/deferred.js';
import { errorResult, installMockMcpClient, structuredResult } from '../../../helpers/mock-mcp-client.js';
import { createNewspaperBundle, createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

const view = { width: 1140, height: 558, zoom: 1 };

describe('live newspaper reader requests', () => {
  let mcp: ReturnType<typeof installMockMcpClient>;
  let publisher: LiveNewspaperPublisher;
  let listener: (params: GameEventNotification) => void;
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
      return vi.fn();
    });
    render.mockClear();
    warm.mockClear();
    mcp.respondWith('get-players', structuredResult({ 0: { Civilization: 'Rome', Leader: 'Augustus', IsMajor: true }, 63: 'Barbarians' }));
    mcp.respondWith('get-game-settings', structuredResult({
      Success: true, Result: { GameSpeed: 'Standard', MapSize: 'Small', StartEra: 'Ancient', MaxTurns: 500 },
    }));
    mcp.respondWith('get-newspaper-checkpoint', structuredResult({ LastCheckTurn: null, Checkpoint: null }));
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
    const app = new NewspaperApplication({
      url: () => 'http://localhost:7865',
      createRenderer: async () => ({ cacheRoot: 'cache', service: { exportIssue: render, warm } as unknown as NewspaperExportService }),
    });
    publisher = new LiveNewspaperPublisher(app, { run: vi.fn(), close: vi.fn(async () => {}) });
    publisher.start();
  });

  afterEach(() => publisher.stop());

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

  it('registers during the archive lookup and drops the pending reply on a game switch', async () => {
    const lookup = deferred();
    mcp.onTool('list-newspaper-issues', async () => {
      await lookup.promise;
      return structuredResult({ PaperID: null, Papers: [], Issues: [] });
    });
    const pending = notify('NewspaperRequest', { data: { Kind: 'list', PlayerID: 0, Turn: 30, RequestID: 'pending' } });
    try {
      await vi.waitFor(expectReaderRegistration);
      expect(luaCalls()).toEqual([]);
      await notify('GameSwitched', { gameID: 'new-game' });
    } finally {
      lookup.resolve();
      await pending;
    }
    expect(luaCalls()).toEqual([]);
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
    expect(render).toHaveBeenCalledExactlyOnceWith(document, expect.any(Function), expect.anything());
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
