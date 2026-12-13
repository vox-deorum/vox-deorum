import { describe, expect, it } from 'vitest';
import type { NewspaperSnapshot } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { prepareTriggerExpressions } from '../../../../src/newspaper/editorial/config/expressions.js';
import { getEditorialExpressions, parseEditorialConfig } from '../../../../src/newspaper/editorial/config/load.js';
import { evaluateTriggerRules } from '../../../../src/newspaper/editorial/rules/evaluate.js';
import {
  compileEditorialExpressions,
  type ExpressionBatch,
} from '../../../../src/newspaper/editorial/shared/expressions.js';
import { cityRow, editorialEvidence, gameEvent } from '../../../helpers/newspaper-editorial.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

const runaway = {
  rule: 'growth',
  field: 'values.population',
  source: 'stalled ? (() => { while (true) {} })() : game.maxTurns',
};

/** Build a fact model to exercise the live bindings path, with optional player rows. */
function facts(players: NewspaperSnapshot[] = []) {
  return buildNewspaperFacts({
    request: { receiverPlayerID: 0, previousCheckTurn: 4, cutoffTurn: 5 },
    cities: [], players, events: [], comparisons: { cities: [], players: [] },
  }, { maxTurns: 300 });
}

/** Vary comparisons over present and past snapshots, distance, trade and lists of events. */
function representativeExpression(index: number): string {
  const threshold = Math.floor(index / 5);
  switch (index % 5) {
    case 0:
      return `city.own && city.population - city.before.population > ${threshold}`;
    case 1:
      return `city.distance.own <= ${threshold} && city.before.isPuppet && city.isOccupied`;
    case 2:
      return `city.population >= ${threshold} && city.trained.some(t => settlers.includes(t.unit))`;
    case 3:
      return `city.history.filter(s => s.foodPerTurn > ${threshold}).length >= 3`;
    default:
      return `city.owner.id !== self.id && city.owner.netTradeGold > ${threshold}`;
  }
}

/** Supply 100 cities with player, distance, training, and comparison facts. */
function representativeBatch(): ExpressionBatch {
  const subjects = Array.from({ length: 100 }, (_, id) => ({
    city: {
      id,
      name: `City ${id}`,
      own: id % 6 === 0,
      population: 8 + (id % 15),
      isOccupied: id % 7 === 0,
      distance: { own: id % 11, capital: id % 20 },
      owner: { id: id % 6, name: `Player ${id % 6}`, netTradeGold: id % 25 },
      before: { population: 6 + (id % 15), isPuppet: id % 5 === 0 },
      history: Array.from({ length: 5 }, (_, offset) => ({
        turn: 125 - offset,
        population: 8 + (id % 15) - offset,
        foodPerTurn: 5 + (id % 30) - offset,
      })),
      trained: [{ unit: id % 3 === 0 ? 'Pioneer' : 'Warrior' }, { unit: 'Catapult' }],
    },
  }));
  return {
    globals: { self: { id: 0 }, settlers: ['Settler', 'Pioneer', 'Colonist'] },
    groups: [{ expressions: Array.from({ length: 200 }, (_, index) => index), subjects }],
  };
}

