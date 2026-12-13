import { describe, expect, it } from 'vitest';
import { event, evidence, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { expectStory } from '../../../../helpers/newspaper-editorial.js';
import { city, cityTransfer, deal, gold, home, map, publish, ruleStory, treaty, vassalage, type Term } from './foreign-desk-support.js';

describe('stock foreign desk: peace concessions', () => {
  const ownWar = snapshot(0, 8, [relationship(1, 'war')]);
  const subject = 'incident/peace/9/1';

  // Peace and conquest can transfer different cities between the same players on one turn.
  it('should report a ceded city in the settlement and a separate conquest as a capture', async () => {
    const terms = [cityTransfer[1], '200 Gold'];
    const report = deal(4, 1, 0, [treaty, cityTransfer, ['Gold', terms[1]]], [treaty]);
    const capture = { OldOwnerID: 1, NewOwnerID: 0, IsConquest: true, IsCapital: false, CityY: 0 };
    const published = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 1, 0, { ...capture, CityX: 8 }),
      event('MakePeace', 2, 9, 0, 1),
      event('CityCaptureComplete', 3, 9, 1, 0, { ...capture, CityX: 6 }),
      report,
    ], [ownWar]), [city(20, 10, 0, 'Salvador', 6), city(21, 10, 0, 'Recife', 8)]);
    expect(published.fired('city-capture-involving-us')).toEqual(['event/1']);
    expectStory(published, 'city-capture-involving-us', ['Recife']);
    expect(ruleStory(published, 'peace-concessions', 'incident/peace/9/2').values).toMatchObject({
      role: 'initiator', angle: 'they-paid',
      concessions: terms.join(', '), count: 2, initiatorGives: null, targetGives: terms.join(', '),
      conceder: 'Brazil', recipient: 'France',
    });
    expectStory(published, 'peace-concessions', terms);
  });

  // The fixture represents a foreign settlement whose terms the receiver can see.
  it('should leave a visible foreign city concession to the peace story', async () => {
    const contacts = [snapshot(0, 8, [relationship(1), relationship(2)]), snapshot(1, 8, [relationship(2, 'war')])];
    const report = deal(3, 1, 2, [treaty, cityTransfer], [treaty]);
    const capture = event('CityCaptureComplete', 2, 9, 1, 2, {
      OldOwnerID: 1, NewOwnerID: 2, IsCapital: false, IsConquest: true, CityX: 6, CityY: 0,
    });
    const published = await publish(evidence([event('MakePeace', 1, 9, 1, 2), capture, report], contacts),
      [home, city(20, 10, 2, 'Salvador', 6)]);
    expect(published.fired('nearby-city-captured')).toEqual([]);
    expectStory(published, 'peace-concessions', [cityTransfer[1]]);
  });

  it('should report a city ceded to a team with two members', async () => {
    const contacts = [
      snapshot(0, 8, [relationship(1), relationship(2), relationship(3, 'peace', { targetTeamID: 102 })]),
      snapshot(1, 8, [relationship(2, 'war')]),
    ];
    const report = deal(3, 1, 2, [treaty, cityTransfer], [treaty]);
    const capture = event('CityCaptureComplete', 2, 9, 1, 2, {
      OldOwnerID: 1, NewOwnerID: 2, IsCapital: false, IsConquest: true, CityX: 6, CityY: 0,
    });
    const published = await publish(evidence([event('MakePeace', 1, 9, 1, 2), capture, report], contacts),
      [home, city(20, 10, 2, 'Salvador', 6)], [], [], { 3: 102 });
    expect(published.fired('peace-concessions')).toEqual([]);
    expect(published.fired('nearby-city-captured')).toEqual(['event/2']);
    expectStory(published, 'nearby-city-captured', ['Salvador']);
  });

  it('should report that we paid when we accepted peace and gave gold', async () => {
    const report = deal(2, 0, 1, [treaty, gold], [treaty]);
    const published = await publish(evidence([event('MakePeace', 1, 9, 1, 0), report], [ownWar]));
    expect(ruleStory(published, 'peace-concessions', subject).values).toMatchObject({
      role: 'target', angle: 'we-paid', concessions: gold[1], initiatorGives: null, targetGives: gold[1],
      conceder: 'France', recipient: 'Brazil',
    });
  });

  it('should report terms from both sides as traded', async () => {
    // Under human trade rules, a settlement can swap a non-capital city for gold.
    const report = deal(2, 1, 0, [treaty, cityTransfer], [treaty, gold]);
    const published = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [ownWar]));
    expect(ruleStory(published, 'peace-concessions', subject).values).toMatchObject({
      angle: 'traded', concessions: `${cityTransfer[1]}, ${gold[1]}`,
      initiatorGives: gold[1], targetGives: cityTransfer[1], conceder: null, recipient: null,
    });
  });

  it('should print foreign concession amounts as coarsely as the deal terms are known, and our own exactly', async () => {
    const terms: Term[] = [treaty, ['Gold', '300 Gold'], ['GoldPerTurn', '12 Gold per Turn']];
    const contacts = [snapshot(0, 8, [relationship(1), relationship(2)]), snapshot(1, 8, [relationship(2, 'war')])];
    const foreign = deal(2, 2, 1, terms, [treaty]);
    foreign.access = { level: 'rumor', source: 'met', terms: { level: 'rumor', source: 'met' } };
    const rumored = JSON.stringify(expectStory(
      await publish(evidence([event('MakePeace', 1, 9, 1, 2), foreign], contacts)), 'peace-concessions', ['Gold']).item);
    expect(rumored).not.toContain('300');
    expect(rumored).not.toContain('12 Gold');

    const ours = deal(2, 1, 0, terms, [treaty]);
    ours.access = { level: 'exact', source: 'party', terms: { level: 'exact', source: 'party' } };
    expectStory(await publish(evidence([event('MakePeace', 1, 9, 0, 1), ours], [ownWar])), 'peace-concessions',
      ['300 Gold', '12 Gold per Turn']);
  });

  it('should attribute a foreign concession only when the deal terms are visible', async () => {
    const peace = event('MakePeace', 1, 9, 1, 2);
    const report = deal(2, 2, 1, [treaty, map], [treaty]);
    const contacts = [snapshot(0, 8, [relationship(1), relationship(2)]), snapshot(1, 8, [relationship(2, 'war')])];
    const published = await publish(evidence([peace, report], contacts));
    expect(ruleStory(published, 'peace-concessions', subject).values).toMatchObject({
      role: 'none', angle: 'conceded', concessions: map[1], initiatorGives: null, targetGives: map[1],
      conceder: 'India', recipient: 'Brazil',
    });
    const hidden = await publish(evidence([peace], contacts));
    expect(hidden.fired('peace-concessions')).toEqual([]);
  });

  it('should report no concessions when white peace includes an allied city-state', async () => {
    const report = deal(2, 0, 1, [treaty, ['ThirdPartyPeace', 'Make Peace with Geneva', 110]], [treaty]);
    const published = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [
      snapshot(0, 8, [relationship(1, 'war'), relationship(10, 'war')]),
      snapshot(10, 8, [relationship(0, 'war')], { majorAllyPlayerID: 1 }),
    ]));
    const settlement = published.result.decision.diplomacyInference?.find(entry => entry.incidentId === 'peace/9/1');
    expect(settlement?.sources).toContainEqual(report.source);
    expect(settlement?.concessions).toBeUndefined();
    expect(published.fired('peace-concessions')).toEqual([]);
    expect(published.fired('third-party-peace-deal')).toEqual([]);
  });

  it('should report vassalage as capitulation without counting it as a concession', async () => {
    const report = deal(2, 0, 1, [treaty], [treaty, vassalage]);
    const published = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [
      ownWar, snapshot(0, 9, [relationship(1, 'peace', { vassal: 'capitulated' })]),
    ]));
    expect(published.fired('peace-capitulation')).toEqual([subject]);
    expect(published.fired('peace-concessions')).toEqual([]);
  });

  it.each([false, true])('should print the city in a capitulation with return payment (%s)', async wePayGold => {
    const ours = wePayGold ? [gold] : [];
    const report = deal(2, 0, 1, [treaty, ...ours], [treaty, vassalage, cityTransfer]);
    const published = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [
      ownWar, snapshot(0, 9, [relationship(1, 'peace', { vassal: 'capitulated' })]),
    ]));
    expect(ruleStory(published, 'peace-capitulation', subject).values).toMatchObject({
      initiatorGives: ours[0]?.[1] ?? null, targetGives: cityTransfer[1],
    });
    expectStory(published, 'peace-capitulation',
      ['Brazil', 'France', cityTransfer[1], ...ours.map(([, label]) => label)]);
  });
});
