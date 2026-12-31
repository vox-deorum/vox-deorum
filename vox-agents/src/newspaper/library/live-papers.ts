/** Read the papers of the running game through the MCP tools the in-game reader uses. */
import type { GameNewspapersResponse, NewspaperIssueEntry, NewspaperIssuesResponse, NewspaperPaper } from '../../types/api.js';
import { readPlayers, unmetMajorEntry } from '../../web/loaded-game.js';
import type { IssueDocument } from '../contracts/issue.js';
import { liveIssueListSchema } from '../live/contracts.js';
import { callLiveTool, fetchLiveIssue } from '../live/requests.js';
import { issueMissing, paperHidden, paperMissing } from './error.js';

/** The running game and the civilization the person plays in it, if any. */
export interface LiveGameView {
  gameID: string;
  turn: number;
  seat?: number;
}

/** Read as the person's civilization. Someone who only watches, or asked for a spoiler, reads as an observer. */
function readerArgs(seat: number | undefined, reveal = false): Record<string, unknown> {
  return seat === undefined || reveal ? { ReaderID: seat ?? -1, AsObserver: true } : { ReaderID: seat };
}

/** List what a reader may open, with the issues of one paper. MCP selects another paper when that one is closed to them. */
async function listIssues(reader: Record<string, unknown>, playerID?: number) {
  const { Papers, PaperID, Issues } = liveIssueListSchema.parse(
    await callLiveTool('list-newspaper-issues', { ...reader, ...(playerID === undefined ? {} : { PaperID: playerID }) }),
  );
  return {
    papers: Papers,
    paperID: PaperID,
    issues: Issues.map(({ IssueID, CutoffTurn, Title, LeadHeadline }): NewspaperIssueEntry => ({
      issueId: IssueID, turn: CutoffTurn, title: Title, ...(LeadHeadline === null ? {} : { headline: LeadHeadline }),
    })),
  };
}

/** List the papers of the living civilizations, leaving out what the person may not know yet. */
export async function readLivePapers({ gameID, turn, seat }: LiveGameView): Promise<GameNewspapersResponse> {
  const reader = readerArgs(seat);
  const [players, first] = await Promise.all([readPlayers(seat), listIssues(reader)]);
  const readable = new Map(first.papers.map(paper => [paper.PlayerID, paper]));
  const latest = new Map<number, NewspaperIssueEntry | undefined>();
  await Promise.all([...readable.keys()].map(async id => {
    const { paperID, issues } = id === first.paperID ? first : await listIssues(reader, id);
    if (paperID === id) latest.set(id, issues[0]);
  }));

  const papers: NewspaperPaper[] = [];
  for (const [key, data] of Object.entries(players)) {
    const playerID = Number(key);
    const own = playerID === seat;
    const known = typeof data === 'object' && data.IsMajor === true;
    // A defeated civilization has no entry of its own, but the person can still read their own paper.
    if (!known && data !== unmetMajorEntry && !own) continue;
    const met = known || own;
    const name = known ? data.Civilization : own ? readable.get(playerID)?.Name : undefined;
    const issue = met ? latest.get(playerID) : undefined;
    papers.push({
      playerID, met, readable: met && latest.has(playerID),
      ...(name === undefined ? {} : { name }), ...(issue ? { latest: issue } : {}),
    });
  }
  papers.sort((a, b) => Number(b.playerID === seat) - Number(a.playerID === seat) || a.playerID - b.playerID);
  return { gameID, turn, ...(seat === undefined ? {} : { you: seat }), papers };
}

/** List one paper's issues, newest first. A paper closed to the person opens only when they ask to see it anyway. */
export async function readLiveIssues({ gameID, seat }: LiveGameView, playerID: number, reveal: boolean): Promise<NewspaperIssuesResponse> {
  const { papers, paperID, issues } = await listIssues(readerArgs(seat, reveal && playerID !== seat), playerID);
  const paper = papers.find(({ PlayerID }) => PlayerID === playerID);
  if (!paper || paperID !== playerID) throw reveal || seat === undefined ? paperMissing() : paperHidden();
  return { gameID, playerID, name: paper.Name, issues };
}

/** Open one issue under the same rules as the paper's list. */
export async function readLiveIssue(game: LiveGameView, playerID: number, issueId: string, reveal: boolean): Promise<IssueDocument> {
  const { issues } = await readLiveIssues(game, playerID, reveal);
  if (!issues.some(issue => issue.issueId === issueId)) throw issueMissing();
  return fetchLiveIssue(readerArgs(game.seat, reveal && playerID !== game.seat), playerID, issueId);
}
