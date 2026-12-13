import { describe, expect, it } from 'vitest';
import { context, event, evidence, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { expectStory } from '../../../../helpers/newspaper-editorial.js';
import { eligibleConditions } from './copy-conditions.js';
import { city, config, home, publish, ruleStory } from './foreign-desk-support.js';

describe('stock foreign desk: captures, wonders, technology and trade', () => {
  it('should report a nearby third-party capital taken by conquest and exclude other transfers', async () => {
    const capture = { IsCapital: true, IsConquest: true, OldOwnerID: 1, NewOwnerID: 2, CityX: 4, CityY: 0 };
    const published = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 2, 1, capture),
      event('CityCaptureComplete', 2, 9, 2, 1, { ...capture, IsCapital: false, CityX: 5 }),
      event('CityCaptureComplete', 3, 9, 2, 1, { ...capture, IsConquest: false, CityX: 6 }),
      event('CityCaptureComplete', 4, 9, 2, 1, { ...capture, OldOwnerID: 0, CityX: 7 }),
      event('CityCaptureComplete', 5, 9, 2, 1, { ...capture, CityX: 16 }),
    ], [snapshot(0, 8, [relationship(1), relationship(2)])]), [home, city(20, 10, 2, 'Rio de Janeiro', 4)]);
    expect(published.fired('nearby-capital-falls')).toEqual(['event/1']);
    expectStory(published, 'nearby-capital-falls', ['Rio de Janeiro', 'Brazil', 'India']);
    expect(published.result.decision.evidence).toContainEqual(expect.objectContaining({ table: 'GameEvents', id: 1 }));
  });

  it('should report a verified capital capture without a readable city name', async () => {
    const published = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 2, 1,
        { IsCapital: true, IsConquest: true, OldOwnerID: 1, NewOwnerID: 2, CityX: 4, CityY: 0 }),
    ], [snapshot(0, 8, [relationship(1), relationship(2)])]), [home]);
    expect(published.fired('nearby-capital-falls')).toEqual(['event/1']);
    expectStory(published, 'nearby-capital-falls', ['Brazil', 'India', 'turn 9']);
  });

  it('should bind a single capital label when the capital and its former owner share a name', async () => {
    const published = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 11, 10,
        { IsCapital: true, IsConquest: true, OldOwnerID: 10, NewOwnerID: 11, CityX: 4, CityY: 0 }),
    ], [snapshot(0, 8, [relationship(10), relationship(11)])]), [home, city(20, 10, 11, 'Geneva', 4)]);
    expect(ruleStory(published, 'nearby-capital-falls', 'event/1').values)
      .toMatchObject({ capitalDescription: 'Geneva', winner: 'Sidon' });
  });

  it('should report a newly finished nearby wonder only when its city belongs to an enemy', async () => {
    const petra = city(20, 10, 1, 'Sao Paulo', 4, ['Petra']);
    const published = await publish(evidence([], [snapshot(0, 10, [relationship(1, 'war'), relationship(2)])]), [
      home, petra, city(21, 10, 1, 'Recife', 6, ['Pyramids']),
      city(22, 10, 2, 'Delhi', 5, ['Great Library']), city(23, 10, 1, 'Salvador', 16, ['Stonehenge']),
    ], [
      city(20, 8, 1, 'Sao Paulo', 4), city(21, 8, 1, 'Recife', 6, ['Pyramids']),
      city(22, 8, 2, 'Delhi', 5), city(23, 8, 1, 'Salvador', 16),
    ]);
    expect(published.fired('enemy-wonder-nearby')).toEqual(['city/20']);
    const { record } = expectStory(published, 'enemy-wonder-nearby', ['Petra']);
    expect(record.sources).toContainEqual(expect.objectContaining({ table: 'CityInformations', id: petra.source.id }));
  });

  it.each([
    ['a recorded gain', true, 'nearby-team-gains-known-technology'],
    ['a recorded loss', false, 'nearby-team-gains-technology'],
    ['no recorded change', undefined, 'nearby-team-gains-technology'],
  ] as const)('should choose one nearby technology account for %s on our team', async (_history, gained, rule) => {
    const tech = 'Printing Press';
    const ownChange = { table: 'GameEvents', id: 100, turn: 2, createdAt: 2000 } as const;
    const input = evidence([
      event('TeamTechResearched', 1, 9, 1, 1, { TeamID: 101, Tech: tech, ChangeAmount: 1 }),
      event('TeamTechResearched', 2, 9, 2, 2, { TeamID: 102, Tech: tech, ChangeAmount: 1 }),
      event('TeamTechResearched', 3, 9, 1, 1, { TeamID: 101, Tech: tech, ChangeAmount: -1 }),
    ], [snapshot(0, 8, [relationship(1), relationship(2)])]);
    if (gained !== undefined) input.receiverTechnologies = [{ name: tech, gained, source: ownChange }];
    const published = await publish(input, [home, city(11, 8, 1, 'Salvador', 4), city(12, 8, 2, 'Delhi', 35)]);

    // Delhi's distant team also qualifies, but the neighbor's account scores higher and is printed.
    expect(published.fired('nearby-team-gains-technology')).toEqual(gained ? [] : ['event/1', 'event/2']);
    expect(published.fired('nearby-team-gains-known-technology')).toEqual(gained ? ['event/1', 'event/2'] : []);
    const { record } = expectStory(published, rule, ['Brazil', tech]);
    if (gained !== undefined) expect(record.sources).toContainEqual(ownChange);
  });

  // France has 29 technologies before and 31 now; Brazil now has 33, a lead of 2.
  it.each([
    ['widening', 30, 1, /theirLead > previousLead/],
    ['steady', 31, 2, /theirLead === previousLead/],
    ['narrowing', 32, 3, /previousLead > theirLead/],
    ['unknown', undefined, null, null],
  ] as const)('should offer the comparison copy for a %s lead', async (_lead, before, previousLead, comparison) => {
    const rule = 'nearby-team-gains-technology';
    const input = evidence([
      event('TeamTechResearched', 1, 8, 0, 0, { TeamID: 100, Tech: 'Machinery', ChangeAmount: 1 }),
      event('TeamTechResearched', 2, 9, 1, 1, { TeamID: 101, Tech: 'Banking', ChangeAmount: 1 }),
    ], [snapshot(0, 10, [relationship(1)])]);
    input.players[0].values = { Technologies: 31 };
    input.players[1].values = { Technologies: 33 };
    const published = await publish(input, [home], [], [
      { subjectID: 0, source: snapshot(0, 5, []).source, values: { Technologies: 29 } },
      { subjectID: 1, source: snapshot(1, 5, []).source, values: before === undefined ? {} : { Technologies: before } },
    ]);
    const { item } = expectStory(published, rule, ['Brazil', 'Banking']);
    expect(ruleStory(published, rule, 'event/2').values).toMatchObject({ theirLead: 2, previousLead });
    // Only the copy written for this movement of the lead is eligible; the others stay out of the draw.
    const comparisons = eligibleConditions(published.result, config, item.id).filter(when => when.includes('previousLead'));
    if (comparison === null) expect(comparisons).toEqual([]);
    else {
      expect(comparisons).toHaveLength(1);
      expect(comparisons[0]).toMatch(comparison);
    }
  });

  it('should recognize a race for the same technology even without comparative standings', async () => {
    const rule = 'nearby-team-gains-technology';
    const input = evidence([
      event('TeamTechResearched', 1, 9, 1, 1, { TeamID: 101, Tech: 'Printing Press', ChangeAmount: 1 }),
      event('TeamTechResearched', 2, 9, 1, 1, { TeamID: 101, Tech: 'Writing', ChangeAmount: 1 }),
    ], [snapshot(0, 10, [relationship(1)])]);
    input.players[0].values = { CurrentResearch: 'Printing Press (Estimated in 1 turns)' };
    const published = await publish(input, [home]);
    expect(ruleStory(published, rule, 'event/1').values.ourResearchTurns).toBe(1);
    expect(ruleStory(published, rule, 'event/2').values.ourResearchTurns).toBeNull();
  });

  it('should distinguish outgoing and incoming trade losses from our own plunder', async () => {
    const plunders = [[1, 0, 2], [1, 2, 0], [0, 2, 0], [1, 2, 3], [22, 0, 2]];
    const published = await publish(evidence(plunders.map(([plunderer, origin, destination], index) =>
      event('PlayerPlunderedTradeRoute', index + 1, 9, plunderer, origin, {
        PlunderingPlayerID: plunderer, OriginOwnerID: origin, DestinationOwnerID: destination,
      })), [snapshot(0, 10, [relationship(1), relationship(2), relationship(3)])]));
    expect(published.fired('our-trade-route-plundered')).toEqual(['event/1', 'event/5']);
    expect(published.fired('incoming-trade-route-plundered')).toEqual(['event/2']);
    expect(published.fired('we-plunder-foreign-trade-route')).toEqual(['event/3']);
    expectStory(published, 'our-trade-route-plundered', ['Brazil']);
    expectStory(published, 'incoming-trade-route-plundered', ['India', 'Brazil']);
    expectStory(published, 'we-plunder-foreign-trade-route', ['India']);
  });

  it.each([
    ['our-trade-route-plundered', 0, 2, 1],
    ['incoming-trade-route-plundered', 2, 0, 1],
    ['we-plunder-foreign-trade-route', 2, 1, 0],
    ['long-trade-route-completed', 0, 2, null],
    ['long-trade-route-completed', 2, 0, null],
  ] as const)('should expose ordered endpoints for %s (%i to %i)', async (rule, origin, destination, plunderer) => {
    const cities = { 0: home, 1: city(11, 8, 1, 'Salvador', 12), 2: city(12, 8, 2, 'Delhi', 35) };
    const from = cities[origin];
    const to = cities[destination];
    const endpoints = {
      OriginCityID: from.subjectID, OriginCityX: from.values.X, OriginCityY: from.values.Y,
      DestinationCityID: to.subjectID, DestinationCityX: to.values.X, DestinationCityY: to.values.Y,
    };
    const report = plunderer === null
      ? event('PlayerTradeRouteCompleted', 1, 9, origin, destination,
        { ...endpoints, OriginPlayerID: origin, DestinationPlayerID: destination })
      : event('PlayerPlunderedTradeRoute', 1, 9, plunderer, origin,
        { ...endpoints, PlunderingPlayerID: plunderer, OriginOwnerID: origin, DestinationOwnerID: destination });
    const published = await publish(evidence([report], [snapshot(0, 8, [relationship(1), relationship(2)])]), Object.values(cities));
    expect(ruleStory(published, rule, 'event/1').values).toMatchObject({
      originCity: from.values.Name, originCiv: context.playerNames![origin],
      destinationCity: to.values.Name, destinationCiv: context.playerNames![destination],
    });
  });
});
