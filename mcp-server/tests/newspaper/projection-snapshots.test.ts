import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { projectNewspaperPlayer, projectNewspaperCity } from '../../src/newspaper/evidence/projection.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { isAnonymousSubject } from '../../src/newspaper/contracts/evidence.js';
import { projectionContext as context, expectNoUnmetIdentity, cityObservation, createEvidenceDatabase, seedEvidence } from './fixtures.js';

describe('national snapshots', () => {
  it('reads a met civilization in full, keeping only deals that name met civilizations', () => {
    const values = projectNewspaperPlayer({ ID: 7, Key: 1, Turn: 9, CreatedAt: 1009, Player0: 1, Era: 'Classical Era',
      Votes: 3, Resources: { Iron: 2 }, MilitaryUnits: 4, MilitaryStrength: 40,
      DiplomaticDeals: {
        Civ2: [{ WeGive: ['Open Borders'], TheyGive: [] }, { WeGive: ['Declare War on Civ3'], TheyGive: [] }],
        Civ3: [{ WeGive: ['40 Gold'], TheyGive: [] }]
      },
      Relationships: { Civ2: ['At War'] }, MajorAlly: 'Civ2' } as any, context())!.values;
    expect(values).toMatchObject({ Era: 'Classical Era', Votes: 3, Resources: { Iron: 2 }, MilitaryUnits: 4, MilitaryStrength: 40,
      DiplomaticDeals: { Civ2: [{ WeGive: ['Open Borders'], TheyGive: [] }] } });
    expect(values).not.toHaveProperty('Relationships');
    expect(values).not.toHaveProperty('MajorAlly');
    expectNoUnmetIdentity(values);
  });

  it('includes own full-visibility national facts, preserving zero, null and missing values', () => {
    const own = { ID: 7, Key: 0, Turn: 9, CreatedAt: 1009, Player0: 2,
      Votes: 0, Resources: null, MilitaryUnits: 0, MilitarySupply: 0, DiplomaticDeals: null,
      Relationships: { Civ1: ['At War'] }, MajorAlly: 'Civ1' } as any;
    expect(projectNewspaperPlayer(own, context())!.values)
      .toEqual({ Votes: 0, Resources: null, MilitaryUnits: 0, MilitarySupply: 0, DiplomaticDeals: null });
    const sparse = projectNewspaperPlayer({ ID: 7, Key: 0, Turn: 9, CreatedAt: 1009, Player0: 2,
      Gold: 0, FoundedReligion: null, GoldenAge: false } as any, context());
    expect(sparse?.values).toEqual({ Gold: 0, FoundedReligion: null, GoldenAge: false });
  });

  it('keeps recorded military strength and score for any visible player', () => {
    const foreign = { ID: 7, Key: 1, Turn: 9, CreatedAt: 1009, Player0: 1, Score: 42, MilitaryStrength: 42 } as any;
    expect(projectNewspaperPlayer(foreign, context())?.values).toMatchObject({ Score: 42, MilitaryStrength: 42 });
    expect(projectNewspaperPlayer({ ...foreign, Key: 0, MilitaryStrength: 0, Player0: 2 }, context())?.values)
      .toHaveProperty('MilitaryStrength', 0);
    expect(projectNewspaperPlayer({ ...foreign, Player0: 0 }, context())).toBeUndefined();
  });

  it('keeps a visible known city-state with no selected values and omits unknown or hidden rows', () => {
    const cityState = { ID: 8, Key: 5, Turn: 9, CreatedAt: 1009, Player0: 1, Relationships: { Civ0: 'Friendly' }, MajorAlly: null } as any;
    const ctx = context();
    ctx.players = [...ctx.players, { Key: 5, TeamID: 5, IsMajor: 0, Civilization: 'Civ5' } as any];
    expect(projectNewspaperPlayer(cityState, ctx)?.values).toEqual({});
    expect(projectNewspaperPlayer({ ...cityState, Key: 6 }, ctx)).toBeUndefined();
    expect(projectNewspaperPlayer({ ...cityState, Player0: 0 }, ctx)).toBeUndefined();
  });

  it('exposes the receiver’s quest terms for a visible city-state', () => {
    const ctx = context();
    ctx.players[2].IsMajor = 0;
    const pyramids = { Type: 'MINOR_CIV_QUEST_CONSTRUCT_WONDER', Scope: 'Personal',
      Target: { Kind: 'Building', ID: 7, Name: 'Pyramids' }, TurnsRemaining: 3, EndTurn: 12, Rewards: ['44 Influence'],
      Description: 'They want you to build Pyramids.', Text: 'They want you to build Pyramids. (Turns remaining: 3)' };
    const porcelain = { Type: 'MINOR_CIV_QUEST_CONNECT_RESOURCE', Scope: 'Personal',
      Target: { Kind: 'Resource', ID: 4, Name: 'Porcelain' }, TurnsRemaining: 1, EndTurn: 10, Rewards: ['100 Gold'],
      Description: 'They want you to connect Porcelain.', Text: 'They want you to connect Porcelain.' };
    const summary = { ID: 12, Turn: 10, CreatedAt: 3010, Key: 2, Player0: 1,
      Quests: { Version: 1, Player0: [pyramids], Player1: [porcelain] } };
    expect(projectNewspaperPlayer(summary as any, ctx)?.values).toEqual({
      QuestDeadlines: [12],
      QuestTerms: [{ deadline: 12, type: 'Build a wonder', condition: 'Build Pyramids.', reward: '44 Influence' }],
    });
    expect(projectNewspaperPlayer({ ...summary, Quests: { ...summary.Quests, Player0: [] } } as any, ctx)?.values)
      .toEqual({ QuestDeadlines: [] });
    // Older rows hold tooltip text with no reliable owner, so they give no quest facts.
    expect(projectNewspaperPlayer({ ...summary, Quests: { Player0: [pyramids.Text], Player1: [porcelain.Text] } } as any, ctx)?.values)
      .toEqual({});
    expect(projectNewspaperPlayer({ ...summary, Key: 1 } as any, ctx)?.values).toEqual({});
  });

  it('gives a basic record policy names, unit counts and strength, and keeps detailed-only fields for detailed access', () => {
    const summary = { ID: 7, Key: 1, Turn: 9, CreatedAt: 1009, Player0: 1, Gold: 5,
      PolicyBranches: { Tradition: ['A', 'B'] }, MilitaryUnits: 3, MilitaryStrength: 40,
      CurrentResearch: 'Writing', NextPolicyTurns: 4, SciencePerTurn: 3, FaithPerTurn: 2, MilitarySupply: 9,
      OutgoingTradeRoutes: { 'Capital1 => Capital2 (Civ2)': { FromGold: 2 } } } as any;
    const detailedOnly = ['CurrentResearch', 'NextPolicyTurns', 'SciencePerTurn', 'FaithPerTurn', 'MilitarySupply', 'OutgoingTradeRoutes'];
    const basic = projectNewspaperPlayer(summary, context())!.values;
    expect(basic).toMatchObject({ Gold: 5, PolicyBranches: { Tradition: ['A', 'B'] }, MilitaryUnits: 3, MilitaryStrength: 40 });
    for (const field of detailedOnly) expect(basic, field).not.toHaveProperty(field);
    const detailed = projectNewspaperPlayer({ ...summary, Player0: 2 }, context())!.values;
    for (const field of detailedOnly) expect(detailed, field).toHaveProperty(field, summary[field]);
  });
});

