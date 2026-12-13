import { describe, expect, it } from 'vitest';
import { projectNewspaperEvent, type NewspaperProjectionContext } from '../../src/newspaper/evidence/projection.js';
import type { NewspaperGameCatalog } from '../../src/newspaper/evidence/game-catalog.js';
import { isAnonymousSubject } from '../../src/newspaper/contracts/evidence.js';
import { projectionContext as context, eventRow as row, deal } from './fixtures.js';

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

  it('requires global object IDs for unpaired capture, combat and plunder unit names', () => {
    const combat = row('CombatResult', {
      AttackingPlayerID: 0, AttackingUnitID: 12, AttackingUnit: { UnitType: 'Pikeman' },
      DefendingPlayerID: 1, DefendingUnitID: 23, DefendingUnit: { UnitType: 'Galleass' },
      InterceptingPlayerID: 2, InterceptingUnitID: 34, InterceptingUnit: { UnitType: 'Fighter' },
    });
    const combatValues = projectNewspaperEvent(combat, context())!.values;
    for (const field of ['AttackingUnit', 'DefendingUnit', 'InterceptingUnit']) expect(combatValues).not.toHaveProperty(field);
    const plunder = row('PlayerPlunderedTradeRoute', {
      PlunderingPlayerID: 1, PlunderingUnitID: 12, PlunderingUnit: { UnitType: 'Privateer' },
      OriginOwnerID: 0, DestinationOwnerID: 2,
    });
    expect(projectNewspaperEvent(plunder, context())!.values).not.toHaveProperty('PlunderingUnit');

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

  const nationalEvents = new Set(['IdeologyAdopted', 'PlayerAnarchyBegins', 'PlayerStateReligionAdopted',
    'PlayerStateReligionChanged', 'CircumnavigatedGlobe']);
  it.each([
    ['TeamTechResearched', { TeamID: 1, TechID: 'Pottery', ChangeAmount: 4 }, { Tech: 'Pottery' }],
    ['PlayerAdoptPolicy', { PlayerID: 1, PolicyID: 'Aristocracy' }, { Policy: 'Aristocracy' }],
    ['PlayerAdoptPolicyBranch', { PlayerID: 1, BranchType: 'Tradition' }, { Branch: 'Tradition' }],
    ['IdeologySwitched', { PlayerID: 1, OldBranchType: 'Freedom', NewBranchType: 'Order' }, { OldBranch: 'Freedom', NewBranch: 'Order' }],
    ['ReligionFounded', { PlayerID: 1, HolyCityID: 99, ReligionID: 'Buddhism' }, { Religion: 'Buddhism' }],
    ['UnitCityFounded', { PlayerID: 1, UnitID: 8, UnitType: 'Settler' }, { Unit: 'Settler' }],
    ['GreatPersonExpended', { PlayerID: 1, GreatPersonType: 'Great Scientist' }, { Unit: 'Great Scientist' }],
    ['CityConstructed', { OwnerID: 1, CityID: 8, BuildingType: 'Granary' }, { Building: 'Granary' }],
    ['IdeologyAdopted', { PlayerID: 1, BranchType: 'Order' }, { Branch: 'Order' }],
    ['PlayerAnarchyBegins', { PlayerID: 1, IsEntering: true, Duration: 2 }, { IsEntering: true, Duration: 2 }],
    ['PlayerStateReligionAdopted', { PlayerID: 1, NewReligionID: 'Islam', OldReligionID: -1 }, { NewReligion: 'Islam' }],
    ['PlayerStateReligionChanged', { PlayerID: 1, NewReligionID: 'Islam', OldReligionID: 'Buddhism' },
      { NewReligion: 'Islam', OldReligion: 'Buddhism' }],
    ['CircumnavigatedGlobe', { TeamID: 2 }, { TeamID: 2 }]
  ])('publishes %s names under name keys and drops the raw field', (Type, Payload, expected) => {
    // National events about a met civilization need no recorded access, so they are projected without any.
    const values = projectNewspaperEvent(row(Type, Payload, nationalEvents.has(Type) ? 0 : 1), context())!.values;
    expect(values).toMatchObject(expected);
    for (const field of ['TechID', 'PolicyID', 'BranchType', 'OldBranchType', 'NewBranchType', 'ReligionID',
      'NewReligionID', 'OldReligionID', 'UnitType', 'KilledUnitType', 'GreatPersonType', 'BuildingType']) {
      expect(values).not.toHaveProperty(field);
    }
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
      { Person: 'Hypatia', Unit: 'Great Scientist', CityX: 0, CityY: 4 }],
    ['UnitCityFounded', { PlayerID: 1, UnitID: 8, UnitType: 'Great Scientist' }, { Unit: 'Great Scientist' }]
  ])('publishes a recorded great person name only on creation or expenditure (%s)', (Type, Payload, expected) => {
    const values = projectNewspaperEvent(row(Type, { ...Payload, Unit: { UnitType: 'Great Scientist', GreatPerson: 'Hypatia' } }, 0),
      context())!.values;
    expect(values).toEqual(expect.objectContaining(expected));
    if (!('Person' in expected)) expect(values).not.toHaveProperty('Person');
    expect(values).not.toHaveProperty('GreatPerson');
    expect(values).not.toHaveProperty('GreatPersonType');
  });

  it('publishes no resource carried inside an event payload', () => {
    const capture = row('CityCaptureComplete', { OldOwnerID: 1, NewOwnerID: 2, CityX: 0, CityY: 4,
      City: { City: 'Harbor', ResourceType: 'Uranium' }, Plot: { ResourceType: 'Iron' } });
    const values = projectNewspaperEvent(capture, context())!.values;
    expect(values.City).toEqual({ City: 'Harbor' });
    expect(JSON.stringify(values)).not.toMatch(/Uranium|Iron/);
  });
});
