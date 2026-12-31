/**
 * @module tests/mock/web/telemetry-routes
 *
 * Supertest coverage for the telemetry route module. The filesystem scan is spied per-test
 * and the `sqliteExporter` singleton is stubbed, so no real telemetry databases are touched.
 */

import { describe, it, expect, beforeEach, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import { testServer } from '../../../../../scripts/tests/loopback-server.js';
import express from 'express';
import fs from 'fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';

import telemetryRoutes from '../../../../src/web/routes/telemetry.js';
import { sqliteExporter } from '../../../../src/instrumentation.js';
import { WorkspaceStore } from '../../../../src/agents/workspace/workspace-store.js';
import { deskTelemetryContextId, deskTelemetryDatabase } from '../../../../src/newspaper/desk/telemetry.js';
import { createTelemetryDb } from '../../../helpers/telemetry-db.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/telemetry', telemetryRoutes);
  return app;
}

const server = testServer(makeApp());

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('telemetry routes', () => {
  describe('GET /api/telemetry/databases', () => {
    it('returns an empty list when the telemetry directory has no .db files', async () => {
      vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined as never);
      vi.spyOn(fs, 'readdir').mockResolvedValue([] as never);

      const res = await request(server).get('/api/telemetry/databases');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ databases: [] });
    });

    it('lists .db files with parsed metadata, skipping .telepathist.db', async () => {
      vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined as never);
      vi.spyOn(fs, 'readdir').mockResolvedValue([
        { name: 'g1-player-4.db', isDirectory: () => false, isFile: () => true },
        { name: 'g1-player-4.telepathist.db', isDirectory: () => false, isFile: () => true },
        { name: 'notes.txt', isDirectory: () => false, isFile: () => true },
      ] as never);
      vi.spyOn(fs, 'stat').mockResolvedValue({
        size: 4096,
        mtime: new Date('2026-01-01T00:00:00.000Z'),
      } as never);

      const res = await request(server).get('/api/telemetry/databases');

      expect(res.status).toBe(200);
      expect(res.body.databases).toHaveLength(1);
      expect(res.body.databases[0]).toMatchObject({
        folder: '',
        filename: 'g1-player-4.db',
        gameID: 'g1',
        playerID: '4',
        size: 4096,
        lastModified: '2026-01-01T00:00:00.000Z',
      });
    });

    it('does not list .db files from agent workspaces', async () => {
      vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined as never);
      vi.spyOn(fs, 'readdir').mockImplementation((async (dir: string) =>
        dir.endsWith('workspaces')
          ? [{ name: 'stats.db', isDirectory: () => false, isFile: () => true }]
          : [{ name: 'workspaces', isDirectory: () => true, isFile: () => false }]) as never);

      const res = await request(server).get('/api/telemetry/databases');

      expect(res.status).toBe(200);
      expect(res.body.databases).toEqual([]);
    });

    it('returns 500 when the directory scan fails', async () => {
      vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined as never);
      vi.spyOn(fs, 'readdir').mockRejectedValue(new Error('EIO'));

      const res = await request(server).get('/api/telemetry/databases');
      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('POST /api/telemetry/upload', () => {
    it('returns 400 when no file is attached', async () => {
      const res = await request(server).post('/api/telemetry/upload');
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/no file/i);
    });
  });

  describe('GET /api/telemetry/sessions/active', () => {
    it('lists active game connections and omits the Writing Desk', async () => {
      vi.spyOn(sqliteExporter, 'getActiveConnections').mockReturnValue(['game1-player-0', 'newspaper-desk-player-0']);

      const res = await request(server).get('/api/telemetry/sessions/active');

      expect(res.status).toBe(200);
      expect(res.body.sessions).toHaveLength(1);
      expect(res.body.sessions[0].sessionId).toBe('game1-player-0');
    });
  });

  describe('GET /api/telemetry/sessions/:id/spans', () => {
    it('returns 404 when the session is not an active context', async () => {
      vi.spyOn(sqliteExporter, 'getActiveConnections').mockReturnValue([]);
      const res = await request(server).get('/api/telemetry/sessions/ghost/spans');
      expect(res.status).toBe(404);
      expect(res.body).toHaveProperty('error');
    });

    it.each([
      ['the query fails', () => {
        const failingQuery: any = {
          selectAll: () => failingQuery,
          orderBy: () => failingQuery,
          limit: () => failingQuery,
          execute: () => Promise.reject(new Error('database is locked')),
        };
        return { selectFrom: () => failingQuery };
      }],
      ['opening the database fails', () => {
        throw new Error('Failed to open database');
      }],
    ])('should return 500 when %s', async (_failure, makeDatabase) => {
      vi.spyOn(sqliteExporter, 'getActiveConnections').mockReturnValue(['broken-fixture']);
      vi.spyOn(sqliteExporter, 'getDatabase').mockImplementation(makeDatabase as never);

      const res = await request(server).get('/api/telemetry/sessions/broken-fixture/spans');

      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
    });

    it('should return spans for an active telemetry context', async () => {
      const { db } = createTelemetryDb([{
        contextId: 'active-fixture', turn: 4, traceId: 'trace-fixture', spanId: 'span-fixture',
        name: 'strategist.turn.4', startTime: 10, attributes: { fixture: 'ACTIVE_SPAN_SENTINEL' },
      }]);
      vi.spyOn(sqliteExporter, 'getActiveConnections').mockReturnValue(['active-fixture']);
      vi.spyOn(sqliteExporter, 'getDatabase').mockReturnValue(db);

      try {
        const res = await request(server).get('/api/telemetry/sessions/active-fixture/spans');

        expect(res.status).toBe(200);
        expect(res.body.spans).toEqual([
          expect.objectContaining({
            spanId: 'span-fixture',
            contextId: 'active-fixture',
            attributes: JSON.stringify({ fixture: 'ACTIVE_SPAN_SENTINEL' }),
          }),
        ]);
      } finally {
        await db.destroy();
      }
    });
  });

  describe('GET /api/telemetry/sessions/:id/stream', () => {
    it('should return 404 for a stream on an unknown session', async () => {
      vi.spyOn(sqliteExporter, 'getActiveConnections').mockReturnValue(['game1-player-0']);

      const res = await request(server).get('/api/telemetry/sessions/ghost/stream');

      expect(res.status).toBe(404);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('GET /api/telemetry/db/:filename/traces', () => {
    it('returns 404 when the database file cannot be opened', async () => {
      vi.spyOn(sqliteExporter, 'openDatabaseFile').mockReturnValue(null as never);

      const traces = await request(server).get('/api/telemetry/db/missing.db/traces');
      expect(traces.status).toBe(404);
      expect(traces.body).toHaveProperty('error');

      const trace = await request(server).get('/api/telemetry/db/missing.db/trace/unknown-trace/spans');
      expect(trace.status).toBe(404);
      expect(trace.body).toHaveProperty('error');
    });

    it('should list an old batch once even when its root never finished', async () => {
      const legacy = { contextId: deskTelemetryContextId, turn: null, name: 'Writing Desk request' };
      const rows = [
        { ...legacy, traceId: 'incomplete', spanId: 'first', parentSpanId: 'missing' },
        { ...legacy, traceId: 'incomplete', spanId: 'second', parentSpanId: 'missing' },
        { ...legacy, traceId: 'intact', spanId: 'saved-child', parentSpanId: 'saved-root' },
        { ...legacy, traceId: 'intact', spanId: 'saved-root', name: 'Writing Desk batch' },
        { ...legacy, traceId: 'new-pending', spanId: 'step', parentSpanId: 'pending-root', name: 'agent.newspaper-writer.step.1' },
      ];
      vi.spyOn(sqliteExporter, 'openDatabaseFile').mockImplementation(() => createTelemetryDb(rows).db);
      const desk = `/api/telemetry/db/${encodeURIComponent(deskTelemetryDatabase)}`;
      const list = await request(server).get(`${desk}/traces`).expect(200);
      expect(list.body.traces.map((span: { spanId: string }) => span.spanId)).toEqual(['saved-root', 'first']);
      const paged = await request(server).get(`${desk}/traces?limit=1&offset=1`).expect(200);
      expect(paged.body.traces).toEqual([expect.objectContaining({ spanId: 'first' })]);
      const detail = await request(server).get(`${desk}/trace/incomplete/spans`).expect(200);
      expect(detail.body.spans).toEqual([
        expect.objectContaining({ spanId: 'first' }), expect.objectContaining({ spanId: 'second' }),
      ]);
      const missingTrace = await request(server).get(`${desk}/trace/unknown-trace/spans`);
      expect(missingTrace.status).toBe(404);
      expect(missingTrace.body).toHaveProperty('error');
      const other = await request(server).get('/api/telemetry/db/other.db/traces').expect(200);
      expect(other.body.traces).toEqual([expect.objectContaining({ spanId: 'saved-root' })]);
    });
  });

  describe('workspace files', () => {
    const binary = new Uint8Array([0, 1, 2, 250, 255, 0]);
    /** The seat's telemetry database, relative to the telemetry root. */
    const seatDb = 'strat/g1-player-2.db';
    /** A top-level database with no workspace store. */
    const bareDb = 'g1-player-5.db';
    let dir: string;
    let first: number;
    let head: number;

    /** Binary-safe supertest parser that collects the response body as a Buffer. */
    const binaryParser = (res: any, callback: (error: Error | null, body: Buffer) => void) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => callback(null, Buffer.concat(chunks)));
    };

    beforeAll(() => {
      dir = fsSync.mkdtempSync(path.join(os.tmpdir(), 'vox-telemetry-ws-'));
      const store = WorkspaceStore.open(path.join(dir, seatDb));
      first = store.commit({
        kind: 'turn', turn: 1, author: 'host', changes: [
          { path: 'records/turn-1/state.md', type: 'file', content: 'v1', mode: 0o644, mtime: 1_000_000 },
          { path: 'game/image.bin', type: 'file', content: binary },
          { path: 'game/empty', type: 'dir' },
        ],
      });
      head = store.commit({
        kind: 'notes', turn: 1, author: 'agent', changes: [
          { path: 'records/turn-1/state.md', type: 'file', content: 'v2' },
        ],
      });
      store.close();
      fsSync.writeFileSync(path.join(dir, bareDb), '');
    });

    afterAll(() => {
      fsSync.rmSync(dir, { recursive: true, force: true });
    });

    beforeEach(() => {
      vi.spyOn(sqliteExporter, 'resolveDatabaseFile').mockImplementation((rel: string) => (rel.endsWith('.db') ? path.join(dir, rel) : undefined));
    });

    /** Download a seat zip and unpack it. */
    async function download(url: string) {
      const res = await request(server).get(url).buffer(true).parse(binaryParser);
      return { res, files: res.status === 200 ? unzipSync(new Uint8Array(res.body)) : {} };
    }

    /** Workspace download URL for the seat file, optionally pinned to a commit. */
    function workspaceUrl(commit?: number | string): string {
      const base = `/api/telemetry/db/${encodeURIComponent(seatDb)}/workspace`;
      return commit === undefined ? base : `${base}?commit=${commit}`;
    }

    it('lists from the configured telemetry folder and downloads a file listed at its top', async () => {
      const topFile = 'g1-player-4.db';
      WorkspaceStore.open(path.join(dir, topFile)).close();
      vi.mocked(sqliteExporter.resolveDatabaseFile).mockRestore();
      vi.spyOn(sqliteExporter, 'rootDir', 'get').mockReturnValue(dir);

      const list = await request(server).get('/api/telemetry/databases');
      const listed = list.body.databases.map((db: any) => ({ folder: db.folder, filename: db.filename, hasWorkspace: db.hasWorkspace }));
      expect(listed).toEqual(expect.arrayContaining([
        { folder: '', filename: topFile, hasWorkspace: true },
        { folder: '', filename: bareDb, hasWorkspace: false },
        { folder: 'strat', filename: 'g1-player-2.db', hasWorkspace: true },
      ]));

      const { res } = await download(`/api/telemetry/db/${encodeURIComponent(topFile)}/workspace`);
      expect(res.status).toBe(200);
    });

    it('downloads head as a zip named after the seat and commit', async () => {
      const { res, files } = await download(workspaceUrl());

      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain(`g1-player-2-${head}.zip`);
      expect(Buffer.from(files['records/turn-1/state.md']).toString()).toBe('v2');
      expect(Array.from(files['game/image.bin'])).toEqual(Array.from(binary));
      expect(Object.keys(files)).toContain('game/empty/');
    });

    it('downloads an older commit as it was', async () => {
      const { res, files } = await download(workspaceUrl(first));

      expect(res.status).toBe(200);
      expect(res.headers['content-disposition']).toContain(`g1-player-2-${first}.zip`);
      expect(Buffer.from(files['records/turn-1/state.md']).toString()).toBe('v1');
    });

    it('reports a missing store, an unknown commit, and a bad commit as errors', async () => {
      const missing = await request(server).get(`/api/telemetry/db/${encodeURIComponent('strat/g1-player-9.db')}/workspace`);
      expect(missing.status).toBe(404);
      expect(missing.body).toHaveProperty('error');

      const noStore = await request(server).get(`/api/telemetry/db/${encodeURIComponent(bareDb)}/workspace`);
      expect(noStore.status).toBe(404);
      expect(noStore.body).toHaveProperty('error');

      const unknown = await request(server).get(workspaceUrl(9999));
      expect(unknown.status).toBe(404);
      expect(unknown.body).toHaveProperty('error');

      const bad = await request(server).get(workspaceUrl('abc'));
      expect(bad.status).toBe(400);
    });

    it('leaves the store unchanged', async () => {
      const dbPath = path.join(dir, seatDb);
      const before = fsSync.readFileSync(dbPath);
      await download(workspaceUrl());
      const store = WorkspaceStore.open(dbPath, { readonly: true });
      expect(store.head()).toBe(head);
      store.close();
      expect(fsSync.readFileSync(dbPath).equals(before)).toBe(true);
    });
  });
});
