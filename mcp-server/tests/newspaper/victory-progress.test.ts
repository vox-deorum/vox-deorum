import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { projectCulturalInfluence } from '../../src/newspaper/evidence/cultural-influence.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, insertPlayer, insertVictoryProgress, seedEvidence, summary } from './fixtures.js';

// Both describes read the recorded VictoryProgress table.
let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); });
afterEach(async () => { await db.destroy(); });

/** Build a cultural victory payload keyed by recorded civilization labels. */
function cultural(influences: Record<string, Record<string, string>>): Record<string, unknown> {
  return {
    CivsNeeded: Math.max(0, Object.keys(influences).length - 1),
    Contender: null,
    ...Object.fromEntries(Object.entries(influences).map(([label, entries]) => [
      label, { InfluentialCivs: 0, Influences: entries, PolicyPercentage: 0 }
    ]))
  };
}

/** Insert one global cultural reading, or another player's row when a key is given. */
async function culturalProgress(id: number, turn: number, value: unknown, key = 0): Promise<void> {
  await insertVictoryProgress(db, id, turn, { culture: value }, { key, createdAt: 4000 + id });
}

/** Build a recorded cultural row for direct projection. */
function culturalRow(value: unknown) {
  return { ID: 20, Turn: 10, CreatedAt: 4020, CulturalVictory: value };
}

/** Build public major identities, with optional label and major overrides. */
function identities(labels: Record<number, string>, minors: number[] = []) {
  return Object.entries(labels).map(([key, Civilization]) => ({
    Key: Number(key), TeamID: Number(key), Civilization, Leader: `Leader${key}`, IsMajor: minors.includes(Number(key)) ? 0 : 1
  })) as any[];
}

/** Query the receiver's cultural influence evidence for the window after turn 5. */
async function culturalInfluence() {
  return (await queryNewspaperEvidence(db, { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 })).culturalInfluence;
}

/** Store a global progress observation using the same mixed JSON and status columns as the recorder. */
async function standingsProgress(
  id: number, turn: number, domination: object | string, science: object | string,
  culture: object | string = 'Not available', diplomatic: object | string = 'Not available'
) {
  await insertVictoryProgress(db, id, turn, { domination, science, culture, diplomatic }, { createdAt: id + 2000 });
}

/** Record the five majors, two of which share the label Twin. */
async function insertStandingsPlayers() {
  for (const [key, civilization] of ['Home', 'Neighbor', 'Faraway', 'Twin', 'Twin'].entries()) await insertPlayer(db, key, civilization);
}

/** Query through the newspaper contract so the same fields survive MCP serialization. */
async function evidenceAt(cutoffTurn: number) {
  const request = { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn };
  return newspaperEvidenceSchema.parse(await queryNewspaperEvidence(db, request)).victoryProgress;
}

