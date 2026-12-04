import type Database from 'better-sqlite3';
import { createArchiveTables, NewspaperStore, NewspaperStoreConflictError, type NewspaperCheck } from './store.js';

/** Store live checkpoints and issues in the active game's database. Checkpoints only move forward. */
export class LiveNewspaperStore extends NewspaperStore {
  /** Attach newspaper storage to the active game's SQLite connection. */
  static forGame(db: Database.Database): LiveNewspaperStore {
    db.transaction(() => createArchiveTables(db, false)).immediate();
    return new LiveNewspaperStore(db);
  }

  /** Keep the connection owned by the game. */
  private constructor(db: Database.Database) {
    super(db, false);
  }

  /** Advance the checkpoint and save any new edition in one transaction, refusing a cutoff at or before the saved one. */
  saveCheck(runId: string, receiver: number, { cutoffTurn, checkpoint, issue }: NewspaperCheck): void {
    this.db.transaction(() => {
      const result = this.db.prepare(`INSERT INTO NewspaperCheckpoints (RunID, Receiver, CutoffTurn, Checkpoint) VALUES (?, ?, ?, ?)
        ON CONFLICT (RunID, Receiver) DO UPDATE SET CutoffTurn = excluded.CutoffTurn, Checkpoint = excluded.Checkpoint,
        Revision = Revision + 1 WHERE CutoffTurn IS NULL OR CutoffTurn < excluded.CutoffTurn`)
        .run(runId, receiver, cutoffTurn, JSON.stringify(checkpoint));
      if (!result.changes) throw new NewspaperStoreConflictError('The live newspaper checkpoint is already at or past this cutoff.');
      if (issue) this.insertIssue(runId, receiver, cutoffTurn, issue);
    }).immediate();
  }
}
