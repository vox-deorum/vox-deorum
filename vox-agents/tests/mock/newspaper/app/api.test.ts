import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  advanceReplay,
  configureReplay,
  getCheckCoverage,
  getReplayCoverage,
  getReplayIssue,
  getReplayState,
  inspectReplay,
  listReplayIssues,
  ReplayApiError,
  saveReplayPreferences,
  saveReplayVote,
} from '../../../../newspaper/src/app/api.js';
import type { ReplaySettings } from '../../../../src/newspaper/contracts/replay.js';
import { createNewspaperIssue } from '../../../helpers/newspaper-fixtures.js';

afterEach(() => vi.unstubAllGlobals());

/** Build one valid replay session whose scope can be checked without a server. */
function replayState() {
  return {
    settings: {
      databasePath: 'recording.db',
      receiverPlayerID: 4,
      fromTurn: 10,
      toTurn: 30,
      publicationInterval: 5,
      durationUnit: 'recordedTurns',
      comparisonTurns: 10,
      mode: 'new',
      outputPath: 'C:/newspaper/store',
      runId: 'run-1',
      frequencyStandardTurns: 5,
      llmEnabled: false,
    },
    speed: { multiplier: 1, source: 'assumedStandard', recordedName: null, label: 'Standard assumption' },
    publicationIntervalTurns: 5,
    comparisonTurns: 10,
    cursor: { cutoffTurn: 15, previousCheckTurn: 14, finished: false },
    runId: 'run-1',
    outputPath: 'C:/newspaper/store',
    preferences: { frequencyStandardTurns: 5, llmEnabled: false },
  };
}

/** Build the empty evidence envelope accepted by the shared MCP contract. */
function replayEvidence() {
  return {
    request: { receiverPlayerID: 4, cutoffTurn: 15, previousCheckTurn: 14 },
    players: [],
    cities: [],
    comparisons: { players: [], cities: [] },
    events: [],
  };
}

