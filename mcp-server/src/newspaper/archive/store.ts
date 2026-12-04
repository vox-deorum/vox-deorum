import type Database from 'better-sqlite3';

export type JsonObject = Record<string, unknown>;

export interface IssueIndex {
  issueId: string;
  cutoffTurn: number;
  title: string;
  itemCount: number;
  leadHeadline: string | null;
}

export interface SavedIssue extends IssueIndex {
  document: JsonObject;
  evidence: JsonObject | null;
}

export interface SavedCheckpoint {
  checkpoint: JsonObject;
  cutoffTurn: number | null;
  revision: number;
  sourceIdentity: string | null;
}

/** A completed check: the new checkpoint and the issue it published, if any. */
export interface NewspaperCheck {
  cutoffTurn: number;
  checkpoint: JsonObject;
  issue?: Omit<SavedIssue, 'cutoffTurn' | 'evidence' | 'leadHeadline'> & { leadHeadline?: string | null };
}

/** A saved run changed elsewhere and must be resumed before another write is accepted. */
export class NewspaperStoreConflictError extends Error {}

/** Create the checkpoint and issue tables, with an evidence column when the backend keeps evidence. */
export function createArchiveTables(db: Database.Database, storesEvidence: boolean): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS NewspaperCheckpoints (
      RunID TEXT NOT NULL, Receiver INTEGER NOT NULL, SourceIdentity TEXT, ParentRunID TEXT,
      CutoffTurn INTEGER, Checkpoint TEXT NOT NULL, Revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (RunID, Receiver)
    );
    CREATE TABLE IF NOT EXISTS NewspaperIssues (
      RunID TEXT NOT NULL, Receiver INTEGER NOT NULL, IssueID TEXT NOT NULL, CutoffTurn INTEGER NOT NULL,
      Title TEXT NOT NULL, ItemCount INTEGER NOT NULL, LeadHeadline TEXT, Document TEXT NOT NULL${storesEvidence ? ', Evidence TEXT' : ''},
      PRIMARY KEY (RunID, Receiver, IssueID), UNIQUE (RunID, Receiver, CutoffTurn),
      FOREIGN KEY (RunID, Receiver) REFERENCES NewspaperCheckpoints(RunID, Receiver)
    );
  `);
  // Older game databases predate the lead headline, so add the column in place.
  const columns = db.prepare('PRAGMA table_info(NewspaperIssues)').all() as { name: string }[];
  if (!columns.some(column => column.name === 'LeadHeadline')) {
    db.exec('ALTER TABLE NewspaperIssues ADD COLUMN LeadHeadline TEXT');
  }
}

/** Read an opaque object without depending on its publication schema. */
export function readJson(value: string): JsonObject {
  return JSON.parse(value);
}

/** Read checkpoints and issues shared by the live and replay archives. Each backend owns its own write rules. */
export abstract class NewspaperStore {
  /** Keep the connection and whether its issue table has an evidence column. */
  protected constructor(protected readonly db: Database.Database, private readonly storesEvidence: boolean) {}

  /** Read the last checkpoint and the cutoff of its published or skipped check. */
  checkpoint(runId: string, receiver: number): SavedCheckpoint | undefined {
    const row = this.db.prepare(`SELECT Checkpoint AS checkpoint, CutoffTurn AS cutoffTurn,
      Revision AS revision, SourceIdentity AS sourceIdentity FROM NewspaperCheckpoints WHERE RunID = ? AND Receiver = ?`)
      .get(runId, receiver) as (Omit<SavedCheckpoint, 'checkpoint'> & { checkpoint: string }) | undefined;
    return row && { ...row, checkpoint: readJson(row.checkpoint) };
  }

  /** List issue metadata in cutoff order, optionally hiding cutoffs at or after the current turn. */
  list(runId: string, receiver: number, beforeTurn?: number): IssueIndex[] {
    return this.db.prepare(`SELECT IssueID AS issueId, CutoffTurn AS cutoffTurn, Title AS title, ItemCount AS itemCount,
      LeadHeadline AS leadHeadline
      FROM NewspaperIssues WHERE RunID = ? AND Receiver = ? ${beforeTurn === undefined ? 'ORDER BY CutoffTurn' : 'AND CutoffTurn < ? ORDER BY CutoffTurn DESC'}`)
      .all(runId, receiver, ...(beforeTurn === undefined ? [] : [beforeTurn])) as IssueIndex[];
  }

  /** Fetch a single edition, optionally requiring a cutoff before the current turn. */
  get(runId: string, receiver: number, issueId: string, beforeTurn?: number): SavedIssue | undefined {
    const row = this.db.prepare(`SELECT IssueID AS issueId, CutoffTurn AS cutoffTurn, Title AS title, ItemCount AS itemCount,
      LeadHeadline AS leadHeadline, Document AS document, ${this.storesEvidence ? 'Evidence' : 'NULL'} AS evidence
      FROM NewspaperIssues WHERE RunID = ? AND Receiver = ? AND IssueID = ?
      ${beforeTurn === undefined ? '' : 'AND CutoffTurn < ?'}`)
      .get(runId, receiver, issueId, ...(beforeTurn === undefined ? [] : [beforeTurn])) as (IssueIndex & { document: string; evidence: string | null }) | undefined;
    return row && { ...row, document: readJson(row.document), evidence: row.evidence === null ? null : readJson(row.evidence) };
  }

  /** Insert a new edition inside the caller's transaction, refusing a duplicate cutoff or issue ID. */
  protected insertIssue(runId: string, receiver: number, cutoffTurn: number, issue: NonNullable<NewspaperCheck['issue']>, evidence?: JsonObject): void {
    const result = this.db.prepare(`INSERT INTO NewspaperIssues (RunID, Receiver, IssueID, CutoffTurn, Title,
      ItemCount, LeadHeadline, Document${this.storesEvidence ? ', Evidence' : ''})
      VALUES (?, ?, ?, ?, ?, ?, ?, ?${this.storesEvidence ? ', ?' : ''}) ON CONFLICT DO NOTHING`)
      .run(runId, receiver, issue.issueId, cutoffTurn, issue.title, issue.itemCount, issue.leadHeadline ?? null, JSON.stringify(issue.document),
        ...(this.storesEvidence ? [evidence === undefined ? null : JSON.stringify(evidence)] : []));
    if (!result.changes) throw new NewspaperStoreConflictError('An issue already exists for this receiver and cutoff or issue ID.');
  }
}
