import { describe, expect, it } from 'vitest';
import { projectNewspaperPlayer, projectNewspaperCity, projectNewspaperEvent, type NewspaperProjectionContext } from '../../src/newspaper/evidence/projection.js';
import type { NewspaperGameCatalog } from '../../src/newspaper/evidence/game-catalog.js';
import { isAnonymousSubject } from '../../src/newspaper/contracts/evidence.js';
import { projectCityReportFields, projectPlayerReportFields } from '../../src/knowledge/helpers/report-projection.js';
import { redactEventResources } from '../../src/knowledge/helpers/event-redaction.js';
import { matchesEventSubject } from '../../src/knowledge/helpers/event-subjects.js';
import { pickFields, omitFields } from '../../src/utils/fields.js';

/**
 * Receiver 0 has met players 1 and 2, but not 3 or 4. Optional diplomats sit at the capitals of players 1 and 2
 * on the roster from before the event turn.
 */
function context(firstPartyPoints?: number, secondPartyPoints = firstPartyPoints): NewspaperProjectionContext {
  const earlierRoster = { ID: 1, Key: 0, Turn: 9, CreatedAt: 1009, Spies: Object.fromEntries([1, 2].map(id => [
    `Agent${id}`, { Role: 'Diplomat', State: 'Schmoozing', Location: `Capital${id} (Civ${id})`,
      Network: id === 1 ? firstPartyPoints : secondPartyPoints, NetworkPerTurn: 0 }
  ])) };
  return {
    receiverPlayerID: 0,
    summaries: [
      { Key: 0, Player0: 2, Resources: { Iron: '1 / 1' } },
      { Key: 1, Player0: 1 }, { Key: 2, Player0: 1 }, { Key: 3, Player0: 0 }, { Key: 4, Player0: 0 }
    ] as any,
    players: [0, 1, 2, 3, 4].map(Key => ({ Key, TeamID: Key, IsMajor: 1, Civilization: `Civ${Key}`, Leader: `Leader${Key}` })) as any,
    cityHistory: [1, 2].map(id => ({ Key: id, ID: id, Turn: 9, CreatedAt: 1009, Name: `Capital${id}`,
      Owner: `Civ${id}`, X: id, Y: 0, IsCapital: 1, Player0: 1 })),
    espionage: { turn: 10, ...(firstPartyPoints === undefined ? {} : { earlierRoster }), rosters: new Map() }
  };
}

/** Build a recorded event on turn 10 with explicit receiver access. */
function row(Type: string, Payload: Record<string, unknown>, Player0 = 1) {
  return { ID: 90, Turn: 10, CreatedAt: 3010, Player0, Type, Payload } as any;
}

/** Build a deal whose private terms have both readable and structured representations. */
function deal(from = 1, to = 2) {
  return row('DealMade', {
    FromPlayerID: from, ToPlayerID: to,
    FromPlayer: { Name: `Leader${from}`, Civilization: `Civ${from}` }, ToPlayer: { Name: `Leader${to}`, Civilization: `Civ${to}` },
    StartTurn: 10,
    FromGives: ['40 Gold'], ToGives: ['Open Borders'], TurnsRemaining: 30, PeaceTreatyType: 0,
    TradedItems: [
      { FromPlayerID: from, ItemType: 'Gold', Data1: 40, Data2: 0, Data3: 0, Duration: 0 },
      { FromPlayerID: to, ItemType: 'OpenBorders', Data1: 0, Data2: 0, Data3: 0, Duration: 30 }
    ],
    Memo: 'private unrelated text', Unknown: { Player: { ID: 3, Civilization: 'Civ3' } }
  });
}

/** Assert that a projected event carries nothing that names unmet player 3 or 4. */
function expectNoUnmetIdentity(event: unknown): void {
  const text = JSON.stringify(event);
  for (const name of ['Civ3', 'Leader3', 'Lyon', 'Civ4', 'Leader4']) expect(text).not.toContain(name);
}

describe('event admission by contact', () => {
  it('admits an event about a met civilization without recorded access, sight or a diplomat', () => {
    for (const [Type, Payload] of [
      ['ReligionFounded', { PlayerID: 1, ReligionID: 'Buddhism' }],
      ['PlayerAdoptPolicy', { PlayerID: 1, PolicyID: 'Aristocracy' }],
      ['PlayerAdoptPolicyBranch', { PlayerID: 1, BranchType: 'Tradition' }],
      ['TeamSetEra', { TeamID: 2, NewEra: 'Medieval' }],
      ['CityCaptureComplete', { OldOwnerID: 1, NewOwnerID: 2, CityX: 5, CityY: 5 }]
    ] as const) {
      expect(projectNewspaperEvent(row(Type, Payload, 0), context()), Type).toBeDefined();
    }
  });

  it('reaches the newly configured national events', () => {
    const cases = [
      ['IdeologyAdopted', { PlayerID: 1, BranchType: 'Order' }, { Branch: 'Order' }],
      ['PlayerAnarchyBegins', { PlayerID: 1, IsEntering: true, Duration: 2 }, { IsEntering: true, Duration: 2 }],
      ['PlayerStateReligionAdopted', { PlayerID: 1, NewReligionID: 'Islam', OldReligionID: -1 }, { NewReligion: 'Islam' }],
      ['PlayerStateReligionChanged', { PlayerID: 1, NewReligionID: 'Islam', OldReligionID: 'Buddhism' },
        { NewReligion: 'Islam', OldReligion: 'Buddhism' }],
      ['CircumnavigatedGlobe', { TeamID: 2 }, { TeamID: 2 }]
    ] as const;
    for (const [Type, Payload, expected] of cases) {
      expect(projectNewspaperEvent(row(Type, Payload, 0), context())?.values, Type).toMatchObject(expected);
    }
  });

  it('still needs recorded access for an event that names no civilization', () => {
    const population = row('SetPopulation', { CityX: 0, CityY: 4, OldPopulation: 3, NewPopulation: 2 }, 0);
    expect(projectNewspaperEvent(population, context())).toBeUndefined();
    expect(projectNewspaperEvent({ ...population, Player0: 1 }, context())?.values).toEqual({
      CityX: 0, CityY: 4, OldPopulation: 3, NewPopulation: 2
    });
  });

  it('keeps covert operations and elections on their private projection', () => {
    for (const [Type, Payload] of [
      ['EspionageResult', { SourcePlayerID: 1, TargetPlayerID: 2, SpyResult: 'Identified' }],
      ['ElectionResultSuccess', { PlayerID: 1, Value: 20 }],
      ['ElectionResultFailure', { PlayerID: 0, SpyID: 1, DiminishAmount: 100 }]
    ] as const) {
      expect(projectNewspaperEvent(row(Type, Payload, 2), context()), Type).toBeUndefined();
    }
  });

  it('should give only the acting civilization the details of its city-state diplomacy', () => {
    const mission = { PlayerID: 0, MinorPlayerID: 2, UnitID: 561, UnitType: 'Envoy', IsGreatDiplomat: false, Influence: 42 };
    const embassy = {
      PlayerID: 0, MinorPlayerID: 2, UnitID: 562, UnitType: 'Great Diplomat', Unit: { GreatPerson: 'Jane Addams' },
    };
    for (const [type, payload, fields] of [
      ['DiplomaticMissionCompleted', mission, { Unit: 'Envoy', Influence: 42, IsGreatDiplomat: false }],
      ['CityStateEmbassyEstablished', embassy, { Unit: 'Great Diplomat', Person: 'Jane Addams' }],
    ] as const) {
      expect(projectNewspaperEvent(row(type, payload, 2), context())?.values).toMatchObject({
        PlayerID: 0, MinorPlayerID: 2, UnitID: payload.UnitID, ...fields,
      });
      expect(projectNewspaperEvent(row(type, payload, 0), context())).toBeUndefined();
      expect(projectNewspaperEvent(row(type, { ...payload, PlayerID: 1 }, 2), context())).toBeUndefined();
    }
  });

  it('ignores event types without a reporting policy', () => {
    expect(projectNewspaperEvent(row('RelayedMessage', { FromPlayerID: 1, ToPlayerID: 0 }, 2), context())).toBeUndefined();
  });
});

