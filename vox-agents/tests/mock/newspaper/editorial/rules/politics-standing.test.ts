import { describe, expect, it } from 'vitest';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { gameEvent } from '../../../../helpers/newspaper-editorial.js';
import {
  check, firedSubjects, fixture, playerRow, politicsRuleIds, rule, subjectValue,
} from '../../../../helpers/newspaper-politics.js';

describe('politics desk: standing and national moments', () => {
  it('should evaluate every politics rule without non-hidden errors on an empty evidence window', async () => {
    const audit = await check(fixture({ cutoff: 10, previous: 5 }), await stockEditorialConfig());
    expect(audit.map(entry => entry.rule)).toEqual(expect.arrayContaining(politicsRuleIds));
    for (const id of politicsRuleIds) {
      const record = rule(audit, id);
      expect(record.subjects.every(subject => subject.outcome !== 'error')).toBe(true);
      expect(record.groups.every(group => group.outcome !== 'error')).toBe(true);
    }
  });

  it('should report a major denouncement and both directions of vassalage', async () => {
    const cutoff = 10;
    const denounced = await check(fixture({
      cutoff,
      players: [playerRow(0, cutoff), playerRow(1, cutoff)],
      diplomacy: [
        snapshot(0, cutoff, [relationship(1, 'peace', { denouncedByThem: true })]),
        snapshot(1, cutoff, [relationship(0, 'peace')]),
      ],
    }));
    const denouncement = firedSubjects(rule(denounced, 'denounced-by-major'));
    expect(denouncement).toHaveLength(1);
    expect(denouncement[0].subject).toBe('player/1');
    expect(subjectValue(denouncement[0], 'civilization')).toBe('Brazil');

    const becomes = await check(fixture({
      cutoff,
      players: [playerRow(0, cutoff), playerRow(1, cutoff)],
      diplomacy: [
        snapshot(0, cutoff, [relationship(1, 'peace', { master: 'voluntary' })]),
        snapshot(1, cutoff, [relationship(0, 'peace')]),
      ],
    }));
    const vassal = firedSubjects(rule(becomes, 'becomes-vassal'));
    expect(vassal).toHaveLength(1);
    expect(vassal[0]).toMatchObject({ subject: 'player/1', urgent: true });
    expect(subjectValue(vassal[0], 'master')).toBe('Brazil');

    const gains = await check(fixture({
      cutoff,
      players: [playerRow(0, cutoff), playerRow(1, cutoff)],
      diplomacy: [
        snapshot(0, cutoff, [relationship(1, 'peace', { vassal: 'voluntary' })]),
        snapshot(1, cutoff, [relationship(0, 'peace')]),
      ],
    }));
    const master = firedSubjects(rule(gains, 'gains-vassal'));
    expect(master).toHaveLength(1);
    expect(master[0].subject).toBe('player/1');
    expect(vassal[0].importance).toBeGreaterThan(master[0].importance!);
    expect(subjectValue(master[0], 'vassal')).toBe('Brazil');
  });

  it('should report a new score leader and a separate fall to last place from the short window', async () => {
    const cutoff = 30;
    const leading = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { Score: 100 }), playerRow(1, cutoff, { Score: 90 }), playerRow(2, cutoff, { Score: 80 })],
      beforePlayers: [playerRow(0, 20, { Score: 70 }), playerRow(1, 20, { Score: 90 }), playerRow(2, 20, { Score: 80 })],
    }));
    const leader = firedSubjects(rule(leading, 'score-leader-changes'));
    expect(leader).toHaveLength(1);
    expect(leader[0]).toMatchObject({ subject: 'player/0' });
    expect(subjectValue(leader[0], 'civilization')).toBe('France');
    expect(subjectValue(leader[0], 'tied')).toBe(false);

    const trailing = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { Score: 60 }), playerRow(1, cutoff, { Score: 100 }), playerRow(2, cutoff, { Score: 90 })],
      beforePlayers: [playerRow(0, 20, { Score: 95 }), playerRow(1, 20, { Score: 100 }), playerRow(2, 20, { Score: 90 })],
    }));
    const last = firedSubjects(rule(trailing, 'falls-to-last-place'));
    expect(last).toHaveLength(1);
    expect(last[0].subject).toBe('world');
    expect(subjectValue(last[0], 'count')).toBe(3);

    const smallField = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { Score: 60 }), playerRow(1, cutoff, { Score: 100 })],
      beforePlayers: [playerRow(0, 20, { Score: 95 }), playerRow(1, 20, { Score: 100 })],
    }));
    expect(firedSubjects(rule(smallField, 'falls-to-last-place'))).toEqual([]);
  });

  describe('Golden Age', () => {
    const cutoff = 30;
    /** Record our Golden Age event with Brazil at peace or war at the cutoff. */
    const goldenAge = (id: number, starting: boolean, state: 'peace' | 'war' = 'peace') => fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff), playerRow(1, cutoff)],
      beforePlayers: [playerRow(0, 20), playerRow(1, 20)],
      events: [gameEvent(id, 'PlayerGoldenAge', 28, { PlayerID: 0, Starting: starting })],
      diplomacy: [
        snapshot(0, cutoff, [relationship(1, state)]),
        snapshot(1, cutoff, [relationship(0, state)]),
      ],
    });

    it('should report our Golden Age beginning only while peace is readable at the cutoff', async () => {
      const goldenAgeFired = firedSubjects(rule(await check(goldenAge(1, true)), 'golden-age-begins'));
      expect(goldenAgeFired).toHaveLength(1);
      expect(goldenAgeFired[0].subject).toBe('event/1');
      expect(firedSubjects(rule(await check(goldenAge(2, false)), 'golden-age-begins'))).toEqual([]);
      expect(firedSubjects(rule(await check(goldenAge(1, true, 'war')), 'golden-age-begins'))).toEqual([]);
    });

    it('should report the end of our Golden Age and not its start', async () => {
      const endedFired = firedSubjects(rule(await check(goldenAge(3, false)), 'golden-age-ends'));
      expect(endedFired).toHaveLength(1);
      expect(endedFired[0]).toMatchObject({ subject: 'event/3' });
      expect(firedSubjects(rule(await check(goldenAge(4, true)), 'golden-age-ends'))).toEqual([]);
    });
  });

  it('should report a founded faith that is no longer the majority', async () => {
    const cutoff = 10;
    const drifted = await check(fixture({
      cutoff, players: [playerRow(0, cutoff, { FoundedReligion: 'Taoism', MajorityReligion: 'Buddhism' })],
    }));
    const fired = firedSubjects(rule(drifted, 'faith-drifts'));
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({ subject: 'world' });
    expect(subjectValue(fired[0], 'founded')).toBe('Taoism');
    expect(subjectValue(fired[0], 'majorityFaith')).toBe('Buddhism');

    const steady = await check(fixture({
      cutoff, players: [playerRow(0, cutoff, { FoundedReligion: 'Taoism', MajorityReligion: 'Taoism' })],
    }));
    expect(firedSubjects(rule(steady, 'faith-drifts'))).toEqual([]);

    // The recording stores -1 when no religion was founded.
    const none = await check(fixture({
      cutoff, players: [playerRow(0, cutoff, { FoundedReligion: -1, MajorityReligion: 'Buddhism' })],
    }));
    expect(firedSubjects(rule(none, 'faith-drifts'))).toEqual([]);
  });

  it('should report an era change in the recent window', async () => {
    const cutoff = 30;
    const advanced = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { Era: 'Renaissance Era' })],
      beforePlayers: [playerRow(0, 20, { Era: 'Medieval Era' })],
    }));
    const eraFired = firedSubjects(rule(advanced, 'new-era'));
    expect(eraFired).toHaveLength(1);
    expect(eraFired[0].subject).toBe('world');
    expect(subjectValue(eraFired[0], 'era')).toBe('Renaissance Era');

    const steady = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { Era: 'Medieval Era' })],
      beforePlayers: [playerRow(0, 20, { Era: 'Medieval Era' })],
    }));
    expect(firedSubjects(rule(steady, 'new-era'))).toEqual([]);
  });
});