describe('city snapshots', () => {
  it('exposes recorded production, yields and buildings for a revealed city and nothing for a hidden one', () => {
    const city = { ID: 12, Key: 8, Turn: 10, CreatedAt: 3010, Player0: 1, Name: 'Harbor',
      HitPoints: 50, MaxHitPoints: 100, Population: 0, IsOccupied: false, IsCapital: 1, RazingTurns: 0,
      Wonders: ['Beacon'], ImportantBuildings: ['Library'], FoodPerTurn: -1, ProductionPerTurn: 6 };
    expect(projectNewspaperCity(city as any, context())!.values).toMatchObject({ HitPoints: 50, Population: 0, IsOccupied: false,
      IsCapital: 1, RazingTurns: 0, Wonders: ['Beacon'], ImportantBuildings: ['Library'], FoodPerTurn: -1, ProductionPerTurn: 6 });
    expect(projectNewspaperCity({ ...city, Player0: 0 } as any, context())).toBeUndefined();
    expect(projectNewspaperCity({ ...city, Player0: undefined } as any, context())).toBeUndefined();
  });

  it('keeps a revealed city of an unmet civilization but replaces its owner with the anonymous marker', () => {
    const city = { ID: 12, Key: 8, Turn: 10, CreatedAt: 3010, Player0: 1, Name: 'Harbor', Owner: 'Civ3', X: 5, Y: 5 };
    const projected = projectNewspaperCity(city as any, context())!;
    expect(projected.values.Name).toBe('Harbor');
    expect(isAnonymousSubject(projected.values.Owner)).toBe(true);
    expect(projected.values).not.toHaveProperty('OwnerID');
    expect(JSON.stringify(projected)).not.toContain('Civ3');
    expect(projectNewspaperCity({ ...city, Owner: 'Civ1' } as any, context())!.values.Owner).toBe('Civ1');
  });
});

