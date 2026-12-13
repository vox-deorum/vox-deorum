import { describe, expect, it } from 'vitest';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { context, event, evidence, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { expectStory, playerIdentitiesFrom } from '../../../../helpers/newspaper-editorial.js';
import {
  borders, city, cityTransfer, config, deal, dealRules, dealStory, embassy, friendship, gold, gpt, lumpSum, map, pact, publish,
  silk, technology, vassalage, type Term,
} from './foreign-desk-support.js';

describe('stock foreign desk: completed deals and open borders', () => {
  it('should expose the partner relation from the turn before the deal', () => {
    const before = snapshot(0, 8, [relationship(1, 'peace', { defensivePact: false })]);
    const after = snapshot(0, 9, [relationship(1, 'peace', { defensivePact: true })]);
    const input = evidence([deal(1, 0, 1, [pact], [pact])], [before, after]);
    input.history = {
      fromTurn: 5, baseline: { players: [], cities: [] },
      snapshots: { players: [before, after].map(({ subjectID, source }) => ({ subjectID, source, values: {} })), cities: [] },
      events: input.events, gaps: [],
    };
    const [record] = buildNewspaperFacts(input, { playerIdentities: playerIdentitiesFrom(context) }).events;
    expect(record.fields.dealRelationBefore).toMatchObject({
      value: { pact: { value: false } }, sources: [before.source],
    });
  });

  it.each([false, true])('should match the pact story to the prior pact state (renewed: %s)', async renewed => {
    const published = await publish(evidence([deal(1, 0, 1, [pact], [pact, gpt])], [
      snapshot(0, 8, [relationship(1, 'peace', { defensivePact: renewed })]),
      snapshot(0, 9, [relationship(1, 'peace', { defensivePact: true })]),
    ]));
    expect(dealStory(published, 'defensive-pact-deal').values.renewed).toBe(renewed);
    // Renewal copy may leave out the extra terms, so only a first signing must print the gold Brazil paid.
    expectStory(published, 'defensive-pact-deal', renewed ? ['Brazil'] : ['Brazil', gpt[1]]);
  });

  it.each([
    ['give', [borders], [], true, false, true],
    ['get', [], [borders], false, true, true],
    ['exchange', [borders], [borders], true, true, true],
    ['exchange', [borders], [borders], true, false, false],
  ] satisfies [string, Term[], Term[], boolean, boolean, boolean][])(
    'should check each granted direction when reporting open borders (%s, %j, %j, %s, %s)',
    async (direction, ours, theirs, priorGrant, priorAccess, renewed) => {
      const published = await publish(evidence([deal(1, 0, 1, ours, theirs)], [
        snapshot(0, 8, [relationship(1, 'peace', { openBordersTo: priorGrant })]),
        snapshot(1, 8, [relationship(0, 'peace', { openBordersTo: priorAccess })]),
      ]));
      expect(dealStory(published, 'open-borders-deal').values).toMatchObject({ direction, renewed });
      expectStory(published, 'open-borders-deal', ['Brazil']);
    });

  it.each([
    ['technology-deal', 'bought', [gold], [technology]],
    ['technology-deal', 'sold', [technology], [gold]],
    ['technology-deal', 'even', [technology], [['Techs', 'Technology: Banking']]],
    ['map-deal', 'bought', [gold], [map]],
    ['map-deal', 'sold', [map], [gold]],
    ['map-deal', 'even', [map], [map]],
  ] satisfies [string, string, Term[], Term[]][])('should publish the %s with the %s angle from our perspective', async (rule, angle, ours, theirs) => {
    const published = await publish(evidence([deal(1, 1, 0, theirs, ours)], [snapshot(0, 8, [relationship(1)])]));
    expect(dealRules(published)).toEqual([rule]);
    expect(dealStory(published, rule).values).toMatchObject({ angle, weGive: ours[0][1], weGet: theirs[0][1] });
    expectStory(published, rule, ['Brazil']);
  });

  // Either side can add money to a map deal, including the side providing the map. Keep only the map copy that
  // prints the extra terms, so the printed story shows whether each payment reached the reader.
  const extrasCopy = {
    ...config, templates: config.templates.map(template => !template.triggers.includes('map-deal') ? template
      : { ...template, variants: template.variants.filter(variant => JSON.stringify(variant.body).includes('{{extraTerms}}')) }),
  };
  it.each([
    ['received', [], [map], null, null],
    ['received', [], [map, gpt], null, gpt],
    ['gave', [map, gpt], [], gpt, null],
    ['bought', [gold], [map, gpt], gold, gpt],
  ] satisfies [string, Term[], Term[], Term | null, Term | null][])('should report a map deal with extras as %s (%j for %j)',
    async (angle, ours, theirs, extraWeGive, extraWeGet) => {
      const published = await publish(evidence([deal(1, 0, 1, ours, theirs)], [snapshot(0, 8, [relationship(1)])]),
        [], [], [], {}, extrasCopy);
      expect(dealRules(published)).toEqual(['map-deal']);
      expect(dealStory(published, 'map-deal').values).toMatchObject({
        angle, extrasWeGive: extraWeGive?.[1] ?? null, extrasWeGet: extraWeGet?.[1] ?? null,
      });
      const { item } = expectStory(published, 'map-deal', ['Brazil', ...[extraWeGive, extraWeGet].flatMap(term => term ? [term[1]] : [])]);
      if (!extraWeGive && !extraWeGet) expect(JSON.stringify(item)).not.toContain('Gold');
    });

  it('should separate resource trades, gifts of gold, embassies and research agreements', async () => {
    const research: Term = ['ResearchAgreement', 'Research Agreement'];
    const incomplete = deal(7, 0, 1, [silk], [gold]);
    delete incomplete.values.TradedItems;
    const malformed = deal(8, 0, 1, [silk], [gold]);
    malformed.values.TradedItems = [{ ItemType: 'Gold', FromPlayerID: 2 }];
    const published = await publish(evidence([
      deal(1, 0, 1, [silk], [gold]), deal(2, 0, 1, [], [gold]),
      deal(3, 0, 1, [embassy], [embassy, gold]), deal(4, 0, 1, [embassy], []),
      deal(5, 0, 1, [research], [research]), deal(6, 0, 1, [['PeaceTreaty', 'Peace Treaty']], [gold]),
      incomplete, malformed,
    ], [snapshot(0, 8, [relationship(1), relationship(2)])]));
    expect(published.fired('resource-deal')).toEqual(['event/1']);
    expect(published.fired('gold-deal')).toEqual(['event/2']);
    expect(published.fired('embassy-agreement')).toEqual(['event/3', 'event/4']);
    expect(published.fired('research-agreement')).toEqual(['event/5']);
    for (const id of [6, 7, 8]) expect(dealRules(published, id)).toEqual([]);
    expectStory(published, 'embassy-agreement', ['Brazil']);
  });

  it('should cover the accord and its matching border grant while retaining an independent reverse grant', async () => {
    const combined = deal(1, 0, 1, [embassy, borders], [silk], 10);
    const observedRelation = [0, 1].flatMap(player => [
      snapshot(player, 5, [relationship(1 - player, 'peace', { openBordersTo: false })]),
      snapshot(player, 10, [relationship(1 - player, 'peace', { openBordersTo: true })]),
    ]);
    const published = await publish(evidence([combined], observedRelation));
    expect(dealRules(published)).toEqual(['accord-deal']);
    expect(published.fired('open-borders-granted')).toEqual([]);
    expect(published.fired('open-borders-received')).toEqual(['player/1']);
    expectStory(published, 'accord-deal', ['Brazil', 'Embassy', 'Open Borders', 'Silk']);
  });

  it('should replace the gain of a traded technology but keep independent research on the same turn', async () => {
    const published = await publish(evidence([
      event('TeamTechResearched', 1, 9, 0, 0, { TeamID: 100, Tech: 'Printing Press', ChangeAmount: 1 }),
      event('TeamTechResearched', 2, 9, 0, 0, { TeamID: 100, Tech: 'Banking', ChangeAmount: 1 }),
      deal(3, 0, 1, [map], [technology]),
    ], [snapshot(0, 8, [relationship(1)])]));
    expect(dealRules(published, 3)).toEqual(['accord-deal']);
    expect(published.fired('our-team-gains-technology')).toEqual(['event/2']);
    expectStory(published, 'accord-deal', ['Brazil', 'World Map', 'Printing Press']);
  });

  it('should distinguish a city transferred in a bundled deal from a separate conquest', async () => {
    const transferred = city(20, 10, 0, 'Salvador', 6);
    const captured = city(21, 10, 0, 'Delhi', 8);
    const published = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 1, 0, { OldOwnerID: 1, NewOwnerID: 0, IsConquest: false, CityX: 6, CityY: 0 }),
      event('CityCaptureComplete', 2, 9, 2, 0, { OldOwnerID: 2, NewOwnerID: 0, IsConquest: true, CityX: 8, CityY: 0 }),
      deal(3, 0, 1, [embassy], [cityTransfer]),
    ], [snapshot(0, 8, [relationship(1), relationship(2)])]), [transferred, captured]);
    expect(dealRules(published, 3)).toEqual(['city-deal']);
    expect(published.fired('city-capture-involving-us')).toEqual(['event/2']);
    expect(dealStory(published, 'city-deal', 3).values).toMatchObject({ bundled: true, headlineTerms: cityTransfer[1] });
    expectStory(published, 'city-deal', ['Brazil', 'Salvador']);
  });

  it.each([
    ['they-paid', [], [gpt]],
    ['we-paid', [lumpSum], []],
    ['traded', [lumpSum], [gpt]],
    ['even', [], []],
  ] satisfies [string, Term[], Term[]][])('should headline a defensive pact with the %s angle', async (angle, ours, theirs) => {
    const published = await publish(evidence([deal(1, 1, 0, [pact, ...theirs], [pact, ...ours])], [
      snapshot(0, 5, [relationship(1, 'peace', { defensivePact: false })]),
      snapshot(0, 10, [relationship(1, 'peace', { defensivePact: true })]),
    ]));
    expect(dealRules(published)).toEqual(['defensive-pact-deal']);
    expect(published.fired('defensive-pact-signed')).toEqual([]);
    expect(dealStory(published, 'defensive-pact-deal')).toMatchObject({ tier: 'notable', values: {
      angle, headlineTerms: 'Defensive Pact', direction: 'exchange', bundled: false,
      extrasWeGive: ours[0]?.[1] ?? null, extrasWeGet: theirs[0]?.[1] ?? null,
    } });
    expectStory(published, 'defensive-pact-deal', ['Brazil', ...ours.map(([, label]) => label), ...theirs.map(([, label]) => label)]);
  });

  it('should keep open borders and an embassy in the extras of a defensive pact', async () => {
    const published = await publish(evidence([deal(1, 0, 1, [pact, borders], [pact, embassy])],
      [snapshot(0, 8, [relationship(1)])]));
    expect(dealRules(published)).toEqual(['defensive-pact-deal']);
    const { values } = dealStory(published, 'defensive-pact-deal');
    expect(values).toMatchObject({
      headlineTerms: 'Defensive Pact', angle: 'traded', bundled: true, extrasWeGive: 'Open Borders', extrasWeGet: 'Embassy',
    });
    for (const term of ['Brazil', 'Open Borders', 'Embassy']) expect(values.extraTerms).toContain(term);
    expectStory(published, 'defensive-pact-deal', ['Brazil']);
  });

  it('should headline equally important pact and friendship clauses together', async () => {
    const published = await publish(evidence([deal(1, 0, 1, [pact, friendship], [pact, friendship])],
      [snapshot(0, 8, [relationship(1)])]));
    expect(dealRules(published)).toEqual(['accord-deal']);
    expect(dealStory(published, 'accord-deal')).toMatchObject({ tier: 'notable', values: {
      headlineTerms: 'Defensive Pact and Declaration of Friendship', bundled: false,
    } });
    expectStory(published, 'accord-deal', ['Brazil']);
  });

  it('should headline a defensive pact and keep strategic resources in its extras', async () => {
    const input = evidence([deal(1, 0, 1, [pact], [pact, ['Resources', '3 Iron']])], [snapshot(0, 8, [relationship(1)])]);
    input.players.find(row => row.subjectID === 0)!.values.Resources = { Iron: '2 / 4' };
    const published = await publish(input);
    expect(dealRules(published)).toEqual(['defensive-pact-deal']);
    expect(dealStory(published, 'defensive-pact-deal')).toMatchObject({ tier: 'notable', values: {
      headlineTerms: 'Defensive Pact', extrasWeGive: null, extrasWeGet: '3 Iron', bundled: true,
    } });
  });

  it.each([
    ['sold', 'give', [borders], [gold]],
    ['bought', 'get', [gold], [borders]],
    ['gave', 'give', [borders], []],
    ['received', 'get', [], [borders]],
    ['even', 'exchange', [borders], [borders]],
    ['they-paid', 'exchange', [borders], [borders, gold]],
    ['we-paid', 'exchange', [borders, gold], [borders]],
    ['traded', 'exchange', [borders, gold], [borders, gpt]],
  ] satisfies [string, string, Term[], Term[]][])('should report a routine open borders deal as %s', async (angle, direction, ours, theirs) => {
    const published = await publish(evidence([deal(1, 0, 1, ours, theirs)], [snapshot(0, 8, [relationship(1)])]));
    expect(dealRules(published)).toEqual(['open-borders-deal']);
    expect(dealStory(published, 'open-borders-deal')).toMatchObject({ tier: 'routine', values: {
      angle, direction, headlineTerms: 'Open Borders', capital: null,
    } });
    // A sale or purchase prints the price.
    expectStory(published, 'open-borders-deal', angle === 'sold' || angle === 'bought' ? ['Brazil', gold[1]] : ['Brazil']);
  });

  it.each([
    ['bought', 'get', [lumpSum], [cityTransfer]],
    ['gave', 'give', [cityTransfer], []],
  ] satisfies [string, string, Term[], Term[]][])('should report a major city transfer as %s', async (angle, direction, ours, theirs) => {
    const published = await publish(evidence([deal(1, 0, 1, ours, theirs)], [snapshot(0, 8, [relationship(1)])]));
    expect(dealRules(published)).toEqual(['city-deal']);
    expect(dealStory(published, 'city-deal')).toMatchObject({ tier: 'major', values: {
      angle, direction, headlineTerms: cityTransfer[1],
    } });
    expectStory(published, 'city-deal', ['Brazil', 'Salvador']);
  });

  it.each([true, false])('should report vassalage with urgency when we become the vassal (%s)', async weBecomeVassal => {
    const report = weBecomeVassal ? deal(1, 0, 1, [vassalage], []) : deal(1, 0, 1, [], [vassalage]);
    const published = await publish(evidence([report], [
      snapshot(0, 5, [relationship(1, 'peace', { openBordersTo: false })]),
      snapshot(1, 5, [relationship(0, 'peace', { openBordersTo: false })]),
      snapshot(0, 10, [relationship(1, 'peace', weBecomeVassal
        ? { master: 'voluntary', openBordersTo: true } : { vassal: 'voluntary', openBordersTo: false })]),
      snapshot(1, 10, [relationship(0, 'peace', { openBordersTo: !weBecomeVassal })]),
    ]));
    expect(dealRules(published)).toEqual(['vassalage-deal']);
    for (const rule of ['becomes-vassal', 'gains-vassal', 'open-borders-granted', 'open-borders-received'])
      expect(published.fired(rule)).toEqual([]);
    expect(dealStory(published, 'vassalage-deal')).toMatchObject({
      tier: weBecomeVassal ? 'crisis' : 'major', urgent: weBecomeVassal,
      values: { direction: weBecomeVassal ? 'give' : 'get', headlineTerms: 'Vassalage' },
    });
    expectStory(published, 'vassalage-deal', ['Brazil']);
  });

  it.each([
    ['give', 0, 1],
    ['get', 1, 0],
  ] as const)('should report a vassal release deal in direction %s', async (direction, master, requester) => {
    const release: Term = ['VassalageRevoke', 'Release Vassals'];
    const published = await publish(evidence([deal(1, requester, master, [gold], [release])], [
      snapshot(requester, 5, [relationship(master), relationship(2)]),
      snapshot(master, 5, [relationship(requester), relationship(2, 'peace', { vassal: 'voluntary' })]),
      snapshot(2, 5, [relationship(master, 'peace', { master: 'voluntary' })]),
      snapshot(master, 10, [relationship(requester), relationship(2)]),
      snapshot(2, 10, [relationship(master)]),
    ]));
    expect(dealRules(published)).toEqual(['vassal-release-deal']);
    expect(dealStory(published, 'vassal-release-deal').values).toMatchObject({ direction });
    expectStory(published, 'vassal-release-deal', []);
    if (master === 0) expect(published.fired('loses-vassal')).toEqual([]);
  });

  it('should report the loss of a vassal when there is no release deal', async () => {
    const published = await publish(evidence([], [
      snapshot(0, 5, [relationship(2, 'peace', { vassal: 'voluntary' })]),
      snapshot(2, 5, [relationship(0, 'peace', { master: 'voluntary' })]),
      snapshot(0, 10, [relationship(2)]),
      snapshot(2, 10, [relationship(0)]),
    ]));
    expect(published.fired('loses-vassal')).toEqual(['player/2']);
    expectStory(published, 'loses-vassal', ['India']);
  });

  it('should report our freedom when other players sign the release deal', async () => {
    const release: Term = ['VassalageRevoke', 'Release Vassals'];
    const published = await publish(evidence([deal(1, 2, 1, [gold], [release])], [
      snapshot(0, 5, [relationship(1, 'peace', { master: 'voluntary' }), relationship(2)]),
      snapshot(1, 5, [relationship(0, 'peace', { vassal: 'voluntary' }), relationship(2)]),
      snapshot(0, 10, [relationship(1), relationship(2)]),
      snapshot(1, 10, [relationship(0), relationship(2)]),
    ]));
    expect(published.fired('vassal-release-deal')).toEqual([]);
    expect(published.fired('vassalage-ends')).toEqual(['player/1']);
    expectStory(published, 'vassalage-ends', ['Brazil']);
  });

  it.each([{ payment: lumpSum }, { payment: gpt }])('should publish a one-way gold gift as a gold deal ($payment)',
    async ({ payment }) => {
      const published = await publish(evidence([deal(1, 0, 1, [payment], [])], [snapshot(0, 8, [relationship(1)])]));
      expect(dealRules(published)).toEqual(['gold-deal']);
      expect(dealStory(published, 'gold-deal')).toMatchObject({ tier: 'notable', values: {
        direction: 'give', angle: 'gave', headlineTerms: payment[1], bundled: false, resourceKind: null,
      } });
      expectStory(published, 'gold-deal', ['Brazil', payment[1]]);
    });

  it.each([
    ['3 Iron', 'strategic', 'notable'],
    ['2 Silk', 'luxury', 'routine'],
    ['1 Jade', null, 'routine'],
  ] as const)('should classify %s from the receiver summary at the deal turn', async (label, resourceKind, tier) => {
    const input = evidence([deal(1, 1, 0, [['Resources', label]], [gold])], [snapshot(0, 7, [relationship(1)])]);
    input.players.find(row => row.subjectID === 0)!.values.Resources = { Iron: 2, Silk: '1 / 2', Jade: 1 };
    const source = snapshot(0, 9, []).source;
    const published = await publish(input, [], [], [{ subjectID: 0, source, values: { Resources: { Iron: '2 / 4', Silk: 3 } } }]);
    expect(dealRules(published)).toEqual(['resource-deal']);
    const match = dealStory(published, 'resource-deal');
    expect(match).toMatchObject({ tier, values: { resourceKind, angle: 'bought', headlineTerms: label } });
    expect(match.expressions.find(expression => expression.field === 'values.resourceKind')?.sources).toContainEqual(source);
    expectStory(published, 'resource-deal', ['Brazil', label, gold[1]]);
  });

  it.each([true, false])('should cover new friendship in its deal when there is one (%s)', async hasDeal => {
    const published = await publish(evidence(hasDeal ? [deal(1, 0, 1, [friendship], [friendship])] : [], [
      snapshot(0, 5, [relationship(1, 'peace', { friendship: false })]),
      snapshot(0, 10, [relationship(1, 'peace', { friendship: true })]),
    ]));
    expect(published.fired('friendship-begins')).toEqual(hasDeal ? [] : ['pair/0/1']);
    if (hasDeal) {
      expect(dealRules(published)).toEqual(['friendship-deal']);
      expect(dealStory(published, 'friendship-deal').values).toMatchObject({ headlineTerms: friendship[1], direction: 'exchange' });
      expectStory(published, 'friendship-deal', ['Brazil']);
    } else expectStory(published, 'friendship-begins', ['Brazil']);
  });

  it('should keep reporting a pact created without a recorded deal', async () => {
    const published = await publish(evidence([], [
      snapshot(0, 5, [relationship(1, 'peace', { friendship: false, defensivePact: false })]),
      snapshot(0, 10, [relationship(1, 'peace', { friendship: true, defensivePact: true })]),
    ]));
    expect(published.fired('defensive-pact-signed')).toEqual(['pair/0/1']);
    expect(published.fired('friendship-begins')).toEqual([]);
    expectStory(published, 'defensive-pact-signed', ['Brazil']);
  });

  it('should report a foreign war deal and handle our war clause in the vassalage story', async () => {
    const war: Term = ['ThirdPartyWar', 'Declare War on Iroquois', 103];
    const published = await publish(evidence([
      deal(1, 1, 2, [gold], [war]), deal(2, 0, 1, [vassalage], [war]),
    ], [snapshot(0, 8, [relationship(1), relationship(2), relationship(3)])]));
    expect(dealRules(published)).toEqual(['third-party-war-deal']);
    expect(dealRules(published, 2)).toEqual(['vassalage-deal']);
    expectStory(published, 'third-party-war-deal', ['India', 'Brazil', 'Iroquois']);
    expect(dealStory(published, 'vassalage-deal', 2).values).toMatchObject({ headlineTerms: vassalage[1], extrasWeGet: war[1] });
    expectStory(published, 'vassalage-deal', ['Brazil']);
  });

  it.each([
    ['third-party-war-deal', 'ThirdPartyWar', 'Declare War on India'],
    ['third-party-peace-deal', 'ThirdPartyPeace', 'Make Peace with India'],
  ] as const)('should print open borders as part of our %s', async (rule, type, label) => {
    const published = await publish(evidence([deal(1, 0, 1, [borders], [[type, label, 102]])], [
      snapshot(0, 8, [relationship(1, 'peace', { openBordersTo: false }), relationship(2)]),
      snapshot(0, 10, [relationship(1, 'peace', { openBordersTo: true }), relationship(2)]),
    ]));
    expect(dealRules(published)).toEqual([rule]);
    expect(published.fired('open-borders-granted')).toEqual([]);
    expectStory(published, rule, ['Brazil', 'India']);
  });

  it.each([
    ['third-party-peace-deal', 'ThirdPartyPeace', 110, 'Geneva', true],
    ['third-party-war-deal', 'ThirdPartyWar', 102, 'India', false],
  ] as const)('should name the signer, counterpart and target of a %s', async (rule, type, team, target, actorFirst) => {
    const clause: Term = [type, 'Diplomatic commitment', team];
    const report = actorFirst ? deal(1, 1, 0, [clause], [gold]) : deal(1, 0, 1, [gold], [clause]);
    const published = await publish(evidence([report], [snapshot(0, 8, [relationship(1), relationship(2), relationship(10)])]));
    expectStory(published, rule, ['France', 'Brazil', target]);
    expect(dealStory(published, rule).values).toMatchObject({ actor: 'Brazil', partner: 'France', target, partnerTarget: null });
  });

  it('should keep each city-state with the signer that agreed to peace with it', async () => {
    /** Record a standalone peace pledge to a city-state. */
    const peace = (team: number): Term => ['ThirdPartyPeace', 'Peace', team];
    const report = deal(1, 0, 1, [peace(110), peace(111)], [peace(112)]);
    const published = await publish(evidence([report], [snapshot(0, 8, [1, 10, 11, 12].map(id => relationship(id)))]));
    expectStory(published, 'third-party-peace-deal', ['Geneva', 'Sidon', 'Riga']);
    expect(dealStory(published, 'third-party-peace-deal').values)
      .toMatchObject({ actor: 'France', target: 'Geneva and Sidon', partner: 'Brazil', partnerTarget: 'Riga' });
  });

  it('should skip an unidentifiable target instead of treating its team ID as a player ID', async () => {
    const published = await publish(evidence([deal(1, 0, 1, [], [['ThirdPartyWar', 'Declare War on Unknown', 2]])],
      [snapshot(0, 8, [relationship(1), relationship(2)])]));
    expect(published.fired('third-party-war-deal')).toEqual([]);
  });

  it('should report incoming open borders separately except when both grants are new', async () => {
    /** Represent one side granting or withholding access across its border. */
    const grant = (target: number, openBordersTo: boolean) => relationship(target, 'peace', { openBordersTo });
    const published = await publish(evidence([], [
      snapshot(0, 5, [grant(1, false), grant(2, false)]),
      snapshot(1, 5, [grant(0, false)]),
      snapshot(2, 5, [grant(0, false)]),
      snapshot(0, 10, [grant(1, false), grant(2, true)]),
      snapshot(1, 10, [grant(0, true)]),
      snapshot(2, 10, [grant(0, true)]),
    ]));
    expect(published.fired('open-borders-granted')).toEqual(['player/2']);
    expect(published.fired('open-borders-received')).toEqual(['player/1']);
    expectStory(published, 'open-borders-granted', ['India']);
    expectStory(published, 'open-borders-received', ['Brazil']);
  });
});
