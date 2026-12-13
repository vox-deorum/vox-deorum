import { describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { triggerRepeatStateSchema, triggerRuleAuditSchema, type TriggerRuleAudit } from '../../../../../src/newspaper/contracts/triggers.js';
import type { EditorialConstants } from '../../../../../src/newspaper/editorial/config/constants.js';
import { prepareTriggerExpressions } from '../../../../../src/newspaper/editorial/config/expressions.js';
import { getEditorialExpressions } from '../../../../../src/newspaper/editorial/config/load.js';
import type { EditorialTriggerRule } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { evaluateTriggerRules, ruleHistoryTurns } from '../../../../../src/newspaper/editorial/rules/evaluate.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { cityRow, gameEvent } from '../../../../helpers/newspaper-editorial.js';

const constants: EditorialConstants = {
  distances: { neighboring: 7 }, tiers: { filler: 30, notable: 60 }, weights: {}, stakes: {},
  spans: { recent: 5, long: 40 }, sizes: {}, shares: {}, types: { settlers: ['Settler', 'Pioneer'] },
  shortcuts: { city: { neighbor: 'city.foreign && city.distance.own <= neighboring' } },
};

const annexationId = 'neighbor-puppet-annexed';
const settlerId = 'settler-departure';

/** Exercise the two example entries as loaded from the shipped catalogue. */
async function runExamples(model: ReturnType<typeof facts>) {
  const config = await stockEditorialConfig();
  const rules = config.triggers.filter(rule => rule.id === annexationId || rule.id === settlerId);
  const compiled = await getEditorialExpressions(config);
  return evaluateTriggerRules({ rules, compiled, constants: config.constants, facts: model, speedMultiplier: 1 });
}

/** Read one rule's audit record by its ID. */
function ruleAudit(audit: readonly TriggerRuleAudit[], id: string) {
  return audit.find(entry => entry.rule === id)!;
}

/** Read the audited result for one subject of a rule. */
function audited(audit: readonly TriggerRuleAudit[], id: string, subject: string) {
  return ruleAudit(audit, id).subjects.find(entry => entry.subject === subject)!;
}

/** Build usable public facts at the cutoff, with a longer recorded history than the reporting period. */
function facts({ cities = [], history = cities, events = [], turn = 20, previous = 18 }: {
  cities?: NewspaperSnapshot[]; history?: NewspaperSnapshot[]; events?: NewspaperEvent[];
  turn?: number; previous?: number;
} = {}) {
  const players: NewspaperSnapshot[] = [0, 1, 2].map(id => ({
    subjectID: id, source: { table: 'PlayerSummaries', id: id + 100, turn: 0, createdAt: 0 }, values: {},
  }));
  const evidence: NewspaperEvidence = {
    request: { receiverPlayerID: 0, previousCheckTurn: previous, cutoffTurn: turn, historyFromTurn: -1 },
    cities, players, events: events.filter(({ source }) => source.turn > previous),
    comparisons: { cities: [], players: [] },
    history: { fromTurn: -1, snapshots: { cities: history, players }, baseline: { cities: [], players: [] },
      events, gaps: [] },
  };
  return buildNewspaperFacts(evidence, { mapWidth: 64, mapHeight: 32, mapWrapX: true,
    playerIdentities: { 0: { name: 'Home', major: true }, 1: { name: 'Portland', major: true },
      2: { name: 'Rival', major: false } } });
}

/** Compile once and share the prepared catalogue between checks. */
async function prepare(rules: EditorialTriggerRule[], speedMultiplier = 1) {
  const compiled = await prepareTriggerExpressions(rules, constants);
  return (model: ReturnType<typeof facts>, repeatState?: Awaited<ReturnType<typeof evaluateTriggerRules>>['repeatState'],
    identitySeed?: string) =>
    evaluateTriggerRules({ rules, compiled, constants, facts: model, speedMultiplier, repeatState, identitySeed });
}

/** Produce examples with controlled visibility and recorded history. */
function examples(status: 'positive' | 'false' | 'hidden') {
  const homeBefore = cityRow(10, 15, 10, 0, 'Home', { Population: 8 });
  const home = cityRow(10, 20, 10, 0, 'Home', { Population: 6, ...(status === 'hidden' ? {} : { FoodPerTurn: status === 'false' ? 0 : 2 }) });
  const portBefore = cityRow(20, 15, 14, 1, 'Port', { IsPuppet: true });
  const port = cityRow(20, 20, 14, status === 'false' ? 2 : 1, 'Port', { IsPuppet: false, IsOccupied: true });
  const settlerTrained = gameEvent(200, 'CityTrained', 17, { PlayerID: 0, CityID: 10, CityX: 10, CityY: 2, Unit: 'Pioneer' });
  const model = facts({ cities: [port, home], history: [homeBefore, home, ...(status === 'hidden' ? [] : [portBefore]), port],
    events: [settlerTrained] });
  return { model, sources: { homeBefore, home, portBefore, port, settlerTrained } };
}

describe('newspaper trigger rules', () => {
  describe('stock example rules', () => {
    it('should fire both rules from visible facts and cite the rows behind each match', async () => {
      const { model, sources } = examples('positive');
      const result = await runExamples(model);
      expect(result.developments).toMatchObject([
        { definitionId: annexationId, subject: 'city/20', values: { distance: 4 }, urgent: false },
        { definitionId: settlerId, subject: 'city/10', values: { lost: 2 }, urgent: false },
      ]);
      const cited = (index: number) => result.developments[index].sources;
      expect(cited(0)).toEqual(expect.arrayContaining([sources.home.source, sources.portBefore.source, sources.port.source]));
      expect(cited(1)).toEqual(expect.arrayContaining([sources.homeBefore.source, sources.home.source, sources.settlerTrained.source]));
      expect(audited(result.audit, annexationId, 'city/10').outcome).toBe('false');
      expect(audited(result.audit, annexationId, 'city/20').outcome).toBe('fired');
      expect(audited(result.audit, settlerId, 'city/10').outcome).toBe('fired');
      expect(audited(result.audit, settlerId, 'city/20').outcome).toBe('false');
    });

    // The annexation rule reads its earlier snapshot with get, so a first sighting is false rather than hidden.
    it.each([
      ['false', 'false', 4, undefined], ['hidden', 'false', 2, 'city.foodPerTurn'],
    ] as const)('should stop each rule when a predicate is %s', async (status, portOutcome, portIndex, homeHidden) => {
      const result = await runExamples(examples(status).model);
      expect(result.developments).toEqual([]);
      expect(audited(result.audit, annexationId, 'city/20')).toMatchObject({ outcome: portOutcome, failedWhen: portIndex });
      const home = audited(result.audit, settlerId, 'city/10');
      expect(home).toMatchObject({ outcome: status, failedWhen: 3 });
      // A hidden read is audited with the name of the field that was not readable.
      expect(home.expressions.find(expression => expression.hidden)?.hidden).toBe(homeHidden);
    });
  });

  describe('windows and repeat state', () => {
    it('should use the reporting period for event subjects and the configured horizon for globals', async () => {
      const rule: EditorialTriggerRule = { id: 'events', subject: 'event', tier: 'filler', event: ['GreatPersonExpended'],
        window: 45, when: 'true', values: { eventTurn: 'event.turn', observed: 'events.length' }, tags: [] };
      const run = await prepare([rule,
        { id: 'pair', subject: 'pair', tier: 'filler', when: 'true', tags: [] },
        { id: 'incident', subject: 'incident', tier: 'filler', when: 'true', tags: [] },
      ], 2);
      const input = facts({ events: [
        gameEvent(204, 'GreatPersonExpended', 20, {}),
        gameEvent(202, 'GreatPersonExpended', 18, {}),
        gameEvent(201, 'GreatPersonExpended', 16, {}),
        gameEvent(203, 'CityTrained', 19, {}),
      ] });
      const result = await run(input);
      expect(ruleHistoryTurns([rule, { ...rule, window: 90, enabled: false }], constants, 2)).toBe(90);
      expect(result.audit.map(record => record.subjectCount)).toEqual([1, 0, 0]);
      expect(result.developments).toMatchObject([{ subject: 'event/204', values: { eventTurn: 20, observed: 4 } }]);
      expect(result.repeatState).toEqual({});
    });

    it('should distinguish groups of new events with the same key without keeping per-event repeat memory', async () => {
      const run = await prepare([{ id: 'training', subject: 'event', tier: 'filler', event: 'CityTrained',
        when: 'true', group: { by: '"training"' }, tags: [] }]);
      const old = [gameEvent(301, 'CityTrained', 19, {}), gameEvent(302, 'CityTrained', 20, {})];
      const first = await run(facts({ events: old }));
      const second = await run(facts({ turn: 22, previous: 20, events: [
        ...old, gameEvent(303, 'CityTrained', 21, {}), gameEvent(304, 'CityTrained', 22, {}),
      ] }), first.repeatState);
      expect(first.developments[0].subject).toBe(second.developments[0].subject);
      expect(first.developments[0].fingerprint).not.toBe(second.developments[0].fingerprint);
      expect(second.developments[0].seriesKeys).toEqual(['event/303', 'event/304'].map(subject => JSON.stringify(['training', subject])));
      expect(second.repeatState).toEqual({});
    });
    it('should keep repeated coverage of the same rule in a series separate from other rules on that subject', async () => {
      const run = await prepare([
        { id: 'trade', subject: 'world', tier: 'filler', when: 'true', repeat: 2, tags: [] },
        { id: 'politics', subject: 'world', tier: 'filler', when: 'true', repeat: 2, tags: [] },
      ]);
      const first = await run(facts());
      const next = await run(facts({ turn: 22, previous: 20 }), first.repeatState);
      expect(first.developments.map(development => development.subject)).toEqual(['world', 'world']);
      expect(first.developments[0].seriesKeys).not.toEqual(first.developments[1].seriesKeys);
      expect(next.developments.map(development => development.seriesKeys))
        .toEqual(first.developments.map(development => development.seriesKeys));
      expect(next.developments[0].fingerprint).not.toBe(first.developments[0].fingerprint);
    });
    it('should remember once, rearm after false, and measure a cooldown in scaled turns after restore', async () => {
      const run = await prepare([
        { id: 'once', subject: 'world', tier: 'filler', when: 'turn !== 21', repeat: 'once', tags: [] },
        { id: 'rearm', subject: 'world', tier: 'filler', when: 'turn !== 21', tags: [] },
        { id: 'span', subject: 'world', tier: 'filler', when: 'true', repeat: 'recent', tags: [] },
      ], 2);
      const t20 = await run(facts());
      expect(t20.developments.map(d => d.definitionId)).toEqual(['once', 'rearm', 'span']);
      const restored = triggerRepeatStateSchema.parse(JSON.parse(JSON.stringify(t20.repeatState)));
      const t21 = await run(facts({ turn: 21 }), restored);
      expect(t21.developments).toEqual([]);
      const t29 = await run(facts({ turn: 29 }), t21.repeatState);
      expect(t29.developments.map(d => d.definitionId)).toEqual(['rearm']);
      const t30 = await run(facts({ turn: 30 }), t29.repeatState);
      expect(t30.developments.map(d => d.definitionId)).toEqual(['span']);
      expect(restored).toEqual(t20.repeatState);
    });
  });

  describe('chance', () => {
    it('should skip only eligible subjects and groups without spending their repeat memory', async () => {
      const rejected: EditorialTriggerRule = {
        id: 'rejected', subject: 'world', tier: 'filler', when: 'true', chance: 0, tags: [],
        values: { broken: 'unknownValue()' },
      };
      const group: EditorialTriggerRule = {
        id: 'group', subject: 'city', tier: 'filler', when: 'true', chance: 0, tags: [],
        group: { by: 'city.population > 1 ? "large" : "small"' }, adjust: 'unknownValue()',
      };
      const rules = [
        rejected, { ...rejected, id: 'repeated' }, { ...rejected, id: 'false', when: 'false' },
        { ...rejected, id: 'certain', chance: 1, values: {} }, group,
      ];
      const run = await prepare(rules);
      const result = await run(facts({ cities: [
        cityRow(1, 20, 0, 0, 'Town', { Population: 3 }),
        cityRow(2, 20, 0, 0, 'Town', { Population: 2 }),
        cityRow(3, 20, 0, 0, 'Town', { Population: 1 }),
      ] }), { '["repeated","world"]': { lastTurn: 19, armed: false } }, 'campaign/receiver/0/20');
      expect(['rejected', 'repeated', 'false', 'certain'].map(id => audited(result.audit, id, 'world').outcome))
        .toEqual(['chance', 'repeat', 'false', 'fired']);
      // The failed draw comes before the values, so the broken value is never evaluated.
      expect(audited(result.audit, 'rejected', 'world').expressions.map(({ field }) => field)).toEqual(['when']);
      expect(ruleAudit(result.audit, 'group').groups).toMatchObject([
        { key: 'large', outcome: 'chance', expressions: [] },
        { key: 'small', outcome: 'too-small', expressions: [] },
      ]);
      expect(result.developments.map(({ definitionId }) => definitionId)).toEqual(['certain']);
      expect(Object.keys(result.repeatState).sort()).toEqual(['["certain","world"]', '["repeated","world"]']);
      expect(triggerRuleAuditSchema.array().parse(result.audit)).toEqual(result.audit);
    });

    it('should keep subject and group results stable when the catalogue and group membership change', async () => {
      const grouped: EditorialTriggerRule = {
        id: 'grouped', subject: 'city', tier: 'filler', when: 'true', chance: 0.5,
        group: { by: '"area"' }, tags: [],
      };
      const subject: EditorialTriggerRule = {
        id: 'subject', subject: 'city', tier: 'filler', when: 'true', chance: 0.5, tags: [],
      };
      const run = await prepare([grouped, subject]);
      const revised = await prepare([{ ...subject, id: 'other' }, subject, grouped]);
      const cities = [cityRow(3, 20, 0, 0, 'Town'), cityRow(2, 20, 0, 0, 'Town')];
      const outcomes = new Set<string>();
      for (const seed of ['west', 'east', 'north', 'south', 'centre', 'coast']) {
        const original = await run(facts({ cities }), {}, seed);
        const changed = await revised(facts({ cities: [...cities, cityRow(1, 20, 0, 0, 'Town')] }), {}, seed);
        const outcome = ruleAudit(original.audit, 'grouped').groups[0].outcome;
        outcomes.add(outcome);
        expect(ruleAudit(changed.audit, 'grouped').groups[0].outcome).toBe(outcome);
        for (const { subject, outcome: status } of ruleAudit(original.audit, 'subject').subjects)
          expect(audited(changed.audit, 'subject', subject).outcome).toBe(status);
      }
      expect(outcomes).toEqual(new Set(['chance', 'fired']));
    });
  });

  describe('derived values and groups', () => {
    it('should give groups of different subject kinds separate identities even when their keys match', async () => {
      const run = await prepare([
        { id: 'towns', subject: 'city', tier: 'filler', when: 'true', group: { by: '"border"', min: 1 }, tags: [] },
        { id: 'states', subject: 'player', tier: 'filler', when: 'true', group: { by: '"border"', min: 1 }, tags: [] },
      ]);
      const result = await run(facts({ cities: [cityRow(1, 20, 0, 0, 'Town', { Population: 4 })] }));
      expect(result.developments.map(({ subject }) => subject)).toEqual(['group/city/"border"', 'group/player/"border"']);
      expect(result.audit.map(({ groups }) => groups[0].subject))
        .toEqual(result.developments.map(({ subject }) => subject));
    });

    it('should bind scalar values in order, clamp importance, and apply group ratings only above the minimum', async () => {
      const rule: EditorialTriggerRule = { id: 'religion', subject: 'city', tier: 'filler', when: 'city.majorityReligion',
        values: {
          population: 'city.population', doubled: 'population * 2',
          partial: 'population === 7 ? undefined : "visible"', count: '99', key: '"member key"',
        },
        group: { by: 'doubled === 2 ? "singleton" : city.majorityReligion' },
        adjust: ['matches[0].values.doubled * 100', 'count'],
        urgent: 'key === "Buddhism" && count === 2 && typeof city === "undefined"', tags: [] };
      const cities = [
        cityRow(3, 20, 0, 0, 'Town', { MajorityReligion: 'Buddhism', Population: 1 }),
        cityRow(2, 20, 0, 0, 'Town', { MajorityReligion: 'Buddhism', Population: 7 }),
        cityRow(1, 20, 0, 0, 'Town', { MajorityReligion: 'Buddhism', Population: 4 }),
      ];
      const run = await prepare([rule]);
      const result = await run(facts({ cities }));
      expect(result.developments).toMatchObject([{
        subject: 'group/city/"Buddhism"',
        seriesKeys: ['city/1', 'city/2'].map(subject => JSON.stringify(['religion', subject])), importance: 100, urgent: true,
        values: { count: 2, key: 'Buddhism', matches: [
          { subject: 'city/1', values: { population: 4, doubled: 8, partial: 'visible', count: 99, key: 'member key' } },
          { subject: 'city/2', values: { population: 7, doubled: 14, count: 99, key: 'member key' } },
        ] },
      }]);
      expect(result.developments[0].values).not.toHaveProperty('partial');
      expect(result.developments[0].sources).toEqual([cities[2].source, cities[1].source]);
      expect(result.audit[0].groups).toMatchObject([
        { subject: 'group/city/"Buddhism"', outcome: 'fired', importance: 100, urgent: true },
        { subject: 'group/city/"singleton"', outcome: 'too-small' },
      ]);
      expect(result.audit[0].groups[1].expressions).toEqual([]);
      expect(Object.keys(result.repeatState)).toHaveLength(2);
    });

    it('should evaluate group values once per group, before its rating, and print them', async () => {
      const run = await prepare([
        { id: 'sizes', subject: 'city', tier: 'filler', when: 'true', values: { size: 'city.population' },
          group: { by: '"all"', values: { total: 'matches.reduce((sum, m) => sum + m.values.size, 0)', label: 'count + " towns"' } },
          adjust: 'total', tags: [] },
        { id: 'broken', subject: 'city', tier: 'filler', when: 'true',
          group: { by: '"all"', values: { missing: 'unknownValue()' } }, tags: [] },
      ]);
      const result = await run(facts({ cities: [cityRow(1, 20, 0, 0, 'Town', { Population: 4 }), cityRow(2, 20, 0, 0, 'Town', { Population: 3 })] }));
      expect(result.developments).toMatchObject([{
        definitionId: 'sizes', importance: constants.tiers.filler + 7, values: { total: 7, label: '2 towns', count: 2 },
      }]);
      expect(ruleAudit(result.audit, 'broken').groups[0].outcome).toBe('error');
    });

    it('should add usable points to the tier base while auditing hidden and failed adjustments', async () => {
      const rule: EditorialTriggerRule = {
        id: 'dispatch', subject: 'world', tier: 'turn > 10 ? notable : filler', when: 'true',
        adjust: ['turn / 4', 'game.mapWidth', 'unknownPoints()', 'Infinity', '-2'], tags: [],
      };
      const run = await prepare([rule]);
      const result = await run(facts());
      const base = constants.tiers.notable;
      expect(result.developments).toMatchObject([{ definitionId: 'dispatch', tier: 'notable', importance: base + 3 }]);
      // turn / 4 adds 5 and -2 subtracts 2; the hidden, failed and infinite entries add nothing and are audited.
      const { adjustments = [] } = audited(result.audit, 'dispatch', 'world');
      const unusable = adjustments.filter(entry => entry.hidden || entry.error);
      expect(unusable.map(entry => entry.points)).toEqual([0, 0, 0]);
      expect(unusable.map(entry => entry.hidden).filter(Boolean)).toEqual(['game.mapWidth']);
    });

    it('should stop at execution failures without evaluating later fields or exposing map metadata', async () => {
      const run = await prepare([
        { id: 'invalid', subject: 'world', tier: 'turn > 0 ? "unknownTier" : "filler"', when: 'true', tags: [] },
        { id: 'broken', subject: 'world', tier: 'unknownFunction()', when: 'true', urgent: 'game.mapWidth > 0', tags: [] },
        { id: 'secret', subject: 'world', tier: 'filler', when: ['game.mapWidth', 'game.mapWrapX'], tags: [] },
        { id: 'safe', subject: 'world', tier: 'filler', when: 'typeof mapWidth === "undefined" && !game.knows("mapWrapX")',
          adjust: '-50', urgent: '"yes"', tags: [] },
      ]);
      const result = await run(facts());
      expect(result.developments).toMatchObject([{ definitionId: 'safe', importance: 0, urgent: true }]);
      const invalid = audited(result.audit, 'invalid', 'world');
      expect(invalid.outcome).toBe('error');
      expect(invalid.expressions.find(({ field }) => field === 'tier')?.error).toContain('unknownTier');
      expect(audited(result.audit, 'broken', 'world').expressions.map(expression => expression.field)).toEqual(['when', 'tier']);
      expect(audited(result.audit, 'secret', 'world')).toMatchObject({ outcome: 'hidden', failedWhen: 0,
        expressions: [{ hidden: 'game.mapWidth' }] });
    });
  });
});
