import { describe, it, expect } from 'vitest';
import { filterEventsByCategory, filterRelayedReports, reportCategories } from '../../../src/knowledge/events/event-filters.js';
import { eventImportanceTiers } from '../../../src/knowledge/events/event-importance.js';

describe('filterEventsByCategory', () => {
  it('should route relayed reports to every assessed category without treating all reports as diplomacy', () => {
    const reports = [
      { Type: 'RelayedMessage', Categories: ['Military', 'Economy'], Content: 'Supply shortage' },
      { Type: 'RelayedMessage', Categories: ['Diplomacy'], Content: 'Peace proposal' },
      { Type: 'RelayedMessage', Categories: ['Others'], Content: 'Other intelligence' },
      { Type: 'RelayedMessage', Categories: [], Content: 'Uncategorized' },
    ];
    const events = { '10': reports };
    expect(filterEventsByCategory(events, 'Military')).toEqual({ '10': [reports[0]] });
    expect(filterEventsByCategory(events, 'Economy')).toEqual({ '10': [reports[0]] });
    expect(filterEventsByCategory(events, 'Diplomacy')).toEqual({ '10': [reports[1]] });
    expect(filterEventsByCategory(events, 'Others')).toEqual({ '10': [reports[2]] });
    expect(events['10']).toHaveLength(4);
  });

  it('should preserve static event filtering and omit turns with no matching events', () => {
    const war = { Type: 'DeclareWar' };
    expect(filterEventsByCategory({
      '9': [{ Type: 'RelayedMessage', Categories: ['Others'] }],
      '10': [war, { Type: 'UnknownEvent' }],
    }, 'Military')).toEqual({ '10': [war] });
  });

  it('should route the canonical renamed types to their mapped categories', () => {
    const buildDone = { Type: 'UnitBuildCompleted' };
    const buildStart = { Type: 'UnitBuildStart' };
    const moved = { Type: 'UnitMoved' };
    const spyResult = { Type: 'EspionageResult' };
    const wltkExtend = { Type: 'CityExtendsWeLoveKingDay' };
    const branch = { Type: 'PlayerAdoptPolicyBranch' };
    const era = { Type: 'TeamSetEra' };
    const events = { '7': [buildDone, buildStart, moved, spyResult, wltkExtend, branch, era] };

    // The build, WLTKD, era, and policy branch types carry Economy; movement is Military only.
    expect(filterEventsByCategory(events, 'Economy')).toEqual({ '7': [buildDone, buildStart, wltkExtend, branch, era] });
    expect(filterEventsByCategory(events, 'Military')).toEqual({ '7': [moved] });
    // Espionage is Diplomacy, and a policy branch adoption maps to both Economy and Diplomacy.
    expect(filterEventsByCategory(events, 'Diplomacy')).toEqual({ '7': [spyResult, branch] });
    // The era change is no longer a System event.
    expect(filterEventsByCategory(events, 'System')).toEqual({});
  });

  it('should route city-state actions to Diplomacy and resource placements to Economy', () => {
    const mission = { Type: 'DiplomaticMissionCompleted' };
    const embassy = { Type: 'CityStateEmbassyEstablished' };
    const placement = { Type: 'PlaceResource' };
    const events = { '7': [mission, embassy, placement] };

    expect(filterEventsByCategory(events, 'Diplomacy')).toEqual({ '7': [mission, embassy] });
    expect(filterEventsByCategory(events, 'Economy')).toEqual({ '7': [placement] });
    expect(filterEventsByCategory(events, 'Military')).toEqual({});
  });

  it('should route capital links and monopolies to Economy, and blockades to Military too', () => {
    const link = { Type: 'CityCapitalConnectionChanged' };
    const blockade = { Type: 'CityBlockadeChanged', Status: false };
    const monopoly = { Type: 'ResourceMonopolyChanged' };
    const events = { '7': [link, blockade, monopoly] };

    expect(filterEventsByCategory(events, 'Economy')).toEqual({ '7': [link, blockade, monopoly] });
    expect(filterEventsByCategory(events, 'Military')).toEqual({ '7': [blockade] });
    expect(filterEventsByCategory(events, 'Diplomacy')).toEqual({});
  });

  it('should drop the pre-remap raw type names, which no longer map to categories', () => {
    const events = {
      '8': [
        { Type: 'PlayerBuilt' }, { Type: 'PlayerBuilding' }, { Type: 'UnitSetXY' },
        { Type: 'EspionageNotificationData' }, { Type: 'CityExtendsWLTKD' }, { Type: 'IdeologyAdopted' },
      ],
    };
    expect(filterEventsByCategory(events, 'Economy')).toEqual({});
    expect(filterEventsByCategory(events, 'Military')).toEqual({});
    expect(filterEventsByCategory(events, 'Diplomacy')).toEqual({});
  });

  describe('given a list of categories', () => {
    it('should keep an event when any listed category matches its type mapping', () => {
      const doTurn = { Type: 'PlayerDoTurn' };
      const tile = { Type: 'TileRevealed' };
      const war = { Type: 'DeclareWar' };
      const unknown = { Type: 'UnknownEvent' };
      const events = { '4': [doTurn, tile, war, unknown] };
      expect(filterEventsByCategory(events, ['Economy', 'System'])).toEqual({ '4': [doTurn, tile, war] });
      expect(filterEventsByCategory(events, ['System'])).toEqual({ '4': [doTurn] });
      expect(filterEventsByCategory(events, [])).toEqual({});
    });

    it('should match relayed reports when any listed category is among their assessed Categories', () => {
      const relayed = { Type: 'RelayedMessage', Categories: ['Military', 'Economy'], Content: 'report' };
      const events = { '6': [relayed] };
      expect(filterEventsByCategory(events, ['Diplomacy', 'Economy'])).toEqual({ '6': [relayed] });
      expect(filterEventsByCategory(events, ['Diplomacy', 'Others'])).toEqual({});
    });

    it('should equal the union of the same filter applied one category at a time', () => {
      const doTurn = { Type: 'PlayerDoTurn' };
      const war = { Type: 'DeclareWar' };
      const tile = { Type: 'TileRevealed' };
      const events = { '4': [doTurn, war], '5': [tile] };
      const union = (['Military', 'System'] as const)
        .flatMap((category) => Object.values(filterEventsByCategory(events, category)).flat());
      const listed = Object.values(filterEventsByCategory(events, ['Military', 'System'])).flat();
      expect(listed).toHaveLength(union.length);
      expect(new Set(listed)).toEqual(new Set(union));
    });

    it('should omit turns with no matching events and keep the input untouched', () => {
      const tile = { Type: 'TileRevealed' };
      const events = { '4': [tile], '5': [] };
      expect(filterEventsByCategory(events, ['Military', 'System'])).toEqual({});
      expect(events['4']).toEqual([tile]);
    });
  });

  it('should give every ranked event type a category, so renames cannot silently drop it', () => {
    // Relayed reports are routed by their own assessed Categories instead of the type mapping.
    const types = eventImportanceTiers.flatMap(tier => tier.types).filter(type => type !== 'RelayedMessage');
    const events = { '9': types.map(type => ({ Type: type })) };
    const routed = new Set<unknown>();
    for (const category of [...reportCategories, 'System'] as const) {
      for (const event of filterEventsByCategory(events, category)['9'] ?? []) routed.add(event.Type);
    }
    expect(types.filter(type => !routed.has(type))).toEqual([]);
  });
});

describe('filterRelayedReports', () => {
  it('should keep every relayed report, the Markdown config, and only turns that hold one', () => {
    const categorized = { Type: 'RelayedMessage', Categories: ['Military'], Content: 'Border build-up' };
    const uncategorized = { Type: 'RelayedMessage', Categories: [], Content: 'Uncategorized' };
    const config = { startLevel: 2 };
    const events = {
      '8': [{ Type: 'DeclareWar' }],
      '9': [{ Type: 'PlayerDoTurn' }, categorized],
      '10': [uncategorized],
      _markdownConfig: config,
    } as any;

    expect(filterRelayedReports(events)).toEqual({ '9': [categorized], '10': [uncategorized], _markdownConfig: config });
    expect(events['9']).toHaveLength(2);
  });
});
