import { describe, expect, it } from 'vitest';
import type {
  NewspaperCongressObservation, NewspaperEvent, NewspaperEvidence, NewspaperSnapshot,
  NewspaperSourceReference, NewspaperTacticalZone,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { loadEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { buildNewspaperFacts, type NewspaperFactModel } from '../../../../../src/newspaper/editorial/facts/index.js';
import { fact, reference, windowFacts, type FactObject } from '../../../../../src/newspaper/editorial/facts/model.js';
import {
  compileEditorialExpressions, type EditorialShortcutDefinitions,
} from '../../../../../src/newspaper/editorial/shared/expressions.js';

/** Make one readable final city observation for its turn. */
function city(id: number, turn: number, sourceID: number, fields: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return {
    subjectID: id,
    source: { table: 'CityInformations', id: sourceID, turn, createdAt: turn * 10 + 2 },
    values: { X: 0, Y: 0, OwnerID: 0, Population: 3, FoodPerTurn: -2, ...fields },
  };
}

/** Make a known major with a readable city-owning identity. */
function player(id: number): NewspaperSnapshot {
  return {
    subjectID: id,
    source: { table: 'PlayerSummaries', id: id + 100, turn: 1, createdAt: 10 },
    values: { Population: 12 },
  };
}

/** Supply a permitted located event that can appear in different reporting windows. */
function event(id: number, turn: number, x = 0, y = 0): NewspaperEvent {
  return {
    source: { table: 'GameEvents', id, turn, createdAt: turn * 10 + 1 },
    type: 'GreatPersonExpended',
    values: { PlayerID: 0, PlotX: x, PlotY: y },
  };
}

const own = player(0);
const foreign = player(1);
const identity = { playerIdentities: { 0: { major: true, name: 'Rome' }, 1: { major: true, name: 'Carthage' } } };

/** Start an evidence window with visible players and no city assumptions. */
function evidence(cities: NewspaperSnapshot[], events: NewspaperEvent[] = []): NewspaperEvidence & {
  history: NonNullable<NewspaperEvidence['history']>;
} {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: 18, cutoffTurn: 20, historyFromTurn: 10 },
    players: [own, foreign],
    cities,
    comparisons: { players: [], cities: [] },
    events: events.filter(item => item.source.turn > 18),
    history: {
      fromTurn: 10,
      baseline: { players: [own, foreign], cities: [] },
      snapshots: { players: [], cities: [] },
      gaps: [],
      events,
    },
  };
}

/** Compile controlled rules in the production expression runner. */
function compile(sources: string[], shortcuts?: EditorialShortcutDefinitions, stakes?: EditorialShortcutDefinitions) {
  return compileEditorialExpressions(sources.map((source, index) => ({
    rule: 'fact-runtime', field: `when[${index}]`, source,
  })), { shortcuts, stakes });
}

