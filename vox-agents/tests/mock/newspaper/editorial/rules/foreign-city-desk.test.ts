import { describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { context, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import {
  cityRow as city, editorialEvidence, expectStory, gameEvent, playerIdentitiesFrom, runStockCheck,
} from '../../../../helpers/newspaper-editorial.js';
import { eligibleConditions } from './copy-conditions.js';

const config = await stockEditorialConfig();
const playerIdentities = playerIdentitiesFrom(context);

/** Supply a continuous visible history for France, Brazil and India, optionally with Brazil at war with India. */
function fixture(cities: NewspaperSnapshot[], before: NewspaperSnapshot[] = [], events: NewspaperEvent[] = [],
  foreignWar = false): NewspaperEvidence {
  return editorialEvidence({ cities, before, events, diplomacy: [
    snapshot(0, 10, [relationship(1), relationship(2)]),
    snapshot(1, 10, [relationship(2, foreignWar ? 'war' : 'peace')]),
  ] });
}

/** Run the stock editor on fresh publication state and check that every chosen copy rendered. */
async function check(input: NewspaperEvidence) {
  const published = await runStockCheck(input, config, { playerIdentities, briefs: 6 });
  expect(published.choiceErrors).toEqual([]);
  return published;
}

const home = city(10, 10, 0, 0, 'Tours');

describe('stock foreign city desk', () => {
  describe('settlement', () => {
    it('should report a nearby foreign founding from the unit hook when the player hook is absent', async () => {
      const town = city(20, 10, 10, 1, 'Recife');
      const founded = gameEvent(101, 'UnitCityFounded', 9, { PlayerID: 1, PlotX: 10, PlotY: 2 });
      const result = await check(fixture([home, town], [], [founded]));

      expect(result.fired('foreign-city-founded')).toEqual(['event/101']);
      const story = expectStory(result, 'foreign-city-founded', ['Recife', 'Brazil']);
      expect([...story.item.headline, ...story.item.body.flat()]).toContainEqual(expect.objectContaining({
        type: 'link', target: { type: 'city', cityId: '20' },
      }));
      expect(story.record.sources).toContainEqual(expect.objectContaining({ table: 'GameEvents', id: 101 }));
      expect(story.record.sources).toContainEqual(expect.objectContaining({ table: 'CityInformations', id: town.source.id }));
    });

    it('should prefer the player hook when both hooks report the same settlement', async () => {
      const town = city(20, 10, 10, 1, 'Recife');
      const canonical = gameEvent(102, 'PlayerCityFounded', 9, { PlayerID: 1, PlotX: 10, PlotY: 2 });
      const duplicate = gameEvent(103, 'UnitCityFounded', 9, { PlayerID: 1, PlotX: 10, PlotY: 2 });

      const alone = await check(fixture([home, town], [], [canonical]));
      expect(alone.fired('foreign-city-founded')).toEqual(['event/102']);

      const both = await check(fixture([home, town], [], [canonical, duplicate]));
      expect(both.fired('foreign-city-founded')).toEqual(['event/102']);
      expect(both.audit('foreign-city-founded').subjects)
        .toContainEqual(expect.objectContaining({ subject: 'event/103', outcome: 'false' }));
    });
  });

  describe('construction', () => {
    it.each([
      { owner: 0, name: 'Tours', building: 'Courthouse', rule: 'city-courthouse-completed', generic: 'building-purchased' },
      { owner: 1, name: 'Recife', building: "Satrap's Court", rule: 'foreign-city-courthouse-completed', generic: 'foreign-building-purchased' },
    ])('should give an integrating $building one account and keep ordinary construction separate', async ({ owner, name, building, rule, generic }) => {
      const prior = city(20, 5, 10, owner, name, { IsPuppet: false, IsOccupied: true });
      const occupied = city(20, 10, 10, owner, name, {
        IsPuppet: false, IsOccupied: true, Wonders: [], ImportantBuildings: [building],
      });
      const completion = gameEvent(113, 'CityConstructed', 9, {
        OwnerID: owner, CityID: 20, CityX: 10, CityY: 2, Building: building, IsGoldPurchase: true,
      });
      const base = owner === 0 ? [] : [home];
      /** Build the fixture with a readable era for the stock importance check. */
      const evidence = (cutoff: NewspaperSnapshot) => {
        const input = fixture([...base, cutoff], [prior], [completion]);
        input.players[0].values.Era = 'Medieval Era';
        return input;
      };
      const integrated = await check(evidence(occupied));
      expect(integrated.fired(rule)).toEqual(['event/113']);
      expect(integrated.fired(generic)).toEqual([]);
      expectStory(integrated, rule, [name, building, ...(owner === 1 ? ['Brazil'] : [])]);

      const ordinary = { ...occupied, values: { ...occupied.values, IsOccupied: false } };
      const genericResult = await check(evidence(ordinary));
      expect(genericResult.fired(rule)).toEqual([]);
      expect(genericResult.fired(generic)).toEqual(['event/113']);
      const { item } = expectStory(genericResult, generic, [name, building]);
      expect([...item.headline, ...item.body.flat()]).toContainEqual(expect.objectContaining({
        type: 'link', text: name, target: { type: 'city', cityId: '20' },
      }));
    });

    it.each([
      ['an ordinary completion', 'Market', {}, undefined],
      ['a gold purchase', 'Walls', { IsGoldPurchase: true }, 'foreign-city-defense-completed'],
    ] as const)('should read a nearby investment from a basic snapshot and drop it after %s', async (_case, building, purchase, story) => {
      const earlier = city(20, 5, 10, 1, 'Recife');
      const town = city(20, 10, 10, 1, 'Recife');
      const invested = gameEvent(105, 'CityInvestedBuilding', 9, {
        PlayerID: 1, CityID: 20, CityX: 10, CityY: 2, Building: building, Invested: true,
      });

      const basic = await check(fixture([home, town], [earlier], [invested]));
      expect(basic.fired('foreign-building-investment-made')).toEqual(['event/105']);
      expectStory(basic, 'foreign-building-investment-made', [building, 'Recife', 'Brazil']);

      const built = gameEvent(106, 'CityConstructed', 10, {
        OwnerID: 1, CityID: 20, CityX: 10, CityY: 2, Building: building, ...purchase,
      });
      const completed = await check(fixture([home, town], [earlier], [invested, built]));
      expect(completed.fired('foreign-building-investment-made')).toEqual([]);
      if (story) expect(completed.stories(story)).toHaveLength(1);
    });

    it('should suppress a completed defense when the same settlement is founded that turn', async () => {
      const earlier = city(20, 5, 10, 1, 'Recife');
      const town = city(20, 10, 10, 1, 'Recife');
      const walls = gameEvent(107, 'CityConstructed', 9, {
        OwnerID: 1, CityID: 20, CityX: 10, CityY: 2, Building: 'Walls',
      });

      const built = await check(fixture([home, town], [earlier], [walls]));
      expect(built.fired('foreign-city-defense-completed')).toEqual(['event/107']);
      expectStory(built, 'foreign-city-defense-completed', ['Walls', 'Recife', 'Brazil']);

      const founded = gameEvent(108, 'PlayerCityFounded', 9, { PlayerID: 1, PlotX: 10, PlotY: 2 });
      const sameTurn = await check(fixture([home, town], [earlier], [walls, founded]));
      expect(sameTurn.fired('foreign-city-defense-completed')).toEqual([]);
    });
  });

  describe('civic life', () => {
    it.each([
      { owner: 0, name: 'Tours', rule: 'city-celebration-begins' },
      { owner: 1, name: 'Recife', rule: 'foreign-city-celebration-begins' },
    ])('should report a witnessed celebration in $name from the recorded start', async ({ owner, name, rule }) => {
      const earlier = city(20, 5, 10, owner, name);
      const town = city(20, 10, 10, owner, name);
      const celebration = gameEvent(114, 'CityBeginsWLTKD', 9, { PlayerID: owner, CityX: 10, CityY: 2 });
      const base = owner === 0 ? [] : [home];
      const result = await check(fixture([...base, town], [earlier], [celebration]));
      expect(result.fired(rule)).toEqual(['event/114']);
      const story = expectStory(result, rule, [name, ...(owner === 1 ? ['Brazil'] : [])]);
      expect(story.record.sources).toContainEqual(expect.objectContaining({ table: 'GameEvents', id: 114 }));

      const wrongOwner = { ...celebration, values: { ...celebration.values, PlayerID: 2 } };
      expect((await check(fixture([...base, town], [earlier], [wrongOwner]))).fired(rule)).toEqual([]);
    });

    it('should require a same-owner population baseline for a foreign growth milestone', async () => {
      const before = city(20, 5, 10, 1, 'Recife', { Population: 14 });
      const grown = city(20, 10, 10, 1, 'Recife', { Population: 25 });

      const result = await check(fixture([home, grown], [before]));
      const milestone = result.audit('foreign-city-growth-milestone').subjects
        .filter(subject => subject.outcome === 'fired');
      expect(milestone).toMatchObject([{ subject: 'city/20', tier: 'notable' }]);
      expectStory(result, 'foreign-city-growth-milestone', ['Recife', 'Brazil']);

      expect((await check(fixture([home, grown]))).fired('foreign-city-growth-milestone')).toEqual([]);

      const oursBefore = city(20, 5, 10, 0, 'Recife', { Population: 14 });
      expect((await check(fixture([home, grown], [oursBefore]))).fired('foreign-city-growth-milestone')).toEqual([]);
    });

    it('should report hardship only from a readable cause', async () => {
      const basic = city(20, 10, 10, 1, 'Recife');
      expect((await check(fixture([home, basic]))).fired('foreign-city-hardship')).toEqual([]);

      // A readable Famine cause alone is enough.
      const famine = city(20, 10, 10, 1, 'Recife', { UnhappinessSources: { Famine: 3 } });
      const hardship = await check(fixture([home, famine]));
      expect(hardship.fired('foreign-city-hardship')).toEqual(['city/20']);
      expectStory(hardship, 'foreign-city-hardship', ['Recife', 'Brazil']);

      // A distant city running out of food cites its report and binds the famine cause.
      const starving = city(21, 10, 30, 1, 'Olinda', { UnhappinessSources: { Famine: 3 }, FoodPerTurn: -2, FoodStored: 1 });
      const shortage = await check(fixture([home, starving]));
      expect(shortage.audit('foreign-city-hardship').subjects.filter(subject => subject.outcome === 'fired')).toMatchObject([{
        subject: 'city/21', sources: expect.arrayContaining([starving.source]),
        expressions: expect.arrayContaining([expect.objectContaining({ field: 'values.cause', value: 'famine' })]),
      }]);

      const pillaged = city(20, 10, 10, 1, 'Recife', { UnhappinessSources: { PillagedTiles: 2 } });
      expect((await check(fixture([home, pillaged]))).fired('foreign-city-hardship')).toEqual(['city/20']);
    });

    // Each spy account is admitted by one condition: what the city produces, its unrest, or its hunger.
    const production = 'production !== null';
    const unrest = 'unrest !== null';
    const starving = 'starving';
    it.each([
      ['a quiet city', {}, production],
      ['an unhappy city', { UnhappinessSources: { Distress: 3 } }, unrest],
      ['a starving city', { FoodStored: 1, FoodPerTurn: -2 }, starving],
      ['an unhappy, starving city', { UnhappinessSources: { Distress: 3 }, FoodStored: 1, FoodPerTurn: -2 }, starving],
    ] as const)('should choose the most pressing spy dispatch for %s', async (_city, details, account) => {
      const result = await check(fixture([home, city(20, 10, 10, 1, 'Recife', {
        OurSpyPresent: true, CurrentProduction: 'Market', ...details,
      })]));
      expect(result.stories('spy-dispatch')).toHaveLength(1);
      const { item } = expectStory(result, 'spy-dispatch', ['Recife', 'Brazil']);
      const accounts = eligibleConditions(result.result, config, item.id).filter(when => [production, unrest, starving].includes(when));
      expect(accounts).toEqual([account]);
    });

    it('should require a witnessed settler training and a readable food surplus', async () => {
      const before = city(20, 5, 10, 1, 'Recife', { Population: 8 });
      const shrunk = city(20, 10, 10, 1, 'Recife', { Population: 6 });
      const trained = gameEvent(109, 'CityTrained', 9, {
        PlayerID: 1, CityID: 20, CityX: 10, CityY: 2, Unit: 'Pioneer',
      });

      const basic = await check(fixture([home, shrunk], [before], [trained]));
      expect(basic.fired('foreign-city-raises-settlers')).toEqual([]);
      expect(basic.fired('foreign-city-hardship')).toEqual([]);

      const fed = city(20, 10, 10, 1, 'Recife', { Population: 6, FoodPerTurn: 2 });
      const settler = await check(fixture([home, fed], [before], [trained]));
      expect(settler.fired('foreign-city-raises-settlers')).toEqual(['city/20']);
      expectStory(settler, 'foreign-city-raises-settlers', ['Recife', 'Brazil']);
    });
  });

  describe('ownership and conflict', () => {
    it('should report the same owner bringing a puppet under direct rule', async () => {
      const puppet = city(20, 5, 5, 0, 'Orléans', { IsPuppet: true, IsOccupied: false });
      const occupied = city(20, 10, 5, 0, 'Orléans', { IsPuppet: false, IsOccupied: true });
      const result = await check(fixture([home, occupied], [puppet]));
      expect(result.fired('city-puppet-annexed')).toEqual(['city/20']);
      expectStory(result, 'city-puppet-annexed', ['Orléans']);

      const otherPuppet = { ...puppet, values: { ...puppet.values, OwnerID: 1 } };
      expect((await check(fixture([home, occupied], [otherPuppet]))).fired('city-puppet-annexed')).toEqual([]);
      expect((await check(fixture([home, occupied]))).fired('city-puppet-annexed')).toEqual([]);
    });

    it('should give an overlapping flip and conquest one account and leave resistance to a quiet transfer', async () => {
      const occupied = city(20, 10, 5, 1, 'Recife', { IsOccupied: true, ResistanceTurns: 3 });
      const transfer = { CityX: 5, CityY: 2, OldOwnerID: 2, NewOwnerID: 1 };
      const flip = gameEvent(110, 'CityFlipped', 9, { ...transfer, CityID: 20 });
      const capture = gameEvent(111, 'CityCaptureComplete', 9, { ...transfer, IsCapital: false, IsConquest: true });
      const nonConquest = { ...capture, values: { ...capture.values, IsConquest: false } };

      const conquered = await check(fixture([home, occupied], [], [flip, capture]));
      expect(conquered.fired('foreign-city-flips')).toEqual([]);
      expect(conquered.fired('foreign-occupied-city-resists')).toEqual([]);
      expect(conquered.stories('nearby-city-captured')).toHaveLength(1);
      expect(conquered.stories('foreign-city-flips')).toEqual([]);
      // A capture whose capital flag was recorded as null is not reported as a noncapital capture.
      const unknownCapital = { ...capture, values: { ...capture.values, IsCapital: null } };
      expect((await check(fixture([home, occupied], [], [flip, unknownCapital]))).stories('nearby-city-captured')).toEqual([]);

      const quiet = await check(fixture([home, occupied]));
      expect(quiet.fired('foreign-occupied-city-resists')).toEqual(['city/20']);
      expectStory(quiet, 'foreign-occupied-city-resists', ['Recife', 'Brazil']);
      expect((await check(fixture([home, occupied], [], [nonConquest]))).stories('foreign-occupied-city-resists')).toHaveLength(1);

      const flipped = await check(fixture([home, occupied], [], [flip, nonConquest]));
      expect(flipped.fired('foreign-city-flips')).toEqual(['event/110']);
      expect(flipped.fired('foreign-occupied-city-resists')).toEqual([]);
      expectStory(flipped, 'foreign-city-flips', ['Recife', 'Brazil', 'India']);
    });

    it('should use different coverage for heavy damage with and without a known foreign war', async () => {
      const rule = 'foreign-city-takes-heavy-damage';
      const before = city(20, 5, 10, 1, 'Recife', { HitPoints: 120, MaxHitPoints: 200 });
      const damaged = city(20, 10, 10, 1, 'Recife', { HitPoints: 90, MaxHitPoints: 200 });

      const result = await check(fixture([home, damaged], [before], [], true));
      expect(result.fired(rule)).toEqual(['city/20']);
      const wartime = expectStory(result, rule, ['Recife']);

      const noKnownWar = await check(fixture([home, damaged], [before]));
      expect(noKnownWar.fired(rule)).toEqual(['city/20']);
      const neutral = expectStory(noKnownWar, rule, ['Recife']);
      expect(noKnownWar.result.decision.selectedVariants[neutral.item.id])
        .not.toBe(result.result.decision.selectedVariants[wartime.item.id]);

      const lighter = city(20, 10, 10, 1, 'Recife', { HitPoints: 110, MaxHitPoints: 200 });
      expect((await check(fixture([home, lighter], [before], [], true))).fired(rule)).toEqual([]);
      const razed = { ...damaged, values: { ...damaged.values, RazingTurns: 1 } };
      expect((await check(fixture([home, razed], [before], [], true))).stories(rule)).toEqual([]);

      // When we are at war with the owner, the damage goes to the enemy desk instead.
      const enemy = await check(editorialEvidence({ cities: [home, damaged], before: [before], diplomacy: [
        snapshot(0, 10, [relationship(1, 'war'), relationship(2)]), snapshot(1, 10, [relationship(2, 'war')]),
      ] }));
      expect(enemy.stories(rule)).toEqual([]);
      expect(enemy.stories('enemy-city-takes-heavy-damage')).toHaveLength(1);
    });

    it('should name the liberated city when the previous occupier is unknown, and skip it without coordinates', async () => {
      const liberatedCity = city(20, 8, 30, 2, 'Utica');
      const values = { LiberatingPlayerID: 1, LiberatedPlayerID: 2, CityID: 20 };
      const result = await check(fixture([home, liberatedCity], [], [gameEvent(112, 'PlayerLiberated', 9, {
        ...values, CityX: 30, CityY: 2,
      })]));
      expect(result.fired('foreign-city-liberated')).toEqual(['event/112']);
      expectStory(result, 'foreign-city-liberated', ['Brazil', 'India', 'Utica']);

      // A local city ID alone cannot identify the city.
      const localOnly = await check(fixture([home, city(20, 10, 30, 2, 'Utica')], [], [gameEvent(112, 'PlayerLiberated', 9, values)]));
      expect(localOnly.stories('foreign-city-liberated')).toEqual([]);
    });

    it('should name and link the recorded occupier in a foreign liberation report', async () => {
      const before = city(20, 5, 30, 2, 'Utica');
      const current = city(20, 10, 30, 2, 'Utica');
      const liberated = gameEvent(113, 'PlayerLiberated', 9, {
        LiberatingPlayerID: 1, LiberatedPlayerID: 2, CityID: 20, FormerOwnerID: 0,
        CityX: 30, CityY: 2,
      });
      const result = await check(fixture([home, current], [before], [liberated]));
      const story = expectStory(result, 'foreign-city-liberated', ['Brazil', 'India', 'France', 'Utica']);
      expect(story.item.body.flat()).toContainEqual(expect.objectContaining({
        type: 'link', text: 'France', target: { type: 'civilization', civilizationId: '0' },
      }));
    });
  });
});
