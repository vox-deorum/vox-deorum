/** Read saved issues from a game recording or from the papers built out of one. Both files share these tables. */
import type Database from 'better-sqlite3';
import type { NewspaperIssueEntry } from '../../types/api.js';

/** The run that holds the issues published while the game was played. */
export const liveRun = 'live';

/** Whether the file has a table. Games from before the newspaper have none for it. */
function hasTable(db: Database.Database, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/** Receivers of a run that were checked, with the cutoff of their last check, and the run's name. */
export function readChecks(db: Database.Database): { runId: string; playerID: number; cutoffTurn: number | null }[] {
  if (!hasTable(db, 'NewspaperCheckpoints')) return [];
  return db.prepare('SELECT RunID AS runId, Receiver AS playerID, CutoffTurn AS cutoffTurn FROM NewspaperCheckpoints')
    .all() as { runId: string; playerID: number; cutoffTurn: number | null }[];
}

/** List the issues of every paper in a run from before a turn, newest first. */
export function readIssueEntries(db: Database.Database, runId: string, beforeTurn = Infinity): Map<number, NewspaperIssueEntry[]> {
  const papers = new Map<number, NewspaperIssueEntry[]>();
  if (!hasTable(db, 'NewspaperIssues')) return papers;
  // The first recordings with a newspaper did not store headlines.
  const columns = db.prepare('PRAGMA table_info(NewspaperIssues)').all() as { name: string }[];
  const headline = columns.some(({ name }) => name === 'LeadHeadline') ? 'LeadHeadline' : 'NULL';
  const rows = db.prepare(`SELECT Receiver, IssueID, CutoffTurn, Title, ${headline} AS Headline
    FROM NewspaperIssues WHERE RunID = ? ORDER BY CutoffTurn DESC`)
    .all(runId) as { Receiver: number; IssueID: string; CutoffTurn: number; Title: string; Headline: string | null }[];
  for (const { Receiver, IssueID, CutoffTurn, Title, Headline } of rows) {
    if (CutoffTurn >= beforeTurn) continue;
    const entry = { issueId: IssueID, turn: CutoffTurn, title: Title, ...(Headline === null ? {} : { headline: Headline }) };
    const paper = papers.get(Receiver);
    if (paper) paper.push(entry);
    else papers.set(Receiver, [entry]);
  }
  return papers;
}

/** Read one issue as its saved JSON text. */
export function readIssueJson(db: Database.Database, runId: string, playerID: number, issueId: string): string | undefined {
  const row = db.prepare('SELECT Document FROM NewspaperIssues WHERE RunID = ? AND Receiver = ? AND IssueID = ?')
    .get(runId, playerID, issueId) as { Document: string } | undefined;
  return row?.Document;
}