describe('unmet subjects', () => {
  it('anonymizes the unmet side of a war without leaking its name or ID', () => {
    const war = projectNewspaperEvent(row('DeclareWar', {
      OriginatingPlayerID: 1, TargetTeamID: 3, IsAggressor: true,
      OriginatingPlayer: { Name: 'Leader1', Civilization: 'Civ1' }, TargetTeam: { Player_3: 'Leader3' }
    }), context())!;
    expect(war.values).toMatchObject({ OriginatingPlayerID: 1, OriginatingPlayer: { Civilization: 'Civ1' }, IsAggressor: true });
    expect(isAnonymousSubject(war.values.TargetTeamID)).toBe(true);
    expect(Object.keys(war.access.subjects!)).toEqual(['OriginatingPlayerID']);
    expectNoUnmetIdentity(war);
  });

  it('strips the city name and local city ID owned by an unmet civilization', () => {
    const capture = projectNewspaperEvent(row('CityCaptureComplete', {
      OldOwnerID: 1, NewOwnerID: 3, CityX: 0, CityY: 4, IsCapital: false,
      OldOwner: { Name: 'Leader1', Civilization: 'Civ1' }, NewOwner: { Name: 'Leader3', Civilization: 'Civ3' },
      City: { Owner: 'Civ3', City: 'Lyon', CityID: 99 }
    }), context())!;
    expect(isAnonymousSubject(capture.values.NewOwnerID)).toBe(true);
    expect(capture.values).not.toHaveProperty('City');
    expectNoUnmetIdentity(capture);

    const plunder = projectNewspaperEvent(row('PlayerPlunderedTradeRoute', {
      PlunderingPlayerID: 1, OriginOwnerID: 0, OriginCityID: 1, DestinationOwnerID: 3, DestinationCityID: 7,
      OriginCity: { City: 'Home' }, DestinationCity: { Name: 'Lyon' }, PlunderGoldValue: 50
    }), context())!;
    expect(plunder.values).toMatchObject({ PlunderingPlayerID: 1, OriginCityID: 1, OriginCity: { City: 'Home' } });
    expect(plunder.values).not.toHaveProperty('DestinationCityID');
    expect(plunder.values).not.toHaveProperty('DestinationCity');
    expectNoUnmetIdentity(plunder);

    // The liberated city's ID belongs to the liberated player's city list.
    const liberated = projectNewspaperEvent(row('PlayerLiberated', {
      LiberatingPlayerID: 1, LiberatedPlayerID: 3, CityID: 7, City: { Name: 'Lyon' }
    }), context())!;
    expect(liberated.values).toMatchObject({ LiberatingPlayerID: 1 });
    expect(isAnonymousSubject(liberated.values.LiberatedPlayerID)).toBe(true);
    expect(liberated.values).not.toHaveProperty('CityID');
    expectNoUnmetIdentity(liberated);
  });

  it('strips the label of an unseen city taken from an unmet civilization by a met one', () => {
    /** Capture unmet player 3's capital, recorded under its met captor, at a plot the receiver may have seen. */
    const capture = (x: number) => projectNewspaperEvent(row('CityCaptureComplete', {
      OldOwnerID: 3, NewOwnerID: 1, CityID: 7, CityX: x, CityY: 0, IsCapital: true, IsConquest: true,
      City: { Owner: 'Civ1', City: 'Lyon', CityID: 7 }
    }, 0), context())!;
    const unseen = capture(9);
    expect(unseen.access.city).toEqual({ level: 'rumor', source: 'unrevealed' });
    expect(unseen.values).toMatchObject({ NewOwnerID: 1, IsCapital: true });
    expect(isAnonymousSubject(unseen.values.OldOwnerID)).toBe(true);
    expect(unseen.values).not.toHaveProperty('City');
    expect(unseen.values).not.toHaveProperty('CityID');
    expectNoUnmetIdentity(unseen);
    // Player 1's capital stands at (1, 0), so that plot was revealed.
    expect(capture(1).values).toHaveProperty('City.City', 'Lyon');
  });

  it('withholds deal terms when a signer or third party is unmet', () => {
    const mixed = projectNewspaperEvent(deal(1, 3), context(800))!;
    expect(isAnonymousSubject(mixed.values.ToPlayerID)).toBe(true);
    for (const key of ['FromGives', 'ToGives', 'TradedItems', 'TurnsRemaining']) expect(mixed.values).not.toHaveProperty(key);
    expect(mixed.access).not.toHaveProperty('terms');
    expectNoUnmetIdentity(mixed);

    for (const itemType of ['ThirdPartyWar', 'ThirdPartyPeace']) {
      const pledge = deal(0, 1);
      pledge.Payload.TradedItems.push({ FromPlayerID: 0, ItemType: itemType, Data1: 3, Data2: 0, Data3: 0, Duration: 30 });
      pledge.Payload.FromGives.push(`${itemType === 'ThirdPartyWar' ? 'Declare War on' : 'Make Peace with'} Civ3`);
      const projected = projectNewspaperEvent(pledge, context())!;
      for (const key of ['FromGives', 'ToGives', 'TradedItems']) expect(projected.values).not.toHaveProperty(key);
      expectNoUnmetIdentity(projected);
      const met = context();
      met.summaries[3].Player0 = 1;
      expect(projectNewspaperEvent(pledge, met)?.values).toMatchObject({ FromGives: pledge.Payload.FromGives });
    }
  });

  it('anonymizes an unmet World Congress proposer', () => {
    const ballot = row('ResolutionResult', { ResolutionType: 'Embargo', ProposerPlayerID: 3, Decision: 0, IsEnact: 1, Passed: 1,
      ProposerPlayer: { Name: 'Leader3', Civilization: 'Civ3' } }, 0);
    const projected = projectNewspaperEvent(ballot, context())!;
    expect(isAnonymousSubject(projected.values.ProposerPlayerID)).toBe(true);
    expect(projected.access).toEqual({ level: 'exact', source: 'public' });
    expectNoUnmetIdentity(projected);
    expect(projectNewspaperEvent({ ...ballot, Payload: { ...ballot.Payload, ProposerPlayerID: 1,
      ProposerPlayer: { Civilization: 'Civ1' } } }, context())?.values).toMatchObject({ ProposerPlayerID: 1, ProposerName: 'Civ1' });
  });

  it('uses the best met team member and anonymizes unmet members', () => {
    const ctx = context(0, 200);
    ctx.players[4].TeamID = 2;
    const era = row('TeamSetEra', { TeamID: 2, NewEra: 'Medieval' });
    expect(projectNewspaperEvent(era, ctx)).toMatchObject({
      access: { level: 'exact', source: 'diplomat' },
      values: { TeamID: 2, TeamMembers: [2, { anonymous: true }], NewEra: 'Medieval' }
    });
    ctx.summaries[4].Player0 = 1;
    expect(projectNewspaperEvent(era, ctx)?.values).toEqual({ TeamID: 2, NewEra: 'Medieval' });
  });

  it('withholds the team ID while its founding player is unmet', () => {
    const ctx = context();
    ctx.players[1].TeamID = 3;
    ctx.players[4].TeamID = 3;
    const era = row('TeamSetEra', { TeamID: 3, NewEra: 'Medieval' });
    expect(projectNewspaperEvent(era, ctx)?.values).toEqual({
      TeamID: { anonymous: true }, TeamMembers: [1, { anonymous: true }, { anonymous: true }], NewEra: 'Medieval'
    });
    ctx.summaries[3].Player0 = 1;
    expect(projectNewspaperEvent(era, ctx)?.values).toEqual({
      TeamID: 3, TeamMembers: [1, 3, { anonymous: true }], NewEra: 'Medieval'
    });
  });

  it('drops events whose only civilizations are unmet, even beside barbarians', () => {
    expect(projectNewspaperEvent(row('PlayerAdoptPolicy', { PlayerID: 3, PolicyID: 'Aristocracy' }, 2), context())).toBeUndefined();
    expect(projectNewspaperEvent(row('CombatResult', {
      AttackingPlayerID: 63, DefendingPlayerID: 3, InterceptingPlayerID: -1, PlotX: 1, PlotY: 1
    }, 2), context())).toBeUndefined();
  });
});