/** Stub fetch with one JSON response and return the call mock. */
function stubJson(body: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue(Response.json(body, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Read the JSON request body sent to a stub. */
function requestBody(fetchMock: ReturnType<typeof stubJson>): unknown {
  const init = fetchMock.mock.calls[0][1] as RequestInit;
  return JSON.parse(String(init.body));
}

describe('replay browser API', () => {
  it.each([200, 500])('should report a non-JSON host response with HTTP status %s', async status => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('<html>Host page</html>', {
      status, headers: { 'Content-Type': 'text/html' }
    })));
    const error = await getReplayState().catch(error => error);
    expect(error).toBeInstanceOf(ReplayApiError);
    expect(error.status).toBe(status);
  });

  it('should preserve the JSON error envelope and status', async () => {
    const message = 'Recording unavailable';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ error: message }, { status: 409 })));
    const error = await getReplayState().catch(error => error);
    expect(error).toBeInstanceOf(ReplayApiError);
    expect(error).toMatchObject({ message, status: 409 });
  });

  it('should send branch open settings to the replay root without dropping run fields', async () => {
    const fetchMock = stubJson(replayState());
    const settings: ReplaySettings = {
      databasePath: 'recording.db',
      receiverPlayerID: 4,
      fromTurn: 10,
      toTurn: 30,
      publicationInterval: 5,
      comparisonTurns: 0,
      durationUnit: 'recordedTurns',
      mode: 'branch',
      branchFromRunId: 'run-0',
      runId: 'run-1',
      outputPath: 'C:/newspaper/store',
      editorialConfigDirectory: 'C:/newspaper/config',
      frequencyStandardTurns: 7,
      llmEnabled: true,
    };
    await configureReplay(settings);

    expect(fetchMock.mock.calls[0][0]).toBe('/api/newspaper/replay');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT' });
    expect(requestBody(fetchMock)).toEqual(settings);
  });

  it('should open a listed issue with its stored votes and article provenance', async () => {
    const issue = { ...createNewspaperIssue(), issueId: 'issue/1' };
    const index = {
      issueId: 'issue/1', runId: 'run-1', receiverPlayerID: 4,
      cutoffTurn: 12, title: 'The Daily Deorum', itemCount: 2, leadHeadline: null,
    };
    const list = stubJson({ issues: [index] });
    const { issues } = await listReplayIssues('run-1', 4);
    expect(list).toHaveBeenCalledWith('/api/newspaper/replay/issues?runId=run-1&receiverPlayerID=4', { method: 'GET' });
    expect(issues[0]).toMatchObject({ issueId: 'issue/1', cutoffTurn: 12 });

    const read = stubJson({
      index, issue, votes: { 'shared-item': -1 },
      articles: [{
        id: 'shared-item', issueId: 'issue/1', turn: 12, tags: ['economy'], seriesKeys: [],
        templateIds: ['trade-report'], triggerIds: ['trade-change'], importance: 5,
        headline: [{ type: 'text', text: 'Front page report' }], evidenceSummary: 'Observed trade change',
        sources: [{ table: 'PlayerSummaries', id: 3, turn: 12, createdAt: 123 }], fingerprint: 'trade/12',
      }],
    });
    const detail = await getReplayIssue(issues[0].issueId, 'run-1', 4);
    expect(read).toHaveBeenCalledWith('/api/newspaper/replay/issues/issue%2F1?runId=run-1&receiverPlayerID=4', { method: 'GET' });
    expect(detail.votes).toEqual({ 'shared-item': -1 });
    expect(detail.articles[0]).toMatchObject({
      id: 'shared-item', templateIds: ['trade-report'], triggerIds: ['trade-change'],
      sources: [{ table: 'PlayerSummaries', id: 3, turn: 12 }],
    });
  });

  it('should save scoped votes and preferences', async () => {
    const vote = stubJson(replayState());
    await saveReplayVote({ itemId: 'shared-item', value: -1, runId: 'run-1', receiverPlayerID: 4 });
    expect(vote).toHaveBeenCalledWith('/api/newspaper/replay/votes', expect.objectContaining({ method: 'PUT' }));
    expect(requestBody(vote)).toEqual({ itemId: 'shared-item', value: -1, runId: 'run-1', receiverPlayerID: 4 });

    const preferences = stubJson({ ...replayState(), preferences: { frequencyStandardTurns: 8, llmEnabled: true } });
    const state = await saveReplayPreferences({ frequencyStandardTurns: 8, llmEnabled: true, runId: 'run-1', receiverPlayerID: 4 });
    expect(preferences).toHaveBeenCalledWith('/api/newspaper/replay/preferences', expect.objectContaining({ method: 'PUT' }));
    expect(requestBody(preferences)).toEqual({ frequencyStandardTurns: 8, llmEnabled: true, runId: 'run-1', receiverPlayerID: 4 });
    expect(state.preferences).toEqual({ frequencyStandardTurns: 8, llmEnabled: true });
  });

  it('should scope an evidence read to the active run and receiver', async () => {
    const fetchMock = stubJson({ session: replayState(), evidence: replayEvidence() });
    const scope = { runId: 'run-1', receiverPlayerID: 4 };
    const result = await inspectReplay(scope);

    expect(fetchMock.mock.calls[0][0]).toBe('/api/newspaper/replay/evidence');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST' });
    expect(requestBody(fetchMock)).toEqual(scope);
    expect(result.evidence.request.receiverPlayerID).toBe(4);
  });

  it('should request compact advances for publication and for evidence-only runs', async () => {
    const publish = stubJson({ session: replayState(), check: { status: 'published', issueId: 'issue-1' } });
    const result = await advanceReplay({ runId: 'run-1', receiverPlayerID: 4 });
    expect(publish).toHaveBeenCalledWith('/api/newspaper/replay/advance?view=summary', expect.objectContaining({ method: 'POST' }));
    expect(requestBody(publish)).toEqual({ runId: 'run-1', receiverPlayerID: 4 });
    expect(result.check).toMatchObject({ status: 'published', issueId: 'issue-1' });

    const { settings, speed, publicationIntervalTurns, comparisonTurns, cursor } = replayState();
    const inspect = stubJson({
      session: {
        settings: {
          databasePath: settings.databasePath, receiverPlayerID: 4, fromTurn: 10, toTurn: 30,
          publicationInterval: 5, publicationEnabled: false,
        },
        speed, publicationIntervalTurns, comparisonTurns, cursor,
      },
    });
    const evidenceOnly = await advanceReplay();
    expect(inspect).toHaveBeenCalledWith('/api/newspaper/replay/advance?view=summary', { method: 'POST' });
    expect(evidenceOnly.session).not.toHaveProperty('runId');
    expect(evidenceOnly.session).not.toHaveProperty('preferences');
    expect(evidenceOnly.check).toBeUndefined();
  });

  it('should scope run coverage reads and parse template stages and rule funnels', async () => {
    const funnel = { partial: 0, matched: 0, unprintable: 0, ineligible: 0, zeroWeight: 0, noVariants: 0, candidates: 0 };
    const fetchMock = stubJson({
      checks: 2, published: 1, turns: { from: 10, to: 15 }, uncoveredIssues: 0,
      templates: [{
        id: 'siege-report', desk: 'cities-conflict', tags: ['cities'], rules: ['city-under-siege'], stage: 'not-fired',
        printed: 0, funnel, outcomes: {}, scoreTurn: null, bestScore: null, floor: null, printedTurns: [],
      }],
      rules: [{
        id: 'city-under-siege', subject: 'city', checks: 2, subjects: 40, fired: 0, firedChecks: 0,
        stops: [{ key: 'false:0', kind: 'false', guard: 0, source: 'city.is.besieged', reached: 40, count: 40 }],
      }],
    });
    const result = await getReplayCoverage('run-1', 4);

    expect(fetchMock.mock.calls[0]).toEqual([
      '/api/newspaper/replay/coverage?runId=run-1&receiverPlayerID=4',
      { method: 'GET' },
    ]);
    expect(result.templates[0]).toMatchObject({ id: 'siege-report', stage: 'not-fired' });
    expect(result.rules[0].stops[0]).toMatchObject({ guard: 0, count: 40 });
  });

  it('should read one check cutoff and preserve a missing-coverage status', async () => {
    const fetchMock = stubJson({
      turn: 15, status: 'published', printedFloor: 58, rules: {}, templates: {},
      candidates: [{ id: 'c1', template: 'siege-report', subject: 'city:3', rules: ['city-under-siege'], importance: 3, score: 41, outcome: 'outranked' }],
    });
    const result = await getCheckCoverage(15, 'run-1', 4);
    expect(fetchMock.mock.calls[0]).toEqual([
      '/api/newspaper/replay/coverage/15?runId=run-1&receiverPlayerID=4',
      { method: 'GET' },
    ]);
    expect(result.candidates[0]).toMatchObject({ outcome: 'outranked', score: 41 });

    stubJson({ error: 'No coverage for this check' }, 404);
    const error = await getCheckCoverage(10, 'run-1', 4).catch(error => error);
    expect(error).toBeInstanceOf(ReplayApiError);
    expect(error.status).toBe(404);
  });
});
