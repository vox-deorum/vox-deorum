import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { readEvents } from '../../src/knowledge/history.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { newspaperGameCatalogKey } from '../../src/newspaper/evidence/game-catalog.js';
import { createEvidenceDatabase, event, seedEvidence, summary } from './fixtures.js';

const request = { receiverPlayerID: 0, previousCheckTurn: 9, cutoffTurn: 10 };
let db: Kysely<KnowledgeDatabase>;

beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('public World Congress outcomes', () => {
  it('should reach every major civilization through dated reads without changing stored flags', async () => {
    await event(db, 300, 10, 'ResolutionResult', {
      ResolutionType: 'World Religion', ProposerPlayerID: 1, Decision: 0, IsEnact: 1, Passed: 0
    }, 0);

    for (const playerID of [0, 1, 2]) {
      const rows = await readEvents(db, { PlayerID: playerID, FromTurn: 10, ToTurn: 10 });
      expect(rows.map(row => row.ID)).toContain(300);
      const evidence = await queryNewspaperEvidence(db, { ...request, receiverPlayerID: playerID });
      expect(evidence.events.find(row => row.source.id === 300)).toMatchObject({
        type: 'ResolutionResult', values: { IsEnact: true, Passed: false }
      });
    }

    const stored = await db.selectFrom('GameEvents').selectAll().where('ID', '=', 300).executeTakeFirstOrThrow();
    expect(stored.Player0).toBe(0);
    expect(stored.Player1 ?? 0).toBe(0);
  });

  it('should preserve the recorded result fields and normalize legacy numeric flags', async () => {
    await event(db, 301, 10, 'ResolutionResult', {
      ResolutionType: 7, ProposerPlayerID: 1, Decision: 0, IsEnact: 0, Passed: 1,
      ProposerPlayer: { Name: 'Leader1', Civilization: 'Civ1' }, Tallies: { For: 10, Against: 2 }
    }, 0);

    const projected = (await queryNewspaperEvidence(db, request)).events.find(row => row.source.id === 301)!;
    expect(projected.source).toMatchObject({ table: 'GameEvents', id: 301, turn: 10, createdAt: 2010 });
    expect(projected.values).toEqual({
      IsEnact: false, Passed: true, ResolutionType: 7, ProposerPlayerID: 1, ProposerName: 'Civ1'
    });
    expect(projected.values).not.toHaveProperty('Tallies');
  });

  it('should name known player choices, hide unmet ones, and preserve known non-player choices', async () => {
    await db.insertInto('GameMetadata').values({
      Key: newspaperGameCatalogKey, Value: JSON.stringify({
        units: {}, buildings: {}, improvements: {}, resolutionChoices: { 7: 'player', 8: 'other' }
      })
    }).execute();
    const ballot = { ProposerPlayerID: 1, IsEnact: 1, Passed: 1 };
    await event(db, 310, 10, 'ResolutionResult', { ...ballot, ResolutionType: 7, Decision: 1 }, 0);
    await event(db, 311, 10, 'ResolutionResult', { ...ballot, ResolutionType: 7, Decision: 3 }, 0);
    await event(db, 312, 10, 'ResolutionResult', { ...ballot, ResolutionType: 8, Decision: 3 }, 0);
    await summary(db, 40, 3, 11, 1);
    const { events } = await queryNewspaperEvidence(db, { ...request, cutoffTurn: 11 });
    expect(events.find(row => row.source.id === 310)?.values.Decision).toBe('Civ1');
    expect(events.find(row => row.source.id === 311)?.values.Decision).toEqual({ anonymous: true });
    expect(events.find(row => row.source.id === 312)?.values.Decision).toBe(3);
  });

  it('should anonymize a proposer the receiver had not met', async () => {
    await event(db, 302, 10, 'ResolutionResult', {
      ResolutionType: 'Embargo', ProposerPlayerID: 3, Decision: 0, IsEnact: 1, Passed: 1,
      ProposerPlayer: { Name: 'Leader3', Civilization: 'Civ3' }
    }, 0);

    const projected = (await queryNewspaperEvidence(db, request)).events.find(row => row.source.id === 302)!;
    expect(projected.values.ProposerPlayerID).toEqual({ anonymous: true });
    expect(JSON.stringify(projected)).not.toContain('Civ3');
  });

  it.each(['Diplomatic', 'Diplomatic Victory', 'VICTORY_DIPLOMATIC'])('should mark a recorded %s win', async victoryType => {
    const ballot = { ResolutionType: 'World Leader', IsEnact: true, Passed: true, ProposerPlayerID: -1, Decision: 1 };
    await event(db, 303, 10, 'ResolutionResult', { ...ballot, Passed: false }, 0);
    await event(db, 304, 10, 'ResolutionResult', { ...ballot, ProposerPlayerID: 0 }, 0);
    await event(db, 305, 10, 'ResolutionResult', ballot, 0);
    await event(db, 306, 10, 'PlayerVictory', {
      PlayerID: 1, VictoryType: victoryType, Player: { Civilization: 'Civ1' }
    }, 0);
    await event(db, 307, 10, 'ResolutionResult', ballot, 0);

    const result = (await queryNewspaperEvidence(db, request)).events;
    expect(result.filter(row => row.values.DiplomaticVictory).map(row => row.source.id)).toEqual([305]);
    expect(result.find(row => row.source.id === 305)).toMatchObject({
      values: { ResolutionType: 'World Leader', VictoryWinnerName: 'Civ1' },
      relatedSources: [{ table: 'GameEvents', id: 306, turn: 10 }]
    });
    expect(result.some(row => row.source.id === 306)).toBe(false);
  });

  it.each(['Time', 3])('should leave a passed ballot ordinary when victory type %s does not establish diplomacy', async victoryType => {
    await event(db, 308, 10, 'ResolutionResult', {
      ResolutionType: 'Choose Host', IsEnact: true, Passed: true, ProposerPlayerID: -1, Decision: 1
    }, 0);
    await event(db, 309, 10, 'PlayerVictory', { PlayerID: 1, VictoryType: victoryType }, 0);

    const result = (await queryNewspaperEvidence(db, request)).events;
    expect(result.find(row => row.source.id === 308)?.values).not.toHaveProperty('DiplomaticVictory');
  });
});