describe('newspaper city unhappiness', () => {
  const request = { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 12, historyFromTurn: 10 };
  let db: Kysely<KnowledgeDatabase>;
  beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
  afterEach(async () => { await db.destroy(); });

  it('reports recorded causes for any visible city and keeps an observed empty reading', async () => {
    await cityObservation(db, { ID: 22, Key: 43, Turn: 12, Owner: 'Civ0', Player0: 2, UnhappinessSources: { Culture: 3, Distress: 1 } });
    await cityObservation(db, { ID: 23, Key: 44, Turn: 12, Player0: 1, UnhappinessSources: { Culture: 2 } });
    await cityObservation(db, { ID: 24, Key: 45, Turn: 12, Owner: 'Civ0', Player0: 2, UnhappinessSources: {} });
    await cityObservation(db, { ID: 25, Key: 46, Turn: 12, Owner: 'Civ0', Player0: 2, UnhappinessSources: null });

    const evidence = await queryNewspaperEvidence(db, request);

    const full = evidence.cities.find(row => row.subjectID === 43);
    expect(full?.values.UnhappinessSources).toEqual({ Culture: 3, Distress: 1 });
    expect(full?.source).toMatchObject({ table: 'CityInformations', id: 22, turn: 12 });
    expect(evidence.cities.find(row => row.subjectID === 44)?.values).toMatchObject({ UnhappinessSources: { Culture: 2 } });
    expect(evidence.cities.find(row => row.subjectID === 45)).toMatchObject({
      values: { UnhappinessSources: {} }, source: { table: 'CityInformations', id: 24, turn: 12 }
    });
    expect(evidence.cities.find(row => row.subjectID === 46)?.values).not.toHaveProperty('UnhappinessSources');
  });

  it('reads old recordings without the causes column', async () => {
    await db.updateTable('CityInformations').set({ Player0: 2, Owner: 'Civ0' }).where('ID', '=', 21).execute();
    await db.schema.alterTable('CityInformations').dropColumn('UnhappinessSources').execute();

    const evidence = await queryNewspaperEvidence(db, request);
    const projected = evidence.cities.find(row => row.subjectID === 42);
    expect(projected?.values).toHaveProperty('HappinessDelta', 0);
    expect(projected?.values).not.toHaveProperty('UnhappinessSources');
  });
});
