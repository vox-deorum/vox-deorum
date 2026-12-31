import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LuaFunction } from '../../src/bridge/lua-function.js';
import { BridgeManager } from '../../src/bridge/manager.js';
import { MaxMajorCivs } from '../../src/knowledge/schema/base.js';
import { KnowledgeStore } from '../../src/knowledge/store.js';
import { gameDatabase, knowledgeManager } from '../../src/server.js';
import { getTools } from '../../src/tools/index.js';
import { city, event, summary } from '../fixtures/newspaper-seeds.js';
import { seedPlayer, setupStore } from '../mock/helpers.js';
import { connectNotificationClient, connectToolClient, type ToolClient } from '../mock/tool-client.js';

let store: KnowledgeStore;
let client: ToolClient;
let currentTurn: number;
let currentGameId: string;

/** Set the loaded game's alive flags independently of recorded snapshots. */
function setLivingMajors(majors: number[]) {
  const result = Array.from({ length: MaxMajorCivs }, (_, id) => majors.includes(id));
  vi.mocked(BridgeManager.prototype.executeLuaScript).mockResolvedValue({ success: true, result });
}

/** Insert reader 2's dated access, with a conflicting aggregate to distinguish it from the diplomat roster. */
async function recordAccess(id: number, turn: number, points: number, master: boolean, isLatest = 0) {
  await summary(store.getDatabase(), id, 2, turn, 0, {
    IsLatest: isLatest, Player2: 2, DiplomatPoints: { Player0: 900 },
    Spies: { Agent: { Role: 'Diplomat', State: 'Schmoozing', Location: 'Capital (Civ0)', Network: points } },
    Relationships: { Civ1: [master ? 'Our Vassal (Capitulated)' : 'Our Master (Capitulated)'] },
  });
}

/** Build an issue with an opaque document for the live save tool. */
function issueAt(cutoff: number) {
  return { IssueID: `issue-${cutoff}`, Title: `Edition ${cutoff}`, ItemCount: 1, LeadHeadline: `Headline ${cutoff}`,
    Document: { nested: { values: ['example', false, { someValue: 7 }] } } };
}

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  vi.spyOn(BridgeManager.prototype, 'executeLuaScript').mockResolvedValue({ success: false });
  store = await setupStore(30);
  currentTurn = 30;
  currentGameId = 'test';
  vi.spyOn(knowledgeManager, 'getTurn').mockImplementation(() => currentTurn);
  vi.spyOn(knowledgeManager, 'getGameId').mockImplementation(() => currentGameId);
  setLivingMajors([0, 1, 2, 3]);
  for (const id of [0, 1, 2, 3, 22]) await seedPlayer(store, id, { isMajor: id === 22 ? 0 : 1 });
  const tools = getTools();
  client = await connectToolClient(tools.listNewspaperIssues, tools.getNewspaperIssue, tools.getNewspaperCheckpoint, tools.saveNewspaperCheck);
});

afterEach(async () => {
  await client.close();
  await store.close();
  vi.restoreAllMocks();
});

