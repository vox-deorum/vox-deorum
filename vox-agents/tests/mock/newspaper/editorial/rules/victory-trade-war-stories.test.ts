import { beforeAll, describe, expect, it } from 'vitest';
import {
  newspaperAnonymousSubject, type NewspaperEvent, type NewspaperEvidence, type NewspaperSnapshot,
  type NewspaperVictoryProgressObservation,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';

import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { withEditionBriefs } from '../../../../helpers/newspaper-briefs.js';
import { context, event as diplomacyEvent, relationship, snapshot } from '../../replay/support/newspaper-diplomacy.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';

const identities = Object.fromEntries(Object.entries(context.playerNames!).map(([id, name]) =>
  [id, { name, major: Number(id) < 10, teamId: Number(id) + 100 }]));
const access = { level: 'exact', source: 'party' } as const;
let stock: EditorialConfig;
beforeAll(async () => { stock = await stockEditorialConfig(); });

/** Record a national reading at the end of a turn. */
function player(subjectID: number, turn: number, values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return { subjectID, values, access, source: { table: 'PlayerSummaries', id: turn * 100 + subjectID, turn, createdAt: 100 * turn + 75 } };
}

/** Supply a permitted event without inventing links to unseen subjects. */
function event(type: string, id: number, turn: number, values: NewspaperEvent['values']): NewspaperEvent {
  return { type, values, access, source: { table: 'GameEvents', id, turn, createdAt: 100 * turn + 20 } };
}

/** Place a visible city on the map for event links and distance calculations. */
function city(subjectID: number, owner: number, turn: number, x: number, name: string,
  values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return { subjectID, access, values: { X: x, Y: 0, OwnerID: owner, Name: name, ...values },
    source: { table: 'CityInformations', id: subjectID * 100 + turn, turn, createdAt: 100 * turn + 10 } };
}

/** Populate the dated observations available to an editorial check. */
function evidence({ players = [0, 1, 2, 10, 11].map(id => player(id, 1)), cities = [], events = [],
  from = 18, to = 20, diplomacy, victoryProgress }: {
  players?: NewspaperSnapshot[]; cities?: NewspaperSnapshot[]; events?: NewspaperEvent[]; from?: number; to?: number;
  diplomacy?: NewspaperEvidence['diplomacy']; victoryProgress?: NewspaperEvidence['victoryProgress'];
} = {}): NewspaperEvidence {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: from, cutoffTurn: to },
    players: [...new Map(players.map(row => [row.subjectID, row])).values()], cities,
    events: events.filter(row => row.source.turn > from), comparisons: { players: [], cities: [] },
    history: { fromTurn: -1, baseline: { players: [], cities: [] }, snapshots: { players, cities }, gaps: [], events },
    diplomacy, victoryProgress,
  };
}

/** Run the chosen stock accounts and all the triggers they reference, with briefs to fill the issue. */
async function check(ids: string[], input: NewspaperEvidence, state = createInitialPublicationState()) {
  const templates = stock.templates.filter(template => template.triggers.some(id => ids.includes(id)));
  const triggerIds = new Set([...ids, ...templates.flatMap(template => template.triggers)]);
  const { evidence: dated, config } = withEditionBriefs(input, {
    ...stock, triggers: stock.triggers.filter(rule => triggerIds.has(rule.id)), templates,
  });
  const result = await runEditorialCheck({
    campaignId: 'fixture', timelineId: 'stories', receiver: { playerId: 0, label: 'France' },
    evidence: dated, facts: buildNewspaperFacts(dated, { playerIdentities: identities }), config,
    context, speedMultiplier: 1, state,
  });
  expect(result.decision.choiceErrors).toBeUndefined();
  for (const rule of result.decision.triggerAudit) {
    expect([...rule.subjects, ...rule.groups].filter(entry => entry.outcome === 'error')).toEqual([]);
  }
  return result;
}

/** Read a rule's successful match keys, optionally including the rated batch and its members. */
function fired(result: Awaited<ReturnType<typeof check>>, id: string, grouped = false) {
  const rule = result.decision.triggerAudit.find(entry => entry.rule === id)!;
  return (grouped ? rule.groups : rule.subjects).filter(entry => entry.outcome === 'fired');
}

/** Check whether the account produced usable copy regardless of the space available in this issue. */
function candidate(result: Awaited<ReturnType<typeof check>>, id: string) {
  return result.decision.candidateScores.some(entry => entry.id.startsWith(`${id}-account/`));
}

/** Record the current count and requirement for a single contender. */
function victoryStanding(track: 'domination' | 'diplomatic' | 'culture', playerID: number, turn: number, count: number, needed: number):
NewspaperVictoryProgressObservation {
  const source = { table: 'VictoryProgress' as const, id: turn, turn, createdAt: turn * 100 };
  if (track === 'domination') return { source, domination: { capitalsNeeded: needed, players: [
    { playerID, capitalsControlled: count, capitalsPercentage: Math.floor(100 * count / needed) },
  ] } };
  if (track === 'diplomatic') return { source, diplomatic: { votesNeeded: needed, players: [{ playerID, delegates: count }] } };
  return { source, culture: { civsNeeded: needed, players: [{ playerID, influentialCivs: count }] } };
}

