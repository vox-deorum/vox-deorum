import { describe, expect, it, vi } from 'vitest';
import { archiveVoteRequestSchema } from '../../../../src/newspaper/contracts/archive.js';
import { createInitialPublicationState, publicationStateSchema } from '../../../../src/newspaper/contracts/publication.js';
import { replayEvidenceResponseSchema, replayPreferencesRequestSchema, replaySettingsSchema } from '../../../../src/newspaper/contracts/replay.js';
import { replaySettings } from '../../../helpers/newspaper-replay.js';

/** Build an envelope whose evidence includes falsy values and row references. */
function response() {
  return {
    session: {
      settings: { databasePath: 'recording.db', receiverPlayerID: 0, fromTurn: 10, toTurn: 18, publicationInterval: 5,
        durationUnit: 'recordedTurns', comparisonTurns: 5 },
      speed: { multiplier: 1, source: 'assumedStandard', recordedName: null, label: 'Standard assumption' },
      publicationIntervalTurns: 5, comparisonTurns: 5,
      cursor: { cutoffTurn: 10, previousCheckTurn: 9, finished: false },
    },
    evidence: {
      request: { receiverPlayerID: 0, cutoffTurn: 10, previousCheckTurn: 9 },
      players: [{ subjectID: 0, source: { table: 'PlayerSummaries', id: 3, turn: 10, createdAt: 1010 },
        access: { level: 'exact', source: 'party' }, values: { Gold: 0, FoundedReligion: null } }],
      cities: [], comparisons: { players: [], cities: [] },
      events: [{ source: { table: 'GameEvents', id: 102, turn: 10, createdAt: 2010 }, type: 'TeamSetHasTech',
        access: { level: 'rumor', source: 'met', subjects: { TeamID: { level: 'rumor', source: 'met' } } }, values: { HasTech: false } }],
    },
  };
}

describe('archive contract', () => {
  it('should require a receiving run scope and a replaceable numeric vote', () => {
    const vote = { runId: 'branch-a', receiverPlayerID: 7, itemId: 'article', value: 1 };
    expect(archiveVoteRequestSchema.parse(vote)).toEqual(vote);
    expect(archiveVoteRequestSchema.safeParse({ ...vote, value: 2 }).success).toBe(false);
    expect(archiveVoteRequestSchema.safeParse({ ...vote, runId: undefined }).success).toBe(false);
    expect(replayPreferencesRequestSchema.safeParse({ runId: 'branch-a', receiverPlayerID: 7, frequencyStandardTurns: 3, llmEnabled: false }).success).toBe(true);
  });

  it('should distinguish explicit resume and fresh comparison branch settings', () => {
    const settings = replaySettings('source.db');
    expect(replaySettingsSchema.safeParse({ ...settings, mode: 'resume' }).success).toBe(false);
    expect(replaySettingsSchema.safeParse({ ...settings, mode: 'branch' }).success).toBe(false);
    expect(replaySettingsSchema.safeParse({ ...settings, mode: 'resume', runId: 'existing' }).success).toBe(true);
    expect(replaySettingsSchema.safeParse({ ...settings, mode: 'branch', branchFromRunId: 'baseline', runId: 'comparison' }).success).toBe(true);
  });
});

describe('publication memory contract', () => {
  it('should round-trip new and current memory with the cursor, votes, preferences and series', () => {
    const fresh = createInitialPublicationState();
    expect(publicationStateSchema.parse(fresh)).toEqual(fresh);
    const state = createInitialPublicationState({ frequencyStandardTurns: 3, llmEnabled: true });
    state.lastCheckTurn = 25;
    state.reportingThroughTurn = 20;
    state.votes['published-item'] = 1;
    state.series['city/3/growth'] = { importance: 20, evaluatedTurn: 25, lastPublishedTurn: 20, lastIssueId: 'old-issue', lastItemId: 'published-item' };
    const parsed = publicationStateSchema.parse(state);
    expect(parsed).toEqual(state);
    expect(parsed.preferences).toMatchObject({ frequencyStandardTurns: 3, llmEnabled: true });
  });

  it.each([
    ['an older memory version', { schemaVersion: 6 }],
    ['a future memory version', { schemaVersion: 99 }],
    ['no reporting boundary', { reportingThroughTurn: undefined }],
  ])('should reject memory with %s', (_name, change) => {
    expect(publicationStateSchema.safeParse({ ...createInitialPublicationState(), ...change }).success).toBe(false);
  });
});

describe('replay contract', () => {
  it('should validate serialized evidence with the MCP contract and reject bad tables and cutoff windows', () => {
    const value = JSON.parse(JSON.stringify(response()));
    expect(replayEvidenceResponseSchema.parse(value)).toEqual(value);
    const badTable = structuredClone(value);
    badTable.evidence.players[0].source.table = 'UnrelatedTable';
    expect(replayEvidenceResponseSchema.safeParse(badTable).success).toBe(false);
    const badWindow = structuredClone(value);
    badWindow.evidence.request.previousCheckTurn = 11;
    expect(replayEvidenceResponseSchema.safeParse(badWindow).success).toBe(false);
  });

  it.each([
    { fromTurn: 20, toTurn: 10 }, { receiverPlayerID: 22 }, { publicationInterval: 0 },
    { comparisonTurns: -1 }, { speedMultiplierOverride: 0 }, { speedMultiplierOverride: Infinity },
    { databasePath: '   ' }, { durationUnit: 'years' },
  ])('should reject invalid replay settings %j', change => {
    expect(replaySettingsSchema.safeParse({ ...replaySettings('recording.db'), ...change }).success).toBe(false);
  });
});

describe('contract imports', () => {
  it('should import archive contracts without database or server runtime', async () => {
    vi.resetModules();
    vi.doMock('better-sqlite3', () => { throw new Error('database runtime imported'); });
    vi.doMock('../../../../src/newspaper/replay/session.js', () => { throw new Error('server runtime imported'); });
    try {
      const contracts = await import('../../../../src/newspaper/contracts/archive.js');
      const issues = [{ issueId: 'one', runId: 'a', receiverPlayerID: 0, cutoffTurn: 1, title: 'Paper', itemCount: 1, leadHeadline: null }];
      expect(contracts.archiveListSchema.parse({ issues: [] })).toEqual({ issues: [] });
      expect(contracts.archiveListSchema.parse({ issues })).toEqual({ issues });
    } finally {
      vi.doUnmock('better-sqlite3');
      vi.doUnmock('../../../../src/newspaper/replay/session.js');
    }
  });

  it('should import replay contracts without database, session or query runtime', async () => {
    vi.resetModules();
    vi.doMock('kysely', () => { throw new Error('database runtime imported'); });
    vi.doMock('../../../../src/newspaper/replay/session.js', () => { throw new Error('session runtime imported'); });
    vi.doMock('../../../../../mcp-server/dist/newspaper/evidence/queries.js', () => { throw new Error('query runtime imported'); });
    try {
      const contracts = await import('../../../../src/newspaper/contracts/replay.js');
      expect(contracts.replayEvidenceResponseSchema.parse(response())).toEqual(response());
    } finally {
      vi.doUnmock('kysely');
      vi.doUnmock('../../../../src/newspaper/replay/session.js');
      vi.doUnmock('../../../../../mcp-server/dist/newspaper/evidence/queries.js');
    }
  });
});
