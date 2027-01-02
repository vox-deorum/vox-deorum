import { describe, expect, it } from 'vitest';
import type {
  NewspaperSourceReference
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts, type NewspaperFactModel } from '../../../../../src/newspaper/editorial/facts/index.js';
import { fact, reference, windowFacts, type FactObject } from '../../../../../src/newspaper/editorial/facts/model.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { city, compile, event, evidence, foreign, identity, own } from '../../../../helpers/newspaper-fact-runtime.js';

describe('newspaper fact runtime: dated reads', () => {
  describe('source order across windows', () => {
    const player = { table: 'PlayerSummaries', id: 3, turn: 4, createdAt: 779 } as const;
    const earlier = { table: 'PlayerSummaries', id: 2, turn: 1, createdAt: 775 } as const;
    const recordedEvent = { table: 'GameEvents', id: 4500001, turn: 4, createdAt: 780 } as const;
    const olderEvent = { table: 'GameEvents', id: 1500001, turn: 1, createdAt: 776 } as const;
    const agreement = { table: 'GameEvents', id: 3500001, turn: 3, createdAt: 778 } as const;
    const name = 'Jacques Cœur 📰';
    const relationDetail = 'Recorded diplomatic proximity';

    /** Keep names and notes unchanged across snapshots while their citations change. */
    function playerFields(source: NewspaperSourceReference): FactObject {
      return {
        id: fact(7, [{ ...source }]),
        name: fact(name, [{ ...source }]),
        score: fact(20, [{ ...source }]),
        sources: fact(['Recorded', { sources: fact(4, [{ ...source }]) }], [{ ...source }]),
        notes: fact({
          ['label\uD800']: fact('\uDC00'),
          ['label\uDC00']: fact('\uD800'),
        }, [source]),
      };
    }

    /** Build a visible timeline with a gap and event citations. */
    function model(): NewspaperFactModel {
      const directed = { state: fact('peace', [player]), proximity: fact(relationDetail, [player]) };
      return {
        turn: 4, previous: 2, earliestWindowTurn: 0, earliestSnapshotTurn: 0, longTurns: 4,
        receiverId: 7, game: {}, subjects: { player: [7], event: [olderEvent.id, recordedEvent.id], city: [], pair: [], incident: [], monopoly: [] },
        players: {
          7: {
            current: {
              ...playerFields(player),
              events: windowFacts([{ turn: 4, field: fact(reference('event', recordedEvent.id), [recordedEvent, player]) }], [player]),
              relationships: fact([{ ...directed, player: fact(reference('player', 8), [player]), ally: fact(true, [player]) }], [player]),
              relations: fact({ 8: fact(directed, [player]) }),
            },
            history: [
              { turn: 1, segment: 0, fields: playerFields(earlier), sources: [earlier] },
              { turn: 2 },
              { turn: 4, segment: 0, fields: playerFields(player), sources: [player] },
            ],
          },
        },
        cities: {},
        pairs: {},
        incidents: [],
        monopolies: [],
        events: [
          { id: olderEvent.id, turn: 1, fields: { type: fact('CityFounded', [olderEvent]) }, sources: [olderEvent] },
          { id: recordedEvent.id, turn: 4, fields: { type: fact('CityTrained', [recordedEvent]) }, sources: [recordedEvent] },
        ],
      };
    }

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
        rule: 'fact-runtime', field: 'values.fact', source: 'pair.coveredByAgreement("pact", pair.previous)',
      }]);
      const [[results]] = await runner.evaluate({
        facts, groups: [{ subjects: [{ pair: reference('pair', pairId) }], expressions: [0] }],
      });

      expect(results).toEqual([{ value: true, sources: [earlier, agreement, player] }]);
    });

    it('should keep historical reads and citations stable after reflection', async () => {
      const runner = await compile([
        'Object.isFrozen(self.at(3)) && Object.keys(self.at(3)).includes("score") && self.at(3).score === 20',
        '!("previous" in self) && !self.knows("previous") && !("relations" in self)',
        'Object.keys(self).length && self.previous.score',
      ]);
      const [[results]] = await runner.evaluate({
        facts: model(), groups: [{ subjects: [{}], expressions: [0, 1, 2] }],
      });
      expect(results).toEqual([
        { value: true, sources: [earlier] },
        { value: true },
        { error: expect.objectContaining({ hidden: 'player.previous' }) },
      ]);
    });

    it('should keep recorded field names, source order and hidden gaps through lazy reads', async () => {
      const expressions = [
        'self.sources[1].sources', 'self.events[0].type', 'self.previous.score',
        'self.at(age).name', 'events.length', 'oldEvent.type', 'self.relationships[0].proximity', 'heading',
        'self.notes["label\\ud800"].charCodeAt(0) === 0xdc00 && self.notes["label\\udc00"].charCodeAt(0) === 0xd800',
      ];
      const runner = await compileEditorialExpressions(expressions.map(source => ({ rule: 'fact-runtime', field: 'values.fact', source })));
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
        { value: 1 },
        { value: 'CityFounded', sources: [olderEvent] },
        { value: relationDetail, sources: [player] },
        { value: name },
        { value: true, sources: [player] },
      ]);
      expect(longWindow).toEqual([
        { value: 2 },
        { value: 'CityFounded', sources: [olderEvent] },
      ]);
    });
  });

  describe('event lists', () => {
    it('should select and cite requested types in window order even when a scan stops early', async () => {
      const older = { ...event(21, 18), type: 'UnitCityFounded' };
      const first = { ...event(22, 19), type: 'UnitCityFounded' };
      const unrelated = event(23, 19);
      const later = { ...event(24, 20), type: 'PlayerCityFounded' };
      const last = { ...event(25, 20), values: { ...later.values, Type: 'UnitCityFounded' } };
      const runner = await compile([
        '[...eventsOf("PlayerCityFounded", "UnitCityFounded", "UnitCityFounded", "Unknown")].map(e => e.id).join(",")',
        'eventsOf("UnitCityFounded").some(e => e === events[0])',
        'eventsOf("PlayerCityFounded").filter(e => e.id === 24)[0] === events[2]',
        'eventsOf("Unknown").length + eventsOf().length',
      ]);
      const group = { subjects: [{}], expressions: [0, 1, 2, 3] };
      const [[narrow], [[wide]]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([], [later, unrelated, last, older, first])),
        groups: [group, { ...group, expressions: [0], windowFromTurn: 17 }],
      });
      expect(narrow).toEqual([
        { value: '22,24,25', sources: [first.source, later.source, last.source] },
        { value: true, sources: [first.source, last.source] },
        { value: true, sources: [later.source] },
        { value: 0 },
      ]);
      expect(wide).toEqual({ value: '21,22,24,25', sources: [older.source, first.source, later.source, last.source] });
    });

    it('should cite only reads beyond event identity or resolution of a bound event', async () => {
      const first = event(21, 19);
      first.values.Turn = 17;
      const second = event(22, 20, 7);
      const runner = await compile([
        'events.some(e => e.type === "PlayerCityFounded")',
        'events.length',
        'events[0].is.expended',
        'events[0].knows("type") && events[0].get("turn") === 17 && events[0].id === 21',
        'events[1].get("plot.x")',
        'events[1].knows("plot")',
        'event.turn',
        'findEvent("GreatPersonExpended", e => true) === events[0]',
        '!!findEvent("GreatPersonExpended", e => e.knows("plot"))',
        '!!findEvent("Unknown", e => e.hidden)',
      ], { event: { expended: 'event.type === "GreatPersonExpended"' } });
      const [[results]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([], [first, second])),
        groups: [{ subjects: [{ event: reference('event', first.source.id) }], expressions: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] }],
      });
      expect(results).toEqual([
        { value: false }, { value: 2 }, { value: true }, { value: true },
        { value: 7, sources: [second.source] }, { value: true, sources: [second.source] },
        { value: 17, sources: [first.source] },
        { value: true }, { value: true, sources: [first.source] }, { value: false },
      ]);
    });

    it('should keep both stock founding decisions when a matching event falls outside the window', async () => {
      const { constants } = await stockEditorialConfig();
      const founding = constants.shortcuts.event!;
      const outside = { ...event(21, 17), type: 'PlayerCityFounded' };
      // Match the rule subject's public turn while staying outside the reporting window.
      outside.values.Turn = 20;
      const inside = { ...event(22, 20, 5), type: 'PlayerCityFounded' };
      const unit = { ...event(23, 20, 9), type: 'UnitCityFounded' };
      const subjects = [event(24, 20), event(25, 20, 5), event(26, 20, 9), event(27, 20, 12)];
      const cities = [city(1, 20, 11, { Name: 'Rome' }), city(2, 20, 12, { X: 5, Name: 'Antium' })];
      const runner = await compile([
        'event.is.foundingFreebie', 'event.is.preferredFounding',
      ], { event: {
        foundingFreebie: founding.foundingFreebie,
        preferredFounding: founding.preferredFounding,
      } });
      const group = { subjects: subjects.map(row => ({ event: reference('event', row.source.id) })), expressions: [0, 1] };
      const [narrow, wide] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence(cities, [outside, inside, unit, ...subjects]), identity),
        groups: [group, { ...group, windowFromTurn: 16 }],
      });

      expect([...narrow, ...wide].map(results => results.map(result => 'value' in result ? result.value : result.error))).toEqual([
        [false, true], [true, false], [true, true], [false, true],
        [true, false], [true, false], [true, true], [false, true],
      ]);
    });
  });

  describe('dated observations', () => {
    it('should distinguish trigger windows from the previous check and cite observed values', async () => {
      const baseline = city(1, 8, 18, { Population: 4, MajorityReligion: 'Buddhism', Wonders: ['Petra'] });
      const middle = city(1, 14, 19, { Population: 7, MajorityReligion: 'Buddhism', Wonders: ['Petra'] });
      const current = city(1, 20, 20, { Population: 10, MajorityReligion: null, Wonders: ['Petra'] });
      const early = event(21, 14);
      const later = event(22, 20);
      const input = evidence([current], [early, later]);
      input.history.baseline.cities.push(baseline);
      input.history.snapshots.cities.push(middle, current);
      const facts = buildNewspaperFacts(input, identity, { longTurns: 8 });
      expect(facts.subjects.event).toEqual([later.source.id]);
      const runner = await compile([
        'city.population - city.before.population',
        'city.previous.population',
        'city.at(5).population',
        'city.history.map(s => s.population).join(",")',
        'events.length',
        'city.events.length',
        'held(city, s => s.foodPerTurn === -2, 4)',
        'crossed(city.population, city.before.population, 10)',
        'dropped(city.previous.population, city.population, 9)',
        'pct(city.population, city.before.population)',
        'changed(city, "majorityReligion") && !changed(city, "wonders")',
        'city.at(9).id',
      ]);
      const subjects = [{ city: reference('city', 1) }];
      const [[[growth, previous, at, history, events, cityEvents, held, crossed, dropped, pct, changed, capped]],
        [[defaultGrowth, defaultHistory, defaultEvents]]] = await runner.evaluate({
        facts,
        groups: [
          { windowFromTurn: 13, expressions: Array.from({ length: 12 }, (_, i) => i), subjects },
          { expressions: [0, 3, 4], subjects },
        ],
      });
      expect(growth).toEqual({ value: 6, sources: [current.source, baseline.source] });
      expect(previous).toEqual({ value: 7, sources: [middle.source] });
      expect(at).toEqual(previous);
      expect(history).toEqual({ value: '7,10', sources: [middle.source, current.source] });
      expect(events).toEqual({ value: 2 });
      expect(cityEvents).toEqual({ value: 2, sources: [current.source] });
      expect(held).toEqual({ value: true, sources: [middle.source, current.source] });
      expect(crossed).toHaveProperty('value', true);
      expect(dropped).toHaveProperty('value', true);
      expect(pct).toHaveProperty('value', 1.5);
      expect(changed).toHaveProperty('value', true);
      expect(capped).toHaveProperty('error.hidden', 'city.at');
      expect(defaultGrowth).toEqual({ value: 3, sources: [current.source, middle.source] });
      expect(defaultHistory).toEqual({ value: '10', sources: [current.source] });
      expect(defaultEvents).toEqual({ value: 1 });
    });

    it('should stop carrying a city through gaps and keep reused IDs separate', async () => {
      const baseline = city(1, 10, 11);
      const reacquired = city(1, 17, 12, { Population: 11 });
      const firstPlot = city(2, 10, 21);
      const reused = city(2, 16, 22, { X: 7, Population: 1 });
      const newCity = city(3, 16, 31, { X: 2 });
      const input = evidence([reacquired, reused, newCity]);
      input.history.baseline.cities.push(baseline, firstPlot);
      input.history.snapshots.cities.push(reused, newCity, reacquired);
      input.history.gaps.push({ table: 'CityInformations', subjectID: 1, turn: 15 });
      const runner = await compile([
        '!city.knows("before") && !city.knows("founded")',
        'held(city, s => s.foodPerTurn < 0, 7)',
        'held(city, s => s.foodPerTurn < 0, 4)',
        'city.at(5).population',
        'city.history.length',
        'city.founded',
      ]);
      const [[reappeared, recycled], [newObservation]] = await runner.evaluate({
        facts: buildNewspaperFacts(input, { ...identity, recordingStartTurn: 10 }),
        groups: [
          { windowFromTurn: 12, expressions: [0, 1, 2, 3, 4],
            subjects: [1, 2].map(id => ({ city: reference('city', id) })) },
          { windowFromTurn: 12, expressions: [5, 3], subjects: [{ city: reference('city', 3) }] },
        ],
      });
      for (const match of [reappeared, recycled]) {
        expect(match[0]).toEqual({ value: true });
        expect(match[1]).toEqual({ value: false });
        expect(match[2]).toHaveProperty('value', true);
        expect(match[3]).toHaveProperty('error.hidden', 'city.at');
        expect(match[4]).toHaveProperty('value', 1);
      }
      expect(newObservation[0]).toEqual({ value: 16, sources: [newCity.source] });
      expect(newObservation[1]).toHaveProperty('error.hidden', 'city.at');
    });

    it('should reject a group window the loaded event evidence does not cover', async () => {
      const runner = await compile(['events.length']);
      const input = evidence([]);
      const groups = [{ windowFromTurn: 9, expressions: [0], subjects: [{}] }];
      await expect(runner.evaluate({ facts: buildNewspaperFacts(input), groups })).rejects.toThrow(RangeError);
      const facts = buildNewspaperFacts({ ...input, history: undefined });
      await expect(runner.evaluate({
        facts, groups: [{ ...groups[0], windowFromTurn: 17 }],
      })).rejects.toThrow(RangeError);
      await expect(runner.evaluate({ facts, groups: [{ expressions: [0], subjects: [{}] }] })).resolves.toEqual([[[{ value: 0 }]]]);
    });

    it('should hide a held span that starts before the first covered snapshot', async () => {
      const runner = await compile([
        '!held(self, () => true, 12)',
        'held(self, () => true, 11)',
        '!held(self, () => true, 2)',
        'held(self, () => true, 1)',
      ]);
      const input = evidence([]);
      const [[loaded]] = await runner.evaluate({
        facts: buildNewspaperFacts(input),
        groups: [{ expressions: [0, 1], subjects: [{}] }],
      });
      const [[noHistory]] = await runner.evaluate({
        facts: buildNewspaperFacts({ ...input, history: undefined }),
        groups: [{ expressions: [2, 3], subjects: [{}] }],
      });
      for (const [uncovered, covered] of [loaded, noHistory]) {
        expect(uncovered).toHaveProperty('error.hidden', 'held');
        expect(covered).toEqual({ value: true, sources: [own.source] });
      }
    });

    it('should keep dated ownership when a continuously visible city changes hands', async () => {
      const original = city(1, 10, 11, { Name: 'Border Town' });
      const transferred = city(1, 16, 12, { OwnerID: 1, Name: 'Border Town' });
      const oldOther = city(2, 10, 21, { X: 2, Name: 'Old Settlement' });
      const reused = city(2, 16, 22, { X: 2, OwnerID: 1, Name: 'New Settlement' });
      const input = evidence([transferred, reused]);
      input.history.baseline.cities.push(original, oldOther);
      input.history.snapshots.cities.push(transferred, reused);
      const runner = await compile(['city.owner.id - city.before.owner.id']);
      const [[[owners], [uncertain]]] = await runner.evaluate({
        facts: buildNewspaperFacts(input, identity),
        groups: [{ windowFromTurn: 12, expressions: [0], subjects: [1, 2].map(id => ({ city: reference('city', id) })) }],
      });
      expect(owners).toEqual({ value: 1, sources: [transferred.source, foreign.source, original.source, own.source] });
      expect(uncertain).toHaveProperty('error.hidden', 'city.before');
    });
  });
});