describe('batch 4B newspaper stories', () => {
  describe('victory watch and obituaries', () => {
    const capitals = 'victory-watch-capital-majority';
    const apollo = 'victory-watch-apollo';
    const spaceship = 'victory-watch-spaceship-majority';
    const obituary = 'civilization-obituary';
    const restored = 'civilization-restored';
    const paris = city(100, 0, 18, 2, 'Paris', { IsCapital: true });

    it.each([
      { rule: apollo, playerID: 0 }, { rule: apollo, playerID: 1 },
      { rule: capitals, playerID: 0 }, { rule: capitals, playerID: 1 },
      { rule: spaceship, playerID: 0 }, { rule: spaceship, playerID: 1 },
    ])('should use only the appropriate $rule template for player $playerID', async ({ rule, playerID }) => {
      const baseline: NewspaperVictoryProgressObservation = {
        source: { table: 'VictoryProgress', id: 18, turn: 18, createdAt: 1800 },
        domination: { capitalsNeeded: 5, players: [{ playerID, capitalsControlled: 2, capitalsPercentage: 40 }] },
        science: { players: [{ playerID, apolloComplete: rule === spaceship, partsCompleted: 0 }] },
      };
      const current: NewspaperVictoryProgressObservation = {
        source: { table: 'VictoryProgress', id: 20, turn: 20, createdAt: 2000 },
        domination: { capitalsNeeded: 5, players: [{ playerID, capitalsControlled: 3, capitalsPercentage: 60 }] },
        science: { partsNeeded: 6, players: [{ playerID, apolloComplete: true, partsCompleted: rule === spaceship ? 4 : 0 }] },
      };
      const result = await check([rule], evidence({ cities: [paris], victoryProgress: { baseline, observations: [current] } }));
      const domestic = playerID === 0;
      const template = `${rule}${domestic ? '-domestic' : ''}-account`;
      const stories = result.decision.candidateScores.filter(entry => entry.id.startsWith(`${rule}-`));
      expect(stories.map(entry => entry.id.split('/')[0])).toEqual([template]);
      const story = result.state.issues[0]?.items.find(item => item.ruleIds?.includes(rule));
      expect(story).toMatchObject({ subject: `player/${playerID}`, templateIds: [template] });
      expect(story?.tags.filter(tag => tag === 'domestic' || tag === 'international')).toEqual([domestic ? 'domestic' : 'international']);
      const pool = stock.templates.find(entry => entry.id === template);
      expect(pool?.mode === 'authored' ? pool.variants.map(variant => variant.id) : []).toContain(result.decision.selectedVariants[story!.id]);
    });

    it.each([
      [0, 'outgoing', 'Popular', 20, 'domestic-press-analysis'],
      [1, 'incoming', 'Popular', 20, 'dispatch'],
      [1, 'incoming', 'Dominant', 20, 'press-analysis'],
      [1, 'incoming', 'Popular', 19, undefined],
      [1, 'outgoing', 'Popular', 20, undefined],
    ] as const)('should identify a holdout only from the matching cultural reading (%i, %s, %s, row %i)',
      async (leader, direction, level, id, angle) => {
        const rule = 'victory-watch-last-influence';
        const baseline = victoryStanding('culture', leader, 18, 0, 2);
        const current = victoryStanding('culture', leader, 20, 1, 2);
        const input = evidence({ victoryProgress: { baseline, observations: [current] } });
        input.culturalInfluence = { observations: [{
          source: { ...current.source, id },
          readings: [{ otherPlayerID: 1, direction, level, percentage: level === 'Popular' ? 72 : 215 }],
        }] };
        const result = await check([rule], input);
        const article = result.state.issues[0].items.find(item => item.ruleIds?.includes(rule))!;
        const draws = result.decision.variantDraws![article.id].map(draw => draw.id);
        const analyses = draws.filter(name => name.endsWith('-analysis') || name.endsWith('-dispatch'));
        if (angle) expect(analyses).toContain(rule + '-' + angle);
        else expect(analyses).toEqual([]);
      });

    it.each([
      { rule: 'victory-watch-last-capital', track: 'domination', needed: 5, before: 3, milestone: 4, miss: 5 },
      { rule: 'victory-watch-diplomatic-majority', track: 'diplomatic', needed: 40, before: 19, milestone: 21, miss: 20 },
      { rule: 'victory-watch-diplomatic-threshold', track: 'diplomatic', needed: 40, before: 38, milestone: 40, miss: 39 },
      { rule: 'victory-watch-influence-majority', track: 'culture', needed: 6, before: 2, milestone: 4, miss: 3 },
      { rule: 'victory-watch-last-influence', track: 'culture', needed: 6, before: 4, milestone: 5, miss: 6 },
    ] as const)('should report $rule when crossed for home and foreign readers', async ({ rule, track, needed, before, milestone, miss }) => {
      for (const playerID of [0, 1]) {
        const baseline = victoryStanding(track, playerID, 18, before, needed);
        const observed = victoryStanding(track, playerID, 20, milestone, needed);
        const reported = await check([rule], evidence({ cities: [paris], victoryProgress: { baseline, observations: [observed] } }));
        const template = `${rule}${playerID === 0 ? '-domestic' : ''}-account`;
        expect(reported.decision.candidateScores.filter(entry => entry.id.startsWith(`${rule}-`))
          .map(entry => entry.id.split('/')[0])).toEqual([template]);
        expect(reported.state.issues[0]?.items).toEqual(expect.arrayContaining([
          expect.objectContaining({ subject: `player/${playerID}`, templateIds: [template] }),
        ]));
      }

      const baseline = victoryStanding(track, 1, 18, before, needed);
      const observed = victoryStanding(track, 1, 20, milestone, needed);
      const nonMilestone = victoryStanding(track, 1, 20, miss, needed);
      for (const victoryProgress of [{ baseline, observations: [nonMilestone] }, { observations: [observed] }]) {
        expect(fired(await check([rule], evidence({ victoryProgress })), rule)).toEqual([]);
      }
    });

    it.each([
      { track: 'domination', majority: capitals, stronger: 'victory-watch-last-capital', before: 2, beforeNeeded: 4, now: 3, needed: 4, only: 'stronger' },
      { track: 'domination', majority: capitals, stronger: 'victory-watch-last-capital', before: null, beforeNeeded: 3, now: 2, needed: 3, only: 'stronger' },
      { track: 'domination', majority: capitals, stronger: 'victory-watch-last-capital', before: null, beforeNeeded: 2, now: 2, needed: 3, only: 'majority' },
      { track: 'diplomatic', majority: 'victory-watch-diplomatic-majority', stronger: 'victory-watch-diplomatic-threshold', before: 20, beforeNeeded: 40, now: 40, needed: 40, only: 'stronger' },
      { track: 'culture', majority: 'victory-watch-influence-majority', stronger: 'victory-watch-last-influence', before: 2, beforeNeeded: 4, now: 3, needed: 4, only: 'stronger' },
      { track: 'culture', majority: 'victory-watch-influence-majority', stronger: 'victory-watch-last-influence', before: 1, beforeNeeded: 2, now: 2, needed: 3, only: 'majority' },
    ] as const)('should report only the $only milestone in $track from $before/$beforeNeeded to $now/$needed', async ({
      track, majority, stronger, before, beforeNeeded, now, needed, only,
    }) => {
      const baseline = victoryStanding(track, 1, 18, before ?? 1, beforeNeeded);
      if (before === null) baseline.domination!.players = [];
      const observations = [victoryStanding(track, 1, 20, now, needed)];
      const ids = [majority, stronger];
      const result = await check(ids, evidence({ victoryProgress: { baseline, observations } }));
      const reported = only === 'stronger' ? stronger : majority;
      expect(fired(result, reported)).toMatchObject([{ subject: 'player/1' }]);
      expect(fired(result, only === 'stronger' ? majority : stronger)).toEqual([]);
      expect(ids.filter(id => candidate(result, id))).toEqual([reported]);
    });

    it('should report new capital, Apollo and ship milestones using the previous reading', async () => {
      const baseline: NewspaperVictoryProgressObservation = {
        source: { table: 'VictoryProgress', id: 18, turn: 18, createdAt: 1800 },
        domination: { capitalsNeeded: 5, players: [{ playerID: 0, capitalsControlled: 2, capitalsPercentage: 40 }] },
        science: { partsNeeded: 6, players: [
          { playerID: 0, apolloComplete: true, partsCompleted: 3 },
          { playerID: 1, apolloComplete: false, partsCompleted: 0 },
          { playerID: 2, apolloComplete: true, partsCompleted: 4 },
        ] },
      };
      const current: NewspaperVictoryProgressObservation = {
        source: { table: 'VictoryProgress', id: 20, turn: 20, createdAt: 2000 },
        domination: { capitalsNeeded: 5, players: [{ playerID: 0, capitalsControlled: 3, capitalsPercentage: 60 }] },
        science: { partsNeeded: 6, players: [
          { playerID: 0, apolloComplete: true, partsCompleted: 4 },
          { playerID: 1, apolloComplete: true, partsCompleted: 0 },
          { playerID: 2, apolloComplete: true, partsCompleted: 5 },
          { playerID: 3, apolloComplete: true, partsCompleted: 5 },
        ] },
      };
      const ids = [capitals, apollo, spaceship];
      const result = await check(ids, evidence({ players: [player(0, 1), player(1, 1), player(2, 1), player(3, 19)],
        cities: [paris], victoryProgress: { baseline, observations: [current] } }));
      expect(fired(result, capitals).map(entry => entry.subject)).toEqual(['player/0']);
      expect(fired(result, apollo).map(entry => entry.subject)).toEqual(['player/1']);
      expect(fired(result, spaceship).map(entry => entry.subject)).toEqual(['player/0']);
      expect([`${capitals}-domestic`, apollo, `${spaceship}-domestic`].every(id => candidate(result, id))).toBe(true);
      const noBaseline = await check(ids, evidence({ victoryProgress: { observations: [{ ...current,
        science: { ...current.science!, players: current.science!.players.slice(0, 3) },
      }] } }));
      expect(ids.flatMap(id => fired(noBaseline, id))).toEqual([]);
    });

    it('should distinguish a met civilization taking a majority from first contact with one that already holds it', async () => {
      const reading = (turn: number, players: NonNullable<NewspaperVictoryProgressObservation['domination']>['players']):
      NewspaperVictoryProgressObservation => ({ source: { table: 'VictoryProgress', id: turn, turn, createdAt: turn * 100 },
        domination: { capitalsNeeded: 5, players } });
      const baseline = reading(18, []);
      const current = reading(20, [{ playerID: 1, capitalsControlled: 3, capitalsPercentage: 60 }]);
      const victoryProgress = { baseline, observations: [current] };
      const known = await check([capitals], evidence({ victoryProgress }));
      expect(fired(known, capitals)).toMatchObject([{ subject: 'player/1' }]);
      const newContact = await check([capitals], evidence({ victoryProgress, players: [player(0, 1), player(1, 19)] }));
      expect(fired(newContact, capitals)).toEqual([]);
      const stillHolds = await check([capitals], evidence({ from: 20, to: 22,
        victoryProgress: { baseline: current, observations: [reading(22, current.domination!.players)] } }));
      expect(fired(stillHolds, capitals)).toEqual([]);
    });

    it.each([0, 2])('should give a restoration by player %s precedence over the ordinary liberation', async liberator => {
      const liberation = liberator === 0 ? 'city-liberated' : 'foreign-city-liberated';
      const ids = [obituary, restored, 'city-liberated', 'foreign-city-liberated'];
      const rows = [player(0, 1), player(1, 18, { Cities: 1 }), player(1, 19, { Cities: 0 }),
        player(2, 18, { Cities: 2 }), player(2, 19, { Cities: 1 })];
      const death = await check(ids, evidence({ players: rows }));
      expect(fired(death, obituary)).toMatchObject([{ subject: 'player/1', tier: 'major' }]);
      expect(death.state.issues[0]?.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ ruleIds: [obituary], subject: 'player/1' }),
      ]));

      const revivalInput = evidence({
        players: [...rows, player(1, 23, { Cities: 1 })], from: 20, to: 25,
        cities: [city(201, 1, 22, 5, 'Rio de Janeiro'), city(202, 1, 22, 6, 'Salvador')],
        events: [
          event('PlayerLiberated', 40, 23, { LiberatingPlayerID: liberator, LiberatedPlayerID: 1, CityID: 201, CityX: 5, CityY: 0 }),
          event('PlayerLiberated', 41, 24, { LiberatingPlayerID: liberator, LiberatedPlayerID: 1, CityID: 202, CityX: 6, CityY: 0 }),
        ],
      });
      const revival = await check(ids, revivalInput, death.state);
      expect(fired(revival, obituary)).toEqual([]);
      expect(fired(revival, restored)).toMatchObject([{ subject: 'player/1', expressions: expect.arrayContaining([
        expect.objectContaining({ field: 'values.observedTurn', value: 23 }),
      ]) }]);
      expect(candidate(revival, restored)).toBe(true);
      expect(fired(revival, liberation).map(entry => entry.subject)).toEqual(['event/41']);
      const firstEdition = await check(ids, revivalInput);
      expect(fired(firstEdition, restored)).toEqual([]);
      expect(fired(firstEdition, liberation).map(entry => entry.subject)).toEqual(['event/40', 'event/41']);
    });
  });

  describe('trade and peace', () => {
    /** Use the recorded route labels that the trade fact reconciles with player identities. */
    function routes(turn: number, ...partners: string[]) {
      return player(0, turn, { OutgoingTradeRoutes: Object.fromEntries(partners.map((name, i) =>
        [`Home (France) => Port ${i} (${name})`, { TurnsLeft: 8 }])) });
    }

    it('should combine a plundered market with the new majority and the latest route mix', async () => {
      const dominant = 'trade-partner-becomes-dominant', lost = 'trade-partner-lost';
      const players = [
        player(1, 1), player(2, 1), player(3, 1),
        routes(18, 'Brazil', 'Brazil', 'India', 'India', 'Iroquois'),
        routes(19, 'Brazil', 'Brazil', 'Brazil', 'Iroquois'),
        routes(20, 'Brazil', 'Brazil', 'Brazil', 'Iroquois', 'Iroquois'),
      ];
      const events = [41, 42].map(id =>
        event('PlayerPlunderedTradeRoute', id, 19, { OriginOwnerID: 0, DestinationOwnerID: 2 }));
      const result = await check([dominant, lost], evidence({ players, events }));
      const items = result.state.issues[0].items.filter(item => item.ruleIds?.includes(lost));
      expect(items).toHaveLength(1);
      expect(items[0].ruleIds).toContain(dominant);
      expect(result.decision.variantDraws![items[0].id]).toContainEqual(
        expect.objectContaining({ id: dominant + '-merged-press-analysis' }),
      );
    });

    it('should distinguish a new majority from a tie and report the war and plunder behind a partner loss', async () => {
      const dominant = 'trade-partner-becomes-dominant', lost = 'trade-partner-lost';
      const others = [player(1, 1), player(2, 1)];
      const tied = routes(18, 'Brazil', 'Brazil', 'India', 'France');
      const lead = routes(19, 'Brazil', 'Brazil', 'India');
      const gone = routes(20, 'India', 'France');
      const plunder = event('PlayerPlunderedTradeRoute', 41, 20, { OriginOwnerID: 0, DestinationOwnerID: 1 });
      const war = event('DeclareWar', 42, 20, { OriginatingPlayerID: 1, TargetTeamID: 100 });
      const result = await check([dominant, lost], evidence({ players: [...others, tied, lead, gone], events: [plunder, war] }));
      expect(fired(result, dominant)).toMatchObject([{ subject: 'player/1' }]);
      expect(fired(result, dominant)[0].expressions).toEqual(expect.arrayContaining([
        expect.objectContaining({ field: 'values.previousTotalRoutes', value: 4 }),
        expect.objectContaining({ field: 'values.totalRoutes', value: 3 }),
        expect.objectContaining({ field: 'values.currentRoutes', value: 0 }),
        expect.objectContaining({ field: 'values.revised', value: true }),
      ]));
      expect(fired(result, lost)).toMatchObject([{ subject: 'player/1', tier: 'major', sources: expect.arrayContaining([plunder.source, war.source]) }]);
      expect(candidate(result, dominant)).toBe(true);
      expect(candidate(result, lost)).toBe(true);
      const steady = await check([dominant, lost], evidence({ players: [...others, tied, { ...tied,
        source: { ...tied.source, id: 2000, turn: 20, createdAt: 2075 },
      }], events: [plunder] }));
      expect([...fired(steady, dominant), ...fired(steady, lost)]).toEqual([]);
    });

    it('should report rebuilding only after enough time and at most once for the same peace', async () => {
      const recovery = 'postwar-army-recovery';
      const peace = diplomacyEvent('MakePeace', 45, 12, 0, 1);
      const history = [snapshot(0, 11, [relationship(1, 'war')]),
        ...[12, 15, 18, 20, 23].map(turn => snapshot(0, turn, [relationship(1)]))];
      const rows = [player(1, 1), player(0, 11, { MilitaryStrength: 120 }), player(0, 12, { MilitaryStrength: 100 })];
      /** Recheck the same peace with a controlled army strength and reporting window. */
      function at(to: number, strength: number, from = 11, events = [peace]) {
        return evidence({ from, to, players: [...rows, player(0, to, { MilitaryStrength: strength })], events,
          diplomacy: { fromTurn: 0, baseline: [], history: history.filter(row => row.source.turn <= to), gaps: [] } });
      }
      const early = await check([recovery], at(15, 140));
      expect(fired(early, recovery)).toEqual([]);
      const weak = await check([recovery], at(18, 124));
      expect(fired(weak, recovery)).toEqual([]);
      const unsigned = await check([recovery], at(20, 140, 11, []));
      expect(fired(unsigned, recovery)).toEqual([]);
      const rebuilt = await check([recovery], at(20, 140));
      expect(fired(rebuilt, recovery)).toMatchObject([{ subject: 'pair/0/1', tier: 'notable' }]);
      expect(rebuilt.state.issues[0]?.items.some(item => item.ruleIds?.includes(recovery))).toBe(true);
      const later = await check([recovery], at(23, 160, 20), rebuilt.state);
      expect(fired(later, recovery)).toEqual([]);
    });
  });

  describe('city-state diplomacy', () => {
    it('should report missions and an embassy without repeating the same Great Person expenditure', async () => {
      const ids = ['city-state-diplomatic-mission', 'city-state-embassy-established', 'great-person-expended'];
      const events = [
        event('DiplomaticMissionCompleted', 21, 19, {
          PlayerID: 0, MinorPlayerID: 10, UnitID: 1, Unit: 'Envoy', IsGreatDiplomat: false, Influence: 43,
        }),
        event('DiplomaticMissionCompleted', 22, 19, {
          PlayerID: 0, MinorPlayerID: 10, UnitID: 2, Unit: 'Great Diplomat',
          Person: 'Jane Addams', IsGreatDiplomat: true, Influence: 77,
        }),
        event('GreatPersonExpended', 23, 19, { PlayerID: 0, UnitID: 2, Person: 'Jane Addams' }),
        event('CityStateEmbassyEstablished', 24, 20, { PlayerID: 0, MinorPlayerID: 11, UnitID: 3, Person: 'John Jay' }),
        event('GreatPersonExpended', 25, 20, { PlayerID: 0, UnitID: 3, Person: 'John Jay' }),
        event('GreatPersonExpended', 26, 20, { PlayerID: 0, UnitID: 4, Person: 'Mary Shelley' }),
      ];
      const result = await check(ids, evidence({ events }));
      expect(fired(result, ids[0])).toMatchObject([
        { subject: 'event/21', expressions: expect.arrayContaining([
          expect.objectContaining({ field: 'values.influence', value: 43 }),
          expect.objectContaining({ field: 'values.great', value: false }),
        ]) },
        { subject: 'event/22', expressions: expect.arrayContaining([
          expect.objectContaining({ field: 'values.influence', value: 77 }),
          expect.objectContaining({ field: 'values.person', value: 'Jane Addams' }),
        ]) },
      ]);
      expect(fired(result, ids[1])).toMatchObject([{ subject: 'event/24' }]);
      expect(fired(result, ids[2])).toMatchObject([{ subject: 'event/26' }]);
    });
  });

  describe('capital and military events', () => {
    it('prints the named handover with the capture and skips a liberation known only by ID', async () => {
      const ids = ['city-liberated', 'we-capture-capital', 'city-capture-involving-us'];
      const place = { CityName: 'Geneva', CityX: 2, CityY: 0 };
      const parties = { LiberatingPlayerID: 0, LiberatedPlayerID: 10 };
      const result = await check(ids, evidence({ events: [
        event('CityCaptureComplete', 27, 19, { ...place, OldOwnerID: 10, NewOwnerID: 0, IsCapital: true, IsConquest: true }),
        event('CityCaptureComplete', 28, 19, { ...place, OldOwnerID: 0, NewOwnerID: 10, IsConquest: false }),
        event('PlayerLiberated', 29, 19, { ...parties, ...place, CityID: 300 }),
        event('PlayerLiberated', 30, 20, { ...parties, CityID: 301 }),
      ] }));
      expect(fired(result, 'city-liberated').map(entry => entry.subject)).toEqual(['event/29']);
      const reports = result.state.issues[0].items.filter(item => item.ruleIds?.some(rule => ids.includes(rule)));
      expect(reports).toHaveLength(1);
      expect(reports[0].ruleIds).toEqual(expect.arrayContaining(ids));
      expect(reports[0].variantId).toBe('city-state-liberated-after-capture');
    });

    it('should combine a city gain and loss without counting a single capture twice', async () => {
      const rule = 'city-capture-involving-us';
      const place = { CityID: 100, CityX: 2, CityY: 0, IsCapital: false };
      const gain = event('CityCaptureComplete', 27, 19, { ...place, IsConquest: false, OldOwnerID: 1, NewOwnerID: 0 });
      const loss = event('CityCaptureComplete', 28, 20, { ...place, IsConquest: true, OldOwnerID: 0, NewOwnerID: 1 });
      const single = await check([rule], evidence({ cities: [city(100, 0, 20, 2, 'Tours')], events: [gain] }));
      const repeated = await check([rule], evidence({ cities: [city(100, 1, 21, 2, 'Tours')], events: [gain, loss], to: 21 }));
      for (const [result, sources] of [[single, [gain.source]], [repeated, [gain.source, loss.source]]] as const) {
        const reports = result.state.issues[0]?.items.filter(item => item.ruleIds?.includes(rule)) ?? [];
        expect(reports).toHaveLength(1);
        expect(reports[0].triggerIds).toHaveLength(sources.length);
        expect(reports[0].sources.filter(source => source.table === 'GameEvents')).toEqual(expect.arrayContaining(sources));
        const article = result.issue?.items.find(item => item.id === reports[0].id);
        expect(article?.headline).toContainEqual(expect.objectContaining({ target: { type: 'city', cityId: '100' } }));
      }
    });

    it('should report our capital falling and our government moving as separate stories', async () => {
      const fall = 'our-capital-falls';
      const move = 'capital-moved';
      const ownCapitalLoss = event('CityCaptureComplete', 30, 19, {
        OldOwnerID: 0, NewOwnerID: 1, IsCapital: true, IsConquest: true, CityName: 'Orléans',
      });
      const relocation = event('CapitalChanged', 31, 19, {
        PlayerID: 0, NewCapitalCityID: 100, OldCapitalCityID: -1, NewCapitalCityX: 2, NewCapitalCityY: 0,
      });
      const capitalConquest = event('CityCaptureComplete', 32, 19, {
        OldOwnerID: 1, NewOwnerID: 0, IsCapital: true, IsConquest: true, City: { Name: 'Rome' },
      });
      const cityLoss = event('CityCaptureComplete', 33, 19, {
        OldOwnerID: 0, NewOwnerID: 2, IsCapital: false, IsConquest: true, City: { Name: 'Lyon' },
      });
      const ids = [fall, move, 'we-capture-capital', 'city-capture-involving-us'];
      const paired = await check(ids, evidence({
        cities: [city(100, 0, 19, 2, 'Tours')], events: [ownCapitalLoss, relocation, capitalConquest, cityLoss],
      }));
      expect(fired(paired, fall)).toMatchObject([{
        subject: 'event/30', tier: 'crisis', urgent: true,
        sources: expect.arrayContaining([ownCapitalLoss.source]),
        expressions: expect.arrayContaining([expect.objectContaining({ field: 'values.place', value: 'Orléans' })]),
      }]);
      expect(fired(paired, move)).toMatchObject([{
        subject: 'event/31', tier: 'notable', urgent: false,
        sources: expect.arrayContaining([relocation.source]),
        expressions: expect.arrayContaining([expect.objectContaining({ field: 'values.newCapital', value: 'Tours' })]),
      }]);
      expect(fired(paired, fall)[0].sources).not.toContainEqual(relocation.source);
      expect(fired(paired, move)[0].sources).not.toContainEqual(ownCapitalLoss.source);
      expect(paired.status).toBe('published');
      if (paired.status === 'published') {
        const records = paired.state.issues[0]?.items ?? [];
        const fallRecord = records.find(item => item.ruleIds?.includes(fall));
        const moveRecord = records.find(item => item.ruleIds?.includes(move));
        expect(fallRecord?.templateIds).toEqual(['our-capital-falls-account']);
        expect(moveRecord?.templateIds).toEqual(['capital-moved-account']);
        const destination = expect.objectContaining({ target: { type: 'city', cityId: '100' } });
        expect(paired.issue.items.find(item => item.id === moveRecord?.id)?.body.flat()).toContainEqual(destination);
        expect(paired.issue.items.find(item => item.id === fallRecord?.id)?.body.flat()).not.toContainEqual(destination);
      }
      expect(fired(paired, 'we-capture-capital')).toMatchObject([{ subject: 'event/32' }]);
      expect(fired(paired, 'city-capture-involving-us')).toMatchObject([{ subject: 'event/33' }]);
    });

    it('should report capital moves independently of any capture and skip first capital assignments', async () => {
      const id = 'capital-moved';
      const capital = city(100, 0, 19, 2, 'Orléans');
      const firstCity = city(200, 2, 19, 4, 'Delhi');
      const events = [
        event('CapitalChanged', 51, 19, { PlayerID: 0, NewCapitalCityID: 100, OldCapitalCityID: 3, NewCapitalCityX: 2, NewCapitalCityY: 0 }),
        event('CapitalChanged', 52, 19, { PlayerID: 2, NewCapitalCityID: 200, OldCapitalCityID: -1, NewCapitalCityX: 4, NewCapitalCityY: 0 }),
        event('PlayerCityFounded', 53, 19, { PlayerID: 2, PlotX: 4, PlotY: 0 }),
      ];
      const result = await check([id, 'our-capital-falls'], evidence({ cities: [capital, firstCity], events }));
      expect(fired(result, 'our-capital-falls')).toEqual([]);
      expect(fired(result, id)).toMatchObject([
        { subject: 'event/51', tier: 'notable', urgent: false,
          expressions: expect.arrayContaining([
            expect.objectContaining({ field: 'values.newCapital', value: 'Orléans' }),
          ]) },
      ]);
      expect(candidate(result, id)).toBe(true);
    });

    it('should batch veteran promotions and real upgrades by turn and report only camps near home', async () => {
      const promotion = 'veteran-unit-promotion', upgrades = 'army-unit-upgrades', camp = 'barbarian-camp-founded-nearby';
      const events = [
        event('UnitPromoted', 61, 19, { PlayerID: 0, UnitLevel: 5 }),
        event('UnitPromoted', 62, 19, { PlayerID: 0, UnitLevel: 7 }),
        event('UnitPromoted', 63, 19, { PlayerID: 0, UnitLevel: 4 }),
        event('UnitPromoted', 64, 19, { PlayerID: 1, UnitLevel: 8 }),
        event('UnitUpgraded', 65, 19, { PlayerID: 0, NewUnit: 'Musketman' }),
        event('UnitConverted', 66, 19, { OldOwnerID: 0, NewOwnerID: 0, IsUpgrade: true, NewUnit: 'Frigate' }),
        event('UnitUpgraded', 67, 20, { PlayerID: 0, NewUnit: 'Frigate' }),
        event('UnitConverted', 68, 19, { OldOwnerID: 0, NewOwnerID: 0, IsUpgrade: false }),
        event('UnitUpgraded', 69, 19, { PlayerID: 1, NewUnit: 'Musketman' }),
        event('BarbariansCampFounded', 70, 19, { PlotX: 9, PlotY: 0 }),
        event('BarbariansCampFounded', 71, 19, { PlotX: 10, PlotY: 0 }),
        event('BarbariansCampFounded', 72, 19, {}),
      ];
      const ids = [promotion, upgrades, camp];
      const paris = city(101, 0, 18, 2, 'Paris');
      const result = await check(ids, evidence({ cities: [city(100, 0, 18, 0, 'Lyon'), paris], events }));
      expect(fired(result, promotion, true)).toMatchObject([{ key: 19, matches: [{ subject: 'event/61' }, { subject: 'event/62' }] }]);
      expect(fired(result, upgrades, true)).toMatchObject([
        { key: '0/19', matches: [{ subject: 'event/65' }, { subject: 'event/66' }] },
        { key: '0/20', matches: [{ subject: 'event/67' }] },
      ]);
      expect(fired(result, camp)).toMatchObject([{
        subject: 'event/70', sources: expect.arrayContaining([paris.source]),
      }]);
      expect(ids.filter(id => candidate(result, id))).toEqual(ids);
      const campId = result.state.issues[0]?.items.find(item => item.ruleIds?.includes(camp))?.id;
      const campReport = result.issue?.items.find(item => item.id === campId);
      expect(campReport?.headline).toContainEqual(expect.objectContaining({
        target: { type: 'city', cityId: '101' },
      }));
    });
  });

  describe('city-state events', () => {
    it('should report a city-state meeting once and keep welcome gifts without a matching meeting', async () => {
      const id = 'city-state-protection-buyouts-and-gifts';
      const meeting = event('TeamMeet', 75, 19, { CurrentTeamID: 111, OtherTeamID: 100 });
      const welcome = event('MinorGift', 76, 19, { MajorPlayerID: 0, MinorPlayerID: 11 });
      const ids = ['first-contact', id];
      const result = await check(ids, evidence({ events: [welcome, meeting] }));
      expect(candidate(result, 'first-contact')).toBe(true);
      expect(candidate(result, 'city-state-first-contact-gifts')).toBe(false);

      const unmatched = await check(ids, evidence({ events: [meeting, welcome,
        event('MinorGift', 77, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
        event('MinorGift', 78, 19, { MajorPlayerID: 1, MinorPlayerID: 11 }),
        event('MinorGift', 79, 20, { MajorPlayerID: 0, MinorPlayerID: 11 }),
      ] }));
      expect(fired(unmatched, id, true)).toMatchObject([
        { key: 'MinorGift/0/19', matches: [{ subject: 'event/77' }] },
        { key: 'MinorGift/1/19', matches: [{ subject: 'event/78' }] },
        { key: 'MinorGift/0/20', matches: [{ subject: 'event/79' }] },
      ]);
    });

    it('should rate a gift to a nearby city-state above a gift to a distant one', async () => {
      const id = 'city-state-protection-buyouts-and-gifts';
      /** Rate Brazil's gift to Geneva when Geneva's city lies the given number of tiles from Paris. */
      const gift = async (x: number) => {
        const result = await check([id], evidence({
          cities: [city(1, 0, 20, 0, 'Paris'), city(2, 10, 20, x, 'Geneva')],
          events: [event('PlayerGifted', 86, 20, { GivingPlayerID: 1, ReceivingPlayerID: 10, GoldAmount: 250 })],
        }));
        return fired(result, id, true)[0].importance!;
      };
      expect(await gift(4)).toBeGreaterThan(await gift(30));
    });

    it('combines the loss of an ally with its new patron and our withdrawal of protection', async () => {
      const ids = ['city-state-ally-lost', 'foreign-major-wins-city-state', 'city-state-protection-buyouts-and-gifts'];
      const result = await check(ids, evidence({ events: [
        event('SetAlly', 81, 19, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: -1 }),
        event('SetAlly', 82, 19, { MinorPlayerID: 10, OldAllyPlayerID: -1, NewAllyPlayerID: 1 }),
        event('PlayerRevoked', 83, 20, { MinorPlayerID: 10, MajorPlayerID: 0 }),
      ] }));
      expect(result.state.issues[0].items).toContainEqual(expect.objectContaining({ ruleIds: expect.arrayContaining(ids) }));
    });

    it('combines Congress decisions from the same sitting without absorbing an earlier vote', async () => {
      const ids = ['congress-resolution-passed', 'congress-resolution-defeated'];
      const sponsor = { ProposerPlayerID: 0, ProposerName: 'France' };
      const result = await check(ids, evidence({ events: [
        event('ResolutionResult', 81, 19, { ...sponsor, IsEnact: true, Passed: true, ResolutionType: 'World Fair' }),
        event('ResolutionResult', 82, 20, { ...sponsor, IsEnact: true, Passed: true, ResolutionType: 'Open Door' }),
        event('ResolutionResult', 83, 20, { ...sponsor, IsEnact: false, Passed: false, ResolutionType: 'Passport System' }),
      ] }));
      const reports = result.state.issues[0].items.filter(item => item.ruleIds?.some(rule => ids.includes(rule)));
      expect(reports).toHaveLength(2);
      const roundup = reports.find(item => item.templateIds.includes('congress-results-account'));
      expect(roundup?.sources.filter(source => source.table === 'GameEvents').map(source => source.id).sort()).toEqual([82, 83]);
    });

    it('separates a withdrawn pledge from a standing one and keeps the other protector', async () => {
      const id = 'city-state-protection-buyouts-and-gifts';
      const result = await check([id], evidence({ events: [
        event('PlayerProtected', 81, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
        event('PlayerProtected', 82, 19, { MajorPlayerID: 1, MinorPlayerID: 10 }),
        event('PlayerRevoked', 83, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
        event('PlayerRevoked', 84, 19, { MajorPlayerID: 0, MinorPlayerID: 11 }),
      ] }));
      expect(fired(result, id, true).map(group => group.key)).toEqual(expect.arrayContaining([
        'PlayerProtected/1/19', 'PlayerRevoked/0/19/reversed', 'PlayerRevoked/0/19',
      ]));
      expect(fired(result, id, true)).toHaveLength(3);
      expect(candidate(result, 'city-state-protection-reversal')).toBe(true);
    });

    it('should batch like actions for each known major and keep an unmet city-state anonymous', async () => {
      const id = 'city-state-protection-buyouts-and-gifts';
      const events = [
        event('PlayerProtected', 81, 19, { MajorPlayerID: 0, MinorPlayerID: 10 }),
        event('PlayerProtected', 82, 19, { MajorPlayerID: 0, MinorPlayerID: 11 }),
        event('PlayerRevoked', 83, 19, { MajorPlayerID: 1, MinorPlayerID: 10, PledgeNowBroken: true }),
        event('PlayerBoughtOut', 84, 20, { BuyingPlayerID: 1, MinorPlayerID: 11 }),
        event('MinorGift', 85, 19, { MajorPlayerID: 0, MinorPlayerID: 11 }),
        event('PlayerGifted', 86, 20, { GivingPlayerID: 0, ReceivingPlayerID: 10, GoldAmount: 250 }),
        event('PlayerGifted', 87, 20, { GivingPlayerID: 0, ReceivingPlayerID: newspaperAnonymousSubject }),
        event('PlayerProtected', 88, 19, { MajorPlayerID: newspaperAnonymousSubject, MinorPlayerID: 10 }),
        event('PlayerProtected', 89, 19, { MajorPlayerID: 0, MinorPlayerID: 1 }),
        event('MinorGift', 90, 19, { MajorPlayerID: newspaperAnonymousSubject, MinorPlayerID: 10 }),
        event('PlayerGifted', 91, 20, { GivingPlayerID: 1, ReceivingPlayerID: newspaperAnonymousSubject }),
        event('PlayerGifted', 92, 20, { GivingPlayerID: 0, ReceivingPlayerID: newspaperAnonymousSubject }),
        event('PlayerGifted', 93, 20, { GivingPlayerID: 2, ReceivingPlayerID: newspaperAnonymousSubject }),
        event('PlayerGifted', 94, 20, { GivingPlayerID: 2, ReceivingPlayerID: newspaperAnonymousSubject }),
      ];
      const result = await check([id], evidence({ events }));
      const groups = fired(result, id, true);
      expect(groups).toMatchObject([
        { key: 'PlayerProtected/0/19', matches: [{ subject: 'event/81' }, { subject: 'event/82' }] },
        { key: 'PlayerRevoked/1/19', matches: [{ subject: 'event/83' }] },
        { key: 'MinorGift/0/19', matches: [{ subject: 'event/85' }] },
        { key: 'PlayerBoughtOut/1/20', tier: 'major', matches: [{ subject: 'event/84' }] },
        { key: 'PlayerGifted/0/20', matches: [{ subject: 'event/86' }, { subject: 'event/87' }, { subject: 'event/92' }] },
        { key: 'PlayerGifted/1/20', matches: [{ subject: 'event/91' }] },
        { key: 'PlayerGifted/2/20', matches: [{ subject: 'event/93' }, { subject: 'event/94' }] },
      ]);
      expect(groups.filter(group => String(group.key).startsWith('PlayerGifted/')).map(group =>
        group.expressions.find(entry => entry.field === 'group.values.cityStates')?.value)).toEqual([
        'Geneva and 2 unnamed city-states', 'an unnamed city-state', '2 unnamed city-states',
      ]);
      for (const account of ['city-state-protection-pledged', 'city-state-protection-revoked', 'city-state-buyout',
        'city-state-first-contact-gifts', 'gifts-to-city-states']) expect(candidate(result, account)).toBe(true);
    });
  });
});