describe('anonymous teasers', () => {
  it('tells of a world-shaking event by an unmet civilization without its name, city or plot', () => {
    const ctx = { ...context(), worldWonders: new Set(['Pyramids']) };
    const cases = [
      ['CityConstructed', { OwnerID: 3, CityID: 7, BuildingType: 'Pyramids', City: { City: 'Lyon' } }, { Building: 'Pyramids' }],
      ['ReligionFounded', { PlayerID: 3, HolyCityID: 7, ReligionID: 'Buddhism', HolyCity: { Name: 'Lyon' } }, { Religion: 'Buddhism' }],
      ['CityCaptureComplete', { OldOwnerID: 3, NewOwnerID: 4, CityX: 2, CityY: 3, IsCapital: true, City: { City: 'Lyon' } },
        { IsCapital: true }],
      ['NuclearDetonation', { PlayerID: 3, PlotX: 2, PlotY: 3 }, {}]
    ] as const;
    for (const [Type, Payload, kept] of cases) {
      const teaser = projectNewspaperEvent(row(Type, Payload, 2), ctx)!;
      expect(teaser.access, Type).toEqual({ level: 'rumor', source: 'unmet' });
      expect(teaser.values, Type).toMatchObject(kept);
      for (const [field, value] of Object.entries(teaser.values)) {
        if (!Object.hasOwn(kept, field)) expect(isAnonymousSubject(value), `${Type}.${field}`).toBe(true);
      }
      expectNoUnmetIdentity(teaser);
    }
  });

  it('keeps ordinary buildings and non-capital captures out of teasers', () => {
    const ctx = { ...context(), worldWonders: new Set(['Pyramids']) };
    expect(projectNewspaperEvent(row('CityConstructed', { OwnerID: 3, CityID: 7, BuildingType: 'Granary' }), ctx)).toBeUndefined();
    expect(projectNewspaperEvent(row('CityConstructed', { OwnerID: 3, CityID: 7, BuildingType: 'Pyramids' }), context()))
      .toBeUndefined();
    expect(projectNewspaperEvent(row('CityCaptureComplete', { OldOwnerID: 3, NewOwnerID: 4, IsCapital: false }), ctx))
      .toBeUndefined();
  });
});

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

