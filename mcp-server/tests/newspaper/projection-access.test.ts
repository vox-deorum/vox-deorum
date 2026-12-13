import { describe, expect, it } from 'vitest';
import { projectNewspaperPlayer, projectNewspaperCity, projectNewspaperEvent } from '../../src/newspaper/evidence/projection.js';
import { projectionContext as context, eventRow as row } from './fixtures.js';

describe('access grade', () => {
  it('grades our own news as party', () => {
    const own = projectNewspaperEvent(row('CityConstructed', { OwnerID: 0, CityID: 8, BuildingType: 'Granary' }), context())!;
    expect(own.access).toMatchObject({ level: 'exact', source: 'party' });
  });

  it('flags only the receiver\'s unique buildings', () => {
    const gameCatalog = { units: {}, improvements: {}, buildings: { 'Coffee House': ['Civ0', 'Civ1'] } };
    const built = { OwnerID: 0, CityID: 8, BuildingType: 'Coffee House' };
    expect(projectNewspaperEvent(row('CityConstructed', built), { ...context(), gameCatalog })?.values)
      .toMatchObject({ Building: 'Coffee House', UniqueBuilding: true });
    expect(projectNewspaperEvent(row('CityConstructed', { ...built, BuildingType: 'Granary', UniqueBuilding: true }), { ...context(), gameCatalog })?.values)
      .not.toHaveProperty('UniqueBuilding');
    const foreign = projectNewspaperEvent(row('CityConstructed', { ...built, OwnerID: 1 }), { ...context(), gameCatalog });
    expect(foreign?.values).toMatchObject({ Building: 'Coffee House', OwnerID: 1 });
    expect(foreign?.values).not.toHaveProperty('UniqueBuilding');
  });

  it('only projects completed unique improvements with known names to their builder', () => {
    const gameCatalog = { units: {}, buildings: {}, improvements: { 'Terrace Farm': ['Civ0'] } };
    const finished = { PlayerID: 0, PlotX: 1, PlotY: 2, Plot: { City: 'Terrace', Population: 6 }, ImprovementType: 'Terrace Farm' };
    expect(projectNewspaperEvent(row('BuildFinished', finished), { ...context(), gameCatalog })?.values)
      .toMatchObject({ PlotX: 1, PlotY: 2, Plot: { City: 'Terrace' }, Improvement: 'Terrace Farm', UniqueImprovement: true });
    for (const change of [{ PlayerID: 1 }, { ImprovementType: -1 }, { ImprovementType: 'Farm', UniqueImprovement: undefined }]) {
      expect(projectNewspaperEvent(row('BuildFinished', { ...finished, ...change }, 2), { ...context(), gameCatalog })).toBeUndefined();
    }
  });

  it.each([[undefined, 'rumor', 'met', undefined], [199, 'coarse', 'diplomat', 199], [200, 'exact', 'diplomat', 200]] as const)(
    'grades a met civilization with %s diplomat points from before the event as %s',
    (points, level, grade, expectedPoints) => {
      const projected = projectNewspaperEvent(row('PlayerAdoptPolicy', { PlayerID: 1, PolicyID: 'Aristocracy' }, 0), context(points))!;
      expect(projected.access.subjects?.PlayerID).toEqual({ level, source: grade, ...(expectedPoints === undefined ? {} : { points: expectedPoints }) });
      // The editor reads the event's top-level grade, which must agree with the subject's.
      expect(projected.access).toMatchObject({ level, source: grade });
    });

  it.each([
    [['Distance: Close', 'Defensive Pact', 'Research Agreement', 'Declaration of Friendship'], 'defensivePact'],
    [['Distance: Close', 'Research Agreement', 'Declaration of Friendship'], 'researchAgreement'],
    [['Distance: Close', 'Declaration of Friendship'], 'friendship'],
    [['Distance: Close', 'Open Borders'], 'met']
  ])('grades a civilization from our recorded agreements %j', (entries, expected) => {
    const ctx = context();
    (ctx.summaries[0] as any).Relationships = { Civ1: entries };
    const projected = projectNewspaperEvent(row('PlayerAdoptPolicy', { PlayerID: 1, PolicyID: 'Aristocracy' }, 0), ctx)!;
    expect(projected.access.subjects?.PlayerID?.source).toBe(expected);
    expect(projectNewspaperPlayer({ ID: 7, Key: 1, Turn: 9, CreatedAt: 1009, Player0: 1 } as any, ctx)?.access.source).toBe(expected);
  });

  it.each([
    [{ TheyGive: ['Embassy'], WeGive: [] }, 'coarse', 'embassy'],
    [{ TheyGive: [], WeGive: ['Embassy'] }, 'rumor', 'met']
  ])('grades a civilization by the embassy it granted us %j', (deal, level, expected) => {
    const ctx = context();
    (ctx.summaries[0] as any).DiplomaticDeals = { Civ1: [{ TurnsRemaining: -1, ...deal }] };
    const projected = projectNewspaperEvent(row('PlayerAdoptPolicy', { PlayerID: 1, PolicyID: 'Aristocracy' }, 0), ctx)!;
    expect(projected.access.subjects?.PlayerID).toEqual({ level, source: expected });
  });

  it('grades an event location by sight, a revealed city, or no sighting at all', () => {
    const combat = row('CombatResult', { AttackingPlayerID: 1, DefendingPlayerID: 2, InterceptingPlayerID: -1, PlotX: 1, PlotY: 0 });
    expect(projectNewspaperEvent({ ...combat, Player0: 2 }, context())?.access).toMatchObject({
      level: 'exact', source: 'sight', city: { level: 'exact', source: 'sight' }
    });
    // Player 1's capital stands at (1, 0) on the turn before.
    expect(projectNewspaperEvent({ ...combat, Player0: 0 }, context())?.access).toMatchObject({
      level: 'coarse', source: 'revealed', city: { level: 'coarse', source: 'revealed' }
    });
    const elsewhere = { ...combat, Player0: 0, Payload: { ...combat.Payload, PlotX: 9 } };
    expect(projectNewspaperEvent(elsewhere, context())?.access).toMatchObject({
      level: 'rumor', source: 'met', city: { level: 'rumor', source: 'unrevealed' }
    });
    const raze = row('CityRazed', { PlayerID: 1, CityX: 9, CityY: 0 }, 1);
    expect(projectNewspaperEvent(raze, context())?.access.city)
      .toEqual({ level: 'coarse', source: 'revealed' });
  });

  it.each([
    ['ReligionFounded', { PlayerID: 1, HolyCityID: 7, ReligionID: 'Buddhism' }],
    ['NuclearDetonation', { PlayerID: 1, PlotX: 9, PlotY: 0 }],
  ])('does not treat contact as knowledge of the location of %s', (type, payload) => {
    expect(projectNewspaperEvent(row(type, payload, 1), context())?.access.city)
      .toEqual({ level: 'rumor', source: 'unrevealed' });
    expect(projectNewspaperEvent(row(type, payload, 2), context())?.access.city)
      .toEqual({ level: 'exact', source: 'sight' });
  });

  it('grades a city snapshot as revealed, under our spy, on our trade route, or ours', () => {
    const port = { ID: 12, Key: 8, Turn: 10, CreatedAt: 3010, Player0: 1, Name: 'Harbor', Owner: 'Civ1', X: 5, Y: 5, IsCapital: 0 };
    expect(projectNewspaperCity(port as any, context())?.access).toEqual({ level: 'coarse', source: 'revealed' });
    expect(projectNewspaperCity({ ...port, Player0: 2 } as any, context())?.access).toEqual({ level: 'exact', source: 'spy' });
    expect(projectNewspaperCity({ ...port, Owner: 'Civ0', Player0: 2 } as any, context())?.access)
      .toEqual({ level: 'exact', source: 'party' });

    const routed = context();
    (routed.summaries[0] as any).OutgoingTradeRoutes = { 'Home (Civ0) => Harbor (Civ1)': { TurnsLeft: 4 } };
    expect(projectNewspaperCity(port as any, routed)?.access).toEqual({ level: 'coarse', source: 'tradeRoute' });

    const watched = { ...context(), cityHistory: [{ ...port, Turn: 9 }] };
    watched.espionage!.receiverRoster = { ID: 2, Key: 0, Turn: 10, CreatedAt: 3010, Spies: {
      Agent: { Role: 'Spy', State: 'Gathering Intelligence', Location: 'Harbor (Civ1)', Network: 450, NetworkPerTurn: 10 }
    } } as any;
    expect(projectNewspaperCity({ ...port, Turn: 9 } as any, watched)?.access).toEqual({ level: 'exact', source: 'spy', points: 450 });
  });

  it('grades our own national snapshot as party and a met one as met', () => {
    expect(projectNewspaperPlayer({ ID: 7, Key: 0, Turn: 9, CreatedAt: 1009, Player0: 2 } as any, context())?.access)
      .toEqual({ level: 'exact', source: 'party' });
    expect(projectNewspaperPlayer({ ID: 7, Key: 1, Turn: 9, CreatedAt: 1009, Player0: 1 } as any, context())?.access)
      .toEqual({ level: 'rumor', source: 'met' });
  });

  it('grades a met city-state as public, since its standing is shown to everyone who met it', () => {
    const ctx = context();
    ctx.players = ctx.players.map(player => player.Key === 2 ? { ...player, IsMajor: 0 } : player);
    expect(projectNewspaperPlayer({ ID: 8, Key: 2, Turn: 9, CreatedAt: 1009, Player0: 1 } as any, ctx)?.access)
      .toEqual({ level: 'exact', source: 'public' });
  });
});
