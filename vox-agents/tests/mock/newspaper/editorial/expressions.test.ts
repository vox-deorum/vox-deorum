import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { prepareTriggerExpressions } from '../../../../src/newspaper/editorial/config/expressions.js';
import {
  compileEditorialExpressions,
  type ExpressionBatch,
} from '../../../../src/newspaper/editorial/shared/expressions.js';

const runaway = {
  rule: 'growth',
  field: 'values.population',
  source: 'stalled ? (() => { while (true) {} })() : game.maxTurns',
};

/** Build a fact model to exercise the live bindings path. */
function facts() {
  return buildNewspaperFacts({
    request: { receiverPlayerID: 0, previousCheckTurn: 4, cutoffTurn: 5 },
    cities: [], players: [], events: [], comparisons: { cities: [], players: [] },
  }, { maxTurns: 300 });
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

    it('should prepare a rule without reading any of the facts it expects at check time', async () => {
      const { runner, slots } = await prepareTriggerExpressions([
        {
          id: 'settler-departure',
          tier: "count > 1 ? 'notable' : 'filler'",
          when: ['city.own', 'city.trained.some(event => settlers.includes(event.unit))'],
          values: { lost: 'city.before.population - city.population' },
          adjust: '10 * lost',
          urgent: 'lost > 1',
          group: { by: 'city.owner.id' },
        },
      ]);
      const fields = slots.get('settler-departure')!;
      const results = await runner.evaluate({
        globals: { settlers: ['Settler', 'Pioneer'] },
        groups: [
          {
            expressions: [fields.when[1], fields.values.get('lost')!, fields.groupBy!],
            subjects: [
              {
                city: {
                  own: true,
                  population: 7,
                  before: { population: 9 },
                  trained: [{ unit: 'Pioneer' }],
                  owner: { id: 4 },
                },
              },
            ],
          },
          {
            expressions: [fields.tier!, ...fields.adjust, fields.urgent!],
            subjects: [{ lost: 2, count: 2 }],
          },
        ],
      });
      expect(results).toEqual([
        [[{ value: true }, { value: 2 }, { value: 4 }]],
        [[{ value: 'notable' }, { value: 20 }, { value: true }]],
      ]);
    });

    it('should compile shortcuts for future fact subjects and report the name and source of invalid syntax', async () => {
      await expect(compileEditorialExpressions([], {
        shortcuts: { pair: { foreignWar: 'pair.atWar &&' } },
      })).rejects.toThrow(/shortcuts\.pair\.foreignWar.*pair\.atWar &&/);
    });
  });

  describe('batched evaluation', () => {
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

    it('should freeze a guest copy of nested constants across fact batches', async () => {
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
      expect(Object.isFrozen(settlers)).toBe(false);
      expect(settlers).toEqual(['Pioneer']);
    });

    it('should omit undefined local fields from expression bindings', async () => {
      const runner = await compileEditorialExpressions([
        { rule: 'growth', field: 'values.count', source: 'count' },
        { rule: 'growth', field: 'values.known', source: 'Object.hasOwn(story, "importance")' },
        { rule: 'growth', field: 'values.recorded', source: 'Object.hasOwn(story, "rating")' },
      ]);
      await expect(runner.evaluate({
        facts: facts(),
        globals: { count: 4 },
        groups: [{ expressions: [0, 1, 2], subjects: [{ count: undefined, story: { importance: undefined, rating: null } }] }],
      })).resolves.toEqual([[[{ value: 4 }, { value: false }, { value: true }]]]);
    });

    it('should report a failed expression with its source and keep the other results', async () => {
      const missing = { rule: 'annexation', field: 'when[0]', source: 'city.before.isPuppet' };
      const runner = await compileEditorialExpressions([
        missing,
        { rule: 'annexation', field: 'when[1]', source: 'city.isOccupied' },
      ]);
      const results = await runner.evaluate({
        groups: [
          {
            expressions: [0, 1],
            subjects: [
              { city: { before: null, isOccupied: false } },
              { city: { before: { isPuppet: true }, isOccupied: true } },
            ],
          },
        ],
      });
      expect(results).toEqual([
        [
          [{ error: { ...missing, message: expect.any(String) } }, { value: false }],
          [{ value: true }, { value: true }],
        ],
      ]);
    });

    it('should expose only the supplied facts and deterministic JavaScript operations', async () => {
      const sources = [
        'Object.isFrozen(globalThis) && [typeof Date, typeof Intl, typeof performance, typeof Math.random, typeof fetch, typeof require, ' +
          'typeof process, typeof WeakRef, typeof setTimeout, typeof queueMicrotask, ' +
          'typeof editorialBatch, typeof beginExpression, typeof setBatch, typeof initializeEditorial]' +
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

    it('should protect shared iterator and generator prototypes and allow normal iteration', async () => {
      const source = `[
        Object.getPrototypeOf([][Symbol.iterator]()),
        Object.getPrototypeOf(''[Symbol.iterator]()),
        Object.getPrototypeOf(new Map()[Symbol.iterator]()),
        Object.getPrototypeOf(new Set()[Symbol.iterator]()),
        Object.getPrototypeOf(''.matchAll(/./g)),
        Object.getPrototypeOf(Iterator.from([1]).map(value => value)),
        Object.getPrototypeOf(Iterator.from({ next: () => ({ done: true }) })),
        Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())),
        Object.getPrototypeOf(function* () {}),
      ].every(Object.isFrozen) && [...(function* () { yield 3; })()][0] === 3`;
      const runner = await compileEditorialExpressions([
        { rule: 'iteration', field: 'when', source },
      ]);
      await expect(
        runner.evaluate({ groups: [{ expressions: [0], subjects: [{}] }] })
      ).resolves.toEqual([[[{ value: true }]]]);
    });

    it('should keep later results when an expression throws an error with an accessor message', async () => {
      const unusual = {
        rule: 'growth',
        field: 'values.note',
        source: `(() => {
          const error = new Error();
          Object.defineProperty(error, 'message', { get() { throw new Error('No message here'); } });
          throw error;
        })()`,
      };
      const ordinary = {
        rule: 'growth',
        field: 'values.reason',
        source: '(() => { throw new Error(reason); })()',
      };
      const runner = await compileEditorialExpressions([
        unusual,
        ordinary,
        { rule: 'growth', field: 'when', source: 'population > 0' },
      ]);
      const reason = 'Population was not sampled';
      const result = await runner.evaluate({
        groups: [{ expressions: [0, 1, 2], subjects: [{ population: 8, reason }] }],
      });
      expect(result).toEqual([
        [
          [
            { error: { ...unusual, message: expect.any(String) } },
            { error: { ...ordinary, message: reason } },
            { value: true },
          ],
        ],
      ]);
    });

    it('should reject a looping batch within the timeout and name the active expression', async () => {
      const runner = await compileEditorialExpressions([
        { rule: 'growth', field: 'when', source: 'turn > 0' },
        runaway,
      ]);
      const started = performance.now();
      const result = runner.evaluate({
        facts: facts(), groups: [{ expressions: [0, 1], subjects: [{ stalled: true }] }],
      });
      await expect(result).rejects.toMatchObject({
        message: expect.stringContaining(`Rule ${runaway.rule}, ${runaway.field} (${runaway.source})`),
      });
      await expect(result).rejects.toThrow(/\b2000 ms\b/);
      expect(performance.now() - started).toBeLessThan(4_000);
    });

    it('should run a healthy batch on the same runner after a timeout', async () => {
      const runner = await compileEditorialExpressions([runaway]);
      const model = facts();
      const constants = {};
      /** Check a subject with the same fact model and constants across batches. */
      const check = (stalled: boolean) => runner.evaluate({
        facts: model, constants, groups: [{ expressions: [0], subjects: [{ stalled }] }],
      });
      await expect(check(false)).resolves.toEqual([[[{ value: 300 }]]]);
      await expect(check(true)).rejects.toThrow(/timed out/);
      await expect(check(false)).resolves.toEqual([[[{ value: 300 }]]]);
    });
  });
});
