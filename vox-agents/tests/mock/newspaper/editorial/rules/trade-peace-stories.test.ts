import { describe, expect, it } from 'vitest';
import { event as diplomacyEvent, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { check, event, evidence, fired, player, records, story } from '../../../../helpers/newspaper-rule-stories.js';

/** Use the recorded route labels that the trade fact reconciles with player identities. */
function routes(turn: number, ...partners: string[]) {
  return player(0, turn, { OutgoingTradeRoutes: Object.fromEntries(partners.map((name, i) =>
    [`Home (France) => Port ${i} (${name})`, { TurnsLeft: 8 }])) });
}

describe('trade and peace stories', () => {
  const dominant = 'trade-partner-becomes-dominant', lost = 'trade-partner-lost';

  it('should combine a plundered market with the new majority in one story', async () => {
    const players = [
      player(1, 1), player(2, 1), player(3, 1),
      routes(18, 'Brazil', 'Brazil', 'India', 'India', 'Iroquois'),
      routes(19, 'Brazil', 'Brazil', 'Brazil', 'Iroquois'),
      routes(20, 'Brazil', 'Brazil', 'Brazil', 'Iroquois', 'Iroquois'),
    ];
    const events = [41, 42].map(id =>
      event('PlayerPlunderedTradeRoute', id, 19, { OriginOwnerID: 0, DestinationOwnerID: 2 }));
    const result = await check([dominant, lost], evidence({ players, events }));
    const items = records(result, lost);
    expect(items).toHaveLength(1);
    expect(items[0].ruleIds).toContain(dominant);
  });

  it('should distinguish a new majority from a tie and report the war and plunder behind a partner loss', async () => {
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
    expect(fired(result, lost)).toMatchObject([{ subject: 'player/1', sources: expect.arrayContaining([plunder.source, war.source]) }]);
    expect(story(result, dominant, 'player/1')).toBeDefined();
    expect(story(result, lost, 'player/1')).toBeDefined();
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
    expect(fired(rebuilt, recovery)).toMatchObject([{ subject: 'pair/0/1' }]);
    expect(records(rebuilt, recovery)).toHaveLength(1);
    const later = await check([recovery], at(23, 160, 20), rebuilt.state);
    expect(fired(later, recovery)).toEqual([]);
  });
});
