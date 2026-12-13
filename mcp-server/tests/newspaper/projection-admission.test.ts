import { describe, expect, it } from 'vitest';
import { projectNewspaperEvent } from '../../src/newspaper/evidence/projection.js';
import { isAnonymousSubject } from '../../src/newspaper/contracts/evidence.js';
import { projectionContext as context, eventRow as row, deal, expectNoUnmetIdentity } from './fixtures.js';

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
