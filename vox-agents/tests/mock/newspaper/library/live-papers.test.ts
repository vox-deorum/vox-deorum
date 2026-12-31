/** The Newspaper page's view of the running game, over the MCP tools the in-game reader uses. */
import express from 'express';
import request from 'supertest';
import { testServer } from '../../../../../scripts/tests/loopback-server.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionRegistry } from '../../../../src/agents/runtime/session-registry.js';
import { mountLibraryRoutes } from '../../../../src/newspaper/library/http.js';
import type { PastNewspapers } from '../../../../src/newspaper/library/past-papers.js';
import { errorResult, installMockMcpClient, structuredResult } from '../../../helpers/mock-mcp-client.js';
import { createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

const app = express();
mountLibraryRoutes(app, () => undefined as unknown as PastNewspapers);
const server = testServer(app);

const names = ['Greece', 'China', 'Brazil', 'Poland'];
const issueID = (playerID: number, turn: number) => `game-1/live/receiver/${playerID}/issue/${turn}`;

describe('the running game\'s newspapers', () => {
  let mcp: ReturnType<typeof installMockMcpClient>;
  let session: { switching: boolean; gameID: string };
  /** Papers that player 0 may read. */
  let open: number[];

  /** Play game-1 from the given seat. */
  function play(seat: number | undefined): void {
    session = { switching: false, gameID: 'game-1' };
    vi.spyOn(sessionRegistry, 'getActive').mockReturnValue(Object.assign(session, {
      getStatus: () => ({ gameID: session.gameID, turn: 124 }), getPersonSeat: () => seat,
    }) as never);
  }
  const get = (url = '') => request(server).get(`/api/newspaper/game${url}`);

  beforeEach(() => {
    mcp = installMockMcpClient();
    open = [0, 2];
    play(0);
    // Greece has met China and Brazil, and has a diplomat in Brazil. Poland is unmet.
    mcp.onTool('get-players', ({ PlayerID }) => structuredResult({
      _Turn: 123,
      ...Object.fromEntries(names.map((Civilization, id) => [id, PlayerID === 0 && id === 3
        ? 'Unmet Major Civilization' : { IsMajor: true, Civilization, Leader: `Leader of ${Civilization}` }])),
      4: 'Defeated Major Civilization Siam',
      22: { IsMajor: false, Civilization: 'Zurich', Leader: 'City State' },
      63: 'Barbarians',
    }));
    // Like MCP, fall back to the first paper when the wanted one is closed to the reader.
    mcp.onTool('list-newspaper-issues', ({ ReaderID, AsObserver, PaperID }) => {
      const ids = AsObserver ? [0, 1, 2, 3] : open;
      const selected = ids.includes(PaperID as number) ? PaperID as number : ids[0];
      return structuredResult({
        Papers: ids.map(id => ({ PlayerID: id, Name: names[id], Own: !AsObserver && id === ReaderID })),
        PaperID: selected,
        Issues: [119, 111].map(turn => ({
          IssueID: issueID(selected, turn), CutoffTurn: turn, Title: `${names[selected]} News`, ItemCount: 3,
          LeadHeadline: turn === 111 ? null : `Secret of ${names[selected]}`,
        })),
      });
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('shows the person\'s own paper first and nothing they may not know', async () => {
    const res = await get().expect(200);
    /** The latest issue of a paper. */
    const latest = (id: number) => ({ issueId: issueID(id, 119), turn: 119, title: `${names[id]} News`, headline: `Secret of ${names[id]}` });
    expect(res.body).toEqual({
      gameID: 'game-1', turn: 124, you: 0,
      papers: [
        { playerID: 0, met: true, readable: true, name: 'Greece', latest: latest(0) },
        { playerID: 1, met: true, readable: false, name: 'China' },
        { playerID: 2, met: true, readable: true, name: 'Brazil', latest: latest(2) },
        { playerID: 3, met: false, readable: false },
      ],
    });
    expect(res.text).not.toMatch(/Poland|Secret of China|Siam/);
  });

  it('keeps the person\'s own paper first in a later seat, even before its first issue', async () => {
    play(2);
    open = [2];
    mcp.onTool('list-newspaper-issues', () => structuredResult({
      Papers: [{ PlayerID: 2, Name: 'Brazil', Own: true }], PaperID: 2, Issues: [],
    }));
    const { papers, you } = (await get().expect(200)).body;
    expect(you).toBe(2);
    expect(papers[0]).toEqual({ playerID: 2, met: true, readable: true, name: 'Brazil' });
  });

  it('shows every paper to someone who only watches', async () => {
    play(undefined);
    const res = await get().expect(200);
    expect(res.body).not.toHaveProperty('you');
    expect(res.body.papers.map((paper: { name: string; readable: boolean; latest: { headline: string } }) =>
      [paper.name, paper.readable, paper.latest.headline])).toEqual(names.map(name => [name, true, `Secret of ${name}`]));
    await get('/papers/3').expect(200);
  });

  it('opens a closed paper only when the person asks to see it anyway', async () => {
    for (const id of [1, 3]) {
      const refused = await get(`/papers/${id}`).expect(403);
      expect(refused.text).not.toMatch(/China|Poland|Greece/);
    }
    const res = await get('/papers/3?reveal=true').expect(200);
    expect(res.body).toEqual({
      gameID: 'game-1', playerID: 3, name: 'Poland', issues: [
        { issueId: issueID(3, 119), turn: 119, title: 'Poland News', headline: 'Secret of Poland' },
        { issueId: issueID(3, 111), turn: 111, title: 'Poland News' },
      ],
    });
    await get('/papers/9?reveal=true').expect(404);
    await get('/papers/none').expect(400);
  });

  it('returns the bare issue, whose ID has slashes, under the same rules', async () => {
    /** The saved document of a paper's turn 119 issue. */
    const document = (id: number) => {
      const issue = createNewspaperIssue();
      return { ...issue, issueId: issueID(id, 119), receiver: { ...issue.receiver, playerId: id }, cutoff: { ...issue.cutoff, turn: 119 } };
    };
    mcp.onTool('get-newspaper-issue', ({ PaperID, IssueID }) => structuredResult({
      PaperID, IssueID, CutoffTurn: 119, Document: document(PaperID as number),
    }));
    const path = (id: number, turn = 119) => `/papers/${id}/issues/${encodeURIComponent(issueID(id, turn))}`;
    expect((await get(path(2)).expect(200)).body).toEqual(JSON.parse(JSON.stringify(document(2))));
    await get(path(1)).expect(403);
    expect(mcp.calls('get-newspaper-issue')).toHaveLength(1);
    await get(`${path(1)}?reveal=true`).expect(200);
    await get(path(2, 5)).expect(404);

    mcp.onTool('get-newspaper-issue', ({ PaperID, IssueID }) => structuredResult({
      PaperID, IssueID, CutoffTurn: 119, Document: document(3),
    }));
    expect((await get(path(2)).expect(500)).text).not.toContain(document(3).publication.title);
  });

  it('refuses a page that still shows another game', async () => {
    const res = await get('/papers/0?gameID=game-0').expect(409);
    expect(res.body).toEqual({ error: expect.any(String) });
    expect(mcp.callLog).toEqual([]);
    await get('/papers/0?gameID=game-1').expect(200);
  });

  it('answers 404 without a game, and 409 while one opens or gives way to another', async () => {
    session.switching = true;
    await get().expect(409);
    session.switching = false;
    mcp.onTool('get-players', () => {
      session.gameID = 'game-2';
      return structuredResult({ _Turn: 3, 0: { IsMajor: true, Civilization: 'Persia', Leader: 'Darius' } });
    });
    expect((await get().expect(409)).text).not.toContain('Persia');
    play(0);
    mcp.onTool('get-players', () => {
      // The session ends without learning of another game.
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue(undefined);
      return structuredResult({ _Turn: 3 });
    });
    await get().expect(409);
    await get().expect(404);
    await get('/papers/0').expect(404);
  });

  it('reports a failed read', async () => {
    mcp.respondWith('list-newspaper-issues', errorResult('The game does not answer.'));
    expect((await get('/papers/0').expect(500)).body.error).toContain('The game does not answer.');
  });
});
