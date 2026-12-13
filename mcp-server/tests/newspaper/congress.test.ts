import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, createLegacyVictoryTable, event, insertVictoryProgress, saveGameCatalog, seedEvidence, summary } from './fixtures.js';

const request = { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 };
const resultsRequest = { receiverPlayerID: 0, previousCheckTurn: 9, cutoffTurn: 10 };
let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

/** A valid diplomatic record with only the fields the newspaper reads. */
function diplomatic(status: string, votesNeeded = 10) {
  return { VotesNeeded: votesNeeded, Status: status, Proposals: {}, ActiveResolutions: {} };
}

/** Insert one recorded Congress reading in the diplomatic victory column. */
async function progress(database: Kysely<KnowledgeDatabase>, id: number, turn: number, value: unknown, createdAt?: number) {
  await insertVictoryProgress(database, id, turn, { diplomatic: value }, { createdAt });
}

describe('public Congress evidence', () => {
  it('should drop proposals by an unmet civilization and measures that name one', async () => {
    await progress(db, 520, 7, {
      VotesNeeded: 10, Status: 'World Congress - Voting in 2 turns',
      Proposals: {
        'Enact: Sanction: Civ3': { Proposer: 'Civ1' },
        'Enact: Civ3ian Sphere of Influence: Manila': { Proposer: 'Civ3' },
        'Enact: Arts Funding': {},
        'Enact: Sanction: Civ1': { Proposer: 'Civ1' }
      },
      ActiveResolutions: { 'World Religion: Civ3ism': { EnactedOn: 2 }, 'Sanction: Civ3': { EnactedOn: 3 } }
    });
    const proposed = (await queryNewspaperEvidence(db, request)).congress!.observations[0]!;
    expect(proposed.proposals).toEqual([
      { name: 'Arts Funding', isEnact: true },
      { name: 'Sanction: Civ1', isEnact: true, proposer: 'Civ1' }
    ]);
    expect(proposed.activeResolutions).toEqual([{ name: 'World Religion: Civ3ism', enactedTurn: 2 }]);
    expect(JSON.stringify(proposed)).not.toMatch(/Civ3(?!ism)/);
  });

  it('should keep the latest usable baseline, one final observation per turn, and original citations', async () => {
    await progress(db, 500, 4, diplomatic('World Congress - Voting in 4 turns', 8), 4104);
    await progress(db, 501, 5, {
      VotesNeeded: 12, Status: 'United Nations - Voting Now', Proposals: {}, ActiveResolutions: {}
    }, 4105);
    await progress(db, 510, 6, { VotesNeeded: 12, Proposals: {} }, 4106);
    await progress(db, 511, 7, {
      VotesNeeded: 10,
      Status: 'World Congress - Voting in 2 turns',
      Proposals: {
        'Enact: World Religion': { Proposer: 'Leader1', Description: 'Choose a religion' },
        'Repeal: Arts Funding': { Proposer: 'Leader2' }
      },
      ActiveResolutions: {
        'World Religion': { Description: 'Choose a religion', EnactedOn: 2 },
        'Open Borders': { Description: '', EnactedOn: 0 }
      }
    }, 4107);
    await progress(db, 512, 8, diplomatic('World Congress - Voting in 3 turns'), 4108);
    await progress(db, 513, 8, { Status: 'World Congress - Voting in 1 turn', Proposals: {} }, 4109);
    await progress(db, 514, 10, 'Unlocked in Atomic or Information eras', 4110);
    await progress(db, 515, 11, diplomatic('World Congress - Voting Now'), 4111);

    const result = await queryNewspaperEvidence(db, request);
    expect(result.congress?.baseline).toMatchObject({
      source: { table: 'VictoryProgress', id: 501, turn: 5, createdAt: 4105 },
      available: true, league: 'United Nations', votingNow: true,
      diplomaticVictoryVotesNeeded: 12, proposals: [], activeResolutions: []
    });
    expect(result.congress?.observations.map(row => row.source.id)).toEqual([511, 513, 514]);

    const proposed = result.congress!.observations[0]!;
    expect(proposed).toMatchObject({
      source: { table: 'VictoryProgress', id: 511, turn: 7, createdAt: 4107 },
      league: 'World Congress', votingNow: false, expectedSessionTurn: 9, diplomaticVictoryVotesNeeded: 10
    });
    expect(proposed.proposals).toEqual([
      { name: 'World Religion', isEnact: true, proposer: 'Leader1', description: 'Choose a religion' },
      { name: 'Arts Funding', isEnact: false, proposer: 'Leader2' }
    ]);
    expect(proposed.activeResolutions).toEqual([
      { name: 'World Religion', description: 'Choose a religion', enactedTurn: 2 },
      { name: 'Open Borders', description: '' }
    ]);

    const sparse = result.congress!.observations[1]!;
    expect(sparse).toMatchObject({ expectedSessionTurn: 9, proposals: [] });
    expect(sparse).not.toHaveProperty('diplomaticVictoryVotesNeeded');
    expect(result.congress!.observations[2]).toMatchObject({
      source: { turn: 10 }, available: false, votingNow: false, proposals: [], activeResolutions: []
    });
    expect(newspaperEvidenceSchema.parse(result)).toEqual(result);
  });

  it.each([
    ['has no rows', async () => {}],
    ['has no victory table', async () => { await db.schema.dropTable('VictoryProgress').execute(); }],
    ['has a victory table without the victory columns', async () => { await createLegacyVictoryTable(db); }],
  ])('should omit Congress and cultural influence evidence when the archive %s', async (_label, prepare) => {
    await prepare();
    const result = await queryNewspaperEvidence(db, request);
    expect(result).not.toHaveProperty('congress');
    expect(result).not.toHaveProperty('culturalInfluence');
    expect(result.players.length).toBeGreaterThan(0);
    expect(newspaperEvidenceSchema.parse(result)).toEqual(result);
  });

  it('should fall back to an earlier baseline and retain timing from an incomplete agenda', async () => {
    await progress(db, 600, 4, diplomatic('World Congress - Voting in 3 turns'), 4204);
    await progress(db, 601, 5, { Status: 'Congress is thinking', Proposals: {} }, 4205);
    await progress(db, 602, 7, diplomatic('World Congress - Voting in 1 turn'), 4207);
    await progress(db, 603, 7, { Proposals: {} }, 4208);
    await progress(db, 604, 8, 'Not available', 4209);
    await progress(db, 605, 9, 'Congress is thinking', 4210);
    await progress(db, 606, 10, { Status: 'World Congress - Voting in 2 turns', Proposals: 'invalid' }, 4211);

    const result = await queryNewspaperEvidence(db, request);
    expect(result.congress?.baseline?.source.id).toBe(600);
    expect(result.congress?.observations).toMatchObject([{ source: { id: 606 }, expectedSessionTurn: 12 }]);
    expect(result.congress?.observations[0]).not.toHaveProperty('proposals');
  });

  it('should keep a known locked baseline when no later observation exists', async () => {
    await progress(db, 800, 4, 'Unlocked in Atomic or Information eras', 4404);

    const result = await queryNewspaperEvidence(db, request);
    expect(result.congress?.baseline).toMatchObject({
      source: { table: 'VictoryProgress', id: 800, turn: 4, createdAt: 4404 },
      available: false, votingNow: false, proposals: [], activeResolutions: []
    });
    expect(result.congress?.observations).toEqual([]);
  });

  it('should not treat comparison or history turns as new Congress observations', async () => {
    await progress(db, 700, 3, diplomatic('World Congress - Voting in 4 turns'), 4303);
    await progress(db, 701, 5, diplomatic('World Congress - Voting in 2 turns'), 4305);
    await progress(db, 702, 6, diplomatic('World Congress - Voting Now'), 4306);

    const result = await queryNewspaperEvidence(db, {
      ...request, historyFromTurn: 3, comparisonRange: { fromTurn: 3, toTurn: 10 }
    });
    expect(result.congress?.baseline?.source.id).toBe(701);
    expect(result.congress?.observations.map(row => row.source.id)).toEqual([702]);
  });

  it('should keep the pre-vote agenda when the final snapshot of that turn has changed', async () => {
    await event(db, 900, 7, 'ResolutionResult', {
      ResolutionType: 'Open Door', IsEnact: true, Passed: true, Decision: 24
    }, 0);
    await progress(db, 801, 7, {
      ...diplomatic('World Congress - Voting Now'),
      Proposals: { 'Enact: Open Door: Prague': { Proposer: 'Civ1' } }
    }, 2006);
    await progress(db, 802, 7, diplomatic('World Congress - Voting in 10 turns'), 2008);
    await progress(db, 803, 8, diplomatic('World Congress - Voting in 9 turns'), 2009);

    const result = await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 7, historyFromTurn: 6 });
    expect(result.congress?.baseline?.source.id).toBe(802);
    expect(result.congress?.observations.map(row => row.source.id)).toEqual([803]);
    expect(result.congress?.voteAgendas).toMatchObject([{
      source: { id: 801, turn: 7, createdAt: 2006 },
      votingNow: true, proposals: [{ name: 'Open Door: Prague', isEnact: true, proposer: 'Civ1' }]
    }]);
    expect(newspaperEvidenceSchema.parse(result)).toEqual(result);
  });
});