describe('live newspaper publication', () => {
  it('uses the dated roster and readable capital for both list and fetch, granting access at 800 points', async () => {
    const db = store.getDatabase();
    await summary(db, 1, 0, 28, 0, { Player2: 1 });
    await city(db, 1, 28, { Owner: 'Civ0', Name: 'Capital', IsCapital: 1, Player2: 1 });
    await recordAccess(2, 29, 799, false, 1);
    await recordAccess(3, 31, 900, true, 1);
    const issue = issueAt(20);
    await client.call({ ExpectedGameID: 'test', PlayerID: 0, CutoffTurn: 20, Checkpoint: {}, Issue: issue }, 'save-newspaper-check');
    const request = { ReaderID: 2, PaperID: 0 };
    const fetch = { ...request, IssueID: issue.IssueID };
    expect(await client.call(request)).toEqual({ Papers: [{ PlayerID: 2, Name: 'Civ2', Own: true }], PaperID: 2, Issues: [] });
    await expect(client.call(fetch, 'get-newspaper-issue')).rejects.toThrow();

    await recordAccess(4, 30, 800, true);
    expect(await client.call(request)).toEqual({
      Papers: [{ PlayerID: 2, Name: 'Civ2', Own: true }, { PlayerID: 0, Name: 'Civ0', Own: false }, { PlayerID: 1, Name: 'Civ1', Own: false }],
      PaperID: 0, Issues: [{ IssueID: issue.IssueID, CutoffTurn: 20, Title: issue.Title, ItemCount: 1, LeadHeadline: issue.LeadHeadline }],
    });
    expect(await client.call(fetch, 'get-newspaper-issue')).toEqual({ PaperID: 0, IssueID: issue.IssueID, CutoffTurn: 20, Document: issue.Document });
    expect((await client.call({ ReaderID: 2, PaperID: 1 })).PaperID).toBe(1);
    expect((await client.call({ ReaderID: 2, PaperID: 3 })).PaperID).toBe(2);

    await event(db, 31000001, 31, 'CityCaptureComplete', { NewOwnerID: 3, CityX: 0, CityY: 4 });
    currentTurn = 31;
    await expect(client.call(fetch, 'get-newspaper-issue')).rejects.toThrow();
    expect((await client.call({ ReaderID: 2, PaperID: 1 })).PaperID).toBe(1);

    await recordAccess(5, 31, 900, false);
    expect((await client.call({ ReaderID: 2, PaperID: 1 })).PaperID).toBe(2);
  });

  it('offers a vassal paper without diplomats until the latest reader summary revokes access', async () => {
    const db = store.getDatabase();
    const vassal = { Relationships: { Civ1: ['Our Vassal (Voluntary)'] } };
    await summary(db, 1, 2, 30, 0, { Player2: 2, ...vassal });
    const request = { ReaderID: 2, PaperID: 1 };
    expect((await client.call(request)).PaperID).toBe(1);
    await summary(db, 2, 2, 30, 0, { Player2: 1, ...vassal });
    expect((await client.call(request)).PaperID).toBe(2);
  });

  it('offers a pure observer the living majors of the loaded save despite later recorded summaries', async () => {
    await seedPlayer(store, 21);
    currentTurn = 40;
    await summary(store.getDatabase(), 1, 1, 40, 1);
    setLivingMajors([0, 1, 2]);
    const request = { ReaderID: 63, AsObserver: true, PaperID: 1 };
    expect((await client.call(request)).PaperID).toBe(1);
    currentTurn = 30;
    setLivingMajors([0, 2, 3, 21]);
    const loaded = {
      Papers: [0, 2, 3, 21].map(PlayerID => ({ PlayerID, Name: `Civ${PlayerID}`, Own: false })), PaperID: 0, Issues: [],
    };
    expect(await client.call(request)).toEqual(loaded);
    currentTurn = 41;
    expect(await client.call(request)).toEqual(loaded);
    expect(await client.call({ ReaderID: 63 })).toEqual({ Papers: [], PaperID: null, Issues: [] });
    await expect(client.call({ ReaderID: 63, AsObserver: false })).rejects.toThrow();
  });

  it('rejects an archive read if the active game changes while reading the roster', async () => {
    const roster = Promise.withResolvers<{ success: true; result: boolean[] }>();
    const read = vi.mocked(BridgeManager.prototype.executeLuaScript).mockReturnValueOnce(roster.promise);
    const list = client.call({ ReaderID: 2 }).catch(error => error);
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalled());
      vi.spyOn(knowledgeManager, 'getStore').mockReturnValue(new KnowledgeStore());
    } finally {
      roster.resolve({ success: true, result: Array.from({ length: MaxMajorCivs }, (_, id) => id === 2) });
      await list;
    }
    expect(await list).toBeInstanceOf(Error);
  });

  it('hides the current turn and later issues after a rewind while preserving the publisher checkpoint', async () => {
    for (const turn of [10, 29, 30, 60]) {
      await client.call({ ExpectedGameID: 'test', PlayerID: 2, CutoffTurn: turn, Checkpoint: { savedAt: turn }, Issue: issueAt(turn) }, 'save-newspaper-check');
    }
    currentTurn = 30;
    expect((await client.call({ ReaderID: 2 })).Issues.map((issue: { CutoffTurn: number }) => issue.CutoffTurn)).toEqual([29, 10]);
    for (const turn of [30, 60, 99]) {
      await expect(client.call({ ReaderID: 2, PaperID: 2, IssueID: issueAt(turn).IssueID }, 'get-newspaper-issue')).rejects.toThrow();
    }
    expect(await client.call({ PlayerID: 2 }, 'get-newspaper-checkpoint')).toEqual({ Checkpoint: { savedAt: 60 }, LastCheckTurn: 60 });
    currentTurn = 61;
    expect((await client.call({ ReaderID: 2 })).Issues.map((issue: { CutoffTurn: number }) => issue.CutoffTurn)).toEqual([60, 30, 29, 10]);
  });

  it('rejects duplicate issues without updating the checkpoint, which also survives a skipped check', async () => {
    const player = { PlayerID: 2 };
    const checkpoint = { privateState: { notes: [null, 'retained', { a: false }] } };
    const first = { ...player, ExpectedGameID: 'test', CutoffTurn: 24, Checkpoint: checkpoint, Issue: issueAt(24) };
    expect(await client.call(player, 'get-newspaper-checkpoint')).toEqual({ Checkpoint: null, LastCheckTurn: null });
    expect(await client.call(first, 'save-newspaper-check')).toEqual({ Saved: true });
    await expect(client.call({ ...first, CutoffTurn: 25, Checkpoint: {} }, 'save-newspaper-check')).rejects.toThrow();
    expect(await client.call(player, 'get-newspaper-checkpoint')).toEqual({ Checkpoint: checkpoint, LastCheckTurn: 24 });
    await client.call({ ...player, ExpectedGameID: 'test', CutoffTurn: 29, Checkpoint: { quiet: true } }, 'save-newspaper-check');
    expect(await client.call(player, 'get-newspaper-checkpoint')).toEqual({ Checkpoint: { quiet: true }, LastCheckTurn: 29 });
    expect((await client.call({ ReaderID: 2 })).Issues).toHaveLength(1);

    // Player and paper IDs outside the major slots 0 to 21 fail input validation on that field, before any archive read.
    expect(await client.call({ ReaderID: 2, PaperID: 2, IssueID: first.Issue.IssueID }, 'get-newspaper-issue'))
      .toEqual({ PaperID: 2, IssueID: 'issue-24', CutoffTurn: 24, Document: first.Issue.Document });
    for (const [input, tool, field] of [
      [{ PlayerID: 22 }, 'get-newspaper-checkpoint', 'PlayerID'],
      [{ ...first, PlayerID: 22, CutoffTurn: 30, Issue: issueAt(30) }, 'save-newspaper-check', 'PlayerID'],
      [{ ReaderID: 2, PaperID: 22 }, 'list-newspaper-issues', 'PaperID'],
      [{ ReaderID: 2, PaperID: 22, IssueID: first.Issue.IssueID }, 'get-newspaper-issue', 'PaperID'],
    ] as const) {
      await expect(client.call(input, tool), tool).rejects.toThrow(new RegExp(`Input validation error: .* at ${field}$`));
    }
  });

  it('requires the game ID and checks it when the queued write runs, leaving the archive untouched after a switch', async () => {
    const player = { PlayerID: 2 };
    const stored = { ...player, ExpectedGameID: 'test', CutoffTurn: 20, Checkpoint: { savedAt: 20 }, Issue: issueAt(20) };
    const stale = { ...player, CutoffTurn: 25, Checkpoint: { savedAt: 25 }, Issue: issueAt(25) };
    await client.call(stored, 'save-newspaper-check');
    await expect(client.call(stale, 'save-newspaper-check')).rejects.toThrow();

    const release = Promise.withResolvers<void>();
    const blocker = store.runNewspaperWrite(() => release.promise);
    const queued = vi.spyOn(store, 'runNewspaperWrite');
    const save = client.call({ ...stale, ExpectedGameID: 'test' }, 'save-newspaper-check').catch(error => error);
    try {
      await vi.waitFor(() => expect(queued).toHaveBeenCalledOnce());
      expect(await client.call(player, 'get-newspaper-checkpoint')).toEqual({ Checkpoint: stored.Checkpoint, LastCheckTurn: 20 });
      expect((await client.call({ ReaderID: 2 })).Issues).toMatchObject([{ IssueID: stored.Issue.IssueID }]);
      expect(await client.call({ ReaderID: 2, PaperID: 2, IssueID: stored.Issue.IssueID }, 'get-newspaper-issue'))
        .toMatchObject({ Document: stored.Issue.Document });
      currentGameId = 'next-game';
    } finally {
      release.resolve();
      await blocker;
      await save;
    }
    expect(await save).toBeInstanceOf(Error);
    expect(await client.call(player, 'get-newspaper-checkpoint')).toEqual({ Checkpoint: stored.Checkpoint, LastCheckTurn: 20 });
    expect((await client.call({ ReaderID: 2 })).Issues).toMatchObject([{ IssueID: stored.Issue.IssueID }]);
    await expect(client.call({ ReaderID: 2, PaperID: 2, IssueID: stale.Issue.IssueID }, 'get-newspaper-issue')).rejects.toThrow();
  });
});

describe('the in-game newspaper request', () => {
  it('forwards list and open requests through MCP, rejecting an open request without a target', async () => {
    vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async payload => payload);
    const listener = await connectNotificationClient();
    try {
      const list = { PlayerID: 63, Turn: 30, RequestID: 'list-1', Kind: 'list', AsObserver: true };
      const open = { PlayerID: 2, Turn: 30, RequestID: 'open-1', Kind: 'open', PaperID: 0, IssueID: 'edition', ItemID: 'article' };
      await store.handleGameEvent(30000001, 'NewspaperRequest', { ...open, IssueID: undefined });
      await store.handleGameEvent(30000002, 'NewspaperRequest', list);
      await store.handleGameEvent(30000003, 'NewspaperRequest', open);
      // Events stored without a game connection have no timeline
      expect(listener.notifications.map(notice => ({ event: notice.event, data: notice.data }))).toEqual([
        { event: 'NewspaperRequest', data: { ...list, Timeline: null } },
        { event: 'NewspaperRequest', data: { ...open, Timeline: null } },
      ]);
    } finally {
      await listener.close();
    }
  });
});