describe('newspaper fact runtime', () => {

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
        `(() => {
          const e = events[0];
          return ['type', 'turn', 'id'].every(key => key in e && Object.keys(e).includes(key) &&
            e.knows(key) && e.get(key) === Object.getOwnPropertyDescriptor(e, key).get()) && e.turn === 17;
        })()`,
        'events[1].get("plot.x")',
        'events[1].knows("plot")',
        'Object.getOwnPropertyDescriptor(events[1], "plot").get().x',
        'event.turn',
      ], { event: { expended: 'event.type === "GreatPersonExpended"' } });
      const [[results]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([], [first, second])),
        groups: [{ subjects: [{ event: reference('event', first.source.id) }], expressions: [0, 1, 2, 3, 4, 5, 6, 7] }],
      });
      expect(results).toEqual([
        { value: false }, { value: 2 }, { value: true }, { value: true },
        { value: 7, sources: [second.source] }, { value: true, sources: [second.source] },
        { value: 7, sources: [second.source] }, { value: 17, sources: [first.source] },
      ]);
    });

    it('should keep both stock founding decisions when a matching event falls outside the window', async () => {
      const { constants } = await loadEditorialConfig();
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

  describe('condition helpers', () => {
    it('should distinguish a recorded empty trade network from an unknown one at either date', async () => {
      const current = {
        ...own,
        source: { ...own.source, id: 200, turn: 20, createdAt: 200 },
        values: { OutgoingTradeRoutes: { Rome: { Gold: 3 }, Ostia: { Production: 2 }, Missing: null, Notes: [] } },
      };
      const previous = {
        ...own,
        source: { ...own.source, id: 190, turn: 18, createdAt: 180 },
        values: { OutgoingTradeRoutes: {} },
      };
      const runner = await compile([
        'self.outgoingTradeRouteCount',
        'self.previous.outgoingTradeRouteCount',
        "self.previous.knows('outgoingTradeRouteCount')",
      ]);
      const input = evidence([]);
      input.players = [current, foreign];
      input.history.snapshots.players = [previous, current];
      const groups = [{ expressions: [0, 1, 2], subjects: [{}] }];
      const [[[count, baseline, known]]] = await runner.evaluate({ facts: buildNewspaperFacts(input, identity), groups });
      expect(count).toMatchObject({ value: 2, sources: expect.arrayContaining([current.source]) });
      expect(baseline).toMatchObject({ value: 0, sources: expect.arrayContaining([previous.source]) });
      expect(known).toHaveProperty('value', true);

      input.history.snapshots.players[0] = { ...previous, values: { OutgoingTradeRoutes: null } };
      const [[[unchanged, missing, unknown]]] = await runner.evaluate({ facts: buildNewspaperFacts(input, identity), groups });
      expect(unchanged).toHaveProperty('value', 2);
      expect(missing).toHaveProperty('error.hidden', 'player.outgoingTradeRouteCount');
      expect(unknown).toHaveProperty('value', false);
    });

    it('should match tactical zones by both city ID and name and cite the zone that supplies a count', async () => {
      const home = city(7, 20, 11, { Name: 'Rome' });
      const away = city(9, 20, 12, { Name: 'Ravenna' });
      const sea: NewspaperTacticalZone = {
        zoneID: -7, city: 'Rome', domain: 'Sea', posture: 'Withdraw', units: { Barbarians: { Galley: 2 } },
        source: { table: 'TacticalZones', id: 301, turn: 20, createdAt: 201 },
      };
      const zones = [
        sea,
        { ...sea, zoneID: 7, city: 'Antium', source: { ...sea.source, id: 302 } },
        { ...sea, zoneID: 8, source: { ...sea.source, id: 303 } },
      ];
      const input = evidence([home, away]);
      const runner = await compile([
        'city.tacticalZones()?.length',
        'city.tacticalZones()?.[0]?.units.Barbarians.Galley',
      ]);
      const groups = [{ expressions: [0, 1], subjects: [{ city: reference('city', 7) }, { city: reference('city', 9) }] }];
      const [[matched, unmatched]] = await runner.evaluate({
        facts: buildNewspaperFacts({ ...input, tacticalZones: zones }, identity), groups,
      });
      expect(matched[0]).toHaveProperty('value', 1);
      expect(matched[1]).toMatchObject({ value: 2, sources: expect.arrayContaining([sea.source]) });
      expect(unmatched[0]).toHaveProperty('value', 0);

      const [[[unknown]]] = await runner.evaluate({ facts: buildNewspaperFacts(input, identity), groups });
      expect(unknown).toMatchObject({ value: undefined });
    });

    it('should match readable branch keys and leave unrecorded branches unknown', async () => {
      const row = { ...own, values: { ...own.values, PolicyBranches: { Fealty: 3 } } };
      const facts = buildNewspaperFacts({ ...evidence([]), players: [row, foreign] }, identity);
      const runner = await compile([
        "player.knows('policyBranches') && Object.keys(player.policyBranches ?? {}).includes('Fealty')",
        "!!player.hasBranch('Fealty')",
        "player.hasBranch('Fealty')",
        "player.hasBranch('Tradition')",
      ]);
      const groups = [{ expressions: [0, 1, 2, 3], subjects: [{ player: reference('player', 0) }, { player: reference('player', 1) }] }];
      const [[present, absent]] = await runner.evaluate({ facts, groups });

      const match = { value: true, sources: [row.source] };
      expect(present).toEqual([match, match, match, { value: undefined }]);
      expect(absent).toEqual([{ value: false }, { value: false }, { value: undefined }, { value: undefined }]);
    });

    it('should preserve Congress decisions and citations when the league or resolution is missing', async () => {
      const source = { table: 'VictoryProgress', id: 40, turn: 20, createdAt: 201 } as const;
      const league: NewspaperCongressObservation = { source, available: true, votingNow: false };
      const runner = await compile([
        `game.knows('congress') && game.congress.available === true && game.congress.knows('activeResolutions') &&
          game.congress.activeResolutions.some(r => typeof r.name === 'string' && r.name.startsWith('Casus Belli'))`,
        "activeResolution('Casus Belli')",
        "activeResolution('Casus Belli')?.name",
      ]);
      const groups = [{ expressions: [0, 1, 2], subjects: [{}] }];
      for (const observation of [
        undefined,
        { ...league, available: false },
        league,
        { ...league, activeResolutions: [] },
        { ...league, activeResolutions: [{ name: 'Open Borders' }] },
        { ...league, activeResolutions: [{ name: 'Casus Belli' }] },
      ]) {
        const input = { ...evidence([]), congress: observation && { observations: [observation] } };
        const [[[guard, bare, name]]] = await runner.evaluate({ facts: buildNewspaperFacts(input), groups });
        const cites = observation ? { sources: [source] } : {};
        const matches = observation?.activeResolutions?.some(resolution => resolution.name === 'Casus Belli') ?? false;
        expect(guard).toEqual({ value: matches, ...cites });
        expect(bare).toEqual({ value: matches ? true : undefined, ...cites });
        expect(name).toEqual({ value: matches ? 'Casus Belli' : undefined, ...cites });
      }
    });

    it('should return the first matching view and allow qualifiers on its name', async () => {
      const row = { ...own, values: { ...own.values, PolicyBranches: { Freedom: 1 } } };
      const source = { table: 'VictoryProgress', id: 41, turn: 20, createdAt: 201 } as const;
      const input = { ...evidence([]), players: [row, foreign], congress: { observations: [{
        source, available: true, votingNow: false, activeResolutions: [
          { name: 'World Ideology: Freedom', enactedTurn: 17 }, { name: 'World Ideology: Order' },
          { name: 'Sanction: Rome' }, { name: 'Sanction: Carthage' },
        ],
      }] } };
      const conditions = [
        "activeResolution('World Ideology') === game.congress.activeResolutions[0]",
        "activeResolution('World Ideology')?.enactedTurn",
        "game.congress.activeResolutions.some(r => r.name.startsWith('World Ideology') && r.name.includes(self.ideology))",
        "activeResolution('World Ideology')?.name.includes(self.ideology)",
        "game.congress.activeResolutions.some(r => r.name.startsWith('Sanction') && r.name.includes(self.name))",
        "activeResolution('Sanction')?.name.includes(self.name)",
      ];
      const runner = await compileEditorialExpressions([
        ...conditions.map((source, index) => ({ rule: 'fact-runtime', field: `when[${index}]`, source })),
        { rule: 'fact-runtime', field: 'values.when', source: "activeResolution('World Ideology')" },
      ]);
      const [[[sameView, enacted, ideology, ideologyHelper, sanction, sanctionHelper, namedValue]]] = await runner.evaluate({
        facts: buildNewspaperFacts(input, identity, { ideologies: ['Freedom', 'Order'] }),
        groups: [{ expressions: [0, 1, 2, 3, 4, 5, 6], subjects: [{}] }],
      });
      expect(sameView).toEqual({ value: true, sources: [source] });
      expect(enacted).toEqual({ value: 17, sources: [source] });
      const match = { value: true, sources: [source, row.source] };
      expect([ideology, ideologyHelper, sanction, sanctionHelper]).toEqual([match, match, match, match]);
      expect(namedValue).toHaveProperty('error');
    });

    it('should count only cities with a readable leading cause and preserve the threshold decision', async () => {
      const gold = city(1, 20, 11, { UnhappinessSources: { Gold: 5 } });
      const science = city(2, 20, 12, { UnhappinessSources: { Science: 4, Gold: 1 } });
      const culture = city(3, 20, 13, { UnhappinessSources: { Culture: 3 } });
      const religion = city(4, 20, 14, { UnhappinessSources: { Religion: 2 } });
      const unreadable = city(5, 20, 15);
      const balanced = city(6, 20, 16, { UnhappinessSources: {} });
      const away = city(7, 20, 17, { OwnerID: 1, UnhappinessSources: { Distress: 4 } });
      const runner = await compile([
        `(() => {
          const readable = self.cities.filter(c => c.knows('unhappiness') && c.unhappiness.knows('top') && c.unhappiness.top !== null);
          const matching = readable.filter(c => ['gold', 'distress', 'famine'].includes(c.unhappiness.top));
          return matching.length > 0 && matching.length * 3 >= readable.length;
        })()`,
        "self.complaintShare(['gold', 'distress', 'famine']) >= 1 / 3",
        "self.complaintShare(['gold', 'distress', 'famine'])",
      ]);
      const groups = [{ expressions: [0, 1, 2], subjects: [{}] }];
      for (const { cities, share, passes } of [
        { cities: [gold, science, culture, unreadable, balanced, away], share: 1 / 3, passes: true },
        { cities: [gold, science, culture, religion], share: 1 / 4, passes: false },
        { cities: [unreadable, balanced], share: 0, passes: false },
        { cities: [], share: 0, passes: false },
      ]) {
        const facts = buildNewspaperFacts(evidence(cities), identity);
        const [[[guard, condition, result]]] = await runner.evaluate({ facts, groups });
        expect(guard).toHaveProperty('value', passes);
        expect(condition).toEqual(guard);
        expect(result).toEqual({ ...guard, value: share });
      }
    });
  });

  describe('shortcuts', () => {
    it('should expose stable, immutable shortcut and stake views with optional reads', async () => {
      const home = city(1, 20, 11, { Population: 9 });
      const runner = await compile([
        `(() => {
          const view = city.is;
          const { knows, get } = view;
          return view === city.is && knows("healthy") && get("healthy") === true && city.get("is.healthy") === true;
        })()`,
        'city.is.get("unreadable") === undefined && city.is.get("unlisted") === undefined',
        'city.stake === city.stake && city.stake.priority + city.stake.get("priority")',
        'city.stake.invalid',
        `(() => {
          const view = city.is;
          return Object.isFrozen(view) && Object.getPrototypeOf(view) === null &&
            Object.keys(view).length === 0 && !Reflect.set(view, "private", true) &&
            Reflect.ownKeys(view).join(",") === "healthy,unreadable,knows,get,toJSON" &&
            "unreadable" in view && !("unlisted" in view) &&
            typeof readFactPiece === "undefined" && typeof editorialBatch === "undefined";
        })()`,
        `(() => {
          const { get } = Object.getOwnPropertyDescriptor(city.is, "healthy");
          return Object.isFrozen(get) && get() === true;
        })()`,
      ], { city: { healthy: 'city.population', unreadable: 'city.currentProduction' } },
      { city: { priority: 'city.population - 1', invalid: '"high"' } });
      const [[results]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([home])),
        groups: [{ expressions: [0, 1, 2, 3, 4, 5], subjects: [{ city: reference('city', 1) }] }],
      });
      expect(results).toEqual([
        { value: true, sources: [home.source] },
        { value: true },
        { value: 16, sources: [home.source] },
        { error: expect.objectContaining({ field: 'when[3]' }) },
        { value: true },
        { value: true, sources: [home.source] },
      ]);
    });

    it('should bind each shortcut to its city, owner or list entry and cite the facts read', async () => {
      const home = city(1, 20, 11, { IsCapital: true });
      const away = city(2, 20, 12, { OwnerID: 1, X: 8 });
      const runner = await compile([
        'city.is.neighbor && city.owner.is.rival',
        'cities.some(c => c.is.neighbor) && self.capital.is.frontier',
        'city.is.neighbor = false',
      ], {
        city: {
          inRange: 'city.distance.own <= neighboring',
          neighbor: 'city.foreign && city.is.inRange',
          frontier: 'city.own && cities.some(c => c.is.neighbor && distance(city, c) <= neighboring)',
        },
        player: { rival: '!player.self' },
      });
      const facts = buildNewspaperFacts(evidence([home, away]), identity);
      const groups = [{ expressions: [0, 1, 2], subjects: [{ city: reference('city', 2), neighboring: 1 }] }];
      const [[[neighbor, frontier, mutation]]] = await runner.evaluate({ facts, constants: { neighboring: 8 }, groups });
      expect(neighbor).toEqual({ value: true, sources: [away.source, home.source, foreign.source] });
      expect(frontier).toEqual({ value: true, sources: [home.source, away.source] });
      expect(mutation).toHaveProperty('error.source');
      const [[[outside, noFrontier]]] = await runner.evaluate({ facts, constants: { neighboring: 7 }, groups });
      expect(outside).toEqual({ value: false, sources: [away.source, home.source] });
      expect(noFrontier).toHaveProperty('value', false);
    });

    it('should read the correct historical view and keep a shortcut hidden when its input is hidden', async () => {
      const previous = city(1, 18, 11, { FoodStored: 8 });
      const current = city(1, 20, 12, { FoodStored: 11 });
      const input = evidence([current]);
      input.history.snapshots.cities.push(previous, current);
      const runner = await compile([
        '!city.is.starving && city.previous.is.starving && city.history.some(c => c.is.starving)',
        '(() => { try { return city.is.unreadable; } catch { return true; } })()',
        '!city.is.knows("unreadable") && !city.is.knows("undefinedShortcut")',
        'city.previous.is.knows("starving")',
        'city.is.undefinedShortcut',
      ], {
        city: {
          starving: 'city.foodPerTurn < 0 && city.foodStored < -city.foodPerTurn * recent',
          unreadable: 'city.id > 0 && city.currentProduction',
        },
      });
      const [[[history, hidden, guarded, known, undeclared]]] = await runner.evaluate({
        facts: buildNewspaperFacts(input),
        constants: { recent: 5 },
        groups: [{ windowFromTurn: 17, expressions: [0, 1, 2, 3, 4], subjects: [{ city: reference('city', 1) }] }],
      });
      expect(history).toEqual({ value: true, sources: [current.source, previous.source] });
      expect(hidden).toMatchObject({ error: { hidden: 'city.currentProduction' }, sources: [current.source] });
      expect(guarded).toEqual({ value: true });
      expect(known).toEqual({ value: true, sources: [previous.source] });
      expect(undeclared).toHaveProperty('error.hidden', 'city.is.undefinedShortcut');
    });

    it('should respect the group window when a shortcut reads dated event lists', async () => {
      const current = city(1, 20, 11);
      const trained: NewspaperEvent = {
        ...event(22, 17),
        type: 'CityTrained',
        values: { PlayerID: 0, CityID: 1, CityX: 0, CityY: 0, Unit: 'Pioneer' },
      };
      const input = evidence([current], [trained]);
      input.history.baseline.cities.push(city(1, 10, 10));
      const runner = await compile([
        'city.is.sentSettler && events.some(e => e.is.settlerTrained)',
        'city.events.some(e => e.is.settlerTrained)',
      ], {
        city: { sentSettler: 'city.trained.some(t => settlers.includes(t.unit))' },
        event: { settlerTrained: 'event.type === "CityTrained" && settlers.includes(event.unit)' },
      });
      const group = { expressions: [0, 1], subjects: [{ city: reference('city', 1) }] };
      const [[wide], [narrow]] = await runner.evaluate({
        facts: buildNewspaperFacts(input),
        constants: { settlers: ['Pioneer'] },
        groups: [{ ...group, windowFromTurn: 15 }, group],
      });
      expect(wide).toEqual(Array.from({ length: 2 }, () => ({
        value: true, sources: [current.source, trained.source],
      })));
      expect(narrow).toEqual(Array.from({ length: 2 }, () => ({ value: false, sources: [current.source] })));
    });

    it('should keep event fields and shortcut identities when a rule reflects on an event', async () => {
      const dated = event(21, 19);
      const runner = await compile([`
        (() => {
          const view = events[0];
          const { get } = Object.getOwnPropertyDescriptor(view, "type");
          return view === event && view.is === event.is && view.is.expended &&
            Object.isFrozen(view) && Object.keys(view).includes("turn") &&
            Object.isFrozen(get) && get() === event.type &&
            !Reflect.set(view, "type", "CityFounded") && !view.knows("f") && view.get("f") === undefined;
        })()
      `], { event: { expended: 'event.type === "GreatPersonExpended"' } });
      const [[[result]]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([], [dated])),
        groups: [{ expressions: [0], subjects: [{ event: reference('event', dated.source.id) }] }],
      });
      expect(result).toEqual({ value: true, sources: [dated.source] });
    });

    it('should reject recursive shortcuts without stopping other expressions', async () => {
      const current = city(1, 20, 11);
      const runner = await compile(['city.is.first', 'city.is.healthy'], {
        city: { first: 'city.stake.second', healthy: 'city.population > 1' },
      }, { city: { second: 'city.is.first' } });
      const [[[recursion, healthy]]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([current])),
        groups: [{ expressions: [0, 1], subjects: [{ city: reference('city', 1) }] }],
      });
      expect(recursion).toHaveProperty('error.message', expect.stringContaining('city.is.first'));
      expect(healthy).toEqual({ value: true, sources: [current.source] });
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
        'held(city, s => { throw new Error("should not call the test across a gap"); }, 7)',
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

  describe('public views', () => {
    it('should distinguish an unresolved relationship from an absent entry', async () => {
      const laterSelf: NewspaperSnapshot = { ...own, source: { ...own.source, id: 104, turn: 20, createdAt: 201 } };
      const third = player(3);
      const input = evidence([]);
      input.players = [laterSelf, foreign, third];
      input.history.baseline.players.push(third);
      input.history.snapshots.players.push(laterSelf);
      input.diplomacy = {
        fromTurn: 10,
        baseline: [
          { source: own.source, subjectID: 0, teamID: 0, isMajor: true,
            relationships: [{ targetPlayerID: 1, targetTeamID: 1, state: 'war', warScore: 30 }] },
          { source: foreign.source, subjectID: 1, teamID: 1, isMajor: true,
            relationships: [{ targetPlayerID: 0, targetTeamID: 0, state: 'peace' }] },
          { source: third.source, subjectID: 3, teamID: 3, isMajor: true, relationships: [] },
        ],
        history: [
          { source: laterSelf.source, subjectID: 0, teamID: 0, isMajor: true,
            relationships: [{ targetPlayerID: 1, targetTeamID: 1, state: 'unknown' }] },
        ],
        gaps: [],
      };
      const runner = await compile([
        'self.relation(1).war',
        'self.before.relation(1).war',
        'self.relation(1).knows("warScore")',
        'self.relation(3).war',
      ]);
      const [[[unknown, conflict, score, absent]]] = await runner.evaluate({
        facts: buildNewspaperFacts(input, identity),
        groups: [{ expressions: [0, 1, 2, 3], subjects: [{}] }],
      });
      expect(unknown).toMatchObject({ error: { hidden: 'player.relation.war' }, sources: [laterSelf.source] });
      expect(conflict).toMatchObject({ error: { hidden: 'player.relation.war' }, sources: [own.source, foreign.source] });
      expect(score).toEqual({ value: false });
      expect(absent).toEqual({ value: false });
    });

    it('should make null readable, stop on hidden reads, and allow sorting a local copy', async () => {
      const home = city(1, 20, 11, { Population: 9, MajorityReligion: null });
      const foreignCity = city(2, 20, 22, { OwnerID: 1, Population: 2, FoodPerTurn: undefined });
      const runner = await compile([
        '!city.knows("foodPerTurn") && city.foreign',
        '(() => { try { return city.foodPerTurn } catch { return 2 } })()',
        'self.capital.knows("population")',
        'cities[0].knows("majorityReligion") && cities[0].majorityReligion === null',
        '[...cities].sort((a, b) => a.population - b.population)[0].id',
        'cities[0].id',
        'cities.length + players.length',
        'Object.isFrozen(Object.getOwnPropertyDescriptor(cities, "0").get) && held.prototype === undefined',
      ]);
      const [[[known, hidden, unseenCapital, nil, sorted, original, count, immutable]]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([home, foreignCity]), identity),
        groups: [{ expressions: [0, 1, 2, 3, 4, 5, 6, 7], subjects: [{ city: reference('city', 2) }] }],
      });
      expect(known).toEqual({ value: true, sources: [foreignCity.source] });
      expect(hidden).toHaveProperty('error.hidden', 'city.foodPerTurn');
      expect(unseenCapital).toHaveProperty('error.hidden', 'player.capital');
      expect(nil).toEqual({ value: true, sources: [home.source] });
      expect(sorted).toHaveProperty('value', 2);
      expect(original).toHaveProperty('value', 1);
      expect(count).toEqual({ value: 4 });
      expect(immutable).toEqual({ value: true });
    });

    it('should read optional paths with get without hiding the expression', async () => {
      const home = city(1, 20, 11, { Population: 9, Wonders: ['Petra'] });
      const foreignCity = city(2, 20, 22, { OwnerID: 1, FoodPerTurn: undefined });
      const runner = await compile([
        'city.get("population")',
        'city.get("foodPerTurn") === undefined && city.population',
        'city.get("owner.name")',
        'city.get("owner.leader")',
        'self.get("before.population")',
        'cities.filter(c => c.get("foodPerTurn") < 0).length',
        'city.get("wonders.length")',
        'city.get("owner.knows") ?? "unknown"',
      ]);
      const [[[mine, wonders]], [[plain, tolerated, owner, declined, before, filtered, helper]]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([home, foreignCity]), identity),
        groups: [
          { expressions: [0, 6], subjects: [{ city: reference('city', 1) }] },
          { expressions: [0, 1, 2, 3, 4, 5, 7], subjects: [{ city: reference('city', 2) }] },
        ],
      });
      expect(mine).toEqual({ value: 9, sources: [home.source] });
      expect(wonders).toHaveProperty('value', 1);
      expect(plain).toEqual({ value: 3, sources: [foreignCity.source] });
      expect(tolerated).toEqual({ value: 3, sources: [foreignCity.source] });
      expect(owner).toMatchObject({ value: 'Carthage', sources: expect.arrayContaining([foreignCity.source]) });
      expect(declined).toEqual({ value: undefined });
      expect(before).toMatchObject({ value: 12, sources: expect.arrayContaining([own.source]) });
      expect(filtered).toHaveProperty('value', 1);
      expect(helper).toHaveProperty('value', 'unknown');
    });

    it('should hide an empty number column but keep an empty text column readable as null', async () => {
      const row = { ...own, values: { Population: 12, Score: null, Gold: '', MajorityReligion: null } };
      const runner = await compile([
        'self.knows("score") || self.knows("gold")',
        'self.score > 0',
        'self.knows("majorityReligion") && self.majorityReligion === null',
      ]);
      const [[[known, compared, religion]]] = await runner.evaluate({
        facts: buildNewspaperFacts({ ...evidence([]), players: [row, foreign] }, identity),
        groups: [{ expressions: [0, 1, 2], subjects: [{}] }],
      });
      expect(known).toEqual({ value: false });
      expect(compared).toHaveProperty('error.hidden', 'player.score');
      expect(religion).toHaveProperty('value', true);
    });

    it('should count only known majors with a readable number', async () => {
      const scored = { ...own, values: { Population: 12, Score: 40 } };
      const unscored = { ...foreign, values: { Population: 8, Score: null } };
      const minor = { ...foreign, subjectID: 2, source: { ...foreign.source, id: 102 }, values: { Population: 3, Score: 9 } };
      const metadata = { playerIdentities: { ...identity.playerIdentities, 2: { major: false, name: 'Ur' } } };
      const runner = await compile(['majorsWith("score")', 'majorsWith("population")']);
      const [[[score, population]]] = await runner.evaluate({
        facts: buildNewspaperFacts({ ...evidence([]), players: [scored, unscored, minor] }, metadata),
        groups: [{ expressions: [0, 1], subjects: [{}] }],
      });
      expect(score).toHaveProperty('value', 1);
      expect(population).toHaveProperty('value', 2);
    });

    it('should infer the share of city hit points lost only when the maximum is positive', async () => {
      const damaged = city(1, 20, 11, { HitPoints: 150, MaxHitPoints: 200 });
      const unknown = city(2, 20, 22, { HitPoints: 0, MaxHitPoints: 0 });
      const runner = await compile(['city.damage', 'city.knows("damage")']);
      const [[[share], [, known]]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([damaged, unknown]), identity),
        groups: [{ expressions: [0, 1], subjects: [{ city: reference('city', 1) }, { city: reference('city', 2) }] }],
      });
      expect(share).toEqual({ value: 0.25, sources: [damaged.source] });
      expect(known).toEqual({ value: false });
    });

    it('should use private wrap geometry consistently for cities, players, plots and events', async () => {
      const home = city(1, 20, 11, { IsCapital: true });
      const foreignCity = city(2, 20, 22, { OwnerID: 1, X: 9 });
      const located = event(36, 20, 0, 7);
      const input = evidence([home, foreignCity], [located]);
      const metadata = { ...identity, gameSpeed: 'Epic', mapSize: 'Standard', mapWidth: '10',
        mapHeight: '8', mapWrapX: 'true', mapWrapY: true };
      const facts = buildNewspaperFacts(input, metadata);
      const runner = await compile([
        'city.distance.own + city.distance.capital',
        'city.nearestOwn === self.capital && city.owner.distance === city.distance.own',
        'event.distance.own + distance(event, self.capital)',
        'distance({ x: 0, y: 0 }, { x: 1, y: 1 })',
        'Object.keys(game).sort().join(",")',
        'game.mapWidth',
      ]);
      const batch = {
        groups: [{ expressions: [0, 1, 2, 3, 4, 5], subjects: [{ city: reference('city', 2), event: reference('event', 36) }] }],
      };
      const [[[distances, nearest, byEvent, diagonal, settings, privateField]]] = await runner.evaluate({ ...batch, facts });
      expect(distances).toEqual({ value: 2, sources: [foreignCity.source, home.source] });
      expect(nearest).toHaveProperty('value', true);
      expect(byEvent).toEqual({ value: 2, sources: [located.source, home.source] });
      expect(diagonal).toEqual({ value: 2 });
      expect(settings).toEqual({ value: 'mapSize,speed,speedMultiplier' });
      expect(privateField).toHaveProperty('error.hidden', 'game.mapWidth');
      expect(JSON.stringify(facts)).not.toContain('mapWidth');
      expect(JSON.stringify(facts)).not.toContain('mapWrapY');

      const invalid = buildNewspaperFacts(input, { ...metadata, mapWidth: 'ten' });
      const [[[unwrappedCities, , unwrappedEvent]]] = await runner.evaluate({ ...batch, facts: invalid });
      expect(unwrappedCities).toHaveProperty('value', 18);
      expect(unwrappedEvent).toHaveProperty('value', 14);
    });
  });
});
