import { describe, expect, it } from 'vitest';
import { relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import {
  check, firedSubjects, fixture, playerRow, politicsConfig, rule, subjectValue, warEvidence,
} from '../../../../helpers/newspaper-politics.js';

describe('politics desk: war pairs', () => {
  it('should report weariness only from our own directional war record', async () => {
    const weary = await check(warEvidence({ warWeariness: 60 }));
    const fired = firedSubjects(rule(weary, 'war-weariness-sets-in'));
    expect(fired).toHaveLength(1);
    expect(fired[0].subject).toBe('pair/0/1');
    expect(subjectValue(fired[0], 'opponent')).toBe('Brazil');
    expect(subjectValue(fired[0], 'wearinessPercent')).toBe(60);

    const rested = await check(warEvidence({ warWeariness: 20 }));
    expect(firedSubjects(rule(rested, 'war-weariness-sets-in'))).toEqual([]);
  });

  it('should turn war coverage when the score crosses the threshold in either direction', async () => {
    const against = await check(warEvidence({ warScore: -30 }));
    const losing = firedSubjects(rule(against, 'war-turns-against-us'));
    expect(losing).toHaveLength(1);
    expect(losing[0]).toMatchObject({ subject: 'pair/0/1' });
    expect(subjectValue(losing[0], 'score')).toBe(-30);

    const { constants } = await politicsConfig();
    const distant = await check(warEvidence({ warScore: -30 }, constants.distances.regional + 5));
    const distantLoss = firedSubjects(rule(distant, 'war-turns-against-us'));
    expect(distantLoss).toHaveLength(1);
    expect(losing[0].importance).toBeGreaterThan(distantLoss[0].importance!);

    const forward = await check(warEvidence({ warScore: 30 }));
    const winning = firedSubjects(rule(forward, 'war-turns-our-way'));
    expect(winning).toHaveLength(1);
    expect(winning[0].subject).toBe('pair/0/1');
    expect(subjectValue(winning[0], 'score')).toBe(30);
    expect(subjectValue(winning[0], 'wearinessPercent')).toBeNull();
    // A winning account carries our own weariness reading when one was recorded.
    const [wearyWinning] = firedSubjects(rule(await check(warEvidence({ warScore: 32, warWeariness: 60 })), 'war-turns-our-way'));
    expect(subjectValue(wearyWinning, 'wearinessPercent')).toBe(60);

    const stalemate = await check(warEvidence({ warScore: 10 }));
    expect(firedSubjects(rule(stalemate, 'war-turns-against-us'))).toEqual([]);
    expect(firedSubjects(rule(stalemate, 'war-turns-our-way'))).toEqual([]);
  });

  it('should report peace after a war with a major but not while the war continues', async () => {
    const cutoff = 30;
    const before = 25;
    /** Record a war at the previous check and the given state at the cutoff. */
    const pair = (state: 'peace' | 'war') => fixture({
      cutoff, previous: before,
      players: [playerRow(0, cutoff), playerRow(1, cutoff)],
      beforePlayers: [playerRow(0, before), playerRow(1, before)],
      diplomacy: [
        snapshot(0, before, [relationship(1, 'war')]),
        snapshot(1, before, [relationship(0, 'war')]),
        snapshot(0, cutoff, [relationship(1, state)]),
        snapshot(1, cutoff, [relationship(0, state)]),
      ],
    });
    const peaceFired = firedSubjects(rule(await check(pair('peace')), 'peace-returns'));
    expect(peaceFired).toHaveLength(1);
    expect(peaceFired[0].subject).toBe('world');
    expect(firedSubjects(rule(await check(pair('war')), 'peace-returns'))).toEqual([]);
  });
});
