import { describe, expect, it } from 'vitest';
import type {
  NewspaperCongressObservation, NewspaperSnapshot, NewspaperTacticalZone
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { reference } from '../../../../../src/newspaper/editorial/facts/model.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';
import { city, compile, event, evidence, foreign, identity, own, player } from '../../../../helpers/newspaper-fact-runtime.js';

describe('newspaper fact runtime: public views', () => {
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
      expect(namedValue).toEqual({ error: expect.objectContaining({ field: 'values.when' }), sources: [source] });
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
        "self.complaintShare(['gold', 'distress', 'famine']) >= 1 / 3",
        "self.complaintShare(['gold', 'distress', 'famine'])",
      ]);
      const groups = [{ expressions: [0, 1], subjects: [{}] }];
      // Both reads cite the receiver's row and every city of its own that was read, never the foreign city.
      for (const { cities, cited, share, passes } of [
        { cities: [gold, science, culture, unreadable, balanced, away],
          cited: [gold, science, culture, unreadable, balanced], share: 1 / 3, passes: true },
        { cities: [gold, science, culture, religion], cited: [gold, science, culture, religion], share: 1 / 4, passes: false },
        { cities: [unreadable, balanced], cited: [unreadable, balanced], share: 0, passes: false },
        { cities: [], cited: [], share: 0, passes: false },
      ]) {
        const sources = [own.source, ...cited.map(row => row.source)];
        const facts = buildNewspaperFacts(evidence(cities), identity);
        const [[[condition, result]]] = await runner.evaluate({ facts, groups });
        expect(condition).toEqual({ value: passes, sources });
        expect(result).toEqual({ value: share, sources });
      }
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
      ]);
      const [[[known, hidden, unseenCapital, nil, sorted, original, count]]] = await runner.evaluate({
        facts: buildNewspaperFacts(evidence([home, foreignCity]), identity),
        groups: [{ expressions: [0, 1, 2, 3, 4, 5, 6], subjects: [{ city: reference('city', 2) }] }],
      });
      expect(known).toEqual({ value: true, sources: [foreignCity.source] });
      expect(hidden).toHaveProperty('error.hidden', 'city.foodPerTurn');
      expect(unseenCapital).toHaveProperty('error.hidden', 'player.capital');
      expect(nil).toEqual({ value: true, sources: [home.source] });
      expect(sorted).toHaveProperty('value', 2);
      expect(original).toHaveProperty('value', 1);
      expect(count).toEqual({ value: 4 });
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