describe('culture', () => {
  beforeEach(async () => { await seedEvidence(db); });

  it('should read the latest baseline and only the final global reading per turn', async () => {
    await culturalProgress(10, 3, cultural({ Civ0: { Civ1: 'Exotic (10%) - ' } }));
    await culturalProgress(11, 5, cultural({ Civ0: { Civ1: 'Familiar (20%) - ' } }));
    await culturalProgress(18, 5, cultural({ Civ0: { Civ1: 'Dominant (200%) - ' } }), 1);
    await culturalProgress(12, 6, cultural({ Civ0: { Civ1: 'Familiar (25%) - ' } }));
    await culturalProgress(13, 7, cultural({ Civ0: { Civ1: 'Familiar (30%) - ' } }));
    await culturalProgress(14, 7, cultural({ Civ0: { Civ1: 'Popular (40%) - ' } }));
    await culturalProgress(15, 8, cultural({ Civ0: { Civ1: 'Popular (45%) - ' } }));
    await culturalProgress(16, 9, cultural({ Civ0: { Civ1: 'Popular (50%) - ' } }), 1);
    await culturalProgress(17, 11, cultural({ Civ0: { Civ1: 'Influential (101%) - ' } }));

    const evidence = await culturalInfluence();
    expect(evidence?.baseline?.source).toEqual({ table: 'VictoryProgress', id: 11, turn: 5, createdAt: 4011 });
    expect(evidence?.baseline?.readings).toEqual([{ otherPlayerID: 1, direction: 'outgoing', level: 'Familiar', percentage: 20 }]);
    expect(evidence?.observations.map(row => row.source.id)).toEqual([12, 14, 15]);
  });

  it('should parse every recorded level, trend, ratio, and turning point in both directions', () => {
    const players = identities(Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map(key => [key, `Civ${key}`])));
    const observation = projectCulturalInfluence(culturalRow(cultural({
      Civ0: {
        Civ1: 'Influential (120%) - Rising (4 turns to Influential, tourism/culture ratio 20%)',
        Civ2: 'Popular (75%) - Falling (tourism/culture ratio -6%)',
        Civ3: 'Familiar (20%) - Static (tourism/culture ratio 0%)',
        Civ4: 'Dominant (200%) - Rising Slowly (tourism/culture ratio 1%)',
        Civ5: 'Exotic (10%) - ',
        Civ6: 'Influential (140%) - Rising (tourism/culture ratio 15%)'
      },
      Civ1: { Civ0: 'Popular (75%) - Rising (tourism/culture ratio 12%)' },
      Civ2: { Civ0: 'Popular (75%) - Accelerating (tourism/culture ratio 3%)' }
    })), 0, players, () => true);
    expect(observation.source).toMatchObject({ table: 'VictoryProgress', id: 20, turn: 10 });
    expect(observation.readings).toEqual([
      {
        otherPlayerID: 1, direction: 'outgoing', level: 'Influential', percentage: 120,
        trend: 'Rising', turnsToInfluential: 4, tourismCultureRatio: 20
      },
      {
        otherPlayerID: 1, direction: 'incoming', level: 'Popular', percentage: 75,
        trend: 'Rising', tourismCultureRatio: 12
      },
      {
        otherPlayerID: 2, direction: 'outgoing', level: 'Popular', percentage: 75,
        trend: 'Falling', tourismCultureRatio: -6
      },
      {
        otherPlayerID: 3, direction: 'outgoing', level: 'Familiar', percentage: 20,
        trend: 'Static', tourismCultureRatio: 0
      },
      {
        otherPlayerID: 4, direction: 'outgoing', level: 'Dominant', percentage: 200,
        trend: 'Rising Slowly', tourismCultureRatio: 1
      },
      { otherPlayerID: 5, direction: 'outgoing', level: 'Exotic', percentage: 10 },
      {
        otherPlayerID: 6, direction: 'outgoing', level: 'Influential', percentage: 140,
        trend: 'Rising', tourismCultureRatio: 15
      }
    ]);
  });

  it.each([
    ['every other player is unknown', identities({ 0: 'Civ0', 1: 'Civ1', 2: 'Civ2', 3: 'Civ3', 4: 'Civ1' }, [3]), false, []],
    ['labels are shared or name a city-state', identities({ 0: 'Civ0', 1: 'Civ1', 2: 'Civ2', 3: 'Civ3', 4: 'Civ1' }, [3]), true, [
      { otherPlayerID: 2, direction: 'outgoing', level: 'Familiar', percentage: 30, trend: 'Static', tourismCultureRatio: 0 }
    ]],
    ['the receiver label is shared', identities({ 0: 'Civ0', 1: 'Civ1', 2: 'Civ2', 9: 'Civ0' }), true, []],
  ])('should keep only known, uniquely resolved major labels when %s', (_label, players, known, readings) => {
    const row = culturalRow(cultural({
      Civ0: {
        Civ1: 'Popular (60%) - Static (tourism/culture ratio 0%)',
        Civ2: 'Familiar (30%) - Static (tourism/culture ratio 0%)',
        Civ3: 'Exotic (10%) - '
      }
    }));
    expect(projectCulturalInfluence(row, 0, players, () => known).readings).toEqual(readings);
  });

  it('should keep a malformed or status row as an empty observation inside the sequence', async () => {
    await culturalProgress(50, 5, cultural({ Civ0: { Civ1: 'Familiar (20%) - Static (tourism/culture ratio 0%)' } }));
    await culturalProgress(51, 7, cultural({ Civ0: { Civ1: 'Familiar (20%) - Accelerating (x)' } }));
    await culturalProgress(52, 9, 'Not available');
    await culturalProgress(53, 10, cultural({ Civ0: { Civ1: 'Popular (40%) - Static (tourism/culture ratio 0%)' } }));

    const evidence = await culturalInfluence();
    expect(evidence?.baseline?.readings).toEqual([
      { otherPlayerID: 1, direction: 'outgoing', level: 'Familiar', percentage: 20, trend: 'Static', tourismCultureRatio: 0 }
    ]);
    expect(evidence?.observations.map(row => [row.source.id, row.readings])).toEqual([
      [51, []],
      [52, []],
      [53, [{ otherPlayerID: 1, direction: 'outgoing', level: 'Popular', percentage: 40, trend: 'Static', tourismCultureRatio: 0 }]]
    ]);
  });
});

describe('standings', () => {
  it('should keep final readings, omit unknown standings and contenders, and publish counts without capital labels', async () => {
    await insertStandingsPlayers();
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
    await standingsProgress(10, 5, domination, 'Unlocked in the Information era');
    await standingsProgress(11, 8, 'Not available', 'Not available');
    await standingsProgress(12, 8, domination, science);
    await standingsProgress(13, 11, 'Not available', 'Not available');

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
    await insertStandingsPlayers();
    for (const key of [0, 1, 2, 3, 4]) await summary(db, key + 1, key, key === 2 ? 9 : 5, key === 0 ? 2 : 1);
    await standingsProgress(10, 5, 'Not available', 'Not available', {
      CivsNeeded: 4, Home: { Influences: { Faraway: { InfluenceLevel: 'Influential' } } },
      Neighbor: { InfluentialCivs: 0 }, Faraway: { InfluentialCivs: 2 }
    }, 'Unlocked in Atomic or Information eras');
    await standingsProgress(12, 8, 'Not available', 'Not available', {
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

  it.each([
    ['omit other victory columns', async () => {
      await standingsProgress(10, 5, { CapitalsNeeded: 5 }, 'Not available');
      for (const column of ['CulturalVictory', 'DiplomaticVictory', 'ScienceVictory']) {
        await db.schema.alterTable('VictoryProgress').dropColumn(column).execute();
      }
    }, { baseline: { source: { table: 'VictoryProgress', id: 10, turn: 5, createdAt: 2010 }, domination: { capitalsNeeded: 5, players: [] } },
      observations: [] }],
    ['have no victory table', async () => { await db.schema.dropTable('VictoryProgress').execute(); }, undefined],
  ])('should keep the available tracks when older recordings %s', async (_label, prepare, expected) => {
    await prepare();
    expect(await evidenceAt(10)).toEqual(expected);
  });
});
