import { describe, expect, it } from 'vitest';
import { context, event, evidence, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { expectStory } from '../../../../helpers/newspaper-editorial.js';
import { city, home, publish, ruleStory, type Published } from './foreign-desk-support.js';

/** Read the rated importance of one subject of a stock rule. */
function importance({ audit }: Published, rule: string, subject: string) {
  return audit(rule).subjects.find(entry => entry.subject === subject)!.importance!;
}

describe('stock foreign desk: city-states and elections', () => {
  it('should give tribute more weight for proximity, our involvement, and ties to the city-state', async () => {
    const targets = [10, 14, 10, 11, 12, 13];
    const calls = targets.map((target, index) => {
      const collector = index === 2 ? 0 : 1;
      return event('PlayerBullied', index + 1, 9, collector, target, {
        BullyingPlayerID: collector, MinorPlayerID: target, Amount: 100, YieldType: 'Gold',
      });
    });
    const history = [
      snapshot(0, 5, [relationship(1), relationship(10), relationship(11, 'peace', { friendship: true }),
        relationship(12), relationship(13, 'peace', { protected: true }), relationship(14)]),
      snapshot(12, 5, [], { majorAllyPlayerID: 0 }),
      snapshot(0, 10, [relationship(1), relationship(11), relationship(13, 'peace', { protected: false, proximity: 'Close' })]),
    ];
    const locations = [...new Set(targets)].filter(id => id !== 13)
      .map(id => city(id + 20, 8, id, context.playerNames![id], id === 14 ? 3 : 30));
    const published = await publish(evidence(calls, history), [home, ...locations]);
    const weight = (id: number) => importance(published, 'city-state-tribute', `event/${id}`);
    expect(published.fired('city-state-tribute')).toHaveLength(calls.length);
    for (const id of [2, 3, 4, 5, 6]) expect(weight(id)).toBeGreaterThan(weight(1));
    expect(weight(5)).toBeGreaterThan(weight(4));
    const coverage = published.result.decision.coverage?.candidates.filter(item => item.template === 'city-state-tribute-account');
    expect(coverage).toHaveLength(calls.length);
  });

  it.each([true, false])('should cover both changes of the same alliance in one article (returned: %s)', async returned => {
    const first = returned ? 1 : 0;
    const last = 1 - first;
    const published = await publish(evidence([
      event('SetAlly', 1, 7, 10, first, { MinorPlayerID: 10, OldAllyPlayerID: last, NewAllyPlayerID: first }),
      event('SetAlly', 2, 8, 11, 2, { MinorPlayerID: 11, OldAllyPlayerID: 1, NewAllyPlayerID: 2 }),
      event('SetAlly', 3, 10, 10, last, { MinorPlayerID: 10, OldAllyPlayerID: first, NewAllyPlayerID: last }),
    ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(11)])]), [home, city(20, 10, 10, 'Geneva', 4)]);
    const id = 'city-state-ally-reversal';
    expect(published.fired(id)).toEqual(['event/3']);
    expect(ruleStory(published, id, 'event/3').values).toMatchObject({ returned, turnsApart: 3, other: 'Brazil' });
    expect(published.fired('city-state-ally-gained')).toEqual([]);
    expect(published.fired('city-state-ally-defects')).toEqual([]);
    expectStory(published, id, ['Geneva']);
  });

  it('should report Geneva changing sides and exclude a city-state that merely lost its ally', async () => {
    const published = await publish(evidence([
      event('SetAlly', 1, 9, 10, 1, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
      event('SetAlly', 2, 9, 11, 0, { MinorPlayerID: 11, OldAllyPlayerID: 0, NewAllyPlayerID: -1 }),
      event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
    ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(11), relationship(12)])]), [
      home, city(20, 10, 10, 'Geneva', 4), city(21, 10, 11, 'Sidon', 5), city(22, 10, 12, 'Riga', 16),
    ]);
    // Distant Riga also qualifies; nearby Geneva scores higher and is printed.
    expect(published.fired('city-state-ally-defects')).toEqual(['event/1', 'event/3']);
    expectStory(published, 'city-state-ally-defects', ['Geneva', 'Brazil']);
  });

  it('should report a new ally’s distance from our capital even when another of our cities is closer', async () => {
    const input = evidence([
      event('SetAlly', 1, 9, 10, 0, { MinorPlayerID: 10, OldAllyPlayerID: -1, NewAllyPlayerID: 0 }),
    ], [snapshot(0, 10, [relationship(10)])]);
    const geneva = city(20, 10, 10, 'Geneva', 18);
    const published = await publish(input, [
      { ...home, values: { ...home.values, IsCapital: true } },
      city(11, 10, 0, 'Lyon', 16),
      { ...geneva, values: { ...geneva.values, IsCapital: true } },
    ]);
    expectStory(published, 'city-state-ally-gained', ['Geneva']);
    expect(ruleStory(published, 'city-state-ally-gained', 'event/1').values.distance).toBe(18);
  });

  it('should weigh proximity and protection when a city-state defects', async () => {
    /** Publish Geneva and Riga defecting to Brazil, with optional protection of Riga. */
    const defections = async (protectsRiga = false) => {
      const input = evidence([
        event('SetAlly', 1, 9, 10, 1, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
        event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
      ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(12, 'peace', { protected: protectsRiga })])]);
      return publish(input, [home, city(20, 10, 10, 'Geneva', 4), city(22, 10, 12, 'Riga', 30)]);
    };
    const rule = 'city-state-ally-defects';
    const plain = await defections();
    expect(plain.fired(rule)).toEqual(['event/1', 'event/3']);
    expect(importance(plain, rule, 'event/3')).toBeLessThan(importance(plain, rule, 'event/1'));
    const protectedState = await defections(true);
    expect(importance(protectedState, rule, 'event/3')).toBeGreaterThan(importance(plain, rule, 'event/3'));
  });

  it('should rate a distant city-state below one whose location is unknown, as for a distant major', async () => {
    const published = await publish(evidence([
      event('SetAlly', 2, 9, 11, 1, { MinorPlayerID: 11, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
      event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
    ], [snapshot(0, 10, [relationship(1), relationship(11), relationship(12)])]), [home, city(22, 10, 12, 'Riga', 30)]);
    const rule = 'city-state-ally-defects';
    expect(published.fired(rule)).toEqual(['event/2', 'event/3']);
    expect(importance(published, rule, 'event/3')).toBeLessThan(importance(published, rule, 'event/2'));
  });

  it('should report a city-state alliance ending when the game explicitly records no successor', async () => {
    const published = await publish(evidence([
      event('SetAlly', 1, 9, 10, 0, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: -1 }),
      event('SetAlly', 2, 9, 11, 0, { MinorPlayerID: 11, OldAllyPlayerID: 0 }),
      event('SetAlly', 3, 9, 12, 1, { MinorPlayerID: 12, OldAllyPlayerID: 0, NewAllyPlayerID: 1 }),
    ], [snapshot(0, 10, [relationship(1), relationship(10), relationship(11), relationship(12)])]));
    expect(published.fired('city-state-ally-lost')).toEqual(['event/1']);
  });

  it('should report an election failure only when the city-state has a name', async () => {
    const outcome = { PlayerID: 0, InfluenceChange: -8 };
    const published = await publish(evidence([
      event('ElectionResultFailure', 1, 9, 0, 10, { ...outcome, CityState: 'Geneva' }),
      event('ElectionResultFailure', 2, 9, 0, 11, outcome),
      event('ElectionResultFailure', 3, 9, 0, 12, { ...outcome, CityState: '   ' }),
    ], [snapshot(0, 8, [])]));
    expect(published.fired('election-operation')).toEqual(['event/1']);
    expectStory(published, 'election-operation', ['Geneva']);
  });

  it('should print different copy for successful and failed election operations', async () => {
    const copy = await Promise.all(['Success', 'Failure'].map(async outcome => {
      const published = await publish(evidence([
        event(`ElectionResult${outcome}`, 1, 9, 0, 10, {
          PlayerID: 0, CityState: 'Geneva', InfluenceChange: outcome === 'Success' ? 8 : -8,
        }),
      ], [snapshot(0, 8, [])]));
      const { item } = expectStory(published, 'election-operation', ['Geneva']);
      return JSON.stringify([item.headline, item.body]);
    }));
    expect(copy[0]).not.toBe(copy[1]);
  });

  it('should use the prewar relationships for attacks on friends, allies and city-state captures', async () => {
    const published = await publish(evidence([
      ...[10, 11, 12, 13].map((target, index) => event('DeclareWar', index + 1, 9, 1, target, { IsAggressor: true })),
      ...[10, 11, 12, 13].map((target, index) => event('CityCaptureComplete', index + 5, 9, 1, target, {
        OldOwnerID: target, NewOwnerID: 1, IsConquest: true, IsCapital: true,
      })),
      event('DeclareWar', 9, 9, 2, 3, { IsAggressor: true }),
    ], [
      snapshot(0, 8, [
        relationship(1), relationship(2, 'peace', { friendship: true }), relationship(3, 'peace', { friendship: true }),
        relationship(10, 'peace', { friendship: true, ally: true }),
        relationship(11, 'peace', { friendship: true }), relationship(12), relationship(13, 'peace', { friendship: true }),
      ]),
      snapshot(10, 8, [], { majorAllyPlayerID: 0 }),
      snapshot(11, 8, [], { majorAllyPlayerID: 1 }),
      snapshot(12, 8, [], { majorAllyPlayerID: null }),
      snapshot(13, 8, []),
      snapshot(0, 10, [relationship(1), relationship(2), relationship(3), relationship(10), relationship(11), relationship(12), relationship(13)]),
    ]));
    expect(published.fired('ally-city-state-attacked')).toEqual(['incident/war/9/1']);
    expect(published.fired('friendly-city-state-attacked')).toEqual(['incident/war/9/2']);
    expect(published.fired('ally-city-state-captured')).toEqual(['event/5']);
    expect(published.fired('friendly-city-state-captured')).toEqual(['event/6']);
    expect(published.fired('war-between-friends')).toEqual(['incident/war/9/9']);
  });

  it('should skip a city-state capture when the captor is visible but unnamed', async () => {
    const published = await publish(evidence([
      event('CityCaptureComplete', 1, 9, 6, 10, { OldOwnerID: 10, NewOwnerID: 6, IsConquest: true }),
      event('CityCaptureComplete', 2, 9, 1, 11, { OldOwnerID: 11, NewOwnerID: 1, IsConquest: true }),
    ], [
      snapshot(0, 8, [relationship(1), relationship(6), relationship(10, 'peace', { ally: true }), relationship(11, 'peace', { ally: true })]),
      snapshot(6, 8, []),
      snapshot(10, 8, [], { majorAllyPlayerID: 0 }),
      snapshot(11, 8, [], { majorAllyPlayerID: 0 }),
    ]));
    expect(published.fired('ally-city-state-captured')).toEqual(['event/2']);
    expect(published.audit('ally-city-state-captured').subjects)
      .toContainEqual(expect.objectContaining({ subject: 'event/1', outcome: 'false' }));
  });
});
