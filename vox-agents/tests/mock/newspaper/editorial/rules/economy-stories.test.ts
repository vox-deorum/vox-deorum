import { describe, expect, it } from 'vitest';
import type { NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { check, city, event, fired, records } from '../../../../helpers/newspaper-rule-stories.js';
import { bound, daily, firing, printedStory, scene } from '../../../../helpers/newspaper-scenes.js';

type Values = NewspaperSnapshot['values'];

/** Compare two readings of our own national figures. */
const ours = (before: Values, after: Values, events: ReturnType<typeof event>[] = []) =>
  scene([{ turn: 18, players: { 0: before, 1: {} } }, { turn: 20, players: { 0: after, 1: {} } }], events);

/** Compare the production of our cities, keyed by name, on two turns. */
function workshops(before: Record<string, number>, after: Record<string, number>, first = 18) {
  const names = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  /** Record the cities we held on one turn. */
  const day = (turn: number, output: Record<string, number>) => ({
    turn, players: { 0: { Cities: Object.keys(output).length }, 1: {} },
    cities: Object.entries(output).map(([name, ProductionPerTurn]) => city(100 + names.indexOf(name), 0, turn, 4 * names.indexOf(name), name, { ProductionPerTurn })),
  });
  return scene([day(first, before), day(20, after)]);
}

/** Record incoming routes from Brazil. */
const routes = (count: number) => ({ IncomingTradeRoutes: count
  ? Object.fromEntries(Array.from({ length: count }, (_, index) => [`Rio ${index} (Brazil) => Paris (France)`, { TurnsLeft: 9, Domain: 'Land' }]))
  : [] });

describe('economy desk', () => {
  it.each([
    { rule: 'income-milestone', field: 'GoldPerTurn' }, { rule: 'science-milestone', field: 'SciencePerTurn' },
    { rule: 'culture-milestone', field: 'CulturePerTurn' }, { rule: 'faith-milestone', field: 'FaithPerTurn' },
  ])('should print $rule for the highest milestone passed', async ({ rule, field }) => {
    const result = await check([rule], ours({ [field]: 90 }, { [field]: 260 }));
    expect(bound(result, rule)).toEqual({ output: 260, previousOutput: 90, milestone: 250 });
    printedStory(result, rule);
    expect(await firing(rule, ours({ [field]: 110 }, { [field]: 240 }))).toEqual([]);
    expect(await firing(rule, ours({ [field]: 120 }, { [field]: 90 }))).toEqual([]);
    expect(await firing(rule, ours({}, { [field]: 260 }))).toEqual([]);
  });

  describe('city production', () => {
    const milestone = 'production-milestone', leader = 'workshop-city-changes', slump = 'national-output-slumps';

    it('should add up our cities for a milestone, including a new one', async () => {
      const result = await check([milestone], workshops({ Paris: 50, Lyon: 40 }, { Paris: 55, Lyon: 42, Tours: 5 }));
      expect(bound(result, milestone)).toEqual({ output: 102, previousOutput: 90, milestone: 100 });
      printedStory(result, milestone);
    });

    it('should not mistake a lost city for growth past a milestone it already met', async () => {
      expect(await firing(milestone, workshops({ Paris: 90, Lyon: 60 }, { Paris: 105 }))).toEqual([]);
    });

    it('should name the new top city and the one it overtook', async () => {
      const result = await check([leader], workshops({ Paris: 30, Lyon: 20 }, { Paris: 32, Lyon: 41 }, 0));
      expect(bound(result, leader)).toMatchObject({ topCity: 'Lyon', production: 41, formerCity: 'Paris', formerCityProduction: 32 });
      printedStory(result, leader);
      expect(await firing(leader, workshops({ Paris: 30, Lyon: 20 }, { Paris: 41, Lyon: 41 }, 0))).toEqual([]);
      expect(await firing(leader, workshops({ Paris: 30, Lyon: 20 }, { Lyon: 21, Tours: 5 }, 0))).toEqual([]);
      expect(await firing(leader, workshops({}, { Paris: 5, Lyon: 3 }, 0))).toEqual([]);
    });

    it('should report a second change of leader in the next issue', async () => {
      /** Set the production of Paris, Lyon and Tours on one turn. */
      const day = (turn: number, ...output: number[]) => ({ turn, players: { 0: { Cities: 3 }, 1: {} },
        cities: ['Paris', 'Lyon', 'Tours'].map((name, index) => city(100 + index, 0, turn, 4 * index, name, { ProductionPerTurn: output[index] })) });
      const days = [day(18, 30, 20, 10), day(20, 30, 40, 10)];
      const opening = await check([leader], scene(days));
      printedStory(opening, leader);
      const next = await check([leader], scene([...days, day(25, 30, 40, 50)]), opening.state);
      expect(bound(next, leader)).toMatchObject({ topCity: 'Tours', formerCity: 'Lyon' });
      printedStory(next, leader);
    });

    it('should report the larger fall in science or production', async () => {
      const result = await check([slump], workshops({ Paris: 60, Lyon: 40 }, { Paris: 40, Lyon: 20 }, 10));
      expect(bound(result, slump)).toEqual({ product: 'production', output: 60, previousOutput: 100, dropPercentage: 40 });
      printedStory(result, slump);

      const science = await check([slump], scene([{ turn: 10, players: { 0: { SciencePerTurn: 80 }, 1: {} } }, { turn: 20, players: { 0: { SciencePerTurn: 60 }, 1: {} } }]));
      expect(bound(science, slump)).toMatchObject({ product: 'science', dropPercentage: 25 });
      // Without Lyon's current output, the earlier total cannot be compared.
      expect(await firing(slump, workshops({ Paris: 60, Lyon: 40 }, { Paris: 40 }, 10))).toEqual([]);
      expect(await firing(slump, workshops({ Paris: 40 }, { Paris: 20 }, 10))).toEqual([]);
      expect(await firing(slump, workshops({ Paris: 100 }, { Paris: 80 }, 10))).toEqual([]);
    });

    it('should report a fall in one product right after a fall in the other', async () => {
      /** Record science and the production of Paris on one turn. */
      const day = (turn: number, SciencePerTurn: number, made: number) => ({ turn, players: { 0: { SciencePerTurn, Cities: 1 }, 1: {} },
        cities: [city(100, 0, turn, 0, 'Paris', { ProductionPerTurn: made })] });
      const days = [day(90, 100, 100), day(95, 100, 100), day(100, 65, 100)];
      const opening = await check([slump], scene(days));
      expect(bound(opening, slump)).toMatchObject({ product: 'science' });
      expect(fired(await check([slump], scene([...days, day(105, 65, 100)]), opening.state), slump, true)).toEqual([]);
      const next = await check([slump], scene([...days, day(105, 100, 60)]), opening.state);
      expect(bound(next, slump)).toMatchObject({ product: 'production', dropPercentage: 40 });
    });

    it('should stay silent when one of our current cities has no reading', async () => {
      /** Count one more city than the paper can read. */
      const missing = (input: ReturnType<typeof workshops>) => {
        input.players.find(row => row.subjectID === 0)!.values.Cities = input.cities.length + 1;
        return input;
      };
      expect(await firing(slump, missing(workshops({ Paris: 60, Lyon: 40 }, { Paris: 40, Lyon: 20 }, 10)))).toEqual([]);
      expect(await firing(milestone, missing(workshops({ Paris: 50, Lyon: 40 }, { Paris: 60, Lyon: 42 })))).toEqual([]);
      expect(await firing(leader, missing(workshops({ Paris: 30, Lyon: 20 }, { Paris: 32, Lyon: 41 }, 0)))).toEqual([]);
    });
  });

  describe('resources', () => {
    const shortage = 'strategic-resource-shortage', secured = 'strategic-resource-secured', ends = 'luxury-supply-ends';
    /** Record strategic resources as available and total, and luxuries as a count. */
    const holding = (Resources: Record<string, string | number>) => ({ Resources });

    it('should report a strategic shortage when it begins', async () => {
      const result = await check([shortage], ours(holding({ Iron: '0 / 2', Horses: '-1 / 2' }), holding({ Iron: '-2 / 2', Horses: '-1 / 2' })));
      expect(bound(result, shortage)).toEqual({ resource: 'Iron', resourceEntry: 'Iron', shortfall: 2 });
      printedStory(result, shortage);
    });

    it('should list two shortages without linking a single article', async () => {
      const result = await check([shortage], ours(holding({ Iron: '1 / 2' }), holding({ Iron: '-1 / 2', Coal: '-3 / 0' })));
      expect(bound(result, shortage)).toEqual({ resource: 'Iron and Coal', resourceEntry: null, shortfall: null });
      expect(printedStory(result, shortage).targets).toEqual([]);
    });

    it('should report a new strategic supply, including one revealed since the last issue', async () => {
      const result = await check([secured], ours(holding({ Silk: 1 }), holding({ Silk: 1, Iron: '4 / 4' })));
      expect(bound(result, secured)).toEqual({ resource: 'Iron', resourceEntry: 'Iron', supply: 4 });
      printedStory(result, secured);
      expect(await firing(secured, ours(holding({ Iron: '1 / 2' }), holding({ Iron: '4 / 6' })))).toEqual([]);
    });

    it('should leave a supply that arrived in a deal to the deal story', async () => {
      const imported = (resource: string) => event('DealMade', 50, 19, {
        FromPlayerID: 1, ToPlayerID: 0, FromGives: [`4 ${resource}`], ToGives: ['100 Gold'],
        TradedItems: [{ FromPlayerID: 1, ItemType: 'Resources', Data1: 1, Data2: 4 }, { FromPlayerID: 0, ItemType: 'Gold', Data1: 100 }],
      });
      expect(await firing(secured, ours(holding({ Iron: '0 / 0' }), holding({ Iron: '4 / 4' }), [imported('Iron')]))).toEqual([]);
      expect(await firing(secured, ours(holding({ Iron: '0 / 0' }), holding({ Iron: '4 / 4' }), [imported('Silk')]))).toEqual(['world']);
      const exported = event('DealMade', 50, 19, {
        FromPlayerID: 0, ToPlayerID: 1, FromGives: ['2 Iron'], ToGives: ['100 Gold'],
        TradedItems: [{ FromPlayerID: 0, ItemType: 'Resources', Data1: 1, Data2: 2 }, { FromPlayerID: 1, ItemType: 'Gold', Data1: 100 }],
      });
      expect(await firing(secured, ours(holding({ Iron: '0 / 0' }), holding({ Iron: '2 / 2' }), [exported]))).toEqual(['world']);
    });

    it('should report a luxury that runs out, ignoring strategic resources and stock that remains', async () => {
      const result = await check([ends], ours(holding({ Silk: 1, Gems: 3, Iron: '1 / 1' }), holding({ Silk: 0, Gems: 1, Iron: '0 / 0' })));
      expect(bound(result, ends)).toEqual({ resource: 'Silk', resourceEntry: 'Silk' });
      printedStory(result, ends);
      expect(await firing(ends, ours(holding({}), holding({ Silk: 0 })))).toEqual([]);
    });
  });

  describe('trade routes', () => {
    const arrive = 'foreign-merchants-arrive', depart = 'foreign-merchants-depart', idle = 'idle-trade-capacity';

    it('should report foreign routes that begin or all end', async () => {
      const opened = await check([arrive], ours(routes(0), routes(1)));
      expect(bound(opened, arrive)).toEqual({ routes: 1 });
      printedStory(opened, arrive);
      const closed = await check([depart], ours(routes(2), routes(0)));
      expect(bound(closed, depart)).toEqual({ routes: 2 });
      printedStory(closed, depart);
      expect(await firing(arrive, ours(routes(1), routes(3)))).toEqual([]);
      expect(await firing(depart, ours(routes(1), routes(0)))).toEqual([]);
      expect(await firing(arrive, ours({}, routes(2)))).toEqual([]);
    });

    it('should report capacity only after it has been unused for the whole span', async () => {
      /** Repeat one route map for France on every turn. */
      const span = (first: number, last: number, OutgoingTradeRoutes: unknown) => daily(first, last, { players: { 0: { OutgoingTradeRoutes }, 1: {} } });
      const result = await check([idle], scene(span(5, 20, { Available: 2 })));
      expect(bound(result, idle)).toEqual({ idleRoutes: 2, idleTurns: 10 });
      printedStory(result, idle);
      expect(await firing(idle, scene([...span(5, 14, []), ...span(15, 20, { Available: 2 })]))).toEqual([]);
    });
  });

  it.each([
    { units: 18, supply: 20, rule: 'army-nears-supply-limit' }, { units: 20, supply: 20, rule: 'army-nears-supply-limit' },
    { units: 21, supply: 20, rule: 'army-exceeds-supply' }, { units: 17, supply: 20, rule: undefined },
  ])('should tell $units units on a supply of $supply through $rule', async ({ units, supply, rule }) => {
    const rules = ['army-nears-supply-limit', 'army-exceeds-supply'];
    const result = await check(rules, ours({}, { MilitaryUnits: units, MilitarySupply: supply }));
    expect(rules.filter(id => fired(result, id).length)).toEqual(rule ? [rule] : []);
    if (rule) {
      expect(bound(result, rule)).toMatchObject({ units, supply });
      printedStory(result, rule);
    }
  });

  it('should print treasury news under economy', async () => {
    const rule = 'treasury-falls-into-deficit';
    const [record] = records(await check([rule], scene([
      { turn: 10, players: { 0: { GoldPerTurn: 5 } } }, { turn: 20, players: { 0: { GoldPerTurn: -5 } } },
    ])), rule);
    expect(record.tags).toContain('economy');
  });
});
