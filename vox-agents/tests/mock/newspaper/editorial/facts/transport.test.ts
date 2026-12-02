import { QuickJS } from 'quickjs-wasi';
import { describe, expect, it, vi } from 'vitest';
import type { NewspaperSourceReference } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { NewspaperFactModel } from '../../../../../src/newspaper/editorial/facts/index.js';
import { fact, reference, windowFacts, type FactObject } from '../../../../../src/newspaper/editorial/facts/model.js';
import { packNewspaperFacts, stringifySandboxInput, unpackFactSource } from '../../../../../src/newspaper/editorial/facts/transport.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';

const player = { table: 'PlayerSummaries', id: 3, turn: 4, createdAt: 779 } as const;
const earlier = { table: 'PlayerSummaries', id: 2, turn: 1, createdAt: 775 } as const;
const oldest = { table: 'PlayerSummaries', id: 1, turn: 0, createdAt: 771 } as const;
const recordedEvent = { table: 'GameEvents', id: 4500001, turn: 4, createdAt: 780 } as const;
const olderEvent = { table: 'GameEvents', id: 1500001, turn: 1, createdAt: 776 } as const;
const agreement = { table: 'GameEvents', id: 3500001, turn: 3, createdAt: 778 } as const;
const name = 'Jacques Cœur 📰';
const repeated = 'A long unchanged recorded value for this player. '.repeat(25);
const relationDetail = 'Recorded diplomatic proximity';

/** Keep names and notes unchanged across snapshots while their citations change. */
function playerFields(source: NewspaperSourceReference): FactObject {
  return {
    id: fact(7, [{ ...source }]),
    name: fact(name, [{ ...source }]),
    score: fact(20, [{ ...source }]),
    sources: fact(['Recorded', { sources: fact(4, [{ ...source }]) }], [{ ...source }]),
    headline: fact(repeated, [source]),
    notes: fact({
      description: fact(repeated, [source]),
      activity: windowFacts([{ turn: 0, field: fact('reported', [source]) }], [source]),
      ['label\uD800']: fact('\uDC00'),
      ['label\uDC00']: fact('\uD800'),
    }, [source]),
    uncited: fact(true),
    exception: fact('joined', [recordedEvent, player]),
  };
}

/** Build just enough data to pass recorded fields, a gap and joined citations through QuickJS. */
function model(): NewspaperFactModel {
  const directed = { state: fact('peace', [player]), proximity: fact(relationDetail, [player]) };
  return {
    turn: 4, previous: 2, earliestWindowTurn: 0, earliestSnapshotTurn: 0, longTurns: 4,
    receiverId: 7, game: {}, subjects: { player: [7], event: [olderEvent.id, recordedEvent.id], city: [], pair: [], incident: [] },
    players: {
      7: {
        current: {
          ...playerFields(player),
          events: windowFacts([{ turn: 4, field: fact(reference('event', recordedEvent.id), [recordedEvent, player]) }], [player]),
          relationships: fact([{ ...directed, player: fact(reference('player', 8), [player]), ally: fact(true, [player]) }], [player]),
          relations: fact({ 8: fact(directed, [player]) }),
        },
        history: [
          { turn: 0, segment: 0, fields: playerFields(oldest), sources: [oldest] },
          { turn: 1, segment: 0, fields: playerFields(earlier), sources: [earlier] },
          { turn: 2 },
          { turn: 4, segment: 0, fields: playerFields(player), sources: [player] },
        ],
      },
    },
    cities: {},
    pairs: {},
    incidents: [],
    events: [
      { id: olderEvent.id, turn: 1, fields: { type: fact('CityFounded', [olderEvent]) }, sources: [olderEvent] },
      { id: recordedEvent.id, turn: 4, fields: { type: fact('CityTrained', [recordedEvent]) }, sources: [recordedEvent] },
    ],
  };
}

