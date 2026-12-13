import { describe, expect, it } from 'vitest';
import type { NewspaperVictoryProgressObservation } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { check, city, event, evidence, fired, player, records, story } from '../../../../helpers/newspaper-rule-stories.js';

/** Record the current count and requirement for a single contender. */
function victoryStanding(track: 'domination' | 'diplomatic' | 'culture', playerID: number, turn: number, count: number, needed: number):
NewspaperVictoryProgressObservation {
  const source = { table: 'VictoryProgress' as const, id: turn, turn, createdAt: turn * 100 };
  if (track === 'domination') return { source, domination: { capitalsNeeded: needed, players: [
    { playerID, capitalsControlled: count, capitalsPercentage: Math.floor(100 * count / needed) },
  ] } };
  if (track === 'diplomatic') return { source, diplomatic: { votesNeeded: needed, players: [{ playerID, delegates: count }] } };
  return { source, culture: { civsNeeded: needed, players: [{ playerID, influentialCivs: count }] } };
}

/** Read one value a rule bound for a fired subject. */
function boundValue(result: Awaited<ReturnType<typeof check>>, rule: string, name: string) {
  return fired(result, rule)[0]?.expressions.find(entry => entry.field === `values.${name}`)?.value;
}

describe('victory watch and obituaries', () => {
  const capitals = 'victory-watch-capital-majority';
  const apollo = 'victory-watch-apollo';
  const spaceship = 'victory-watch-spaceship-majority';
  const obituary = 'civilization-obituary';
  const restored = 'civilization-restored';
  const paris = city(100, 0, 18, 2, 'Paris', { IsCapital: true });

  it.each([
    { rule: apollo, playerID: 0 }, { rule: apollo, playerID: 1 },
    { rule: capitals, playerID: 0 }, { rule: capitals, playerID: 1 },
    { rule: spaceship, playerID: 0 }, { rule: spaceship, playerID: 1 },
  ])('should publish one $rule story about player $playerID in its own or the foreign section', async ({ rule, playerID }) => {
    const baseline: NewspaperVictoryProgressObservation = {
      source: { table: 'VictoryProgress', id: 18, turn: 18, createdAt: 1800 },
      domination: { capitalsNeeded: 5, players: [{ playerID, capitalsControlled: 2, capitalsPercentage: 40 }] },
      science: { players: [{ playerID, apolloComplete: rule === spaceship, partsCompleted: 0 }] },
    };
    const current: NewspaperVictoryProgressObservation = {
      source: { table: 'VictoryProgress', id: 20, turn: 20, createdAt: 2000 },
      domination: { capitalsNeeded: 5, players: [{ playerID, capitalsControlled: 3, capitalsPercentage: 60 }] },
      science: { partsNeeded: 6, players: [{ playerID, apolloComplete: true, partsCompleted: rule === spaceship ? 4 : 0 }] },
    };
    const result = await check([rule], evidence({ cities: [paris], victoryProgress: { baseline, observations: [current] } }));
    const stories = records(result, rule);
    expect(stories).toHaveLength(1);
    expect(stories[0].subject).toBe(`player/${playerID}`);
    expect(stories[0].tags.filter(tag => tag === 'domestic' || tag === 'international'))
      .toEqual([playerID === 0 ? 'domestic' : 'international']);
  });

  it.each([
    { leader: 0, direction: 'outgoing', level: 'Popular', id: 20, holdout: 'Brazil', influentialHere: null },
    { leader: 1, direction: 'incoming', level: 'Popular', id: 20, holdout: null, influentialHere: false },
    { leader: 1, direction: 'incoming', level: 'Dominant', id: 20, holdout: null, influentialHere: true },
    { leader: 1, direction: 'incoming', level: 'Popular', id: 19, holdout: null, influentialHere: null },
    { leader: 1, direction: 'outgoing', level: 'Popular', id: 20, holdout: null, influentialHere: null },
  ] as const)('should identify a holdout only from the matching cultural reading ($leader, $direction, $level, row $id)',
    async ({ leader, direction, level, id, holdout, influentialHere }) => {
      const rule = 'victory-watch-last-influence';
      const baseline = victoryStanding('culture', leader, 18, 0, 2);
      const current = victoryStanding('culture', leader, 20, 1, 2);
      const input = evidence({ victoryProgress: { baseline, observations: [current] } });
      input.culturalInfluence = { observations: [{
        source: { ...current.source, id },
        readings: [{ otherPlayerID: 1, direction, level, percentage: level === 'Popular' ? 72 : 215 }],
      }] };
      const result = await check([rule], input);
      expect(records(result, rule)).toHaveLength(1);
      expect(boundValue(result, rule, 'holdout')).toBe(holdout);
      expect(boundValue(result, rule, 'influentialHere')).toBe(influentialHere);
    });

  it.each([
    { rule: 'victory-watch-last-capital', track: 'domination', needed: 5, before: 3, milestone: 4, miss: 5 },
    { rule: 'victory-watch-diplomatic-majority', track: 'diplomatic', needed: 40, before: 19, milestone: 21, miss: 20 },
    { rule: 'victory-watch-diplomatic-threshold', track: 'diplomatic', needed: 40, before: 38, milestone: 40, miss: 39 },
    { rule: 'victory-watch-influence-majority', track: 'culture', needed: 6, before: 2, milestone: 4, miss: 3 },
    { rule: 'victory-watch-last-influence', track: 'culture', needed: 6, before: 4, milestone: 5, miss: 6 },
  ] as const)('should report $rule when crossed for home and foreign readers', async ({ rule, track, needed, before, milestone, miss }) => {
    for (const playerID of [0, 1]) {
      const baseline = victoryStanding(track, playerID, 18, before, needed);
      const observed = victoryStanding(track, playerID, 20, milestone, needed);
      const reported = await check([rule], evidence({ cities: [paris], victoryProgress: { baseline, observations: [observed] } }));
      expect(records(reported, rule)).toEqual([expect.objectContaining({ subject: `player/${playerID}` })]);
    }

    const baseline = victoryStanding(track, 1, 18, before, needed);
    const observed = victoryStanding(track, 1, 20, milestone, needed);
    const nonMilestone = victoryStanding(track, 1, 20, miss, needed);
    for (const victoryProgress of [{ baseline, observations: [nonMilestone] }, { observations: [observed] }]) {
      expect(fired(await check([rule], evidence({ victoryProgress })), rule)).toEqual([]);
    }
  });

  it.each([
    { track: 'domination', majority: capitals, stronger: 'victory-watch-last-capital', before: 2, beforeNeeded: 4, now: 3, needed: 4, only: 'stronger' },
    { track: 'domination', majority: capitals, stronger: 'victory-watch-last-capital', before: null, beforeNeeded: 3, now: 2, needed: 3, only: 'stronger' },
    { track: 'domination', majority: capitals, stronger: 'victory-watch-last-capital', before: null, beforeNeeded: 2, now: 2, needed: 3, only: 'majority' },
    { track: 'diplomatic', majority: 'victory-watch-diplomatic-majority', stronger: 'victory-watch-diplomatic-threshold', before: 20, beforeNeeded: 40, now: 40, needed: 40, only: 'stronger' },
    { track: 'culture', majority: 'victory-watch-influence-majority', stronger: 'victory-watch-last-influence', before: 2, beforeNeeded: 4, now: 3, needed: 4, only: 'stronger' },
    { track: 'culture', majority: 'victory-watch-influence-majority', stronger: 'victory-watch-last-influence', before: 1, beforeNeeded: 2, now: 2, needed: 3, only: 'majority' },
  ] as const)('should report only the $only milestone in $track from $before/$beforeNeeded to $now/$needed', async ({
    track, majority, stronger, before, beforeNeeded, now, needed, only,
  }) => {
    const baseline = victoryStanding(track, 1, 18, before ?? 1, beforeNeeded);
    if (before === null) baseline.domination!.players = [];
    const observations = [victoryStanding(track, 1, 20, now, needed)];
    const ids = [majority, stronger];
    const result = await check(ids, evidence({ victoryProgress: { baseline, observations } }));
    const reported = only === 'stronger' ? stronger : majority;
    expect(fired(result, reported)).toMatchObject([{ subject: 'player/1' }]);
    expect(fired(result, only === 'stronger' ? majority : stronger)).toEqual([]);
    expect(ids.filter(id => story(result, id, 'player/1'))).toEqual([reported]);
  });

  it('should report new capital, Apollo and ship milestones using the previous reading', async () => {
    const baseline: NewspaperVictoryProgressObservation = {
      source: { table: 'VictoryProgress', id: 18, turn: 18, createdAt: 1800 },
      domination: { capitalsNeeded: 5, players: [{ playerID: 0, capitalsControlled: 2, capitalsPercentage: 40 }] },
      science: { partsNeeded: 6, players: [
        { playerID: 0, apolloComplete: true, partsCompleted: 3 },
        { playerID: 1, apolloComplete: false, partsCompleted: 0 },
        { playerID: 2, apolloComplete: true, partsCompleted: 4 },
      ] },
    };
    const current: NewspaperVictoryProgressObservation = {
      source: { table: 'VictoryProgress', id: 20, turn: 20, createdAt: 2000 },
      domination: { capitalsNeeded: 5, players: [{ playerID: 0, capitalsControlled: 3, capitalsPercentage: 60 }] },
      science: { partsNeeded: 6, players: [
        { playerID: 0, apolloComplete: true, partsCompleted: 4 },
        { playerID: 1, apolloComplete: true, partsCompleted: 0 },
        { playerID: 2, apolloComplete: true, partsCompleted: 5 },
        { playerID: 3, apolloComplete: true, partsCompleted: 5 },
      ] },
    };
    const ids = [capitals, apollo, spaceship];
    const result = await check(ids, evidence({ players: [player(0, 1), player(1, 1), player(2, 1), player(3, 19)],
      cities: [paris], victoryProgress: { baseline, observations: [current] } }));
    expect(fired(result, capitals).map(entry => entry.subject)).toEqual(['player/0']);
    expect(fired(result, apollo).map(entry => entry.subject)).toEqual(['player/1']);
    expect(fired(result, spaceship).map(entry => entry.subject)).toEqual(['player/0']);
    expect([story(result, capitals, 'player/0'), story(result, apollo, 'player/1'), story(result, spaceship, 'player/0')])
      .not.toContain(undefined);
    const noBaseline = await check(ids, evidence({ victoryProgress: { observations: [{ ...current,
      science: { ...current.science!, players: current.science!.players.slice(0, 3) },
    }] } }));
    expect(ids.flatMap(id => fired(noBaseline, id))).toEqual([]);
  });

  it('should distinguish a met civilization taking a majority from first contact with one that already holds it', async () => {
    const reading = (turn: number, players: NonNullable<NewspaperVictoryProgressObservation['domination']>['players']):
    NewspaperVictoryProgressObservation => ({ source: { table: 'VictoryProgress', id: turn, turn, createdAt: turn * 100 },
      domination: { capitalsNeeded: 5, players } });
    const baseline = reading(18, []);
    const current = reading(20, [{ playerID: 1, capitalsControlled: 3, capitalsPercentage: 60 }]);
    const victoryProgress = { baseline, observations: [current] };
    const known = await check([capitals], evidence({ victoryProgress }));
    expect(fired(known, capitals)).toMatchObject([{ subject: 'player/1' }]);
    const newContact = await check([capitals], evidence({ victoryProgress, players: [player(0, 1), player(1, 19)] }));
    expect(fired(newContact, capitals)).toEqual([]);
    const stillHolds = await check([capitals], evidence({ from: 20, to: 22,
      victoryProgress: { baseline: current, observations: [reading(22, current.domination!.players)] } }));
    expect(fired(stillHolds, capitals)).toEqual([]);
  });

  it.each([0, 2])('should give a restoration by player %s precedence over the ordinary liberation', async liberator => {
    const liberation = liberator === 0 ? 'city-liberated' : 'foreign-city-liberated';
    const ids = [obituary, restored, 'city-liberated', 'foreign-city-liberated'];
    const rows = [player(0, 1), player(1, 18, { Cities: 1 }), player(1, 19, { Cities: 0 }),
      player(2, 18, { Cities: 2 }), player(2, 19, { Cities: 1 })];
    const death = await check(ids, evidence({ players: rows }));
    expect(fired(death, obituary)).toMatchObject([{ subject: 'player/1' }]);
    expect(death.state.issues[0]?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleIds: [obituary], subject: 'player/1' }),
    ]));

    const revivalInput = evidence({
      players: [...rows, player(1, 23, { Cities: 1 })], from: 20, to: 25,
      cities: [city(201, 1, 22, 5, 'Rio de Janeiro'), city(202, 1, 22, 6, 'Salvador')],
      events: [
        event('PlayerLiberated', 40, 23, { LiberatingPlayerID: liberator, LiberatedPlayerID: 1, CityID: 201, CityX: 5, CityY: 0 }),
        event('PlayerLiberated', 41, 24, { LiberatingPlayerID: liberator, LiberatedPlayerID: 1, CityID: 202, CityX: 6, CityY: 0 }),
      ],
    });
    const revival = await check(ids, revivalInput, death.state);
    expect(fired(revival, obituary)).toEqual([]);
    expect(fired(revival, restored)).toMatchObject([{ subject: 'player/1', expressions: expect.arrayContaining([
      expect.objectContaining({ field: 'values.observedTurn', value: 23 }),
    ]) }]);
    expect(story(revival, restored, 'player/1')).toBeDefined();
    expect(fired(revival, liberation).map(entry => entry.subject)).toEqual(['event/41']);
    const firstEdition = await check(ids, revivalInput);
    expect(fired(firstEdition, restored)).toEqual([]);
    expect(fired(firstEdition, liberation).map(entry => entry.subject)).toEqual(['event/40', 'event/41']);
  });
});