describe('newspaper expressions', () => {
  describe('catalogue preparation', () => {
    it('should reject duplicate rule IDs before assigning expression slots', async () => {
      await expect(
        prepareTriggerExpressions([
          { id: 'settler-departure', tier: 'filler', when: 'city.own' },
          { id: 'settler-departure', tier: 'filler', when: 'city.population > 10' },
        ])
      ).rejects.toThrow('settler-departure');
    });

    it.each([
      ['when[1]', { when: ['city.own', 'city.'] }, 'city.'],
      ['values.lost', { values: { lost: 'city.population -' } }, 'city.population -'],
      ['tier', { tier: 'count >' }, 'count >'],
      ['tier', { tier: 'routine); 1; (routine' }, 'routine); 1; (routine'],
      ['adjust[1]', { adjust: ['3', '25; 50'] as string[] }, '25; 50'],
      ['urgent', { urgent: 'true) || (false' }, 'true) || (false'],
      ['group.by', { group: { by: ')' } }, ')'],
    ] as const)(
      'should report the rule, field and source for invalid %s',
      async (field, change, source) => {
        const error = prepareTriggerExpressions([
          { id: 'settler-departure', tier: 'filler', when: 'city.own', ...change },
        ]);
        await expect(error).rejects.toThrow('settler-departure');
        await expect(error).rejects.toThrow(field);
        await expect(error).rejects.toThrow(source);
      }
    );

    it('should prepare a rule once and evaluate it on the facts each check supplies', async () => {
      const stock = await stockEditorialConfig();
      const config = await parseEditorialConfig({
        ...stock, templates: [],
        triggers: [{
          id: 'pioneer-departure', subject: 'city',
          tier: "lost > 1 ? 'notable' : 'filler'",
          when: ['city.own', "city.trained.some(event => event.unit === 'Pioneer')"],
          values: { lost: 'city.before.population - city.population' },
          adjust: '10 * lost',
          urgent: 'lost > 1',
        }],
      });
      const compiled = await getEditorialExpressions(config);
      /** Evaluate the prepared rule for Tours, which trained a Pioneer and now has 7 residents. */
      async function departure(before: number) {
        const evidence = editorialEvidence({
          cities: [cityRow(10, 10, 1, 0, 'Tours', { Population: 7 })],
          before: [cityRow(10, 5, 1, 0, 'Tours', { Population: before })],
          events: [gameEvent(1, 'CityTrained', 8, { PlayerID: 0, CityID: 10, CityX: 1, CityY: 2, Unit: 'Pioneer' })],
        });
        const { developments } = await evaluateTriggerRules({
          rules: config.triggers, compiled, facts: buildNewspaperFacts(evidence), constants: config.constants, speedMultiplier: 1,
        });
        return developments;
      }
      expect(await departure(9)).toEqual([
        expect.objectContaining({ subject: 'city/10', tier: 'notable', urgent: true, values: expect.objectContaining({ lost: 2 }) }),
      ]);
      expect(await departure(8)).toEqual([
        expect.objectContaining({ subject: 'city/10', tier: 'filler', urgent: false, values: expect.objectContaining({ lost: 1 }) }),
      ]);
    });

    it('should compile shortcuts for future fact subjects and report the name and source of invalid syntax', async () => {
      await expect(compileEditorialExpressions([], {
        shortcuts: { pair: { foreignWar: 'pair.atWar &&' } },
      })).rejects.toThrow(/shortcuts\.pair\.foreignWar.*pair\.atWar &&/);
    });
  });

  describe('batched evaluation', () => {
    it('should evaluate 200 expressions for 100 subjects in one batch', async () => {
      const batch = representativeBatch();
      const runner = await compileEditorialExpressions(batch.groups[0].expressions.map((index) => ({
        rule: `sample-${index}`, field: 'when', source: representativeExpression(index),
      })));
      const [cities] = await runner.evaluate(batch);
      expect(cities).toHaveLength(100);
      expect(cities.every((city) => city.length === 200 && city.every((item) => 'value' in item))).toBe(true);
      expect(cities[0].slice(0, 5)).toEqual([
        { value: true }, { value: true }, { value: true }, { value: true }, { value: false },
      ]);
      expect(cities[1].slice(0, 5)).toEqual([
        { value: false }, { value: false }, { value: false }, { value: true }, { value: true },
      ]);
    });

    it('should expose the scaled constants as readonly bindings even without a fact model', async () => {
      const runner = await compileEditorialExpressions([
        { rule: 'departure', field: 'when', source: 'recent = 99' },
        { rule: 'departure', field: 'when', source: 'settlers.push("Warrior")' },
        { rule: 'departure', field: 'when', source: 'recent === 5 && settlers.includes(unit)' },
      ]);
      const [[[assignment, mutation, match]]] = await runner.evaluate({
        constants: { recent: 5, settlers: ['Pioneer'] },
        globals: { recent: 15 },
        groups: [{ expressions: [0, 1, 2], subjects: [{ unit: 'Pioneer', settlers: [] }] }],
      });
      expect(assignment).toHaveProperty('error.source');
      expect(mutation).toHaveProperty('error.source');
      expect(match).toEqual({ value: true });
    });

    it('should keep a mutation of nested constants from leaking across fact batches', async () => {
      const settlers = ['Pioneer'];
      const constants = { rules: { settlers } };
      const runner = await compileEditorialExpressions([
        { rule: 'departure', field: 'values.mutation', source: 'rules.settlers.push("Warrior")' },
        { rule: 'departure', field: 'values.count', source: 'rules.settlers.length' },
      ]);
      const batch = { facts: facts(), constants };
      const [[[mutation]]] = await runner.evaluate({
        ...batch, groups: [{ expressions: [0], subjects: [{}] }],
      });
      expect(mutation).toHaveProperty('error.source');
      await expect(runner.evaluate({
        ...batch, groups: [{ expressions: [1], subjects: [{}] }],
      })).resolves.toEqual([[[{ value: 1 }]]]);
      expect(settlers).toEqual(['Pioneer']);
    });

    it('should test readability with knows and get and hide a direct read of a missing fact, also inside a callback', async () => {
      const sources = [
        'count',
        "self.knows('gold')",
        "self.knows('happinessPercentage')",
        "self.get('happinessPercentage') ?? -1",
        'self.happinessPercentage > 50',
        '[1, 2].some(() => self.happinessPercentage > 50)',
      ];
      const runner = await compileEditorialExpressions(
        sources.map((source, index) => ({ rule: 'mood', field: `when[${index}]`, source }))
      );
      const player = { subjectID: 0, values: { Gold: 20 }, source: { table: 'PlayerSummaries' as const, id: 1, turn: 5, createdAt: 5 } };
      const [[results]] = await runner.evaluate({
        facts: facts([player]),
        globals: { count: 4 },
        // An undefined local leaves the check-wide value visible.
        groups: [{ expressions: [0, 1, 2, 3, 4, 5], subjects: [{ count: undefined }] }],
      });
      expect(results).toMatchObject([
        { value: 4 },
        { value: true },
        { value: false },
        { value: -1 },
        { error: { source: sources[4], hidden: expect.stringContaining('happinessPercentage') } },
        { error: { source: sources[5], hidden: expect.stringContaining('happinessPercentage') } },
      ]);
    });

    it('should report a failed expression with its source and keep the other results, even for an accessor message', async () => {
      const missing = { rule: 'annexation', field: 'when[0]', source: 'city.before.isPuppet' };
      const unusual = {
        rule: 'annexation',
        field: 'values.note',
        source: `(() => {
          const error = new Error();
          Object.defineProperty(error, 'message', { get() { throw new Error('No message here'); } });
          throw error;
        })()`,
      };
      const ordinary = { rule: 'annexation', field: 'values.reason', source: '(() => { throw new Error(reason); })()' };
      const runner = await compileEditorialExpressions([
        missing,
        { rule: 'annexation', field: 'when[1]', source: 'city.isOccupied' },
        unusual,
        ordinary,
      ]);
      const reason = 'Population was not sampled';
      const results = await runner.evaluate({
        groups: [
          {
            expressions: [0, 1, 2, 3],
            subjects: [
              { city: { before: null, isOccupied: false }, reason },
              { city: { before: { isPuppet: true }, isOccupied: true }, reason },
            ],
          },
        ],
      });
      const failures = [{ error: { ...unusual, message: expect.any(String) } }, { error: { ...ordinary, message: reason } }];
      expect(results).toEqual([
        [
          [{ error: { ...missing, message: expect.any(String) } }, { value: false }, ...failures],
          [{ value: true }, { value: true }, ...failures],
        ],
      ]);
    });

    it('should expose only the supplied facts and deterministic JavaScript operations', async () => {
      const sources = [
        'Object.isFrozen(globalThis) && [typeof Date, typeof Intl, typeof performance, typeof Math.random, typeof fetch, typeof require, ' +
          'typeof process, typeof WeakRef, typeof setTimeout, typeof queueMicrotask]' +
          '.every(type => type === "undefined")',
        'city.population = 99',
        'Math.abs = () => 99',
        'Math.abs(city.population - city.before.population)',
        'eval("42")',
        'Function("return 42")()',
      ];
      const runner = await compileEditorialExpressions(
        sources.map((source, index) => ({ rule: 'city-growth', field: `when[${index}]`, source }))
      );
      const batch: ExpressionBatch = {
        globals: { city: { population: 12, before: { population: 12 } } },
        groups: [
          {
            expressions: [0, 1, 2, 3, 4, 5],
            subjects: [{ city: { population: 4, before: { population: 6 } } }],
          },
        ],
      };
      const result = await runner.evaluate(batch);
      expect(result).toEqual([
        [
          [
            { value: true },
            { error: expect.objectContaining({ source: sources[1] }) },
            { error: expect.objectContaining({ source: sources[2] }) },
            { value: 2 },
            { error: expect.objectContaining({ source: sources[4] }) },
            { error: expect.objectContaining({ source: sources[5] }) },
          ],
        ],
      ]);
      expect(await runner.evaluate(batch)).toEqual(result);
    });

    it('should keep an expression from adding to shared iterator and generator prototypes', async () => {
      const prototypes = `[
        Object.getPrototypeOf([][Symbol.iterator]()),
        Object.getPrototypeOf(''[Symbol.iterator]()),
        Object.getPrototypeOf(new Map()[Symbol.iterator]()),
        Object.getPrototypeOf(new Set()[Symbol.iterator]()),
        Object.getPrototypeOf(''.matchAll(/./g)),
        Object.getPrototypeOf(Iterator.from([1]).map(value => value)),
        Object.getPrototypeOf(Iterator.from({ next: () => ({ done: true }) })),
        Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())),
        Object.getPrototypeOf(function* () {}),
      ]`;
      const runner = await compileEditorialExpressions([
        { rule: 'iteration', field: 'values.tamper', source: `${prototypes}.forEach(prototype => { try { prototype.tampered = 1; } catch {} })` },
        { rule: 'iteration', field: 'when', source: `${prototypes}.every(prototype => !('tampered' in prototype)) && [...(function* () { yield 3; })()][0] === 3` +
          ` && [...Iterator.from({ i: 0, next() { return this.i < 1 ? { done: false, value: ++this.i } : { done: true }; } })].length === 1` },
      ]);
      await runner.evaluate({ groups: [{ expressions: [0], subjects: [{}] }] });
      await expect(
        runner.evaluate({ groups: [{ expressions: [1], subjects: [{}] }] })
      ).resolves.toEqual([[[{ value: true }]]]);
    });

    it('should stop a looping batch at the timeout, name the active expression and run the next batch', async () => {
      const runner = await compileEditorialExpressions([
        { rule: 'growth', field: 'when', source: 'turn > 0' },
        runaway,
      ]);
      const model = facts();
      const constants = {};
      /** Check a subject with the same fact model and constants across batches. */
      const check = (stalled: boolean) => runner.evaluate({
        facts: model, constants, groups: [{ expressions: [0, 1], subjects: [{ stalled }] }],
      });
      const stalled = check(true);
      await expect(stalled).rejects.toMatchObject({
        message: expect.stringContaining(`Rule ${runaway.rule}, ${runaway.field} (${runaway.source})`),
      });
      await expect(stalled).rejects.toThrow(/\b2000 ms\b/);
      await expect(check(false)).resolves.toEqual([[[{ value: true }, { value: 300 }]]]);
    });
  });
});