describe('deal terms', () => {
  it('always projects the terms of met signers and grades how exactly they are known', () => {
    const cases = [
      [deal(0, 1), context(), { level: 'exact', source: 'party' }],
      [deal(), context(), { level: 'rumor', source: 'met' }],
      [deal(), context(0), { level: 'coarse', source: 'diplomat', points: 0 }],
      [deal(), context(799, 799), { level: 'coarse', source: 'diplomat', points: 799 }],
      [deal(), context(800, 0), { level: 'exact', source: 'diplomat', points: 800 }],
      [deal(), context(0, 800), { level: 'exact', source: 'diplomat', points: 800 }]
    ] as const;
    for (const [recorded, ctx, terms] of cases) {
      const projected = projectNewspaperEvent(recorded, ctx)!;
      expect(projected.access.terms).toEqual(terms);
      expect(projected.values).toMatchObject({ FromGives: ['40 Gold'], ToGives: ['Open Borders'], TurnsRemaining: 30,
        TradedItems: [{ ItemType: 'Gold', Data1: 40 }, { ItemType: 'OpenBorders', Duration: 30 }] });
      expect(projected.values).not.toHaveProperty('Memo');
      expect(projected.values).not.toHaveProperty('Unknown');
    }
  });

  it('withholds deal text that names a third party when no structured clause can vouch for it', () => {
    const recorded = deal();
    recorded.Payload = { ...recorded.Payload, FromGives: ['Declare War on Civ3'], ToGives: [] };
    delete recorded.Payload.TradedItems;
    const emptyClauses = deal();
    emptyClauses.Payload = { ...emptyClauses.Payload, FromGives: ['Declare War on Civ3'], ToGives: [], TradedItems: [] };
    for (const withheld of [recorded, emptyClauses]) {
      const projected = projectNewspaperEvent(withheld, context())!;
      expect(projected.values).not.toHaveProperty('FromGives');
      expect(projected.values).not.toHaveProperty('TradedItems');
      expect(projected.access.terms).toBeUndefined();
      expectNoUnmetIdentity(projected);
    }

    const thirdParty = deal();
    thirdParty.Payload = { ...thirdParty.Payload, FromGives: ['Declare War on Civ3'], ToGives: [],
      TradedItems: [{ FromPlayerID: 1, ItemType: 'ThirdPartyWar', Data1: 3, Data2: 0, Data3: 0, Duration: 0 }] };
    expect(projectNewspaperEvent(thirdParty, context())!.values).not.toHaveProperty('FromGives');
  });

  it('copies nested deal inputs before exposing terms', () => {
    const recorded = deal(0, 1);
    const original = structuredClone(recorded);
    const projected = projectNewspaperEvent(recorded, context())!;
    (projected.values.FromPlayer as any).Civilization = 'Changed';
    (projected.values.TradedItems as any[])[0].Data1 = 99;
    (projected.values.FromGives as string[]).push('Changed');
    expect(recorded).toEqual(original);
  });
});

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
    const summary = { ID: 12, Turn: 10, CreatedAt: 3010, Key: 2, Player0: 1,
      Quests: { Player0: ['They want you to build Pyramids. (Turns remaining: 3) Potential Quest Reward: * 44 Influence'],
        Player1: ['They want you to connect Porcelain to your trade network. (Turns remaining: 1) Potential Quest Reward: * 100 Gold'] } };
    expect(projectNewspaperPlayer(summary as any, ctx)?.values).toEqual({
      QuestDeadlines: [13],
      QuestTerms: [expect.objectContaining({
        deadline: 13, type: 'Build a wonder', condition: expect.stringContaining('Pyramids'), reward: '44 Influence',
      })],
    });
    expect(projectNewspaperPlayer({ ...summary, Quests: { ...summary.Quests, Player1: summary.Quests.Player0 } } as any, ctx)?.values)
      .toEqual({});
    expect(projectNewspaperPlayer({ ...summary, Key: 1 } as any, ctx)?.values).toEqual({});
  });

  it('applies the strategist field policy by recorded level and diplomat points without mutation', () => {
    const summary = { PolicyBranches: { Tradition: ['A', 'B'] }, MilitaryUnits: 3, DiplomaticDeals: { Civ2: [{ WeGive: ['Gold'], TheyGive: [] }] },
      CurrentResearch: 'Writing', SciencePerTurn: 3, Spies: { Secret: {} }, Gold: 5, CulturePerTurn: 4 };
    const original = structuredClone(summary);
    expect(projectPlayerReportFields(summary, undefined)).toEqual({});
    expect(projectPlayerReportFields(summary, 0)).toEqual({});
    expect(projectPlayerReportFields(summary, 1, 199)).toEqual({ PolicyBranches: { Tradition: 2 }, Gold: 5, CulturePerTurn: 4 });
    expect(projectPlayerReportFields(summary, 1, 200)).toHaveProperty('PolicyBranches.Tradition', ['A', 'B']);
    expect(projectPlayerReportFields(summary, 1, 499)).not.toHaveProperty('MilitaryUnits');
    expect(projectPlayerReportFields(summary, 1, 500)).toHaveProperty('MilitaryUnits', 3);
    expect(projectPlayerReportFields(summary, 1, 799)).not.toHaveProperty('DiplomaticDeals');
    const allowed = projectPlayerReportFields(summary, 1, 800);
    expect(allowed).toHaveProperty('DiplomaticDeals');
    allowed.PolicyBranches.Tradition.push('Changed');
    expect(summary).toEqual(original);
  });
});