describe('newspaper fact transport', () => {
  describe('QuickJS wire', () => {
    it('should round trip exact fields and citations while sending only requested pieces', () => {
      const facts = model();
      const original = JSON.stringify(facts);
      const packed = packNewspaperFacts(facts);
      const wire = [packed.index, ...packed.pieces];
      const index = JSON.parse(packed.index);
      const reads = new Set<number>();
      const unpack = new Function('index', 'readPiece', unpackFactSource + '\nreturn unpackFacts(index, readPiece);');
      const decoded: NewspaperFactModel = unpack(index, (id: number) => {
        reads.add(id);
        return packed.pieces[id];
      });

      expect(JSON.stringify(facts)).toBe(original);
      expect(wire.every(text => !/[^\x00-\x7f]/.test(text))).toBe(true);
      expect(wire.reduce((size, text) => size + text.length, 0)).toBeLessThan(stringifySandboxInput(facts).length * 0.65);
      expect(reads.size).toBe(0);
      expect(decoded.players[7].current).toEqual(facts.players[7].current);
      expect(decoded.players[7].history.map(({ turn }) => turn)).toEqual([0, 1, 2, 4]);
      expect(reads.has(index.players[7].history[0].f)).toBe(false);
      expect(reads.has(index.events[0].f)).toBe(false);

      for (const [i, row] of decoded.players[7].history.entries()) {
        expect(row.fields).toEqual(facts.players[7].history[i].fields);
        expect(row.sources).toEqual(facts.players[7].history[i].sources);
      }
      expect(decoded.events[0].fields).toEqual(facts.events[0].fields);
      expect(decoded.events[0].sources).toEqual(facts.events[0].sources);
      expect(reads.has(index.events[0].f)).toBe(true);
    });

    it('should reject unsupported field metadata instead of dropping it', () => {
      const extended = { ...fact(true), visibility: 'public' };
      const facts = { ...model(), game: { nested: fact({ extended }) } };

      expect(() => packNewspaperFacts(facts)).toThrow(TypeError);
    });

    it('should read batches whose fact pieces together exceed the guest memory limit', async () => {
      const base = model();
      // The wire escapes each character, so the encoded pieces outweigh the decoded values.
      const payload = 'é'.repeat(4 * 1024);
      // Each expression fetches one piece. Only the decoder's bounded cache needs to stay live.
      const events = Array.from({ length: 1024 }, (_, id) => ({
        id, turn: base.turn, fields: { payload: fact(id + payload) }, sources: [],
      }));
      const facts = { ...base, events, subjects: { ...base.subjects, event: events.map(({ id }) => id) } };
      const runner = await compileEditorialExpressions([{
        rule: 'wire', field: 'values.fact', source: 'event.payload === id + payload',
      }]);
      const create = QuickJS.create.bind(QuickJS);
      // Leave room for the decoded cache but not a retained copy of every encoded piece.
      const limited = vi.spyOn(QuickJS, 'create').mockImplementation(options =>
        create({ ...options, memoryLimit: 12 * 1024 * 1024 }));
      try {
        const [results] = await runner.evaluate({
          facts, globals: { payload },
          groups: [{ subjects: events.map(({ id }) => ({ event: reference('event', id), id })), expressions: [0] }],
        });
        expect(results).toEqual(events.map(() => [{ value: true }]));
      } finally {
        limited.mockRestore();
      }
    });

    it('should attribute a defensive pact to the recorded agreement that started it', async () => {
      const base = model();
      const pairId = '7/8';
      const parties = { a: fact(reference('player', 7)), b: fact(reference('player', 8)) };
      const facts: NewspaperFactModel = {
        ...base,
        subjects: { ...base.subjects, pair: [pairId], event: [olderEvent.id, agreement.id, recordedEvent.id] },
        pairs: {
          [pairId]: {
            current: { ...parties, pact: fact(true, [player]) },
            history: [{ turn: 1, segment: 0, fields: { ...parties, pact: fact(false, [earlier]) }, sources: [earlier] }],
          },
        },
        events: [base.events[0], {
          id: agreement.id, turn: agreement.turn, sources: [agreement],
          fields: {
            deal: fact({
              from: fact(7),
              to: fact(8),
              kind: fact('defensive-pact-deal'),
              clauses: fact([{ type: fact('DefensivePact'), giver: fact(7) }]),
            }, [agreement]),
          },
        }, base.events[1]],
      };
      const runner = await compileEditorialExpressions([{
        rule: 'wire', field: 'values.fact', source: 'pair.coveredByAgreement("pact", pair.previous)',
      }]);
      const [[results]] = await runner.evaluate({
        facts, groups: [{ subjects: [{ pair: reference('pair', pairId) }], expressions: [0] }],
      });

      expect(results).toEqual([{ value: true, sources: [earlier, agreement, player] }]);
    });

    it('should keep recorded field names, source order and hidden gaps through lazy reads', async () => {
      const expressions = [
        'self.sources[1].sources', 'self.events[0].type', 'self.previous.score',
        'self.at(age).name', 'events.length', 'oldEvent.type', 'self.relationships[0].proximity', 'heading',
        'self.notes["label\\ud800"].charCodeAt(0) === 0xdc00 && self.notes["label\\udc00"].charCodeAt(0) === 0xd800',
      ];
      const runner = await compileEditorialExpressions(expressions.map(source => ({ rule: 'wire', field: 'values.fact', source })));
      const subjects = [{ age: 3, oldEvent: reference('event', olderEvent.id), heading: name }];
      const [[results], [longWindow]] = await runner.evaluate({
        facts: model(),
        groups: [
          { subjects, expressions: [0, 1, 2, 3, 4, 5, 6, 7, 8] },
          { subjects, windowFromTurn: 0, expressions: [4, 5] },
        ],
      });

      expect(results).toEqual([
        { value: 4, sources: [player] },
        { value: 'CityTrained', sources: [player, recordedEvent] },
        { error: expect.objectContaining({ hidden: 'player.previous' }) },
        { value: name, sources: [earlier] },
        { value: 1, sources: [recordedEvent] },
        { value: 'CityFounded', sources: [olderEvent] },
        { value: relationDetail, sources: [player] },
        { value: name },
        { value: true, sources: [player] },
      ]);
      expect(longWindow).toEqual([
        { value: 2, sources: [olderEvent, recordedEvent] },
        { value: 'CityFounded', sources: [olderEvent] },
      ]);
    });
  });
});
