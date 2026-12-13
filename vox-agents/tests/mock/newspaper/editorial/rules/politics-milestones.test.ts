import { describe, expect, it } from 'vitest';
import { gameEvent } from '../../../../helpers/newspaper-editorial.js';
import {
  check, firedSubjects, fixture, playerRow, rule, subjectValue,
} from '../../../../helpers/newspaper-politics.js';

describe('politics desk: ideology, faith and trade milestones', () => {
  it('should report our ideology when it replaces no earlier ideology', async () => {
    const cutoff = 30;
    const adopted = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { PolicyBranches: { Order: [] } })],
      beforePlayers: [playerRow(0, 20)],
    }));
    const adoptedFired = firedSubjects(rule(adopted, 'ideology-adopted'));
    expect(adoptedFired).toHaveLength(1);
    expect(adoptedFired[0]).toMatchObject({ subject: 'world', urgent: true });
    expect(subjectValue(adoptedFired[0], 'ideology')).toBe('Order');

    const held = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { PolicyBranches: { Order: [] } })],
      beforePlayers: [playerRow(0, 20, { PolicyBranches: { Order: [] } })],
    }));
    expect(firedSubjects(rule(held, 'ideology-adopted'))).toEqual([]);
  });

  it('should report a rival ideology and lower its importance when it matches ours', async () => {
    const cutoff = 30;
    const differing = await check(fixture({
      cutoff, previous: 25,
      players: [
        playerRow(0, cutoff, { PolicyBranches: { Order: [] } }),
        playerRow(1, cutoff, { PolicyBranches: { Freedom: [] } }),
      ],
      beforePlayers: [
        playerRow(0, 20, { PolicyBranches: { Order: [] } }),
        playerRow(1, 20),
      ],
    }));
    const rival = firedSubjects(rule(differing, 'rival-adopts-ideology'));
    expect(rival).toHaveLength(1);
    expect(rival[0].subject).toBe('player/1');
    expect(subjectValue(rival[0], 'rival')).toBe('Brazil');
    expect(subjectValue(rival[0], 'ideology')).toBe('Freedom');
    expect(subjectValue(rival[0], 'shared')).toBe(false);

    const shared = await check(fixture({
      cutoff, previous: 25,
      players: [
        playerRow(0, cutoff, { PolicyBranches: { Order: [] } }),
        playerRow(1, cutoff, { PolicyBranches: { Order: [] } }),
      ],
      beforePlayers: [
        playerRow(0, 20, { PolicyBranches: { Order: [] } }),
        playerRow(1, 20),
      ],
    }));
    const sharedFired = firedSubjects(rule(shared, 'rival-adopts-ideology'));
    expect(sharedFired).toHaveLength(1);
    expect(rival[0].importance).toBeGreaterThan(sharedFired[0].importance!);
    expect(subjectValue(sharedFired[0], 'shared')).toBe(true);

    const held = await check(fixture({
      cutoff, previous: 25,
      players: [
        playerRow(0, cutoff, { PolicyBranches: { Order: [] } }),
        playerRow(1, cutoff, { PolicyBranches: { Freedom: [] } }),
      ],
      beforePlayers: [
        playerRow(0, 20, { PolicyBranches: { Order: [] } }),
        playerRow(1, 20, { PolicyBranches: { Freedom: [] } }),
      ],
    }));
    expect(firedSubjects(rule(held, 'rival-adopts-ideology'))).toEqual([]);
  });

  it('should report a policy branch opening only when the record shows a single new branch', async () => {
    const cutoff = 30;
    const opened = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { PolicyBranches: { Tradition: [], Liberty: [], Piety: [] } })],
      beforePlayers: [playerRow(0, 20, { PolicyBranches: { Tradition: [], Liberty: [] } })],
    }));
    const openedFired = firedSubjects(rule(opened, 'policy-branch-opened'));
    expect(openedFired).toHaveLength(1);
    expect(openedFired[0]).toMatchObject({ subject: 'world' });
    expect(subjectValue(openedFired[0], 'branch')).toBe('Piety');
    expect(subjectValue(openedFired[0], 'count')).toBe(3);

    const several = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { PolicyBranches: { Tradition: [], Liberty: [], Piety: [] } })],
      beforePlayers: [playerRow(0, 20, { PolicyBranches: { Tradition: [] } })],
    }));
    const severalFired = firedSubjects(rule(several, 'policy-branch-opened'));
    expect(severalFired).toEqual([]);

    const unchanged = await check(fixture({
      cutoff, previous: 25,
      players: [playerRow(0, cutoff, { PolicyBranches: { Tradition: ['Liberalism'] } })],
      beforePlayers: [playerRow(0, 20, { PolicyBranches: { Tradition: ['Socialism'] } })],
    }));
    expect(firedSubjects(rule(unchanged, 'policy-branch-opened'))).toEqual([]);
  });

  it('should use the recorded name when reporting a new pantheon and still covers older events without one', async () => {
    for (const name of ['God of War', undefined]) {
      const audit = await check(fixture({
        players: [playerRow(0, 10), playerRow(1, 10)],
        events: [gameEvent(1, 'PantheonFounded', 10, {
          PlayerID: 1, City: { Name: 'Recife' }, ...(name ? { BeliefName: name } : {}),
        })],
      }));
      const [founded] = firedSubjects(rule(audit, 'pantheon-founded'));
      expect(founded).toBeDefined();
      expect(subjectValue(founded, 'belief')).toBe(name ?? null);
    }
  });

  it('should report a newly founded religion once', async () => {
    const cutoff = 20;
    const founded = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff, { FoundedReligion: 'Taoism' })],
      beforePlayers: [playerRow(0, 10)],
    }));
    const foundedFired = firedSubjects(rule(founded, 'religion-founded'));
    expect(foundedFired).toHaveLength(1);
    expect(foundedFired[0]).toMatchObject({ subject: 'world' });
    expect(subjectValue(foundedFired[0], 'religion')).toBe('Taoism');

    const held = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff, { FoundedReligion: 'Taoism' })],
      beforePlayers: [playerRow(0, 10, { FoundedReligion: 'Taoism' })],
    }));
    expect(firedSubjects(rule(held, 'religion-founded'))).toEqual([]);

    const none = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff, { FoundedReligion: -1 })],
      beforePlayers: [playerRow(0, 10)],
    }));
    expect(firedSubjects(rule(none, 'religion-founded'))).toEqual([]);

    // A pantheon is not a founded religion, so it neither prints nor blocks the later founding.
    const pantheon = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff, { FoundedReligion: 'Pantheon (Religion Possible)' })],
      beforePlayers: [playerRow(0, 10)],
    }));
    expect(firedSubjects(rule(pantheon, 'religion-founded'))).toEqual([]);
    const afterPantheon = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff, { FoundedReligion: 'Taoism' })],
      beforePlayers: [playerRow(0, 10, { FoundedReligion: 'Pantheon (Religion Possible)' })],
    }));
    expect(firedSubjects(rule(afterPantheon, 'religion-founded'))).toHaveLength(1);
  });

  it('should report trade routes opening and closing, and treat a recording gap as unknown', async () => {
    const cutoff = 20;
    const route = { 'Paris (France) => Rome (Rome)': { TurnsLeft: 12, Domain: 'Land' } };
    const closed = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff, { OutgoingTradeRoutes: { Available: 1 } })],
      beforePlayers: [playerRow(0, 10, { OutgoingTradeRoutes: route })],
    }));
    expect(firedSubjects(rule(closed, 'last-trade-route-ends'))).toHaveLength(1);
    // A false reading here is what lets the opening story print again later.
    expect(rule(closed, 'trade-network-opens').subjects.map(subject => subject.outcome)).toEqual(['false']);

    const opened = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff, { OutgoingTradeRoutes: route })],
      beforePlayers: [playerRow(0, 10, { OutgoingTradeRoutes: { Available: 1 } })],
    }));
    expect(firedSubjects(rule(opened, 'trade-network-opens'))).toHaveLength(1);

    const gap = await check(fixture({
      cutoff, previous: 15,
      players: [playerRow(0, cutoff)],
      beforePlayers: [playerRow(0, 10, { OutgoingTradeRoutes: route })],
    }));
    expect(rule(gap, 'last-trade-route-ends').subjects.map(subject => subject.outcome)).toEqual(['hidden']);
  });
});