describe('city snapshots', () => {
  it('exposes full city values to a revealed plot and returns raw values without mutation', () => {
    const city = { ID: 12, Key: 8, Turn: 10, CreatedAt: 3010, Player0: 1, Name: 'Harbor',
      HitPoints: 50, MaxHitPoints: 100, Population: 0, IsOccupied: false, IsCapital: 1, RazingTurns: 0,
      Wonders: ['Beacon'], ImportantBuildings: ['Library'], FoodPerTurn: -1 };
    const original = structuredClone(city);
    expect(projectNewspaperCity(city as any, context())!.values).toMatchObject({ HitPoints: 50, Population: 0, IsOccupied: false,
      IsCapital: 1, RazingTurns: 0, Wonders: ['Beacon'], ImportantBuildings: ['Library'], FoodPerTurn: -1 });
    const full = projectCityReportFields(city, 2);
    expect(full).not.toHaveProperty('IsCapital');
    full.Wonders!.push('Changed');
    expect(city).toEqual(original);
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

describe('event field selection', () => {
  it('takes all three combat unit types and categories from recorded metadata and the catalog', () => {
    const gameCatalog: NewspaperGameCatalog = { buildings: {}, improvements: {}, units: {
      Pikeman: { category: 'land' }, Galleass: { category: 'naval' }, Fighter: { category: 'air' }
    } };
    const combat = row('CombatResult', {
      AttackingPlayerID: 0, AttackingUnitID: (1 << 17) + 12, AttackingUnit: { UnitType: 'Pikeman', Level: 2 },
      DefendingPlayerID: 1, DefendingUnitID: (1 << 17) + 23, DefendingUnit: { UnitType: 'Galleass' },
      InterceptingPlayerID: 2, InterceptingUnitID: (1 << 17) + 34, InterceptingUnit: { UnitType: 'Fighter' },
    });
    expect(projectNewspaperEvent(combat, { ...context(), gameCatalog })?.values).toMatchObject({
      AttackingUnit: 'Pikeman', AttackingUnitCategory: 'land',
      DefendingUnit: 'Galleass', DefendingUnitCategory: 'naval',
      InterceptingUnit: 'Fighter', InterceptingUnitCategory: 'air'
    });
  });

  it('omits unit names from old combat and plunder lookups with small IDs', () => {
    const combat = row('CombatResult', {
      AttackingPlayerID: 0, AttackingUnitID: 12, AttackingUnit: { UnitType: 'Pikeman' },
      DefendingPlayerID: 1, DefendingUnitID: 23, DefendingUnit: { UnitType: 'Galleass' },
      InterceptingPlayerID: 2, InterceptingUnitID: 34, InterceptingUnit: { UnitType: 'Fighter' },
    });
    const ctx = context();
    const values = projectNewspaperEvent(combat, ctx)!.values;
    for (const field of ['AttackingUnit', 'DefendingUnit', 'InterceptingUnit']) expect(values).not.toHaveProperty(field);

    const plunder = row('PlayerPlunderedTradeRoute', {
      PlunderingPlayerID: 1, PlunderingUnitID: 12, PlunderingUnit: { UnitType: 'Privateer' },
      OriginOwnerID: 0, DestinationOwnerID: 2,
    });
    expect(projectNewspaperEvent(plunder, ctx)!.values).not.toHaveProperty('PlunderingUnit');
  });

  it.each(['CityPuppeted', 'CityTrained', 'CityInvestedBuilding'])(
    'keeps a city name for %s only with a global ID or a matching dated owner join', type => {
      const ctx = context();
      const payload = { PlayerID: 1, CityID: 1, City: { Name: 'Wrong City', Population: 6 } };
      const wrong = row(type, payload, 0);
      expect(projectNewspaperEvent(wrong, { ...ctx, cityHistory: [] })?.values).not.toHaveProperty('City');
      expect(projectNewspaperEvent(wrong, ctx)?.values)
        .toMatchObject({ City: { Name: 'Capital1' }, CityID: 1, CityX: 1, CityY: 0 });
      const correct = { ...payload, City: { Name: 'Capital1', Population: 6 } };
      expect(projectNewspaperEvent(row(type, correct, 0), ctx)?.values.City).toEqual({ Name: 'Capital1' });
      const global = { ...payload, CityID: (2 << 17) + 8, City: { Name: 'Haven', Population: 6 } };
      expect(projectNewspaperEvent(row(type, global, 0), ctx)?.values.City).toEqual({ Name: 'Haven' });
    });

  it('keeps the city of a great person expenditure only when the acting player owns it', () => {
    const ctx = context();
    const expended = { PlayerID: 1, UnitID: 8, CityX: 1, CityY: 0 };
    const global = { City: 'Haven', CityID: (2 << 17) + 8, Owner: 'Civ1', Population: 6 };
    expect(projectNewspaperEvent(row('GreatPersonExpended', { ...expended, City: global }), ctx)?.values.City)
      .toEqual({ City: 'Haven' });
    const foreign = { ...global, Owner: 'Civ2' };
    expect(projectNewspaperEvent(row('GreatPersonExpended', { ...expended, City: foreign }), ctx)?.values)
      .not.toHaveProperty('City');
    const legacy = { City: 'Capital1', CityID: 1 };
    expect(projectNewspaperEvent(row('GreatPersonExpended', { ...expended, City: legacy }), ctx)?.values.City)
      .toEqual({ City: 'Capital1' });
    expect(projectNewspaperEvent(row('GreatPersonExpended', { ...expended, CityX: 2, City: legacy }), ctx)?.values)
      .not.toHaveProperty('City');
  });

  it('keeps named era, beliefs, state religion and route domain from both recorder formats', () => {
    const ctx = { ...context(), gameCatalog: {
      units: {}, buildings: {}, improvements: {}, eras: { 2: 'Medieval' }, religions: { 5: 'Buddhism' },
      beliefs: { 1: 'God of War', 2: 'Tithe', 3: 'Pagodas', 4: 'Itinerant Preachers' },
    } };
    const cases = [
      ['TeamSetEra', { TeamID: 1, NewEra: 2 }, { NewEra: 'Medieval' }],
      ['TeamSetEra', { TeamID: 1, NewEra: 'Classical' }, { NewEra: 'Classical' }],
      ['ReligionFounded', { PlayerID: 1, ReligionID: 5, PantheonBelief: 1, FounderBelief1: 2, FounderBelief2: 'Church Property',
        FollowerBelief1: 3, FollowerBelief2: 'Mosques' }, { Religion: 'Buddhism', PantheonBelief: 'God of War',
        FounderBelief1: 'Tithe', FounderBelief2: 'Church Property', FollowerBelief1: 'Pagodas', FollowerBelief2: 'Mosques' }],
      ['ReligionEnhanced', { PlayerID: 1, FirstEnhancerBelief: 4, SecondEnhancerBelief: 'Religious Texts' },
        { FirstEnhancerBelief: 'Itinerant Preachers', SecondEnhancerBelief: 'Religious Texts' }],
      ['ReligionReformed', { PlayerID: 1, ReligionID: 5, ReformationBelief: 4 },
        { Religion: 'Buddhism', ReformationBelief: 'Itinerant Preachers' }],
      ['PlayerStateReligionChanged', { PlayerID: 1, OldReligionID: 5, NewReligionID: 'Islam' }, { OldReligion: 'Buddhism', NewReligion: 'Islam' }],
      ['PlayerTradeRouteCompleted', { OriginPlayerID: 1, DestinationPlayerID: 0, Domain: 2 }, { Domain: 'Land' }],
      ['PlayerPlunderedTradeRoute', { PlunderingPlayerID: 1, OriginOwnerID: 0, DestinationOwnerID: 2, Domain: 'Sea',
        PlunderingUnitID: (1 << 17) + 12, PlunderingUnit: { UnitType: 'Privateer' } }, { Domain: 'Sea', PlunderingUnit: 'Privateer' }],
    ] as const;
    for (const [type, payload, values] of cases)
      expect(projectNewspaperEvent(row(type, payload, 0), ctx)?.values).toMatchObject(values);
    expect(projectNewspaperEvent(row('TeamSetEra', { TeamID: 1, NewEra: 98 }), ctx)?.values).not.toHaveProperty('NewEra');
  });

  it('adds resource and technology names without replacing the numeric clause data', () => {
    const terms = deal(0, 1);
    terms.Payload.TradedItems = [
      { FromPlayerID: 0, ItemType: 'Resources', Data1: 7, Data2: 2 },
      { FromPlayerID: 1, ItemType: 14, Data1: 7 },
      { FromPlayerID: 0, ItemType: 'Gold', Data1: 7 },
    ];
    const gameCatalog = { units: {}, buildings: {}, improvements: {}, resources: { 7: 'Iron' }, technologies: { 7: 'Writing' } };
    expect(projectNewspaperEvent(terms, { ...context(), gameCatalog })?.values.TradedItems).toEqual([
      { FromPlayerID: 0, ItemType: 'Resources', Data1: 7, Data1Name: 'Iron', Data2: 2 },
      { FromPlayerID: 1, ItemType: 'Techs', Data1: 7, Data1Name: 'Writing' },
      { FromPlayerID: 0, ItemType: 'Gold', Data1: 7 },
    ]);
  });

  it('reports a live capture once, keeping a kill when the capture is lethal or unmatched', () => {
    const capture = row('UnitCaptured', {
      NewOwnerID: 0, OldOwnerID: 1, CapturingUnitID: 80, CapturedUnitID: 20, WasKilled: false, CaptureType: 'Combat',
      CapturedUnit: { UnitType: 'Archer' }, CapturingUnit: { UnitType: 'Warrior', AIType: 'FastAttack' },
    });
    const kill = { ...row('UnitKilledInCombat', {
      KillerPlayerID: 0, KilledPlayerID: 1, KillingUnitID: 80, KilledUnitType: 'Longbowman', UnitCategory: 'land', UniqueUnit: true,
    }), ID: 91 };
    /** Place a capture hook directly before the kill in the turn's stream. */
    const paired = (previous: typeof capture) => ({ ...context(), turnEvents: [previous, kill] as any });
    const withObjectID = { ...capture, Payload: { ...capture.Payload, CapturedUnitID: (1 << 17) + 20 } };
    const actual = projectNewspaperEvent(withObjectID, paired(withObjectID));
    expect(actual?.values).toMatchObject({ Unit: 'Archer', CapturingUnit: 'Warrior', WasKilled: false });
    expect(actual?.relatedSources).toBeUndefined();
    expect(projectNewspaperEvent(capture, paired(capture))).toMatchObject({
      values: { Unit: 'Longbowman', CapturingUnit: 'Warrior' }, relatedSources: [{ id: 91 }]
    });
    expect(projectNewspaperEvent(kill, paired(capture))).toBeUndefined();
    for (const change of [{ WasKilled: true }, { CapturingUnitID: -1 }, { CaptureType: 'Conversion' }]) {
      expect(projectNewspaperEvent(kill, paired({ ...capture, Payload: { ...capture.Payload, ...change } }))).toBeDefined();
    }
  });

  it('does not use obsolete capture payload tags as newspaper facts', () => {
    const capture = { NewOwnerID: 0, OldOwnerID: 1, WasKilled: false, UnitType: 'Triplane', UnitCategory: 'air', UniqueUnit: false };
    const visible = projectNewspaperEvent(row('UnitCaptured', capture), context());
    for (const field of ['Unit', 'UnitCategory', 'UniqueUnit']) expect(visible?.values).not.toHaveProperty(field);
    const unknown = projectNewspaperEvent(row('UnitCaptured', { ...capture, OldOwnerID: 3, UniqueUnit: true }), context());
    expect(isAnonymousSubject(unknown?.values.OldOwnerID)).toBe(true);
    for (const field of ['Unit', 'UnitCategory', 'UniqueUnit']) expect(unknown?.values).not.toHaveProperty(field);
  });

  it('requires global object IDs for unpaired capture unit lookups', () => {
    const ctx: NewspaperProjectionContext = { ...context(), gameCatalog: {
      units: { Galleass: { category: 'naval' } }, buildings: {}, improvements: {}
    } };
    const capture = {
      NewOwnerID: 0, OldOwnerID: 1, CapturingUnitID: 23, CapturedUnitID: 20, WasKilled: false, CaptureType: 'Combat',
      CapturingUnit: { UnitType: 'Galleass' }, CapturedUnit: { UnitType: 'Archer' },
    };
    const legacy = projectNewspaperEvent(row('UnitCaptured', capture), ctx)!.values;
    for (const field of ['Unit', 'CapturingUnit', 'CapturingUnitCategory']) expect(legacy).not.toHaveProperty(field);

    const withObjectID = row('UnitCaptured', { ...capture, CapturingUnitID: (1 << 17) + 23, CapturedUnitID: (1 << 17) + 20 });
    expect(projectNewspaperEvent(withObjectID, ctx)?.values).toMatchObject({
      Unit: 'Archer', CapturingUnit: 'Galleass', CapturingUnitCategory: 'naval'
    });
  });

  it.each([
    ['NuclearDetonation', { PlayerID: 1, PlotX: 4, PlotY: 5, HurtBystander: true, Plot: { Owner: 'Civ3' } }, { PlayerID: 1, PlotX: 4, PlotY: 5 }],
    ['CityRazed', { PlayerID: 1, CityX: 4, CityY: 5, City: { City: 'Siena', Owner: 'Civ1' } }, { PlayerID: 1, CityX: 4, CityY: 5, City: { City: 'Siena' } }],
    ['CityProjectComplete', { PlayerID: 1, ProjectType: 'Public Works', Scrap: 14 }, { PlayerID: 1, Project: 'Public Works' }],
    ['NaturalWonderDiscovered', { TeamID: 0, FeatureType: 'Mount Kailash', IsFirst: false, Extra: true }, { TeamID: 0, Feature: 'Mount Kailash', IsFirst: false }],
    ['PantheonFounded', { PlayerID: 1, BeliefType: '+2 Faith', BeliefName: 'God of War' }, { PlayerID: 1, BeliefName: 'God of War' }],
    ['CityCaptureComplete', { OldOwnerID: 1, NewOwnerID: 2, CapturedGreatWorks: 1, TotalGreatWorks: 3 },
      { OldOwnerID: 1, NewOwnerID: 2, CapturedGreatWorks: 1, TotalGreatWorks: 3 }],
    ['CityConstructed', { OwnerID: 1, CityID: 8, BuildingType: 'Granary', IsGoldPurchase: false }, { Building: 'Granary', IsGoldPurchase: false }],
    ['CapitalChanged', { PlayerID: 1, NewCapitalCityID: 8, OldCapitalCityID: -1 }, { NewCapitalCityID: 8, OldCapitalCityID: -1 }],
    ['CombatResult', { AttackingPlayerID: -1, DefendingPlayerID: 2, InterceptingPlayerID: -1, PlotX: 0, PlotY: 4 }, { DefendingPlayerID: 2, PlotX: 0, PlotY: 4 }],
    ['UnitKilledInCombat', { KillerPlayerID: 1, KilledPlayerID: 2, KilledUnitType: 'Galleass', PlotX: 8 }, { Unit: 'Galleass' }],
    ['UnitCityFounded', { PlayerID: 1, UnitID: 8, UnitType: 'Settler', PlotX: 0, PlotY: 4 }, { Unit: 'Settler', PlotX: 0, PlotY: 4 }],
    ['GreatPersonExpended', { PlayerID: 1, GreatPersonType: 'Great Scientist', CityX: 0, CityY: 4 }, { Unit: 'Great Scientist', CityX: 0, CityY: 4 }],
    ['MinorFriendsChanged', { MinorPlayerID: 1, MajorPlayerID: 0, IsNowFriend: false, NewFriendship: 0 }, { IsNowFriend: false, NewFriendship: 0 }],
    ['CityBeginsWLTKD', { PlayerID: 1, CityX: 0, CityY: 4, Change: 8 }, { PlayerID: 1, CityX: 0, CityY: 4, Change: 8 }]
  ])('selects the recorded payload for %s', (Type, Payload, expected) => {
    const projected = projectNewspaperEvent(row(Type, { ...Payload, OtherPrivateData: 999 }), context());
    expect(projected).toMatchObject({ type: Type, values: expected });
    expect(projected?.values).not.toHaveProperty('OtherPrivateData');
    expect(projected?.values).not.toHaveProperty('HurtBystander');
    if (Type === 'UnitKilledInCombat') expect(projected?.values).not.toHaveProperty('PlotX');
  });

  it('resolves recorded city labels from met owners', () => {
    const capture = row('CityCaptureComplete', { OldOwnerID: 1, NewOwnerID: 2, CityX: 0, CityY: 4, IsCapital: false,
      City: { Owner: 'Civ2', City: 'Harbor', CityID: 99, Population: 0, ResourceType: 'Uranium' } });
    expect(projectNewspaperEvent(capture, context())?.values).toMatchObject({ City: { City: 'Harbor' }, IsCapital: false });
    const founded = projectNewspaperEvent(row('ReligionFounded', {
      PlayerID: 1, HolyCityID: 99, ReligionID: 2, HolyCity: { Name: 'Harbor', Population: 3, Health: '50%' }
    }), context())!.values;
    expect(founded.HolyCity).toEqual({ Name: 'Harbor' });
    expect(founded).not.toHaveProperty('ReligionID');
    expect(founded).not.toHaveProperty('Religion');
    expect(projectNewspaperEvent(row('CityFlipped', { OldOwnerID: 1, NewOwnerID: 2, CityID: 99, City: { Name: 'Harbor' } }), context())
      ?.values).toMatchObject({ CityID: 99, City: { Name: 'Harbor' } });
    const liberated = projectNewspaperEvent(row('PlayerLiberated', {
      LiberatingPlayerID: 0, LiberatedPlayerID: 1, CityID: 99, City: { Name: 'Harbor' }
    }), context())!.values;
    expect(liberated).toMatchObject({ LiberatingPlayerID: 0, LiberatedPlayerID: 1, CityID: 99 });
    expect(liberated).not.toHaveProperty('City');
  });

  it('keeps barbarians as a known label in plunder and captures', () => {
    const plunder = row('PlayerPlunderedTradeRoute', {
      PlunderingPlayerID: 63, PlunderGoldValue: 50, OriginOwnerID: 0, OriginCityID: 42, DestinationOwnerID: 1, DestinationCityID: 99,
      OriginCity: { City: 'Home' }, DestinationCity: { Name: 'Port' }, PlunderingPlayer: { Name: 'Barbarian', Civilization: 'Barbarians' }
    }, 0);
    expect(projectNewspaperEvent(plunder, context())?.values).toMatchObject({
      PlunderingPlayerID: 63, PlunderGoldValue: 50, OriginCity: { City: 'Home' }, DestinationCity: { Name: 'Port' }
    });
    for (const [oldOwner, newOwner] of [[63, 1], [1, 63]]) {
      expect(projectNewspaperEvent(row('CityCaptureComplete', { OldOwnerID: oldOwner, NewOwnerID: newOwner, CityX: 0, CityY: 4,
        City: { City: 'Harbor' } }, 0), context())?.values).toMatchObject({ OldOwnerID: oldOwner, NewOwnerID: newOwner, City: { City: 'Harbor' } });
    }
  });

  it('projects only observed endpoints of a plundered trade route', () => {
    const plunder = row('PlayerPlunderedTradeRoute', {
      PlunderingPlayerID: 63, OriginOwnerID: 0, OriginCityID: 1, DestinationOwnerID: 2, DestinationCityID: 2,
    });
    const ctx = context();
    ctx.cityHistory = [...ctx.cityHistory!, { ...ctx.cityHistory![1], ID: 7, Key: 1, Name: 'Harbor', Owner: 'Civ0', X: 7, Player0: 2 }];
    const projected = projectNewspaperEvent(plunder, ctx);
    expect(projected?.values).toMatchObject({
      OriginCityID: 1, OriginCityX: 7, OriginCityY: 0, DestinationCityID: 2, DestinationCityX: 2, DestinationCityY: 0,
    });
    expect(projected?.relatedSources).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: 'CityInformations', id: 7 }), expect.objectContaining({ table: 'CityInformations', id: 2 }),
    ]));
    ctx.cityHistory = ctx.cityHistory.map(city => city.ID === 2 ? { ...city, Player0: 0 } : city);
    const partial = projectNewspaperEvent(plunder, ctx);
    expect(partial?.values).toHaveProperty('OriginCityX', 7);
    expect(partial?.values).not.toHaveProperty('DestinationCityX');
  });

  it.each([
    [{ Starting: false, TurnChange: 10 }, true],
    [{ Starting: false, TurnChange: 0 }, false],
    [{ Starting: false }, undefined],
    [{ Starting: true, TurnChange: 0 }, undefined],
    [{ Starting: true, TurnChange: 8 }, true],
    [{ TurnChange: 0 }, undefined]
  ])('reports only supported Golden Age directions from %j', (payload, expected) => {
    const projected = projectNewspaperEvent(row('PlayerGoldenAge', { PlayerID: 1, ...payload }), context())!;
    if (expected === undefined) expect(projected.values).not.toHaveProperty('Starting');
    else expect(projected.values.Starting).toBe(expected);
  });

  it.each([
    ['TeamTechResearched', { TeamID: 1, TechID: 'Pottery', ChangeAmount: 4 }, { Tech: 'Pottery' }],
    ['PlayerAdoptPolicy', { PlayerID: 1, PolicyID: 'Aristocracy' }, { Policy: 'Aristocracy' }],
    ['PlayerAdoptPolicyBranch', { PlayerID: 1, BranchType: 'Tradition' }, { Branch: 'Tradition' }],
    ['IdeologySwitched', { PlayerID: 1, OldBranchType: 'Freedom', NewBranchType: 'Order' }, { OldBranch: 'Freedom', NewBranch: 'Order' }],
    ['ReligionFounded', { PlayerID: 1, HolyCityID: 99, ReligionID: 'Buddhism' }, { Religion: 'Buddhism' }],
    ['UnitCityFounded', { PlayerID: 1, UnitID: 8, UnitType: 'Settler' }, { Unit: 'Settler' }],
    ['GreatPersonExpended', { PlayerID: 1, GreatPersonType: 'Great Scientist' }, { Unit: 'Great Scientist' }],
    ['CityConstructed', { OwnerID: 1, CityID: 8, BuildingType: 'Granary' }, { Building: 'Granary' }]
  ])('publishes %s names under name keys and drops the raw field', (Type, Payload, expected) => {
    const values = projectNewspaperEvent(row(Type, Payload), context())!.values;
    expect(values).toMatchObject(expected);
    for (const field of ['TechID', 'PolicyID', 'BranchType', 'OldBranchType', 'NewBranchType', 'ReligionID',
      'UnitType', 'KilledUnitType', 'GreatPersonType', 'BuildingType']) expect(values).not.toHaveProperty(field);
  });

  it('keeps only nonblank name strings', () => {
    /** Build a research row around one recorded technology value. */
    const research = (TechID: unknown) => row('TeamTechResearched', { TeamID: 1, TechID, ChangeAmount: 4 });
    expect(projectNewspaperEvent(research('Pottery'), context())!.values).toEqual({ TeamID: 1, ChangeAmount: 4, Tech: 'Pottery' });
    for (const TechID of [0, -1, null, '   ']) {
      expect(projectNewspaperEvent(research(TechID), context())!.values).toEqual({ TeamID: 1, ChangeAmount: 4 });
    }
  });

  it.each([
    ['UnitCreated', { PlayerID: 1, UnitID: 8, UnitType: 'Great Scientist', PlotX: 3, PlotY: 4 },
      { Person: 'Hypatia', Unit: 'Great Scientist', PlotX: 3, PlotY: 4 }],
    ['GreatPersonExpended', { PlayerID: 1, UnitID: 8, GreatPersonType: 'Great Scientist', CityX: 0, CityY: 4 },
      { Person: 'Hypatia', Unit: 'Great Scientist', CityX: 0, CityY: 4 }]
  ])('publishes a recorded great person name for %s', (Type, Payload, expected) => {
    const values = projectNewspaperEvent(row(Type, { ...Payload, Unit: { UnitType: 'Great Scientist', GreatPerson: 'Hypatia' } }, 0),
      context())!.values;
    expect(values).toMatchObject(expected);
    expect(values).not.toHaveProperty('GreatPerson');
    expect(values).not.toHaveProperty('GreatPersonType');
  });

  it('does not publish a nested great person name for other unit events', () => {
    const values = projectNewspaperEvent(row('UnitCityFounded', { PlayerID: 1, UnitID: 8, UnitType: 'Great General',
      Unit: { UnitType: 'Great General', GreatPerson: 'Hypatia' } }), context())!.values;
    expect(values).toMatchObject({ Unit: 'Great General' });
    expect(values).not.toHaveProperty('Person');
  });

});

