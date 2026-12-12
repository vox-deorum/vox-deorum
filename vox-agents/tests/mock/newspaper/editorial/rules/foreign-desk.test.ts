import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';

import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { classifyDeal } from '../../../../../src/newspaper/editorial/facts/deal.js';
import { context, event, evidence, relationship, scores, snapshot } from '../../replay/support/newspaper-diplomacy.js';
import { withEditionBriefs } from '../../../../helpers/newspaper-briefs.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';

/** Supply a public city observation with a stable identity. */
function city(id: number, turn: number, owner: number, name: string, x: number, wonders: string[] = []): NewspaperSnapshot {
  return {
    subjectID: id, source: { table: 'CityInformations', id: id * 100 + turn, turn, createdAt: turn * 1000 + 500 },
    values: { OwnerID: owner, Name: name, X: x, Y: 0, Wonders: wonders },
  };
}

const home = city(10, 8, 0, 'Paris', 0);
const playerIdentities = Object.fromEntries(Object.entries(context.playerNames!).map(([id, name]) => [
  id, { name, major: Number(id) < 10, teamId: Number(id) + 100 },
]));

/** Run an ordinary publication check with the stock catalogue and dated contact evidence. */
async function publish(input: NewspaperEvidence, cities: NewspaperSnapshot[] = [], earlierCities: NewspaperSnapshot[] = [],
  earlierPlayers: NewspaperSnapshot[] = [], teamOverrides: Record<number, number> = {}) {
  const current = new Map(input.diplomacy?.history.filter(row => row.source.turn === input.request.cutoffTurn)
    .map(row => [row.subjectID, row.source]));
  const projected: NewspaperEvidence = {
    ...input, cities, players: input.players.map(row => ({ ...row, source: current.get(row.subjectID) ?? row.source })),
    history: {
      fromTurn: -1, baseline: { players: [], cities: [] },
      snapshots: {
        cities: [...earlierCities, ...cities],
        players: [
          ...input.players.map(row => ({ ...row, source: { ...row.source, turn: 0, createdAt: 0 } })),
          ...(input.diplomacy?.history.filter(row => row.source.turn < input.request.cutoffTurn)
            .map(row => ({ subjectID: row.subjectID, source: row.source, values: {} })) ?? []),
          ...earlierPlayers,
        ],
      },
      events: input.events, gaps: [],
    },
  };
  const { evidence, config } = withEditionBriefs(projected, await stockEditorialConfig());
  const playerTeamIds = { ...context.playerTeamIds, ...teamOverrides };
  const identities = Object.fromEntries(Object.entries(playerIdentities).map(([id, identity]) =>
    [id, { ...identity, teamId: playerTeamIds[id] }]));
  return runEditorialCheck({
    campaignId: 'fixture', timelineId: 'foreign-desk', receiver: { playerId: 0, label: 'France' },
    evidence, facts: buildNewspaperFacts(evidence, { playerIdentities: identities }, { accessScores: config.constants.access }),
    config, context: { ...context, playerTeamIds }, speedMultiplier: 1, state: createInitialPublicationState(),
  });
}

/** Find a stock rule's account in the issue and verify the visible names made it into the story. */
function expectStory(result: Awaited<ReturnType<typeof publish>>, id: string, names: string[]) {
  const record = result.state.issues[0]?.items.find(item => item.ruleIds?.includes(id));
  expect(record).toBeDefined();
  const item = result.issue?.items.find(item => item.id === record?.id);
  expect(item).toBeDefined();
  const story = JSON.stringify(item);
  for (const name of names) expect(story).toContain(name);
  expect(story).not.toContain('{{');
  return item!;
}

/** Read the subjects that actually qualified for a particular stock rule. */
function fired(result: Awaited<ReturnType<typeof publish>>, rule: string) {
  return result.decision.triggerAudit.find(entry => entry.rule === rule)?.subjects
    .filter(subject => subject.outcome === 'fired').map(subject => subject.subject);
}

/** Read the rating and template values for a subject that qualified for coverage. */
function ruleStory(result: Awaited<ReturnType<typeof publish>>, rule: string, subject: string) {
  const match = result.decision.triggerAudit.find(entry => entry.rule === rule)?.subjects
    .find(entry => entry.subject === subject);
  expect(match?.outcome).toBe('fired');
  const values = Object.fromEntries(match!.expressions.filter(({ field }) => field.startsWith('values.'))
    .map(({ field, value }) => [field.slice('values.'.length), value]));
  return { ...match!, values };
}

/** Read the rule result for a completed deal. */
function dealStory(result: Awaited<ReturnType<typeof publish>>, rule: string, id = 1) {
  return ruleStory(result, rule, `event/${id}`);
}

/** Check which rules covered the same deal event. */
function dealRules(result: Awaited<ReturnType<typeof publish>>, id = 1) {
  return result.decision.triggerAudit.filter(entry => entry.subjects.some(subject =>
    subject.subject === `event/${id}` && subject.outcome === 'fired'))
    .map(entry => entry.rule);
}

const stockTemplates = (await stockEditorialConfig()).templates;

/** Check a published story and that its variant shares a template and condition with an expected stock variant. */
function expectVariant(result: Awaited<ReturnType<typeof publish>>, rule: string, variants: string | readonly string[], names: string[]) {
  const story = expectStory(result, rule, names);
  const allowed = typeof variants === 'string' ? [variants] : variants;
  const selected = result.decision.selectedVariants[story.id];
  const matches = stockTemplates.some(template => {
    const pool = template.mode === 'authored' ? template.variants : [];
    const chosen = pool.find(variant => variant.id === selected);
    return chosen !== undefined && pool.some(variant => allowed.includes(variant.id) && variant.when === chosen.when);
  });
  expect(matches, `${selected} should match one of ${allowed.join(", ")}`).toBe(true);
}

type Term = readonly [type: string, label: string, data1?: number, data2?: number];

/** Record the same directional terms and printable labels supplied by DealMade. */
function deal(id: number, from: number, to: number, fromTerms: Term[], toTerms: Term[], turn = 9) {
  return event('DealMade', id, turn, from, to, {
    FromPlayerID: from, ToPlayerID: to,
    FromGives: fromTerms.length ? fromTerms.map(([, label]) => label) : {},
    ToGives: toTerms.length ? toTerms.map(([, label]) => label) : {},
    TradedItems: [[from, fromTerms] as const, [to, toTerms] as const].flatMap(([giver, terms]) =>
      terms.map(([ItemType, , Data1, Data2]) => ({ FromPlayerID: giver, ItemType, Data1, Data2 }))),
  });
}

const gold: Term = ['Gold', '10 Gold'];
const silk: Term = ['Resources', '1 Silk'];
const embassy: Term = ['AllowEmbassy', 'Embassy'];
const borders: Term = ['OpenBorders', 'Open Borders'];
const map: Term = ['Maps', 'World Map'];
const technology: Term = ['Techs', 'Technology: Printing Press'];
const pact: Term = ['DefensivePact', 'Defensive Pact'];
const friendship: Term = ['DeclarationOfFriendship', 'Declaration of Friendship'];
const gpt: Term = ['GoldPerTurn', '5 Gold per Turn'];
const lumpSum: Term = ['Gold', '100 Gold'];
const vassalage: Term = ['Vassalage', 'Vassalage'];
const cityTransfer: Term = ['Cities', 'City of Salvador', 6, 0];
const treaty: Term = ['PeaceTreaty', 'Peace Treaty'];
const evenPactVariants = ['report', 'notice', 'editorial', 'gazette'].map(style => `defensive-pact-signed-${style}`);
const borderGiveVariants = ['report', 'notice', 'analysis'].map(style => `open-borders-granted-${style}`);
const borderGetVariants = ['report', 'anecdote'].map(style => `open-borders-received-${style}`);

