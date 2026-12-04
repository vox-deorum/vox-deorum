import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import {
  createArchiveTables, NewspaperStore, NewspaperStoreConflictError, readJson,
  type JsonObject, type NewspaperCheck,
} from './store.js';

/** Version of the standalone replay file. Live game files keep their own schema. */
export const newspaperReplaySchemaVersion = 10;

/** A replay check, which also keeps the issue's evidence and the check's template coverage. */
export interface ReplayCheck extends NewspaperCheck {
  issue?: NonNullable<NewspaperCheck['issue']> & { evidence?: JsonObject };
  coverage?: JsonObject;
}

/** Store replay runs in a separate output file, guarding every write with the revision the session loaded. */
export class ReplayNewspaperStore extends NewspaperStore {
  /** Open a separate replay output, rejecting old or unrelated databases without changing them. */
  static open(filename: string): ReplayNewspaperStore {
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
        createArchiveTables(db, true);
        db.exec(`
          CREATE TABLE IF NOT EXISTS NewspaperCoverage (
            RunID TEXT NOT NULL, Receiver INTEGER NOT NULL, CutoffTurn INTEGER NOT NULL, Coverage TEXT NOT NULL,
            PRIMARY KEY (RunID, Receiver, CutoffTurn),
            FOREIGN KEY (RunID, Receiver) REFERENCES NewspaperCheckpoints(RunID, Receiver)
          );
        `);
        db.pragma(`user_version = ${newspaperReplaySchemaVersion}`);
      }).immediate();
      return new ReplayNewspaperStore(db);
    } catch (error) {
      db.close();
      throw error;
    }
  }

  /** Keep the connection this store opened. */
  private constructor(db: Database.Database) {
    super(db, true);
  }

  /** Create an explicit replay branch without overwriting an existing run. */
  create(runId: string, receiver: number, sourceIdentity: string, cutoffTurn: number | null, checkpoint: JsonObject, parentRunId?: string): void {
    const result = this.db.prepare(`INSERT INTO NewspaperCheckpoints
      (RunID, Receiver, SourceIdentity, ParentRunID, CutoffTurn, Checkpoint) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (RunID, Receiver) DO NOTHING`).run(runId, receiver, sourceIdentity, parentRunId ?? null, cutoffTurn, JSON.stringify(checkpoint));
    if (!result.changes) throw new NewspaperStoreConflictError('Run already exists; resume it or choose another run ID.');
  }

  /** Replace a checkpoint, advancing its cutoff only when committing a new check. */
  replaceCheckpoint(runId: string, receiver: number, checkpoint: JsonObject, revision: number, cutoffTurn?: number): void {
    const result = this.db.prepare(`UPDATE NewspaperCheckpoints SET Checkpoint = ?, Revision = Revision + 1,
      CutoffTurn = COALESCE(?, CutoffTurn) WHERE RunID = ? AND Receiver = ? AND Revision = ?
      AND (? IS NULL OR CutoffTurn IS NULL OR CutoffTurn < ?)`)
      .run(JSON.stringify(checkpoint), cutoffTurn ?? null, runId, receiver, revision, cutoffTurn ?? null, cutoffTurn ?? null);
    if (!result.changes) throw new NewspaperStoreConflictError('This replay run changed in another session. Resume the run to reload its latest checks and votes.');
  }

  /** Commit the checkpoint with any edition, evidence and coverage, refusing a stale revision before inserting anything. */
  saveCheck(runId: string, receiver: number, { cutoffTurn, checkpoint, issue, coverage }: ReplayCheck, revision: number): void {
    this.db.transaction(() => {
      this.replaceCheckpoint(runId, receiver, checkpoint, revision, cutoffTurn);
      if (issue) this.insertIssue(runId, receiver, cutoffTurn, issue, issue.evidence);
      if (coverage) this.db.prepare(`INSERT INTO NewspaperCoverage VALUES (?, ?, ?, ?)`)
        .run(runId, receiver, cutoffTurn, JSON.stringify(coverage));
    }).immediate();
  }

  /** Read coverage in cutoff order, optionally for a single check. */
  coverage(runId: string, receiver: number, cutoffTurn?: number): JsonObject[] {
    const rows = this.db.prepare(`SELECT Coverage FROM NewspaperCoverage WHERE RunID = ? AND Receiver = ?
      ${cutoffTurn === undefined ? '' : 'AND CutoffTurn = ?'} ORDER BY CutoffTurn`)
      .all(runId, receiver, ...(cutoffTurn === undefined ? [] : [cutoffTurn])) as { Coverage: string }[];
    return rows.map(row => readJson(row.Coverage));
  }

  /** Close the output file after the replay session has drained. */
  close(): void { this.db.close(); }
}
