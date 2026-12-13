import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LiveNewspaperStore } from '../../src/newspaper/archive/live-store.js';
import { ReplayNewspaperStore } from '../../src/newspaper/archive/replay-store.js';
import { NewspaperStoreConflictError } from '../../src/newspaper/archive/store.js';

describe('newspaper checkpoint writes', () => {
  it('rejects a stale replay writer before it can collide with saved coverage', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'vd-newspaper-store-'));
    const filename = path.join(directory, 'replay.sqlite');
    const first = ReplayNewspaperStore.open(filename);
    const second = ReplayNewspaperStore.open(filename);
    try {
      first.create('main', 0, 'source', null, {});
      const firstRevision = first.checkpoint('main', 0)!.revision;
      const secondRevision = second.checkpoint('main', 0)!.revision;
      first.saveCheck('main', 0, { cutoffTurn: 10, checkpoint: { turn: 10 }, coverage: { published: false } }, firstRevision);

      expect(() => second.saveCheck('main', 0, {
        cutoffTurn: 10, checkpoint: { stale: true }, coverage: { published: true },
        issue: { issueId: 'stale', title: 'Stale edition', itemCount: 1, document: {} },
      }, secondRevision)).toThrow(NewspaperStoreConflictError);
      expect(first.checkpoint('main', 0)).toMatchObject({ cutoffTurn: 10, checkpoint: { turn: 10 }, revision: firstRevision + 1 });
      expect(first.coverage('main', 0)).toEqual([{ published: false }]);
      expect(first.list('main', 0)).toEqual([]);
    } finally {
      second.close();
      first.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects earlier and equal live cutoffs without saving their checkpoints or issues', () => {
    const db = new Database(':memory:');
    try {
      const store = LiveNewspaperStore.forGame(db);
      store.saveCheck('live', 0, { cutoffTurn: 10, checkpoint: { turn: 10 } });
      const saved = store.checkpoint('live', 0);

      for (const cutoffTurn of [9, 10]) {
        expect(() => store.saveCheck('live', 0, {
          cutoffTurn, checkpoint: { turn: cutoffTurn, stale: true },
          issue: { issueId: `issue-${cutoffTurn}`, title: 'Stale edition', itemCount: 1, document: {} },
        })).toThrow(NewspaperStoreConflictError);
      }
      expect(store.checkpoint('live', 0)).toEqual(saved);
      expect(store.list('live', 0)).toEqual([]);
    } finally {
      db.close();
    }
  });

  it('lists and reads the lead headline saved with an issue', () => {
    const db = new Database(':memory:');
    try {
      const store = LiveNewspaperStore.forGame(db);
      store.saveCheck('live', 0, {
        cutoffTurn: 10, checkpoint: { turn: 10 },
        issue: {
          issueId: 'issue-10', title: 'Edition 10', itemCount: 2,
          leadHeadline: 'Front page report', document: { page: 'front' },
        },
      });

      expect(store.list('live', 0)).toEqual([{
        issueId: 'issue-10', cutoffTurn: 10, title: 'Edition 10', itemCount: 2, leadHeadline: 'Front page report',
      }]);
      expect(store.get('live', 0, 'issue-10')).toMatchObject({ leadHeadline: 'Front page report', document: { page: 'front' } });
    } finally {
      db.close();
    }
  });

  it('adds the lead headline column to a database built without it', () => {
    const db = new Database(':memory:');
    try {
      db.exec(`CREATE TABLE NewspaperIssues (
        RunID TEXT NOT NULL, Receiver INTEGER NOT NULL, IssueID TEXT NOT NULL, CutoffTurn INTEGER NOT NULL,
        Title TEXT NOT NULL, ItemCount INTEGER NOT NULL, Document TEXT NOT NULL,
        PRIMARY KEY (RunID, Receiver, IssueID), UNIQUE (RunID, Receiver, CutoffTurn)
      )`);
      db.prepare('INSERT INTO NewspaperIssues VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run('live', 0, 'old-issue', 5, 'Old edition', 1, '{"page":"front"}');

      const store = LiveNewspaperStore.forGame(db);

      expect(store.list('live', 0)).toEqual([{
        issueId: 'old-issue', cutoffTurn: 5, title: 'Old edition', itemCount: 1, leadHeadline: null,
      }]);
      expect(store.get('live', 0, 'old-issue')).toMatchObject({ leadHeadline: null });
    } finally {
      db.close();
    }
  });
});