describe('stock foreign desk', () => {
  it('should give tribute more weight for proximity, our involvement, and ties to the city-state', async () => {
    const targets = [10, 14, 10, 11, 12, 13];
    const calls = targets.map((target, index) => {
      const collector = index === 2 ? 0 : 1;
      return event('PlayerBullied', index + 1, 9, collector, target, {
        BullyingPlayerID: collector, MinorPlayerID: target, Amount: 100, YieldType: 'Gold',
      });
    });
    const history = [
      snapshot(0, 5, [relationship(1), relationship(10), relationship(11, 'peace', { friendship: true }),
        relationship(12), relationship(13, 'peace', { protected: true }), relationship(14)]),
      snapshot(12, 5, [], { majorAllyPlayerID: 0 }),
      snapshot(0, 10, [relationship(1), relationship(11), relationship(13, 'peace', { protected: false, proximity: 'Close' })]),
    ];
    const locations = [...new Set(targets)].filter(id => id !== 13)
      .map(id => city(id + 20, 8, id, context.playerNames![id], id === 14 ? 3 : 30));
    const result = await publish(evidence(calls, history), [home, ...locations]);
    const tribute = result.decision.triggerAudit.find(entry => entry.rule === 'city-state-tribute')!;
    const weights = new Map(tribute.subjects.map(subject => [subject.subject, subject.importance!]));
    const weight = (id: number) => weights.get(`event/${id}`)!;
    expect(fired(result, 'city-state-tribute')).toHaveLength(calls.length);
    for (const id of [2, 3, 4, 5, 6]) expect(weight(id)).toBeGreaterThan(weight(1));
    expect(weight(5)).toBeGreaterThan(weight(4));
    const coverage = result.decision.coverage?.candidates.filter(item => item.template === 'city-state-tribute-account');
    expect(coverage).toHaveLength(calls.length);
  });

  describe('completed deals', () => {
    it('should expose the partner relation from the turn before the deal', () => {
      const before = snapshot(0, 8, [relationship(1, 'peace', { defensivePact: false })]);
      const after = snapshot(0, 9, [relationship(1, 'peace', { defensivePact: true })]);
      const input = evidence([deal(1, 0, 1, [pact], [pact])], [before, after]);
      input.history = {
        fromTurn: 5, baseline: { players: [], cities: [] },
        snapshots: { players: [before, after].map(({ subjectID, source }) => ({ subjectID, source, values: {} })), cities: [] },
        events: input.events, gaps: [],
      };
      const [record] = buildNewspaperFacts(input, { playerIdentities }).events;
      expect(record.fields.dealRelationBefore).toMatchObject({
        value: { pact: { value: false } }, sources: [before.source],
      });
    });

    it.each([false, true])('should match the pact variant to the prior pact state (%s)', async renewed => {
      const result = await publish(evidence([deal(1, 0, 1, [pact], [pact, gpt])], [
        snapshot(0, 8, [relationship(1, 'peace', { defensivePact: renewed })]),
        snapshot(0, 9, [relationship(1, 'peace', { defensivePact: true })]),
      ]));
      expect(dealStory(result, 'defensive-pact-deal').values.renewed).toBe(renewed);
      // Renewal copy may leave out the extra terms, so only a first signing must print the gold Brazil paid.
      expectVariant(result, 'defensive-pact-deal', renewed ? 'defensive-pact-renewal-report' :
        ['defensive-pact-signed-report', 'defensive-pact-deal-they-paid-report'], renewed ? ['Brazil'] : ['Brazil', gpt[1]]);
    });

    it.each([
      ['give', [borders], [], true, false, 'open-borders-give-renewal-report'],
      ['get', [], [borders], false, true, 'open-borders-get-renewal-report'],
      ['exchange', [borders], [borders], true, true, 'open-borders-exchange-renewal-report'],
      ['exchange', [borders], [borders], true, false, undefined],
    ] satisfies [string, Term[], Term[], boolean, boolean, string | undefined][])(
      'should check each granted direction when reporting open borders (%s, %j, %j, %s, %s)',
      async (direction, ours, theirs, priorGrant, priorAccess, variant) => {
        const result = await publish(evidence([deal(1, 0, 1, ours, theirs)], [
          snapshot(0, 8, [relationship(1, 'peace', { openBordersTo: priorGrant })]),
          snapshot(1, 8, [relationship(0, 'peace', { openBordersTo: priorAccess })]),
        ]));
        expect(dealStory(result, 'open-borders-deal').values).toMatchObject({ direction, renewed: !!variant });
        expectVariant(result, 'open-borders-deal', variant ?? ['open-borders-exchange-report', 'open-borders-deal-even-report'], ['Brazil']);
      });

    it.each([
      ['technology-deal', 'bought', [gold], [technology]],
      ['technology-deal', 'sold', [technology], [gold]],
      ['technology-deal', 'even', [technology], [['Techs', 'Technology: Banking']]],
      ['map-deal', 'bought', [gold], [map]],
      ['map-deal', 'sold', [map], [gold]],
      ['map-deal', 'even', [map], [map]],
    ] satisfies [string, string, Term[], Term[]][])('should publish the %s with the %s angle from our perspective', async (rule, angle, ours, theirs) => {
      const result = await publish(evidence([deal(1, 1, 0, theirs, ours)], [snapshot(0, 8, [relationship(1)])]));
      expect(dealRules(result)).toEqual([rule]);
      expect(dealStory(result, rule).values).toMatchObject({ angle, weGive: ours[0][1], weGet: theirs[0][1] });
      expectStory(result, rule, ['Brazil']);
    });

    // Either side can add money to a map deal, including the side providing the map.
    it.each([
      ['map-deal-gift-in-report', [], [map]],
      ['map-deal-gift-in-report', [], [map, gpt]],
      ['map-deal-gift-out-report', [map, gpt], []],
      ['map-deal-buy-report', [gold], [map, gpt]],
    ] satisfies [string, Term[], Term[]][])('should print %s for a map deal with extras (%j for %j)', async (variant, ours, theirs) => {
      const result = await publish(evidence([deal(1, 0, 1, ours, theirs)], [snapshot(0, 8, [relationship(1)])]));
      expectVariant(result, 'map-deal', variant, ['Brazil']);
    });

    it('should separate resource trades, gifts of gold, embassies and research agreements', async () => {
      const research: Term = ['ResearchAgreement', 'Research Agreement'];
      const incomplete = deal(7, 0, 1, [silk], [gold]);
      delete incomplete.values.TradedItems;
      const malformed = deal(8, 0, 1, [silk], [gold]);
      malformed.values.TradedItems = [{ ItemType: 'Gold', FromPlayerID: 2 }];
      const result = await publish(evidence([
        deal(1, 0, 1, [silk], [gold]), deal(2, 0, 1, [], [gold]),
        deal(3, 0, 1, [embassy], [embassy, gold]), deal(4, 0, 1, [embassy], []),
        deal(5, 0, 1, [research], [research]), deal(6, 0, 1, [['PeaceTreaty', 'Peace Treaty']], [gold]),
        incomplete, malformed,
      ], [snapshot(0, 8, [relationship(1), relationship(2)])]));
      expect(fired(result, 'resource-deal')).toEqual(['event/1']);
      expect(fired(result, 'gold-deal')).toEqual(['event/2']);
      expect(fired(result, 'embassy-agreement')).toEqual(['event/3', 'event/4']);
      expect(fired(result, 'research-agreement')).toEqual(['event/5']);
      for (const id of [6, 7, 8]) expect(dealRules(result, id)).toEqual([]);
      expectStory(result, 'embassy-agreement', ['Brazil']);
    });

    it('should cover the accord and its matching border grant while retaining an independent reverse grant', async () => {
      const combined = deal(1, 0, 1, [embassy, borders], [silk], 10);
      const observedRelation = [0, 1].flatMap(player => [
        snapshot(player, 5, [relationship(1 - player, 'peace', { openBordersTo: false })]),
        snapshot(player, 10, [relationship(1 - player, 'peace', { openBordersTo: true })]),
      ]);
      const result = await publish(evidence([combined], observedRelation));
      expect(dealRules(result)).toEqual(['accord-deal']);
      expect(fired(result, 'open-borders-granted')).toEqual([]);
      expect(fired(result, 'open-borders-received')).toEqual(['player/1']);
      expectStory(result, 'accord-deal', ['Brazil', 'Embassy', 'Open Borders', 'Silk']);
    });

    it('should replace the gain of a traded technology but keep independent research on the same turn', async () => {
      const result = await publish(evidence([
        event('TeamTechResearched', 1, 9, 0, 0, { TeamID: 100, Tech: 'Printing Press', ChangeAmount: 1 }),
        event('TeamTechResearched', 2, 9, 0, 0, { TeamID: 100, Tech: 'Banking', ChangeAmount: 1 }),
        deal(3, 0, 1, [map], [technology]),
      ], [snapshot(0, 8, [relationship(1)])]));
      expect(dealRules(result, 3)).toEqual(['accord-deal']);
      expect(fired(result, 'our-team-gains-technology')).toEqual(['event/2']);
      expectStory(result, 'accord-deal', ['Brazil', 'World Map', 'Printing Press']);
    });

    it('should distinguish a city transferred in a bundled deal from a separate conquest', async () => {
      const transferred = city(20, 10, 0, 'Salvador', 6);
      const captured = city(21, 10, 0, 'Delhi', 8);
      const result = await publish(evidence([
        event('CityCaptureComplete', 1, 9, 1, 0, { OldOwnerID: 1, NewOwnerID: 0, IsConquest: false, CityX: 6, CityY: 0 }),
        event('CityCaptureComplete', 2, 9, 2, 0, { OldOwnerID: 2, NewOwnerID: 0, IsConquest: true, CityX: 8, CityY: 0 }),
        deal(3, 0, 1, [embassy], [cityTransfer]),
      ], [snapshot(0, 8, [relationship(1), relationship(2)])]), [transferred, captured]);
      expect(dealRules(result, 3)).toEqual(['city-deal']);
      expect(fired(result, 'city-capture-involving-us')).toEqual(['event/2']);
      expect(dealStory(result, 'city-deal', 3).values).toMatchObject({ bundled: true, headlineTerms: cityTransfer[1] });
      expectStory(result, 'city-deal', ['Brazil', 'Salvador']);
    });

    it.each([
      ['they-paid', [], [gpt], 'them'],
      ['we-paid', [lumpSum], [], 'us'],
      ['traded', [lumpSum], [gpt], 'both'],
      ['even', [], [], 'none'],
    ] satisfies [string, Term[], Term[], string][])('should headline a defensive pact with the %s angle', async (angle, ours, theirs, paidBy) => {
      const report = deal(1, 1, 0, [pact, ...theirs], [pact, ...ours]);
      const result = await publish(evidence([report], [
        snapshot(0, 5, [relationship(1, 'peace', { defensivePact: false })]),
        snapshot(0, 10, [relationship(1, 'peace', { defensivePact: true })]),
      ]));
      expect(dealRules(result)).toEqual(['defensive-pact-deal']);
      expect(fired(result, 'defensive-pact-signed')).toEqual([]);
      expect(dealStory(result, 'defensive-pact-deal')).toMatchObject({ tier: 'notable', values: { angle } });
      expect(classifyDeal(report, 0)).toMatchObject({
        headline: ['DefensivePact'], headlineTerms: 'Defensive Pact', direction: 'exchange', paidBy,
        extrasWeGive: ours[0]?.[1] ?? null, extrasWeGet: theirs[0]?.[1] ?? null, bundled: false,
      });
      expectStory(result, 'defensive-pact-deal', ['Brazil', ...ours.map(([, label]) => label), ...theirs.map(([, label]) => label)]);
    });

    it('should keep open borders and an embassy in the extras of a defensive pact', async () => {
      const result = await publish(evidence([deal(1, 0, 1, [pact, borders], [pact, embassy])],
        [snapshot(0, 8, [relationship(1)])]));
      expect(dealRules(result)).toEqual(['defensive-pact-deal']);
      const { values } = dealStory(result, 'defensive-pact-deal');
      expect(values).toMatchObject({
        headlineTerms: 'Defensive Pact', angle: 'traded', bundled: true, extrasWeGive: 'Open Borders', extrasWeGet: 'Embassy',
      });
      for (const term of ['Brazil', 'Open Borders', 'Embassy']) expect(values.extraTerms).toContain(term);
      expectStory(result, 'defensive-pact-deal', ['Brazil']);
    });

    it('should headline equally important pact and friendship clauses together', async () => {
      const result = await publish(evidence([deal(1, 0, 1, [pact, friendship], [pact, friendship])],
        [snapshot(0, 8, [relationship(1)])]));
      expect(dealRules(result)).toEqual(['accord-deal']);
      expect(dealStory(result, 'accord-deal')).toMatchObject({ tier: 'notable', values: {
        headlineTerms: 'Defensive Pact and Declaration of Friendship', bundled: false,
      } });
      expectStory(result, 'accord-deal', ['Brazil']);
    });

    it('should headline a defensive pact and keep strategic resources in its extras', () => {
      const report = deal(1, 0, 1, [pact], [pact, ['Resources', '3 Iron']]);
      expect(classifyDeal(report, 0, { Iron: '2 / 4' })).toMatchObject({
        kind: 'defensive-pact-deal', importance: 'notable', headline: ['DefensivePact'],
        extrasWeGive: null, extrasWeGet: '3 Iron', bundled: true,
      });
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
      const result = await publish(evidence([deal(1, 0, 1, ours, theirs)], [snapshot(0, 8, [relationship(1)])]));
      expect(dealRules(result)).toEqual(['open-borders-deal']);
      expect(dealStory(result, 'open-borders-deal')).toMatchObject({ tier: 'routine', values: {
        angle, direction, headlineTerms: 'Open Borders', capital: null,
      } });
      if (angle === 'sold' || angle === 'bought') {
        expectVariant(result, 'open-borders-deal', `open-borders-deal-${angle}-report`, ['Brazil', gold[1]]);
      } else {
        expectStory(result, 'open-borders-deal', ['Brazil']);
      }
    });

    it.each([
      ['bought', 'get', [lumpSum], [cityTransfer]],
      ['gave', 'give', [cityTransfer], []],
    ] satisfies [string, string, Term[], Term[]][])('should report a major city transfer as %s', async (angle, direction, ours, theirs) => {
      const result = await publish(evidence([deal(1, 0, 1, ours, theirs)], [snapshot(0, 8, [relationship(1)])]));
      expect(dealRules(result)).toEqual(['city-deal']);
      expect(dealStory(result, 'city-deal')).toMatchObject({ tier: 'major', values: {
        angle, direction, headlineTerms: cityTransfer[1],
      } });
      expectStory(result, 'city-deal', ['Brazil', 'Salvador']);
    });

    it.each([true, false])('should report vassalage with urgency when we become the vassal (%s)', async weBecomeVassal => {
      const report = weBecomeVassal ? deal(1, 0, 1, [vassalage], []) : deal(1, 0, 1, [], [vassalage]);
      const result = await publish(evidence([report], [
        snapshot(0, 5, [relationship(1, 'peace', { openBordersTo: false })]),
        snapshot(1, 5, [relationship(0, 'peace', { openBordersTo: false })]),
        snapshot(0, 10, [relationship(1, 'peace', weBecomeVassal
          ? { master: 'voluntary', openBordersTo: true } : { vassal: 'voluntary', openBordersTo: false })]),
        snapshot(1, 10, [relationship(0, 'peace', { openBordersTo: !weBecomeVassal })]),
      ]));
      expect(dealRules(result)).toEqual(['vassalage-deal']);
      for (const rule of ['becomes-vassal', 'gains-vassal', 'open-borders-granted', 'open-borders-received'])
        expect(fired(result, rule)).toEqual([]);
      expect(dealStory(result, 'vassalage-deal')).toMatchObject({
        tier: weBecomeVassal ? 'crisis' : 'major', urgent: weBecomeVassal,
        values: { direction: weBecomeVassal ? 'give' : 'get', headlineTerms: 'Vassalage' },
      });
      expectStory(result, 'vassalage-deal', ['Brazil']);
    });

    it.each([
      ['give', 0, 1, 'vassal-release-deal-give-report'],
      ['get', 1, 0, 'vassal-release-deal-get-notice'],
    ] as const)('should select the vassal release variant for direction %s', async (direction, master, requester, variant) => {
      const release: Term = ['VassalageRevoke', 'Release Vassals'];
      const result = await publish(evidence([deal(1, requester, master, [gold], [release])], [
        snapshot(requester, 5, [relationship(master), relationship(2)]),
        snapshot(master, 5, [relationship(requester), relationship(2, 'peace', { vassal: 'voluntary' })]),
        snapshot(2, 5, [relationship(master, 'peace', { master: 'voluntary' })]),
        snapshot(master, 10, [relationship(requester), relationship(2)]),
        snapshot(2, 10, [relationship(master)]),
      ]));
      expect(dealRules(result)).toEqual(['vassal-release-deal']);
      expect(dealStory(result, 'vassal-release-deal').values).toMatchObject({ direction });
      expectVariant(result, 'vassal-release-deal', variant, []);
      if (master === 0) expect(fired(result, 'loses-vassal')).toEqual([]);
    });

    it('should report the loss of a vassal when there is no release deal', async () => {
      const result = await publish(evidence([], [
        snapshot(0, 5, [relationship(2, 'peace', { vassal: 'voluntary' })]),
        snapshot(2, 5, [relationship(0, 'peace', { master: 'voluntary' })]),
        snapshot(0, 10, [relationship(2)]),
        snapshot(2, 10, [relationship(0)]),
      ]));
      expect(fired(result, 'loses-vassal')).toEqual(['player/2']);
      expectStory(result, 'loses-vassal', ['India']);
    });

    it('should report our freedom when other players sign the release deal', async () => {
      const release: Term = ['VassalageRevoke', 'Release Vassals'];
      const result = await publish(evidence([deal(1, 2, 1, [gold], [release])], [
        snapshot(0, 5, [relationship(1, 'peace', { master: 'voluntary' }), relationship(2)]),
        snapshot(1, 5, [relationship(0, 'peace', { vassal: 'voluntary' }), relationship(2)]),
        snapshot(0, 10, [relationship(1), relationship(2)]),
        snapshot(1, 10, [relationship(0), relationship(2)]),
      ]));
      expect(fired(result, 'vassal-release-deal')).toEqual([]);
      expect(fired(result, 'vassalage-ends')).toEqual(['player/1']);
      expectStory(result, 'vassalage-ends', ['Brazil']);
    });

    it.each([{ payment: lumpSum }, { payment: gpt }])('should publish a one-way gold gift as a gold deal ($payment)',
      async ({ payment }) => {
        const report = deal(1, 0, 1, [payment], []);
        const result = await publish(evidence([report], [snapshot(0, 8, [relationship(1)])]));
        expect(dealRules(result)).toEqual(['gold-deal']);
        expect(dealStory(result, 'gold-deal')).toMatchObject({ tier: 'notable', values: {
          direction: 'give', angle: 'gave', headlineTerms: payment[1], bundled: false, resourceKind: null,
        } });
        expectStory(result, 'gold-deal', ['Brazil', payment[1]]);
      });

    it.each([
      ['3 Iron', 'strategic', 'notable'],
      ['2 Silk', 'luxury', 'routine'],
      ['1 Jade', null, 'routine'],
    ] as const)('should classify %s from the receiver summary at the deal turn', async (label, resourceKind, tier) => {
      const input = evidence([deal(1, 1, 0, [['Resources', label]], [gold])], [snapshot(0, 7, [relationship(1)])]);
      input.players.find(row => row.subjectID === 0)!.values.Resources = { Iron: 2, Silk: '1 / 2', Jade: 1 };
      const source = snapshot(0, 9, []).source;
      const result = await publish(input, [], [], [{ subjectID: 0, source, values: { Resources: { Iron: '2 / 4', Silk: 3 } } }]);
      expect(dealRules(result)).toEqual(['resource-deal']);
      const match = dealStory(result, 'resource-deal');
      expect(match).toMatchObject({ tier, values: { resourceKind, angle: 'bought', headlineTerms: label } });
      expect(match.expressions.find(expression => expression.field === 'values.resourceKind')?.sources).toContainEqual(source);
      expectStory(result, 'resource-deal', ['Brazil', label, gold[1]]);
    });

    it.each([true, false])('should cover new friendship in its deal when there is one (%s)', async hasDeal => {
      const result = await publish(evidence(hasDeal ? [deal(1, 0, 1, [friendship], [friendship])] : [], [
        snapshot(0, 5, [relationship(1, 'peace', { friendship: false })]),
        snapshot(0, 10, [relationship(1, 'peace', { friendship: true })]),
      ]));
      expect(fired(result, 'friendship-begins')).toEqual(hasDeal ? [] : ['pair/0/1']);
      if (hasDeal) {
        expect(dealRules(result)).toEqual(['friendship-deal']);
        expect(dealStory(result, 'friendship-deal').values).toMatchObject({ headlineTerms: friendship[1], direction: 'exchange' });
        expectStory(result, 'friendship-deal', ['Brazil']);
      } else expectStory(result, 'friendship-begins', ['Brazil']);
    });

    it('should keep reporting a pact created without a recorded deal', async () => {
      const result = await publish(evidence([], [
        snapshot(0, 5, [relationship(1, 'peace', { friendship: false, defensivePact: false })]),
        snapshot(0, 10, [relationship(1, 'peace', { friendship: true, defensivePact: true })]),
      ]));
      expect(fired(result, 'defensive-pact-signed')).toEqual(['pair/0/1']);
      expect(fired(result, 'friendship-begins')).toEqual([]);
      expectVariant(result, 'defensive-pact-signed', evenPactVariants, ['Brazil']);
    });

    it('should report a foreign war deal and handle our war clause in the vassalage story', async () => {
      const war: Term = ['ThirdPartyWar', 'Declare War on Iroquois', 103];
      const result = await publish(evidence([
        deal(1, 1, 2, [gold], [war]), deal(2, 0, 1, [vassalage], [war]),
      ], [snapshot(0, 8, [relationship(1), relationship(2), relationship(3)])]));
      expect(dealRules(result)).toEqual(['third-party-war-deal']);
      expect(dealRules(result, 2)).toEqual(['vassalage-deal']);
      expectStory(result, 'third-party-war-deal', ['India', 'Brazil', 'Iroquois']);
      expect(dealStory(result, 'vassalage-deal', 2).values).toMatchObject({ headlineTerms: vassalage[1], extrasWeGet: war[1] });
      expectStory(result, 'vassalage-deal', ['Brazil']);
    });

    it.each([
      ['third-party-war-deal', 'ThirdPartyWar', 'Declare War on India'],
      ['third-party-peace-deal', 'ThirdPartyPeace', 'Make Peace with India'],
    ] as const)('should print open borders as part of our %s', async (rule, type, label) => {
      const report = deal(1, 0, 1, [borders], [[type, label, 102]]);
      const result = await publish(evidence([report], [
        snapshot(0, 8, [relationship(1, 'peace', { openBordersTo: false }), relationship(2)]),
        snapshot(0, 10, [relationship(1, 'peace', { openBordersTo: true }), relationship(2)]),
      ]));
      expect(dealRules(result)).toEqual([rule]);
      expect(fired(result, 'open-borders-granted')).toEqual([]);
      expectVariant(result, rule, `${rule}-report`, ['Brazil', 'India']);
    });

    it.each([
      ['third-party-peace-deal', 'ThirdPartyPeace', 110, 'Geneva', true],
      ['third-party-war-deal', 'ThirdPartyWar', 102, 'India', false],
    ] as const)('should name the signer, counterpart and target of a %s', async (rule, type, team, target, actorFirst) => {
      const clause: Term = [type, 'Diplomatic commitment', team];
      const report = actorFirst ? deal(1, 1, 0, [clause], [gold]) : deal(1, 0, 1, [gold], [clause]);
      const result = await publish(evidence([report], [snapshot(0, 8, [relationship(1), relationship(2), relationship(10)])]));
      expectStory(result, rule, ['France', 'Brazil', target]);
      const match = result.decision.triggerAudit.find(entry => entry.rule === rule)?.subjects[0];
      expect(match?.expressions).toEqual(expect.arrayContaining([
        expect.objectContaining({ field: 'values.actor', value: 'Brazil' }),
        expect.objectContaining({ field: 'values.partner', value: 'France' }),
        expect.objectContaining({ field: 'values.target', value: target }),
        expect.objectContaining({ field: 'values.partnerTarget', value: null }),
      ]));
    });

    it('should keep each city-state with the signer that agreed to peace with it', async () => {
      /** Record a standalone peace pledge to a city-state. */
      const peace = (team: number): Term => ['ThirdPartyPeace', 'Peace', team];
      const report = deal(1, 0, 1, [peace(110), peace(111)], [peace(112)]);
      const result = await publish(evidence([report], [snapshot(0, 8, [1, 10, 11, 12].map(id => relationship(id)))]));
      expectStory(result, 'third-party-peace-deal', ['Geneva', 'Sidon', 'Riga']);
      const { values } = dealStory(result, 'third-party-peace-deal');
      expect(values).toMatchObject({ actor: 'France', target: 'Geneva and Sidon', partner: 'Brazil', partnerTarget: 'Riga' });
    });

    it('should skip an unidentifiable target instead of treating its team ID as a player ID', async () => {
      const result = await publish(evidence([deal(1, 0, 1, [], [['ThirdPartyWar', 'Declare War on Unknown', 2]])],
        [snapshot(0, 8, [relationship(1), relationship(2)])]));
      expect(fired(result, 'third-party-war-deal')).toEqual([]);
    });
  });

  describe('peace concessions', () => {
    const ownWar = snapshot(0, 8, [relationship(1, 'war')]);
    const subject = 'incident/peace/9/1';

    // Peace and conquest can transfer different cities between the same players on one turn.
    it('should report a ceded city in the settlement and a separate conquest as a capture', async () => {
      const terms = [cityTransfer[1], '200 Gold'];
      const report = deal(4, 1, 0, [treaty, cityTransfer, ['Gold', terms[1]]], [treaty]);
      const capture = { OldOwnerID: 1, NewOwnerID: 0, IsConquest: true, IsCapital: false, CityY: 0 };
      const result = await publish(evidence([
        event('CityCaptureComplete', 1, 9, 1, 0, { ...capture, CityX: 8 }),
        event('MakePeace', 2, 9, 0, 1),
        event('CityCaptureComplete', 3, 9, 1, 0, { ...capture, CityX: 6 }),
        report,
      ], [ownWar]), [city(20, 10, 0, 'Salvador', 6), city(21, 10, 0, 'Recife', 8)]);
      expect(fired(result, 'city-capture-involving-us')).toEqual(['event/1']);
      expectStory(result, 'city-capture-involving-us', ['Recife']);
      expect(ruleStory(result, 'peace-concessions', 'incident/peace/9/2').values).toMatchObject({
        role: 'initiator', angle: 'they-paid',
        concessions: terms.join(', '), count: 2, initiatorGives: null, targetGives: terms.join(', '),
        conceder: 'Brazil', recipient: 'France',
      });
      expectStory(result, 'peace-concessions', terms);
    });

    // The fixture represents a foreign settlement whose terms the receiver can see.
    it('should leave a visible foreign city concession to the peace story', async () => {
      const contacts = [snapshot(0, 8, [relationship(1), relationship(2)]), snapshot(1, 8, [relationship(2, 'war')])];
      const report = deal(3, 1, 2, [treaty, cityTransfer], [treaty]);
      const capture = event('CityCaptureComplete', 2, 9, 1, 2, {
        OldOwnerID: 1, NewOwnerID: 2, IsCapital: false, IsConquest: true, CityX: 6, CityY: 0,
      });
      const result = await publish(evidence([event('MakePeace', 1, 9, 1, 2), capture, report], contacts),
        [home, city(20, 10, 2, 'Salvador', 6)]);
      expect(fired(result, 'nearby-city-captured')).toEqual([]);
      expectStory(result, 'peace-concessions', [cityTransfer[1]]);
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
      const result = await publish(evidence([event('MakePeace', 1, 9, 1, 2), capture, report], contacts),
        [home, city(20, 10, 2, 'Salvador', 6)], [], [], { 3: 102 });
      expect(fired(result, 'peace-concessions')).toEqual([]);
      expect(fired(result, 'nearby-city-captured')).toEqual(['event/2']);
      expectStory(result, 'nearby-city-captured', ['Salvador']);
    });

    it('should report that we paid when we accepted peace and gave gold', async () => {
      const report = deal(2, 0, 1, [treaty, gold], [treaty]);
      const result = await publish(evidence([event('MakePeace', 1, 9, 1, 0), report], [ownWar]));
      expect(ruleStory(result, 'peace-concessions', subject).values).toMatchObject({
        role: 'target', angle: 'we-paid', concessions: gold[1], initiatorGives: null, targetGives: gold[1],
        conceder: 'France', recipient: 'Brazil',
      });
    });

    it('should report terms from both sides as traded', async () => {
      // Under human trade rules, a settlement can swap a non-capital city for gold.
      const report = deal(2, 1, 0, [treaty, cityTransfer], [treaty, gold]);
      const result = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [ownWar]));
      expect(ruleStory(result, 'peace-concessions', subject).values).toMatchObject({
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
        await publish(evidence([event('MakePeace', 1, 9, 1, 2), foreign], contacts)), 'peace-concessions', ['Gold']));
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
      const result = await publish(evidence([peace, report], contacts));
      expect(ruleStory(result, 'peace-concessions', subject).values).toMatchObject({
        role: 'none', angle: 'conceded', concessions: map[1], initiatorGives: null, targetGives: map[1],
        conceder: 'India', recipient: 'Brazil',
      });
      const hidden = await publish(evidence([peace], contacts));
      expect(fired(hidden, 'peace-concessions')).toEqual([]);
    });

    it('should report no concessions when white peace includes an allied city-state', async () => {
      const report = deal(2, 0, 1, [treaty, ['ThirdPartyPeace', 'Make Peace with Geneva', 110]], [treaty]);
      const result = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [
        snapshot(0, 8, [relationship(1, 'war'), relationship(10, 'war')]),
        snapshot(10, 8, [relationship(0, 'war')], { majorAllyPlayerID: 1 }),
      ]));
      const settlement = result.decision.diplomacyInference?.find(entry => entry.incidentId === 'peace/9/1');
      expect(settlement?.sources).toContainEqual(report.source);
      expect(settlement?.concessions).toBeUndefined();
      expect(fired(result, 'peace-concessions')).toEqual([]);
      expect(fired(result, 'third-party-peace-deal')).toEqual([]);
    });

    it('should report vassalage as capitulation without counting it as a concession', async () => {
      const report = deal(2, 0, 1, [treaty], [treaty, vassalage]);
      const result = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [
        ownWar, snapshot(0, 9, [relationship(1, 'peace', { vassal: 'capitulated' })]),
      ]));
      expect(fired(result, 'peace-capitulation')).toEqual([subject]);
      expect(fired(result, 'peace-concessions')).toEqual([]);
    });

    it.each([false, true])('should print the city in a capitulation with return payment (%s)', async wePayGold => {
      const ours = wePayGold ? [gold] : [];
      const report = deal(2, 0, 1, [treaty, ...ours], [treaty, vassalage, cityTransfer]);
      const result = await publish(evidence([event('MakePeace', 1, 9, 0, 1), report], [
        ownWar, snapshot(0, 9, [relationship(1, 'peace', { vassal: 'capitulated' })]),
      ]));
      expect(ruleStory(result, 'peace-capitulation', subject).values).toMatchObject({
        initiatorGives: ours[0]?.[1] ?? null, targetGives: cityTransfer[1],
      });
      expectStory(result, 'peace-capitulation',
        ['Brazil', 'France', cityTransfer[1], ...ours.map(([, label]) => label)]);
    });
  });

  it('should report a nearby third-party capital taken by conquest and exclude other transfers', async () => {
    const capture = { IsCapital: true, IsConquest: true, OldOwnerID: 1, NewOwnerID: 2, CityX: 4, CityY: 0 };
    const result = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 2, 1, capture),
      event('CityCaptureComplete', 2, 9, 2, 1, { ...capture, IsCapital: false, CityX: 5 }),
      event('CityCaptureComplete', 3, 9, 2, 1, { ...capture, IsConquest: false, CityX: 6 }),
      event('CityCaptureComplete', 4, 9, 2, 1, { ...capture, OldOwnerID: 0, CityX: 7 }),
      event('CityCaptureComplete', 5, 9, 2, 1, { ...capture, CityX: 16 }),
    ], [snapshot(0, 8, [relationship(1), relationship(2)])]), [home, city(20, 10, 2, 'Rio de Janeiro', 4)]);
    expect(fired(result, 'nearby-capital-falls')).toEqual(['event/1']);
    expectStory(result, 'nearby-capital-falls', ['Rio de Janeiro', 'Brazil', 'India']);
    expect(result.decision.evidence).toContainEqual(expect.objectContaining({ table: 'GameEvents', id: 1 }));
  });

  it('should report a verified capital capture without a readable city name', async () => {
    const result = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 2, 1,
        { IsCapital: true, IsConquest: true, OldOwnerID: 1, NewOwnerID: 2, CityX: 4, CityY: 0 }),
    ], [snapshot(0, 8, [relationship(1), relationship(2)])]), [home]);
    expect(fired(result, 'nearby-capital-falls')).toEqual(['event/1']);
    expectStory(result, 'nearby-capital-falls', ['Brazil', 'India', 'turn 9']);
  });

  it('should bind a single capital label when the capital and its former owner share a name', async () => {
    const result = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 11, 10,
        { IsCapital: true, IsConquest: true, OldOwnerID: 10, NewOwnerID: 11, CityX: 4, CityY: 0 }),
    ], [snapshot(0, 8, [relationship(10), relationship(11)])]), [home, city(20, 10, 11, 'Geneva', 4)]);
    const story = ruleStory(result, 'nearby-capital-falls', 'event/1');
    expect(story.values).toMatchObject({ capitalDescription: 'Geneva', winner: 'Sidon' });
  });

  it('should report a newly finished nearby wonder only when its city belongs to an enemy', async () => {
    const result = await publish(evidence([], [snapshot(0, 10, [relationship(1, 'war'), relationship(2)])]), [
      home, city(20, 10, 1, 'Sao Paulo', 4, ['Petra']), city(21, 10, 1, 'Recife', 6, ['Pyramids']),
      city(22, 10, 2, 'Delhi', 5, ['Great Library']), city(23, 10, 1, 'Salvador', 16, ['Stonehenge']),
    ], [
      city(20, 8, 1, 'Sao Paulo', 4), city(21, 8, 1, 'Recife', 6, ['Pyramids']),
      city(22, 8, 2, 'Delhi', 5), city(23, 8, 1, 'Salvador', 16),
    ]);
    expect(fired(result, 'enemy-wonder-nearby')).toEqual(['city/20']);
    const story = expectStory(result, 'enemy-wonder-nearby', ['Petra']);
    const record = result.state.issues[0]?.items.find(item => item.id === story.id);
    expect(record?.sources).toContainEqual(expect.objectContaining({ table: 'CityInformations', id: 2010 }));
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
    const result = await publish(input, [home, city(11, 8, 1, 'Salvador', 4), city(12, 8, 2, 'Delhi', 35)]);

    // Delhi's distant team also qualifies, but the neighbor's account scores higher and is printed.
    expect(fired(result, 'nearby-team-gains-technology')).toEqual(gained ? [] : ['event/1', 'event/2']);
    expect(fired(result, 'nearby-team-gains-known-technology')).toEqual(gained ? ['event/1', 'event/2'] : []);
    const article = expectStory(result, rule, ['Brazil', tech]);
    const record = result.state.issues[0]?.items.find(item => item.id === article.id);
    expect(record?.templateIds).toContain(`${rule}-account`);
    if (gained !== undefined) expect(record?.sources).toContainEqual(ownChange);
  });

  it.each([
    [30, 'press-analysis'],
    [31, 'analysis'],
    [32, 'gazette-analysis'],
    [undefined, undefined],
  ] as const)('should compare both countries when Brazil previously had %s technologies', async (before, angle) => {
    const rule = 'nearby-team-gains-technology';
    const input = evidence([
      event('TeamTechResearched', 1, 8, 0, 0, { TeamID: 100, Tech: 'Machinery', ChangeAmount: 1 }),
      event('TeamTechResearched', 2, 9, 1, 1, { TeamID: 101, Tech: 'Banking', ChangeAmount: 1 }),
    ], [snapshot(0, 10, [relationship(1)])]);
    input.players[0].values = { Technologies: 31 };
    input.players[1].values = { Technologies: 33 };
    const result = await publish(input, [home], [], [
      { subjectID: 0, source: snapshot(0, 5, []).source, values: { Technologies: 29 } },
      { subjectID: 1, source: snapshot(1, 5, []).source, values: before === undefined ? {} : { Technologies: before } },
    ]);
    const story = expectStory(result, rule, ['Brazil', 'Banking']);
    const eligible = result.decision.variantDraws?.[story.id].map(entry => entry.id);
    expect(eligible?.filter(id => id.endsWith('analysis'))).toEqual(angle ? [`${rule}-${angle}`] : []);
  });

  it('should recognize a race for the same technology even without comparative standings', async () => {
    const rule = 'nearby-team-gains-technology';
    const input = evidence([
      event('TeamTechResearched', 1, 9, 1, 1, { TeamID: 101, Tech: 'Printing Press', ChangeAmount: 1 }),
      event('TeamTechResearched', 2, 9, 1, 1, { TeamID: 101, Tech: 'Writing', ChangeAmount: 1 }),
    ], [snapshot(0, 10, [relationship(1)])]);
    input.players[0].values = { CurrentResearch: 'Printing Press (Estimated in 1 turns)' };
    const result = await publish(input, [home]);
    expect(ruleStory(result, rule, 'event/1').values.ourResearchTurns).toBe(1);
    expect(ruleStory(result, rule, 'event/2').values.ourResearchTurns).toBeNull();
  });

  it.each([true, false])('should cover both changes of the same alliance in one article (returned: %s)', async returned => {
    const first = returned ? 1 : 0;
    const last = 1 - first;
    const result = await publish(evidence([
      event('SetAlly', 1, 7, 10, first, { MinorPlayerID: 10, OldAllyPlayerID: last, NewAllyPlayerID: first }),
      event('SetAlly', 2, 8, 11, 2, { MinorPlayerID: 11, OldAllyPlayerID: 1, NewAllyPlayerID: 2 }),
      event('SetAlly', 3, 10, 10, last, { MinorPlayerID: 10, OldAllyPlayerID: first, NewAllyPlayerID: last }),
    ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(11)])]), [home, city(20, 10, 10, 'Geneva', 4)]);
    const id = 'city-state-ally-reversal';
    expect(fired(result, id)).toEqual(['event/3']);
    expect(ruleStory(result, id, 'event/3').values).toMatchObject({ returned, turnsApart: 3, other: 'Brazil' });
    expect(fired(result, 'city-state-ally-gained')).toEqual([]);
    expect(fired(result, 'city-state-ally-defects')).toEqual([]);
    const article = expectStory(result, id, ['Geneva']);
    expect(result.decision.variantDraws?.[article.id]).toContainEqual(
      expect.objectContaining({ id: id + (returned ? '-gazette-analysis' : '-press-analysis') }),
    );
  });

  it('should report Geneva changing sides and exclude a city-state that merely lost its ally', async () => {
    const result = await publish(evidence([
      event('SetAlly', 1, 9, 10, 1, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
      event('SetAlly', 2, 9, 11, 0, { MinorPlayerID: 11, OldAllyPlayerID: 0, NewAllyPlayerID: -1 }),
      event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
    ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(11), relationship(12)])]), [
      home, city(20, 10, 10, 'Geneva', 4), city(21, 10, 11, 'Sidon', 5), city(22, 10, 12, 'Riga', 16),
    ]);
    // Distant Riga also qualifies; nearby Geneva scores higher and is printed.
    expect(fired(result, 'city-state-ally-defects')).toEqual(['event/1', 'event/3']);
    expectStory(result, 'city-state-ally-defects', ['Geneva', 'Brazil']);
  });

  it('should report a new ally’s distance from our capital even when another of our cities is closer', async () => {
    const input = evidence([
      event('SetAlly', 1, 9, 10, 0, { MinorPlayerID: 10, OldAllyPlayerID: -1, NewAllyPlayerID: 0 }),
    ], [snapshot(0, 10, [relationship(10)])]);
    const geneva = city(20, 10, 10, 'Geneva', 18);
    const result = await publish(input, [
      { ...home, values: { ...home.values, IsCapital: true } },
      city(11, 10, 0, 'Lyon', 16),
      { ...geneva, values: { ...geneva.values, IsCapital: true } },
    ]);

    const ally = expectStory(result, 'city-state-ally-gained', ['Geneva']);
    expect(ruleStory(result, 'city-state-ally-gained', 'event/1').values.distance).toBe(18);
    expect(result.decision.variantDraws?.[ally.id]).toContainEqual(
      expect.objectContaining({ id: 'city-state-ally-gained-press-report' }),
    );
  });

  it('should weigh proximity and protection when a city-state defects', async () => {
    /** Publish Geneva and Riga defecting to Brazil, with optional protection of Riga. */
    const defections = async (protectsRiga = false) => {
      const input = evidence([
        event('SetAlly', 1, 9, 10, 1, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
        event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
      ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(12, 'peace', { protected: protectsRiga })])]);
      return publish(input, [home, city(20, 10, 10, 'Geneva', 4), city(22, 10, 12, 'Riga', 30)]);
    };
    /** Read the rated importance of one qualifying subject. */
    const importance = (result: Awaited<ReturnType<typeof publish>>, subject: string) =>
      result.decision.triggerAudit.find(entry => entry.rule === 'city-state-ally-defects')!.subjects
        .find(entry => entry.subject === subject)!.importance!;

    const plain = await defections();
    expect(fired(plain, 'city-state-ally-defects')).toEqual(['event/1', 'event/3']);
    expect(importance(plain, 'event/3')).toBeLessThan(importance(plain, 'event/1'));
    const protectedState = await defections(true);
    expect(importance(protectedState, 'event/3')).toBeGreaterThan(importance(plain, 'event/3'));
  });

  it('should rate a distant city-state below one whose location is unknown, as for a distant major', async () => {
    const result = await publish(evidence([
      event('SetAlly', 2, 9, 11, 1, { MinorPlayerID: 11, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
      event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
    ], [snapshot(0, 10, [relationship(1), relationship(11), relationship(12)])]), [home, city(22, 10, 12, 'Riga', 30)]);
    const subjects = result.decision.triggerAudit.find(entry => entry.rule === 'city-state-ally-defects')!.subjects;
    /** Read the rated importance of one defection. */
    const importance = (subject: string) => subjects.find(entry => entry.subject === subject)!.importance!;
    expect(fired(result, 'city-state-ally-defects')).toEqual(['event/2', 'event/3']);
    expect(importance('event/3')).toBeLessThan(importance('event/2'));
  });

  it('should report a city-state alliance ending when the game explicitly records no successor', async () => {
    const result = await publish(evidence([
      event('SetAlly', 1, 9, 10, 0, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: -1 }),
      event('SetAlly', 2, 9, 11, 0, { MinorPlayerID: 11, OldAllyPlayerID: 0 }),
      event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
    ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(11), relationship(12)])]));
    expect(fired(result, 'city-state-ally-lost')).toEqual(['event/1']);
  });

  it('should report an election failure only when the city-state has a name', async () => {
    const outcome = { PlayerID: 0, InfluenceChange: -8 };
    const result = await publish(evidence([
      event('ElectionResultFailure', 1, 9, 0, 10, { ...outcome, CityState: 'Geneva' }),
      event('ElectionResultFailure', 2, 9, 0, 11, outcome),
      event('ElectionResultFailure', 3, 9, 0, 12, { ...outcome, CityState: '   ' }),
    ], [snapshot(0, 8, [])]));

    expect(fired(result, 'election-operation')).toEqual(['event/1']);
    expectStory(result, 'election-operation', ['Geneva']);
  });

  it('should use separate templates for successful and failed election operations', async () => {
    const results = await Promise.all(['Success', 'Failure'].map(async outcome => {
      const result = await publish(evidence([
        event(`ElectionResult${outcome}`, 1, 9, 0, 10, {
          PlayerID: 0, CityState: 'Geneva', InfluenceChange: outcome === 'Success' ? 8 : -8,
        }),
      ], [snapshot(0, 8, [])]));
      const story = expectStory(result, 'election-operation', ['Geneva']);
      return result.state.issues[0]?.items.find(item => item.id === story.id)?.templateIds;
    }));
    expect(results[0]).toHaveLength(1);
    expect(results[1]).toHaveLength(1);
    expect(results[0]).not.toEqual(results[1]);
  });

  it('should use the prewar relationships for attacks on friends, allies and city-state captures', async () => {
    const result = await publish(evidence([
      ...[10, 11, 12, 13].map((target, index) => event('DeclareWar', index + 1, 9, 1, target, { IsAggressor: true })),
      ...[10, 11, 12, 13].map((target, index) => event('CityCaptureComplete', index + 5, 9, 1, target, {
        OldOwnerID: target, NewOwnerID: 1, IsConquest: true, IsCapital: true,
      })),
      event('DeclareWar', 9, 9, 2, 3, { IsAggressor: true }),
    ], [
      snapshot(0, 8, [
        relationship(1), relationship(2, 'peace', { friendship: true }), relationship(3, 'peace', { friendship: true }),
        relationship(10, 'peace', { friendship: true, ally: true }),
        relationship(11, 'peace', { friendship: true }), relationship(12), relationship(13, 'peace', { friendship: true }),
      ]),
      snapshot(10, 8, [], { majorAllyPlayerID: 0 }),
      snapshot(11, 8, [], { majorAllyPlayerID: 1 }),
      snapshot(12, 8, [], { majorAllyPlayerID: null }),
      snapshot(13, 8, []),
      snapshot(0, 10, [relationship(1), relationship(2), relationship(3), relationship(10), relationship(11), relationship(12), relationship(13)]),
    ]));
    expect(fired(result, 'ally-city-state-attacked')).toEqual(['incident/war/9/1']);
    expect(fired(result, 'friendly-city-state-attacked')).toEqual(['incident/war/9/2']);
    expect(fired(result, 'ally-city-state-captured')).toEqual(['event/5']);
    expect(fired(result, 'friendly-city-state-captured')).toEqual(['event/6']);
    expect(fired(result, 'war-between-friends')).toEqual(['incident/war/9/9']);
  });

  it('should skip a city-state capture when the captor is visible but unnamed', async () => {
    const result = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 6, 10, { OldOwnerID: 10, NewOwnerID: 6, IsConquest: true }),
      event('CityCaptureComplete', 2, 9, 1, 11, { OldOwnerID: 11, NewOwnerID: 1, IsConquest: true }),
    ], [
      snapshot(0, 8, [relationship(1), relationship(6), relationship(10, 'peace', { ally: true }), relationship(11, 'peace', { ally: true })]),
      snapshot(6, 8, []),
      snapshot(10, 8, [], { majorAllyPlayerID: 0 }),
      snapshot(11, 8, [], { majorAllyPlayerID: 0 }),
    ]));

    expect(fired(result, 'ally-city-state-captured')).toEqual(['event/2']);
    expect(result.decision.triggerAudit.find(entry => entry.rule === 'ally-city-state-captured')?.subjects)
      .toContainEqual(expect.objectContaining({ subject: 'event/1', outcome: 'false' }));
  });

  it('should distinguish outgoing and incoming trade losses from our own plunder', async () => {
    const plunders = [[1, 0, 2], [1, 2, 0], [0, 2, 0], [1, 2, 3], [22, 0, 2]];
    const result = await publish(evidence(plunders.map(([plunderer, origin, destination], index) =>
      event('PlayerPlunderedTradeRoute', index + 1, 9, plunderer, origin, {
        PlunderingPlayerID: plunderer, OriginOwnerID: origin, DestinationOwnerID: destination,
      })), [snapshot(0, 10, [relationship(1), relationship(2), relationship(3)])]));
    expect(fired(result, 'our-trade-route-plundered')).toEqual(['event/1', 'event/5']);
    expect(fired(result, 'incoming-trade-route-plundered')).toEqual(['event/2']);
    expect(fired(result, 'we-plunder-foreign-trade-route')).toEqual(['event/3']);
    expectStory(result, 'our-trade-route-plundered', ['Brazil']);
    expectStory(result, 'incoming-trade-route-plundered', ['India', 'Brazil']);
    expectStory(result, 'we-plunder-foreign-trade-route', ['India']);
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
      ? event('PlayerTradeRouteCompleted', 1, 9, origin, destination, { ...endpoints, OriginPlayerID: origin, DestinationPlayerID: destination })
      : event('PlayerPlunderedTradeRoute', 1, 9, plunderer, origin, { ...endpoints, PlunderingPlayerID: plunderer,
        OriginOwnerID: origin, DestinationOwnerID: destination });
    const result = await publish(evidence([report], [snapshot(0, 8, [relationship(1), relationship(2)])]), Object.values(cities));
    const match = result.decision.triggerAudit.find(entry => entry.rule === rule)?.subjects.find(subject => subject.subject === 'event/1');
    expect(match?.outcome).toBe('fired');
    expect(match?.expressions).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: 'values.originCity', value: from.values.Name }),
      expect.objectContaining({ field: 'values.originCiv', value: context.playerNames![origin] }),
      expect.objectContaining({ field: 'values.destinationCity', value: to.values.Name }),
      expect.objectContaining({ field: 'values.destinationCiv', value: context.playerNames![destination] }),
    ]));
  });

  it('should report incoming open borders separately except when both grants are new', async () => {
    /** Represent one side granting or withholding access across its border. */
    const borders = (target: number, openBordersTo: boolean) => relationship(target, 'peace', { openBordersTo });
    const result = await publish(evidence([], [
      snapshot(0, 5, [borders(1, false), borders(2, false)]),
      snapshot(1, 5, [borders(0, false)]),
      snapshot(2, 5, [borders(0, false)]),
      snapshot(0, 10, [borders(1, false), borders(2, true)]),
      snapshot(1, 10, [borders(0, true)]),
      snapshot(2, 10, [borders(0, true)]),
    ]));
    expect(fired(result, 'open-borders-granted')).toEqual(['player/2']);
    expect(fired(result, 'open-borders-received')).toEqual(['player/1']);
    expectVariant(result, 'open-borders-granted', borderGiveVariants, ['India']);
    expectVariant(result, 'open-borders-received', borderGetVariants, ['Brazil']);
  });

  it('should give a declaration and its vassal response one account, separate from an unrelated war', async () => {
    const result = await publish(evidence([
      event('DeclareWar', 1, 10, 0, 1, { IsAggressor: true }),
      event('DeclareWar', 2, 10, 3, 1, { IsAggressor: true }),
      event('DeclareWar', 3, 10, 5, 10, { IsAggressor: true }),
    ], [
      snapshot(0, 9, [relationship(1), relationship(3, 'peace', { vassal: 'voluntary' })]),
      snapshot(3, 9, [relationship(0, 'peace', { master: 'voluntary' })]),
      snapshot(5, 9, [relationship(10)]),
      snapshot(3, 10, [relationship(1, 'war', { warScore: 0 })]),
    ], 10, 9));
    expect(fired(result, 'vassals-join-war')).toEqual(['incident/war/10/1']);
    const related = result.state.issues[0].items.filter(item => item.seriesKeys.some(key => key.includes('incident/war/10/1')));
    expect(related).toHaveLength(1);
    expect(result.decision.diplomacyInference).toEqual(expect.arrayContaining([
      expect.objectContaining({ incidentId: 'war/10/1', participants: expect.arrayContaining([0, 1, 3]) }),
      expect.objectContaining({ incidentId: 'war/10/3', participants: [5, 10] }),
    ]));
  });

  it.each(['held', 'resumed'] as const)('should distinguish a stalled war advantage from one with %s movement', async trend => {
    const input = scores(Array.from({ length: 38 }, (_, offset): [number, number] => [
      13 + offset, offset === 0 ? 27 : trend === 'resumed' && offset === 36 ? 30 : 20,
    ]), 49);
    const result = await publish(input);
    expect(fired(result, 'war-advantage-stalls')).toEqual(trend === 'held' ? ['pair/0/1'] : []);
    if (trend === 'held') expectStory(result, 'war-advantage-stalls', ['Brazil']);
  });
});
