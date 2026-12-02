import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

/** Version of the standalone replay file. Live game files keep their own schema. */
export const newspaperReplaySchemaVersion = 10;

type JsonObject = Record<string, unknown>;

interface IssueIndex {
  issueId: string;
  cutoffTurn: number;
  title: string;
  itemCount: number;
}

interface SavedIssue extends IssueIndex {
  document: JsonObject;
  evidence: JsonObject | null;
}

interface SavedCheckpoint {
  checkpoint: JsonObject;
  cutoffTurn: number | null;
  revision: number;
  sourceIdentity: string | null;
}

interface LiveCheck {
  cutoffTurn: number;
  checkpoint: JsonObject;
  issue?: Omit<SavedIssue, 'cutoffTurn' | 'evidence'>;
}

interface ReplayCheck extends LiveCheck {
  issue?: Omit<SavedIssue, 'cutoffTurn' | 'evidence'> & { evidence?: JsonObject };
  coverage?: JsonObject;
}

/** A saved run changed elsewhere and must be resumed before another write is accepted. */
export class NewspaperStoreConflictError extends Error {}

/** Initialize the archive tables, with evidence and coverage storage only for replay. */
function createTables(db: Database.Database, replay: boolean): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS NewspaperCheckpoints (
      RunID TEXT NOT NULL, Receiver INTEGER NOT NULL, SourceIdentity TEXT, ParentRunID TEXT,
      CutoffTurn INTEGER, Checkpoint TEXT NOT NULL, Revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (RunID, Receiver)
    );
    CREATE TABLE IF NOT EXISTS NewspaperIssues (
      RunID TEXT NOT NULL, Receiver INTEGER NOT NULL, IssueID TEXT NOT NULL, CutoffTurn INTEGER NOT NULL,
      Title TEXT NOT NULL, ItemCount INTEGER NOT NULL, Document TEXT NOT NULL${replay ? ', Evidence TEXT' : ''},
      PRIMARY KEY (RunID, Receiver, IssueID), UNIQUE (RunID, Receiver, CutoffTurn),
      FOREIGN KEY (RunID, Receiver) REFERENCES NewspaperCheckpoints(RunID, Receiver)
    );
  `);
  if (replay) db.exec(`
    CREATE TABLE IF NOT EXISTS NewspaperCoverage (
      RunID TEXT NOT NULL, Receiver INTEGER NOT NULL, CutoffTurn INTEGER NOT NULL, Coverage TEXT NOT NULL,
      PRIMARY KEY (RunID, Receiver, CutoffTurn),
      FOREIGN KEY (RunID, Receiver) REFERENCES NewspaperCheckpoints(RunID, Receiver)
    );
  `);
}

/** Read an opaque object without depending on its publication schema. */
function readJson(value: string): JsonObject {
  return JSON.parse(value);
}

/** Persist editions and check results on a caller-owned SQLite connection. */
export class NewspaperStore {
  /** Attach newspaper storage to the active game's SQLite connection. */
  static forGame(db: Database.Database): NewspaperStore {
    db.transaction(() => createTables(db, false)).immediate();
    return new NewspaperStore(db, false);
  }

  /** Open a separate replay output, rejecting old or unrelated databases without changing them. */
  static openReplay(filename: string): NewspaperStore {
    mkdirSync(path.dirname(filename), { recursive: true });
    const db = new Database(filename);
    try {
      db.pragma('foreign_keys = ON');
      db.transaction(() => {
        const version = Number(db.pragma('user_version', { simple: true }));
        if (version !== 0 && version !== newspaperReplaySchemaVersion) {
          throw new Error('This newspaper output uses an unsupported version. Choose another output path.');
        }
        const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
        if (version === 0 ? tables.length > 0 : !['NewspaperCheckpoints', 'NewspaperIssues'].every(name => tables.some(table => table.name === name))) {
          throw new Error('The output path contains a different database.');
        }
        createTables(db, true);
        db.pragma(`user_version = ${newspaperReplaySchemaVersion}`);
      }).immediate();
      return new NewspaperStore(db, true);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  /** Keep the connection provided by the game or replay owner. */
  private constructor(private readonly db: Database.Database, private readonly replay: boolean) {}

  /** Create an explicit replay branch without overwriting an existing run. */
  create(runId: string, receiver: number, sourceIdentity: string, cutoffTurn: number | null, checkpoint: JsonObject, parentRunId?: string): void {
    const result = this.db.prepare(`INSERT INTO NewspaperCheckpoints
      (RunID, Receiver, SourceIdentity, ParentRunID, CutoffTurn, Checkpoint) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (RunID, Receiver) DO NOTHING`).run(runId, receiver, sourceIdentity, parentRunId ?? null, cutoffTurn, JSON.stringify(checkpoint));
    if (!result.changes) throw new NewspaperStoreConflictError('Run already exists; resume it or choose another run ID.');
  }

  /** Read the last checkpoint and the cutoff of its published or skipped check. */
  checkpoint(runId: string, receiver: number): SavedCheckpoint | undefined {
    const row = this.db.prepare(`SELECT Checkpoint AS checkpoint, CutoffTurn AS cutoffTurn,
      Revision AS revision, SourceIdentity AS sourceIdentity FROM NewspaperCheckpoints WHERE RunID = ? AND Receiver = ?`)
      .get(runId, receiver) as (Omit<SavedCheckpoint, 'checkpoint'> & { checkpoint: string }) | undefined;
    return row && { ...row, checkpoint: readJson(row.checkpoint) };
  }

  /** Replace a replay checkpoint, advancing its cutoff only when committing a new check. */
  replaceCheckpoint(runId: string, receiver: number, checkpoint: JsonObject, revision: number, cutoffTurn?: number): void {
    const result = this.db.prepare(`UPDATE NewspaperCheckpoints SET Checkpoint = ?, Revision = Revision + 1,
      CutoffTurn = COALESCE(?, CutoffTurn) WHERE RunID = ? AND Receiver = ? AND Revision = ?
      AND (? IS NULL OR CutoffTurn IS NULL OR CutoffTurn < ?)`)
      .run(JSON.stringify(checkpoint), cutoffTurn ?? null, runId, receiver, revision, cutoffTurn ?? null, cutoffTurn ?? null);
    if (!result.changes) throw new NewspaperStoreConflictError('This replay run changed in another session. Resume the run to reload its latest checks and votes.');
  }

  /** Advance the live checkpoint and save any new edition in one transaction. */
  saveCheck(runId: string, receiver: number, check: LiveCheck): void;
  /** Save a replay check with its evidence and coverage, guarding against stale sessions. */
  saveCheck(runId: string, receiver: number, check: ReplayCheck, revision: number): void;
  /** Commit the checkpoint and any saved edition and coverage together. */
  saveCheck(runId: string, receiver: number, { cutoffTurn, checkpoint, issue, coverage }: ReplayCheck, revision?: number): void {
    this.db.transaction(() => {
      if (revision === undefined) {
        const result = this.db.prepare(`INSERT INTO NewspaperCheckpoints (RunID, Receiver, CutoffTurn, Checkpoint) VALUES (?, ?, ?, ?)
          ON CONFLICT (RunID, Receiver) DO UPDATE SET CutoffTurn = excluded.CutoffTurn, Checkpoint = excluded.Checkpoint,
          Revision = Revision + 1 WHERE CutoffTurn IS NULL OR CutoffTurn < excluded.CutoffTurn`)
          .run(runId, receiver, cutoffTurn, JSON.stringify(checkpoint));
        if (!result.changes) throw new NewspaperStoreConflictError('The live newspaper checkpoint is already at or past this cutoff.');
      } else {
        this.replaceCheckpoint(runId, receiver, checkpoint, revision, cutoffTurn);
      }
      if (issue) {
        const result = this.db.prepare(`INSERT INTO NewspaperIssues (RunID, Receiver, IssueID, CutoffTurn, Title,
          ItemCount, Document${this.replay ? ', Evidence' : ''})
          VALUES (?, ?, ?, ?, ?, ?, ?${this.replay ? ', ?' : ''}) ON CONFLICT DO NOTHING`)
          .run(runId, receiver, issue.issueId, cutoffTurn, issue.title, issue.itemCount, JSON.stringify(issue.document),
            ...(this.replay ? [issue.evidence === undefined ? null : JSON.stringify(issue.evidence)] : []));
        if (!result.changes) throw new NewspaperStoreConflictError('An issue already exists for this receiver and cutoff or issue ID.');
      }
      if (this.replay && coverage) this.db.prepare(`INSERT INTO NewspaperCoverage VALUES (?, ?, ?, ?)`)
        .run(runId, receiver, cutoffTurn, JSON.stringify(coverage));
    }).immediate();
  }

  /** List issue metadata in cutoff order, optionally hiding cutoffs at or after the current turn. */
  list(runId: string, receiver: number, beforeTurn?: number): IssueIndex[] {
    return this.db.prepare(`SELECT IssueID AS issueId, CutoffTurn AS cutoffTurn, Title AS title, ItemCount AS itemCount
      FROM NewspaperIssues WHERE RunID = ? AND Receiver = ? ${beforeTurn === undefined ? 'ORDER BY CutoffTurn' : 'AND CutoffTurn < ? ORDER BY CutoffTurn DESC'}`)
      .all(runId, receiver, ...(beforeTurn === undefined ? [] : [beforeTurn])) as IssueIndex[];
  }

  /** Fetch a single edition, optionally requiring a cutoff before the current turn. */
  get(runId: string, receiver: number, issueId: string, beforeTurn?: number): SavedIssue | undefined {
    const row = this.db.prepare(`SELECT IssueID AS issueId, CutoffTurn AS cutoffTurn, Title AS title, ItemCount AS itemCount,
      Document AS document, ${this.replay ? 'Evidence' : 'NULL'} AS evidence FROM NewspaperIssues WHERE RunID = ? AND Receiver = ? AND IssueID = ?
      ${beforeTurn === undefined ? '' : 'AND CutoffTurn < ?'}`)
      .get(runId, receiver, issueId, ...(beforeTurn === undefined ? [] : [beforeTurn])) as (IssueIndex & { document: string; evidence: string | null }) | undefined;
    return row && { ...row, document: readJson(row.document), evidence: row.evidence === null ? null : readJson(row.evidence) };
  }

  /** Read coverage in cutoff order, optionally for a single check. */
  coverage(runId: string, receiver: number, cutoffTurn?: number): JsonObject[] {
    const rows = this.db.prepare(`SELECT Coverage FROM NewspaperCoverage WHERE RunID = ? AND Receiver = ?
      ${cutoffTurn === undefined ? '' : 'AND CutoffTurn = ?'} ORDER BY CutoffTurn`)
      .all(runId, receiver, ...(cutoffTurn === undefined ? [] : [cutoffTurn])) as { Coverage: string }[];
    return rows.map(row => readJson(row.Coverage));
  }

  /** Close a connection owned by replay after its session has drained. */
  close(): void { this.db.close(); }
}