describe('public World Congress outcomes', () => {
  it.each([0, 1, 2])('should reach major civilization %i without recorded event access', async playerID => {
    await event(db, 300, 10, 'ResolutionResult', {
      ResolutionType: 'World Religion', ProposerPlayerID: 1, Decision: 0, IsEnact: 1, Passed: 0
    }, 0);
    const evidence = await queryNewspaperEvidence(db, { ...resultsRequest, receiverPlayerID: playerID });
    expect(evidence.events.find(row => row.source.id === 300)).toMatchObject({
      type: 'ResolutionResult', access: { level: 'exact', source: 'public' }, values: { IsEnact: true, Passed: false }
    });
  });

  it('should preserve the recorded result fields and normalize legacy numeric flags', async () => {
    await event(db, 301, 10, 'ResolutionResult', {
      ResolutionType: 7, ProposerPlayerID: 1, Decision: 0, IsEnact: 0, Passed: 1,
      ProposerPlayer: { Name: 'Leader1', Civilization: 'Civ1' }, Tallies: { For: 10, Against: 2 }
    }, 0);

    const projected = (await queryNewspaperEvidence(db, resultsRequest)).events.find(row => row.source.id === 301)!;
    expect(projected.source).toMatchObject({ table: 'GameEvents', id: 301, turn: 10, createdAt: 2010 });
    expect(projected.values).toEqual({
      IsEnact: false, Passed: true, ResolutionType: 7, ProposerPlayerID: 1, ProposerName: 'Civ1'
    });
    expect(projected.values).not.toHaveProperty('Tallies');
  });

  it('should name met players, anonymize unmet ones, and leave out the choice of an unknown decision type', async () => {
    await saveGameCatalog(db, { resolutionChoices: { 7: 'player', 8: 'other' } });
    const ballot = { ProposerPlayerID: 1, IsEnact: 1, Passed: 1 };
    await event(db, 310, 10, 'ResolutionResult', { ...ballot, ResolutionType: 7, Decision: 1 }, 0);
    await event(db, 311, 10, 'ResolutionResult', { ...ballot, ResolutionType: 7, Decision: 3 }, 0);
    await event(db, 312, 10, 'ResolutionResult', { ...ballot, ResolutionType: 8, Decision: 3 }, 0);
    await event(db, 313, 10, 'ResolutionResult', { ...ballot, ResolutionType: 9, Decision: 1 }, 0);
    await event(db, 314, 10, 'ResolutionResult', {
      ResolutionType: 'Embargo', ProposerPlayerID: 3, Decision: 0, IsEnact: 1, Passed: 1,
      ProposerPlayer: { Name: 'Leader3', Civilization: 'Civ3' }
    }, 0);
    await summary(db, 40, 3, 11, 1);
    const { events } = await queryNewspaperEvidence(db, { ...resultsRequest, cutoffTurn: 11 });
    const projected = (id: number) => events.find(row => row.source.id === id)!;
    expect(projected(310).values.Decision).toBe('Civ1');
    expect(projected(311).values.Decision).toEqual({ anonymous: true });
    expect(projected(312).values.Decision).toBe(3);
    expect(projected(313).values).toMatchObject({ ResolutionType: 9, Passed: true });
    expect(projected(313).values).not.toHaveProperty('Decision');
    // Contact on turn 11 does not name the proposer of a turn-10 ballot.
    expect(projected(314).values.ProposerPlayerID).toEqual({ anonymous: true });
    expect(JSON.stringify(projected(314))).not.toContain('Civ3');
  });

  // The recorder writes the Victories row's localized description; the unlocalized type stays readable for older games.
  it.each(['Diplomatic', 'Diplomatic Victory', 'VICTORY_DIPLOMATIC'])('should mark a passed World Leader ballot after a recorded %s win', async victoryType => {
    const ballot = { ResolutionType: 'World Leader', IsEnact: true, Passed: true, ProposerPlayerID: -1, Decision: 1 };
    await event(db, 303, 10, 'ResolutionResult', { ...ballot, Passed: false }, 0);
    await event(db, 304, 10, 'ResolutionResult', { ...ballot, ProposerPlayerID: 0 }, 0);
    await event(db, 305, 10, 'ResolutionResult', ballot, 0);
    await event(db, 306, 10, 'PlayerVictory', {
      PlayerID: 1, VictoryType: victoryType, Player: { Civilization: 'Civ1' }
    }, 0);
    await event(db, 307, 10, 'ResolutionResult', ballot, 0);

    const result = (await queryNewspaperEvidence(db, resultsRequest)).events;
    expect(result.filter(row => row.values.DiplomaticVictory).map(row => row.source.id)).toEqual([305]);
    expect(result.find(row => row.source.id === 305)).toMatchObject({
      values: { ResolutionType: 'World Leader', VictoryWinnerName: 'Civ1' },
      relatedSources: [{ table: 'GameEvents', id: 306, turn: 10 }]
    });
    expect(result.some(row => row.source.id === 306)).toBe(false);
  });

  it.each(['Time', 3])('should still report a passed ballot, unmarked, when victory type %s is not diplomatic', async victoryType => {
    await event(db, 308, 10, 'ResolutionResult', {
      ResolutionType: 'Choose Host', IsEnact: true, Passed: true, ProposerPlayerID: -1, Decision: 1
    }, 0);
    await event(db, 309, 10, 'PlayerVictory', { PlayerID: 1, VictoryType: victoryType }, 0);

    const ballot = (await queryNewspaperEvidence(db, resultsRequest)).events.find(row => row.source.id === 308);
    expect(ballot?.values).toMatchObject({ ResolutionType: 'Choose Host', Passed: true });
    expect(ballot?.values).not.toHaveProperty('DiplomaticVictory');
  });
});
