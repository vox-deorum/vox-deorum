import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import path from 'node:path';
import { queryNewspaperEvidence } from '../../../../../mcp-server/dist/newspaper/evidence/queries.js';
import { deferred } from '../../../helpers/deferred.js';
import { startNewspaperHost } from '../../../../src/newspaper/export/http.js';
import { mountReplayRoutes } from '../../../../src/newspaper/replay/http.js';
import { ReplaySession } from '../../../../src/newspaper/replay/session.js';
import { checkCoverageSchema, runCoverageSchema } from '../../../../src/newspaper/contracts/coverage.js';
import { replayAdvanceSummaryResponseSchema, replayEvidenceResponseSchema, replayStateSchema } from '../../../../src/newspaper/contracts/replay.js';
import { createReplayRecording, evidenceOnlySettings as replaySettings, replaySettings as sourceSettings, writeReplayPublicationCatalogue } from '../../../helpers/newspaper-replay.js';


describe('replay HTTP routes', () => {
  let recording: Awaited<ReturnType<typeof createReplayRecording>>;
  let session: ReplaySession;
  let host: Awaited<ReturnType<typeof startNewspaperHost>>;
  beforeAll(async () => {
    host = await startNewspaperHost({
      /** Exercise the same application injection used by the normal VD server. */
      mountApplicationRoutes: app => mountReplayRoutes(app, () => session),
    });
  });
  afterAll(async () => { await host.close(); });
  beforeEach(async () => {
    recording = await createReplayRecording('Epic', [6]);
    session = new ReplaySession();
  });
  afterEach(async () => {
    await session.close();
    vi.restoreAllMocks();
    await recording.cleanup();
  });

  it('should parse settings before the host fallback and return contracted session and evidence responses', async () => {
    await request(host.app).get('/api/newspaper/replay').expect(409);
    const configured = await request(host.app).put('/api/newspaper/replay').send(replaySettings(recording.filename)).expect(200);
    expect(replayStateSchema.parse(configured.body).cursor.cutoffTurn).toBeNull();
    const preview = await request(host.app).post('/api/newspaper/replay/evidence').expect(200);
    expect(replayEvidenceResponseSchema.parse(preview.body).session.cursor.cutoffTurn).toBeNull();
    const advanced = await request(host.app).post('/api/newspaper/replay/advance').send({}).expect(200);
    expect(replayEvidenceResponseSchema.parse(advanced.body).session.cursor.cutoffTurn).toBe(10);
    expect(advanced.body.evidence).toEqual(preview.body.evidence);
    const status = await request(host.app).get('/api/newspaper/replay').expect(200);
    expect(status.body).toEqual(advanced.body.session);
    await request(host.app).post('/api/newspaper/replay/unknown').expect(404);
  });

  it('should reject malformed JSON, oversized bodies, invalid settings and unavailable files as JSON errors', async () => {
    const malformed = await request(host.app).put('/api/newspaper/replay').set('Content-Type', 'application/json').send('{invalid').expect(400);
    expect(malformed.body.error).toEqual(expect.any(String));
    await request(host.app).put('/api/newspaper/replay').send({ path: 'a'.repeat(65 * 1024) }).expect(413);
    const invalid = await request(host.app).put('/api/newspaper/replay').send({}).expect(400);
    expect(invalid.body.error).toEqual(expect.any(String));
    await request(host.app).put('/api/newspaper/replay').send(replaySettings(`${recording.filename}.missing`)).expect(400);
    await request(host.app).get('/api/newspaper/replay').expect(409);
  });

  it('should return a compact advance with no check for evidence-only sessions', async () => {
    await request(host.app).put('/api/newspaper/replay').send(replaySettings(recording.filename)).expect(200);
    const advanced = await request(host.app).post('/api/newspaper/replay/advance?view=summary').send({}).expect(200);
    const summary = replayAdvanceSummaryResponseSchema.parse(advanced.body);
    expect(summary.session.cursor.cutoffTurn).toBe(10);
    expect(advanced.body).toEqual({ session: summary.session });
  });

  it('should return compact outcomes and reopen a published edition with its sources', async () => {
    const scope = { runId: 'summary-run', receiverPlayerID: 0 };
    await request(host.app).put('/api/newspaper/replay').send({
      ...sourceSettings(recording.filename), fromTurn: 6, toTurn: 30, ...scope,
      editorialConfigDirectory: await writeReplayPublicationCatalogue(recording.filename),
      outputPath: path.join(path.dirname(recording.filename), 'summary-output.sqlite'),
    }).expect(200);
    const published = await request(host.app).post('/api/newspaper/replay/advance?view=summary').send(scope).expect(200);
    const summary = replayAdvanceSummaryResponseSchema.parse(published.body);
    const issueId = summary.check?.issueId;
    expect(issueId).toEqual(expect.any(String));
    expect(published.body).toEqual({ session: summary.session, check: { status: 'published', issueId } });
    const detail = await request(host.app).get(`/api/newspaper/replay/issues/${encodeURIComponent(issueId!)}`).query(scope).expect(200);
    expect(detail.body.issue.issueId).toBe(issueId);
    expect(detail.body.articles).toEqual(expect.arrayContaining([
      expect.objectContaining({ issueId, sources: expect.any(Array) }),
    ]));
    expect(detail.body).not.toHaveProperty('decision');
    const skipped = await request(host.app).post('/api/newspaper/replay/advance?view=summary').send(scope).expect(200);
    expect(skipped.body).toEqual({
      session: replayAdvanceSummaryResponseSchema.parse(skipped.body).session,
      check: { status: 'skipped', reason: expect.any(String) },
    });
  });

  it('should reject external origins before parsing and leave the session unconfigured', async () => {
    await request(host.app).put('/api/newspaper/replay').set('Host', 'attacker.test').set('Content-Type', 'application/json').send('{invalid').expect(403);
    await request(host.app).put('/api/newspaper/replay').set('Origin', 'https://attacker.test').send(replaySettings(recording.filename)).expect(403);
    await request(host.app).get('/api/newspaper/replay').expect(409);
  });

  it('should report exhausted cursors, reject requests once shutdown starts and serve a replacement session', async () => {
    await request(host.app).put('/api/newspaper/replay').send({ ...replaySettings(recording.filename), toTurn: 10 }).expect(200);
    await request(host.app).post('/api/newspaper/replay/advance').expect(200);
    await request(host.app).post('/api/newspaper/replay/advance').expect(409);
    await session.close();
    await request(host.app).post('/api/newspaper/replay/evidence').expect(503);
    await request(host.app).put('/api/newspaper/replay').send(replaySettings(recording.filename)).expect(503);
    session = new ReplaySession();
    await request(host.app).put('/api/newspaper/replay').send(replaySettings(recording.filename)).expect(200);
    await request(host.app).post('/api/newspaper/replay/advance').expect(200);
  });

  /** Configure a publication run over the fixture article catalogue. */
  async function configurePublication(scope: { runId: string; receiverPlayerID: number }, output: string) {
    await request(host.app).put('/api/newspaper/replay').send({
      ...sourceSettings(recording.filename), fromTurn: 6, toTurn: 30, ...scope,
      editorialConfigDirectory: await writeReplayPublicationCatalogue(recording.filename),
      outputPath: path.join(path.dirname(recording.filename), output),
    }).expect(200);
  }

  it('should refuse publication requests that lack or mismatch the configured run scope', async () => {
    const scope = { runId: 'scope-run', receiverPlayerID: 0 };
    await configurePublication(scope, 'scope-output.sqlite');
    await request(host.app).post('/api/newspaper/replay/advance').send({}).expect(400);
    await request(host.app).post('/api/newspaper/replay/advance').send({ ...scope, runId: 'stale' }).expect(409);
    await request(host.app).get('/api/newspaper/replay/issues').query({ ...scope, receiverPlayerID: 'bad' }).expect(400);
    await request(host.app).put('/api/newspaper/replay/votes').send({ itemId: 'article', value: 1 }).expect(400);
    expect((await request(host.app).get('/api/newspaper/replay').expect(200)).body.cursor.cutoffTurn).toBeNull();
  });

  it('should publish, reopen and vote within the configured archive scope and use saved preferences for the next check', async () => {
    const scope = { runId: 'http-run', receiverPlayerID: 0 };
    await configurePublication(scope, 'http-output.sqlite');
    const advanced = await request(host.app).post('/api/newspaper/replay/advance').send(scope).expect(200);
    expect(advanced.body.check.status).toBe('published');
    const issueId = advanced.body.check.issue.issueId;
    const itemId = advanced.body.check.issue.items[0].id;
    const list = await request(host.app).get('/api/newspaper/replay/issues').query(scope).expect(200);
    expect(list.body.issues.map((issue: { issueId: string }) => issue.issueId)).toEqual([issueId]);
    await request(host.app).put('/api/newspaper/replay/votes').send({ ...scope, itemId, value: 1 }).expect(200);
    const reopened = await request(host.app).get(`/api/newspaper/replay/issues/${encodeURIComponent(issueId)}`).query(scope).expect(200);
    expect(reopened.body.votes[itemId]).toBe(1);
    // Two standard turns at Epic pace (1.5 recorded turns each) put the next check three recorded turns later.
    await request(host.app).put('/api/newspaper/replay/preferences').send({ ...scope, frequencyStandardTurns: 2, llmEnabled: false }).expect(200);
    const next = await request(host.app).post('/api/newspaper/replay/advance?view=summary').send(scope).expect(200);
    expect(next.body.session.cursor.cutoffTurn).toBe(advanced.body.session.cursor.cutoffTurn + 3);
  });

  it('should explain template coverage for the run and for one check within its scope', async () => {
    const scope = { runId: 'coverage-run', receiverPlayerID: 0 };
    await request(host.app).put('/api/newspaper/replay').send({
      ...sourceSettings(recording.filename), fromTurn: 6, toTurn: 30, ...scope,
      editorialConfigDirectory: await writeReplayPublicationCatalogue(recording.filename),
      outputPath: path.join(path.dirname(recording.filename), 'coverage-output.sqlite'),
    }).expect(200);
    const advanced = await request(host.app).post('/api/newspaper/replay/advance').send(scope).expect(200);
    const turn = advanced.body.check.decision.cutoffTurn;
    const run = runCoverageSchema.parse((await request(host.app).get('/api/newspaper/replay/coverage').query(scope).expect(200)).body);
    expect(run).toMatchObject({ checks: 1, published: 1, uncoveredIssues: 0, turns: { from: turn, to: turn } });
    expect(run.templates.some(template => template.stage === 'printed')).toBe(true);
    const check = checkCoverageSchema.parse((await request(host.app).get(`/api/newspaper/replay/coverage/${turn}`).query(scope).expect(200)).body);
    expect(check.candidates.filter(candidate => candidate.outcome === 'printed').length).toBe(advanced.body.check.issue.items.length);
    await request(host.app).get(`/api/newspaper/replay/coverage/${turn + 1}`).query(scope).expect(404);
    await request(host.app).get('/api/newspaper/replay/coverage/latest').query(scope).expect(400);
    await request(host.app).get('/api/newspaper/replay/coverage').query({ ...scope, runId: 'stale' }).expect(409);
  });

  it('should require a run scope for advance even when queued behind a configuration', async () => {
    await session.close();
    const entered = deferred();
    const release = deferred();
    session = new ReplaySession({ query: async (db, input) => {
      entered.resolve();
      await release.promise;
      return queryNewspaperEvidence(db, input);
    } });
    await session.configure(replaySettings(recording.filename));
    const reading = session.evidence();
    await entered.promise;
    const configuring = session.configure({
      ...sourceSettings(recording.filename), fromTurn: 6, runId: 'queued-publication',
      outputPath: path.join(path.dirname(recording.filename), 'queued.sqlite'),
    });
    const advance = session.advance.bind(session);
    // Hold the release until the HTTP request has queued its advance behind the configuration.
    const accepted = deferred();
    vi.spyOn(session, 'advance').mockImplementation((scope, requireScope) => {
      const result = advance(scope, requireScope);
      accepted.resolve();
      return result;
    });
    const unscoped = request(host.app).post('/api/newspaper/replay/advance').send({}).then(response => response);
    await accepted.promise;
    release.resolve();
    await reading;
    await configuring;
    expect((await unscoped).status).toBe(400);
    expect((await session.getState()).cursor.cutoffTurn).toBeNull();
    await request(host.app).post('/api/newspaper/replay/advance').send({ runId: 'old-run', receiverPlayerID: 0 }).expect(409);
    await request(host.app).post('/api/newspaper/replay/advance').send({ runId: 'queued-publication', receiverPlayerID: 0 }).expect(200);
  });

  it('should return a conflict and preserve the active run when its ID is reused', async () => {
    const settings = {
      ...sourceSettings(recording.filename), runId: 'existing-http',
      outputPath: path.join(path.dirname(recording.filename), 'existing.sqlite'),
    };
    const configured = await request(host.app).put('/api/newspaper/replay').send(settings).expect(200);
    await request(host.app).put('/api/newspaper/replay').send(settings).expect(409);
    const current = await request(host.app).get('/api/newspaper/replay').expect(200);
    expect(current.body).toEqual(configured.body);
    const resumed = await request(host.app).put('/api/newspaper/replay').send({ ...settings, mode: 'resume' }).expect(200);
    expect(resumed.body).toEqual(configured.body);
  });
});
