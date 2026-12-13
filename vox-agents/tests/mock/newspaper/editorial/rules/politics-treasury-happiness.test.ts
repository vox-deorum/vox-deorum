import { describe, expect, it } from 'vitest';
import { cityRow } from '../../../../helpers/newspaper-editorial.js';
import {
  articleText, check, firedSubjects, fixture, playerRow, publishedArticle, rule, subjectValue,
} from '../../../../helpers/newspaper-politics.js';

describe('politics desk: treasury and happiness', () => {
  describe('treasury', () => {
    it.each([
      [120, -20], [60, -10],
    ] as const)('should publish a reserve recovery from a treasury of %i at %i per turn', async (gold, goldPerTurn) => {
      const id = 'treasury-reserve-recovers';
      const evidence = fixture({
        players: [playerRow(0, 10, { Gold: 120, GoldPerTurn: -10 })],
        beforePlayers: [playerRow(0, 5, { Gold: gold, GoldPerTurn: goldPerTurn })],
      });
      const [recovery] = firedSubjects(rule(await check(evidence), id));
      expect(subjectValue(recovery, 'turnsLeft')).toBe(12);
      expect(subjectValue(recovery, 'previousGold')).toBe(gold);
      expect(subjectValue(recovery, 'previousDeficit')).toBe(-goldPerTurn);
      expect(await publishedArticle(evidence, id)).toBeDefined();
    });

    it('should report a treasury moving from surplus to deficit in the recent window', async () => {
      const cutoff = 30;
      const deficit = await check(fixture({
        cutoff, previous: 25,
        players: [playerRow(0, cutoff, { GoldPerTurn: -4 })],
        beforePlayers: [playerRow(0, 20, { GoldPerTurn: 2 })],
      }));
      const fired = firedSubjects(rule(deficit, 'treasury-falls-into-deficit'));
      expect(fired).toHaveLength(1);
      expect(fired[0].subject).toBe('world');
      expect(subjectValue(fired[0], 'deficit')).toBe(4);
      expect(subjectValue(fired[0], 'turnsLeft')).toBeNull();

      const alreadyNegative = await check(fixture({
        cutoff, previous: 25,
        players: [playerRow(0, cutoff, { GoldPerTurn: -4 })],
        beforePlayers: [playerRow(0, 20, { GoldPerTurn: -1 })],
      }));
      expect(firedSubjects(rule(alreadyNegative, 'treasury-falls-into-deficit'))).toEqual([]);
    });

    it.each([
      [1, true], [0, false], [-2, false],
    ] as const)('should report a return to surplus from a deficit only when the new rate %i is positive', async (goldPerTurn, reported) => {
      const cutoff = 30;
      const surplus = await check(fixture({
        cutoff, previous: 25,
        players: [playerRow(0, cutoff, { GoldPerTurn: goldPerTurn })],
        beforePlayers: [playerRow(0, 20, { GoldPerTurn: -4 })],
      }));
      const surplusFired = firedSubjects(rule(surplus, 'treasury-returns-to-surplus'));
      expect(surplusFired).toHaveLength(reported ? 1 : 0);
      if (reported) {
        expect(surplusFired[0]).toMatchObject({ subject: 'world' });
        expect(subjectValue(surplusFired[0], 'goldPerTurn')).toBe(goldPerTurn);
      }
    });
  });

  describe('national happiness', () => {
    it('should separate a fall into unhappiness from a revolt threshold crossing', async () => {
      const cutoff = 30;
      const unhappy = await check(fixture({
        cutoff, previous: 25,
        players: [playerRow(0, cutoff, { HappinessPercentage: 40 })],
        beforePlayers: [playerRow(0, 20, { HappinessPercentage: 55 })],
      }));
      const unhappyFired = firedSubjects(rule(unhappy, 'unhappiness-sets-in'));
      expect(unhappyFired).toHaveLength(1);
      expect(unhappyFired[0].subject).toBe('world');
      expect(subjectValue(unhappyFired[0], 'happiness')).toBe(40);
      expect(subjectValue(unhappyFired[0], 'dropPoints')).toBe(15);
      expect(firedSubjects(rule(unhappy, 'revolt-threshold-crossed'))).toEqual([]);

      const revolt = await check(fixture({
        cutoff, previous: 25,
        players: [playerRow(0, cutoff, { HappinessPercentage: 30 })],
        beforePlayers: [playerRow(0, 20, { HappinessPercentage: 40 })],
      }));
      const revoltFired = firedSubjects(rule(revolt, 'revolt-threshold-crossed'));
      expect(revoltFired).toHaveLength(1);
      expect(revoltFired[0]).toMatchObject({ subject: 'world', urgent: true });
      expect(revoltFired[0].importance).toBeGreaterThan(unhappyFired[0].importance!);
      expect(subjectValue(revoltFired[0], 'happiness')).toBe(30);
      expect(firedSubjects(rule(revolt, 'unhappiness-sets-in'))).toEqual([]);
    });

    it('should report happiness recovering to 50 but not while it stays high', async () => {
      const cutoff = 30;
      const recovered = await check(fixture({
        cutoff, previous: 25,
        players: [playerRow(0, cutoff, { HappinessPercentage: 50 })],
        beforePlayers: [playerRow(0, 20, { HappinessPercentage: 40 })],
      }));
      const recoveryFired = firedSubjects(rule(recovered, 'happiness-recovers'));
      expect(recoveryFired).toHaveLength(1);
      expect(recoveryFired[0].subject).toBe('world');
      expect(subjectValue(recoveryFired[0], 'happinessPercentage')).toBe(50);

      const high = await check(fixture({
        cutoff, previous: 25,
        players: [playerRow(0, cutoff, { HappinessPercentage: 55 })],
        beforePlayers: [playerRow(0, 20, { HappinessPercentage: 60 })],
      }));
      expect(firedSubjects(rule(high, 'happiness-recovers'))).toEqual([]);
    });

    it.each([
      [20, 19, 20, true], [20, 20, 19, false], [20, 60, 15, false], [20, 21, 20, null], [20, 19, 18, null],
      [90, 89, 90, true], [90, 90, 89, false], [90, 91, 90, null], [90, 93, 92, null],
    ] as const)('should report a crossing of %i from %i to %i with direction %s', async (threshold, before, now, rising) => {
      const reading = fixture({
        cutoff: 30, previous: 25,
        players: [playerRow(0, 30, { HappinessPercentage: now })],
        beforePlayers: [playerRow(0, 20, { HappinessPercentage: before })],
        cities: [cityRow(10, 30, 10, 0, 'Paris', { IsCapital: true })],
      });
      const id = `happiness-crosses-${threshold}`;
      const audit = await check(reading);
      const matches = firedSubjects(rule(audit, id));
      if (rising === null) {
        expect(matches).toEqual([]);
      } else {
        expect(matches).toHaveLength(1);
        expect(subjectValue(matches[0], 'happiness')).toBe(now);
        expect(subjectValue(matches[0], 'rising')).toBe(rising);
        expect(articleText(await publishedArticle(reading, id))).toMatch(new RegExp(`\\b${now}(?:\\s+percent\\b|\\s*%)`));
        if (before >= 50 && now < 20) {
          expect(firedSubjects(rule(audit, 'unhappiness-sets-in'))).toEqual([]);
          expect(firedSubjects(rule(audit, 'revolt-threshold-crossed'))).toEqual([]);
        }
      }
    });
  });

  describe('city unrest', () => {
    it.each([
      { national: 80, local: -1, unhappyCity: 'Tours', balanced: false },
      { national: 48, local: -1, unhappyCity: 'Tours', balanced: false },
      { national: 100, local: 0, unhappyCity: null, balanced: true },
    ] as const)('should publish a shared grievance with national happiness $national and local balance $local',
      async ({ national, local, unhappyCity, balanced }) => {
        const id = 'cities-share-grievance';
        const cities = ['Paris', 'Tours', 'Lyon'].map((name, index) => cityRow(10 + index, 10, 10 + index, 0, name, {
          UnhappinessSources: { Distress: 2 }, HappinessDelta: index === 1 ? local : 1,
        }));
        const evidence = fixture({ players: [playerRow(0, 10, { HappinessPercentage: national })], cities });
        const [grievance] = rule(await check(evidence), id).groups;
        expect(grievance.outcome).toBe('fired');
        const value = (name: string) => grievance.expressions.find(entry => entry.field === `group.values.${name}`)?.value;
        expect(value('nationalHappiness')).toBe(national);
        expect(value('unhappyCity')).toBe(unhappyCity);
        expect(value('balanced')).toBe(balanced);
        expect(await publishedArticle(evidence, id)).toBeDefined();
      });

    it('should group three cities that share the largest unhappiness cause', async () => {
      const cities = ['Paris', 'Tours', 'Lyon'].map((name, index) =>
        cityRow(10 + index, 10, 10 + index, 0, name, { UnhappinessSources: { Distress: 6, Famine: 2 } }));
      const audit = await check(fixture({ cutoff: 10, players: [playerRow(0, 10)], cities }));
      const record = rule(audit, 'cities-share-grievance');
      expect(record.groups).toHaveLength(1);
      expect(record.groups[0]).toMatchObject({ key: 'distress', outcome: 'fired' });
      expect(record.groups[0].matches.map(match => match.subject)).toEqual(['city/10', 'city/11', 'city/12']);

      const sparse = await check(fixture({ cutoff: 10, players: [playerRow(0, 10)], cities: cities.slice(0, 2) }));
      expect(rule(sparse, 'cities-share-grievance').groups[0].outcome).toBe('too-small');
    });

    it('should distinguish pillaged tiles from famine as the leading cause', async () => {
      const pillaged = cityRow(20, 10, 20, 0, 'Paris', { UnhappinessSources: { PillagedTiles: 5, Famine: 2 } });
      const audit = await check(fixture({ cutoff: 10, players: [playerRow(0, 10)], cities: [pillaged] }));
      const pillageFired = firedSubjects(rule(audit, 'city-pillaged-unrest'));
      expect(pillageFired).toHaveLength(1);
      expect(pillageFired[0]).toMatchObject({ subject: 'city/20' });
      expect(subjectValue(pillageFired[0], 'pillagedPopulation')).toBe(5);
      expect(firedSubjects(rule(audit, 'city-famine-unrest'))).toEqual([]);

      const famine = cityRow(21, 10, 21, 0, 'Tours', { UnhappinessSources: { Famine: 4, PillagedTiles: 1 } });
      const second = await check(fixture({ cutoff: 10, players: [playerRow(0, 10)], cities: [famine] }));
      const famineFired = firedSubjects(rule(second, 'city-famine-unrest'));
      expect(famineFired).toHaveLength(1);
      expect(famineFired[0]).toMatchObject({ subject: 'city/21' });
      expect(subjectValue(famineFired[0], 'faminePopulation')).toBe(4);
    });
  });
});
