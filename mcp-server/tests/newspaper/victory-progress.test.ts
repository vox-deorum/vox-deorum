import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, summary } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); });
afterEach(async () => { await db.destroy(); });

/** Store a global progress observation using the same mixed JSON and status columns as the recorder. */
async function progress(
  id: number, turn: number, domination: object | string, science: object | string,
  culture: object | string = 'Not available', diplomatic: object | string = 'Not available'
) {
  await db.insertInto('VictoryProgress').values({
    ID: id, Key: 0, Turn: turn, CreatedAt: id + 2000, Version: id, IsLatest: 0,
    Payload: '{}', Changes: '[]',
    CulturalVictory: typeof culture === 'string' ? culture : JSON.stringify(culture),
    DiplomaticVictory: typeof diplomatic === 'string' ? diplomatic : JSON.stringify(diplomatic),
    DominationVictory: typeof domination === 'string' ? domination : JSON.stringify(domination),
    ScienceVictory: typeof science === 'string' ? science : JSON.stringify(science)
  }).execute();
}

/** Query through the newspaper contract so the same fields survive MCP serialization. */
async function evidenceAt(cutoffTurn: number) {
  const request = { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn };
  return newspaperEvidenceSchema.parse(await queryNewspaperEvidence(db, request)).victoryProgress;
}

describe('newspaper victory progress', () => {
  it('should keep final readings, omit unknown standings and contenders, and publish counts without capital labels', async () => {
    for (const [key, Civilization] of ['Home', 'Neighbor', 'Faraway', 'Twin', 'Twin'].entries()) {
      await db.insertInto('PlayerInformations').values({
        Key: key, TeamID: key, Civilization, Leader: `Leader${key}`, IsMajor: 1, IsHuman: 0, Data: '{}'
      }).execute();
    }
    await summary(db, 2, 0, 5, 2);
    await summary(db, 3, 1, 5, 1);
    await summary(db, 4, 2, 9, 1);
    await summary(db, 5, 3, 5, 1);
    const domination = {
      CapitalsNeeded: 5, Contender: 'Faraway',
      Neighbor: { CapitalsControlled: ['Neighbor City', 'Secret Capital'], CapitalsPercentage: 40 },
      Faraway: { CapitalsControlled: ['Three', 'Four', 'Five'], CapitalsPercentage: 60 },
      Twin: { CapitalsControlled: ['Twin City', 'Hidden City'], CapitalsPercentage: 40 }
    };
    const science = {
      PartsNeeded: 8, Contender: 'Neighbor',
      Home: { ApolloComplete: 0, PartsCompleted: 0, PartsPercentage: 0 },
      Neighbor: { ApolloComplete: 1, PartsCompleted: 2, PartsPercentage: 25 },
      Faraway: { ApolloComplete: 1, PartsCompleted: 1, PartsPercentage: 12 }
    };
    await progress(10, 5, domination, 'Unlocked in the Information era');
    await progress(11, 8, 'Not available', 'Not available');
    await progress(12, 8, domination, science);
    await progress(13, 11, 'Not available', 'Not available');

    const observed = await evidenceAt(10);
    expect(observed?.baseline).toEqual({
      source: { table: 'VictoryProgress', id: 10, turn: 5, createdAt: 2010 },
      domination: { capitalsNeeded: 5, players: [{ playerID: 1, capitalsControlled: 2, capitalsPercentage: 40 }] },
      science: { players: [
        { playerID: 0, apolloComplete: false, partsCompleted: 0 },
        { playerID: 1, apolloComplete: false, partsCompleted: 0 }
      ] }
    });
    expect(observed?.observations).toHaveLength(1);
    expect(observed?.observations[0]).toEqual({
      source: { table: 'VictoryProgress', id: 12, turn: 8, createdAt: 2012 },
      domination: { capitalsNeeded: 5, players: [{ playerID: 1, capitalsControlled: 2, capitalsPercentage: 40 }] },
      science: { partsNeeded: 8, contenderPlayerID: 1, players: [
        { playerID: 0, apolloComplete: false, partsCompleted: 0, partsPercentage: 0 },
        { playerID: 1, apolloComplete: true, partsCompleted: 2, partsPercentage: 25 }
      ] }
    });
    expect((await evidenceAt(11))?.observations.at(-1)).toEqual({
      source: { table: 'VictoryProgress', id: 13, turn: 11, createdAt: 2013 }
    });
  });

  it('should publish dated aggregate culture and delegate standings without nested identities or invented counts', async () => {
    for (const [Key, Civilization] of ['Home', 'Neighbor', 'Faraway', 'Twin', 'Twin'].entries()) {
      await db.insertInto('PlayerInformations').values({
        Key, TeamID: Key, Civilization, Leader: `Leader${Key}`, IsMajor: 1, IsHuman: 0, Data: '{}'
      }).execute();
      await summary(db, Key + 1, Key, Key === 2 ? 9 : 5, Key === 0 ? 2 : 1);
    }
    await progress(10, 5, 'Not available', 'Not available', {
      CivsNeeded: 4, Home: { Influences: { Faraway: { InfluenceLevel: 'Influential' } } },
      Neighbor: { InfluentialCivs: 0 }, Faraway: { InfluentialCivs: 2 }
    }, 'Unlocked in Atomic or Information eras');
    await progress(12, 8, 'Not available', 'Not available', {
      CivsNeeded: 4, Contender: 'Faraway', Neighbor: { InfluentialCivs: 2, Influences: { Faraway: {} } },
      Faraway: { InfluentialCivs: 3 }, Twin: { InfluentialCivs: 1 }
    }, {
      VotesNeeded: 40, Contender: 'Faraway', Home: { Delegates: 0 }, Neighbor: { Delegates: 23 },
      Faraway: { Delegates: 30 }, Twin: { Delegates: 10 }, Proposals: { 'Private commitment': {} }
    });

    expect(await evidenceAt(10)).toEqual({
      baseline: {
        source: { table: 'VictoryProgress', id: 10, turn: 5, createdAt: 2010 },
        culture: { civsNeeded: 4, players: [{ playerID: 1, influentialCivs: 0 }] }
      },
      observations: [{
        source: { table: 'VictoryProgress', id: 12, turn: 8, createdAt: 2012 },
        culture: { civsNeeded: 4, players: [{ playerID: 1, influentialCivs: 2 }] },
        diplomatic: { votesNeeded: 40, players: [{ playerID: 0, delegates: 0 }, { playerID: 1, delegates: 23 }] }
      }]
    });
  });

  it('should keep available tracks when older recordings omit other victory columns', async () => {
    await progress(10, 5, { CapitalsNeeded: 5 }, 'Not available');
    await db.schema.alterTable('VictoryProgress').dropColumn('CulturalVictory').execute();
    await db.schema.alterTable('VictoryProgress').dropColumn('DiplomaticVictory').execute();
    await db.schema.alterTable('VictoryProgress').dropColumn('ScienceVictory').execute();
    expect((await evidenceAt(10))?.baseline?.domination).toEqual({ capitalsNeeded: 5, players: [] });
  });

  it('should read older recordings without a victory table', async () => {
    await db.schema.dropTable('VictoryProgress').execute();
    expect(await evidenceAt(10)).toBeUndefined();
  });
});