describe('shared report helpers', () => {
  it('preserves missing, null, false, zero and sentinel values through generic selection', () => {
    const values = { zero: 0, off: false, empty: null, sentinel: -1 };
    expect(pickFields(values, ['zero', 'off', 'empty', 'sentinel', 'absent'] as any)).toEqual(values);
    expect(omitFields(values, ['sentinel'])).toEqual({ zero: 0, off: false, empty: null });
  });

  it('recursively copies resource payloads, preserving the live no-inventory behavior', () => {
    const payload = { Plot: { ResourceType: 'Uranium' }, Items: [{ Resource: 'Iron', Count: 0, Enabled: false }], Empty: null };
    const original = structuredClone(payload);
    expect(redactEventResources(payload, { Resources: { Iron: '1 / 1' } })).toEqual({
      Plot: { ResourceType: 'None' }, Items: [{ Resource: 'Iron', Count: 0, Enabled: false }], Empty: null
    });
    const copy = redactEventResources(payload, null);
    expect(copy).toEqual(payload);
    copy.Plot.ResourceType = 'Changed';
    expect(payload).toEqual(original);
    expect(redactEventResources(payload, { Resources: null })).toEqual(payload);
  });

  it('retains flat relevance matching for players, teams and subject lists', () => {
    const payload = deal().Payload;
    expect(matchesEventSubject('DealMade', payload, 2)).toBe(true);
    expect(matchesEventSubject('DeclareWar', { TargetTeamID: 8 }, 2, 8)).toBe(true);
    expect(matchesEventSubject('RelayedMessage', { AboutPlayerIDs: [2] }, 2)).toBe(true);
    expect(matchesEventSubject('DealMade', { ToPlayer: { ID: 2 } }, 2)).toBe(false);
  });
});
