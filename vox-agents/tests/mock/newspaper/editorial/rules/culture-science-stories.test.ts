import { beforeAll, describe, expect, it } from 'vitest';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { stockRules, storyCheck, storyCity as city, storyEvent as event } from '../../../../helpers/newspaper-event-stories.js';

let config: EditorialConfig;

/** Run the culture and science rules against these observations. */
const check = (...args: Parameters<typeof storyCheck> extends [EditorialConfig, ...infer Rest] ? Rest : never) =>
  storyCheck(config, ...args);

describe('culture, discovery and science stories', () => {
  beforeAll(async () => {
    config = await stockRules(['our-great-work-created', 'great-works-added', 'great-person-expended',
      'city-project-completed', 'foreign-city-project-completed', 'public-works-completed',
      'natural-wonder-discovered', 'natural-wonder-first-discovered', 'our-team-loses-technology']);
  });

  describe('city projects', () => {
    const home = 'city-project-completed', foreign = 'foreign-city-project-completed', works = 'public-works-completed';

    it.each([false, true])('credits the rival builder with city revealed: %s', async revealed => {
      const story = await check([event('CityProjectComplete', {
        PlayerID: 1, Project: 'Manhattan Project', ...(revealed && { CityID: 11, CityX: 12, CityY: 2 }),
      })], revealed ? [city(1, 10)] : []);
      expect(story.outcome(home)).toBe('false');
      const article = story.article(foreign);
      expect(article.tags).toContain('international');
      expect(article.tags).not.toContain('domestic');
      expect(article.headline).toContainEqual(expect.objectContaining({
        text: 'Brazil', target: { type: 'civilization', civilizationId: '1' },
      }));
      expect(JSON.stringify(article.headline)).toContain('Manhattan Project');
      expect(JSON.stringify(article).includes('Recife')).toBe(revealed);
    });

    it('credits our civilization when our project has no city label', async () => {
      const story = await check([event('CityProjectComplete', { PlayerID: 0, Project: 'Manhattan Project' })]);
      expect(story.outcome(foreign)).toBe('false');
      expect(story.article(home).tags).toContain('domestic');
      expect(JSON.stringify(story.article(home).headline)).toContain('France');
    });

    it.each([false, true])('reports only our Public Works as a separate city story with city known: %s', async known => {
      const story = await check([
        event('CityProjectComplete', { PlayerID: 0, Project: 'Public Works', ...(known && { CityID: 10, CityX: 10, CityY: 2 }) }),
        event('CityProjectComplete', { PlayerID: 1, Project: 'Public Works' }, 10, 101),
      ], known ? [city(0, 10)] : []);
      expect(story.outcome(home)).toBe('false');
      expect(story.outcome(foreign, 'event/101')).toBe('false');
      expect(story.outcome(works, 'event/101')).toBe('false');
      const article = story.article(works);
      expect(article.tags).toEqual(expect.arrayContaining(['cities', 'domestic']));
      expect(JSON.stringify(article)).toContain('Public Works');
      expect(JSON.stringify(article)).toContain(known ? 'Tours' : 'France');
    });
  });

  describe('great works and great people', () => {
    it('should report only our own named great work', async () => {
      const rule = 'our-great-work-created';
      const story = await check([
        event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' }),
        event('GreatWorkCreated', { PlayerID: 1, GreatWork: 'The Aeneid' }, 10, 101),
        event('GreatWorkCreated', { PlayerID: 0 }, 10, 102),
      ]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.outcome(rule, 'event/101')).toBe('false');
      expect(story.outcome(rule, 'event/102')).toBe('false');
      expect(JSON.stringify(story.article(rule))).toContain('The Odyssey');
    });

    it('should give a named creation precedence over the same increase in the city count', async () => {
      const created = 'our-great-work-created', added = 'great-works-added';
      const before = city(0, 5, { GreatWorkCount: 0 });
      const after = city(0, 10, { GreatWorkCount: 1 });
      const work = event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' });
      const overlap = await check([work], [after], [before]);
      expect(overlap.article(created)).toBeDefined();
      expect(overlap.article(added)).toBeUndefined();

      const unnamed = await check([event('GreatWorkCreated', { PlayerID: 0 })], [after], [before]);
      expect(unnamed.outcome(created)).toBe('false');
      expect(unnamed.value(added, 'added', 'city/10')).toBe(1);

      const earlierGain = await check([work], [after], [before, city(0, 9, { GreatWorkCount: 1 })]);
      expect(earlierGain.outcome(created)).toBe('fired');
      expect(earlierGain.value(added, 'added', 'city/10')).toBe(1);
    });

    it('should still report one addition when a named work and an artifact go to different cities', async () => {
      const added = 'great-works-added';
      const story = await check([event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' })], [
        city(0, 10, { GreatWorkCount: 1 }),
        city(0, 10, { Name: 'Lyon', GreatWorkCount: 1 }, 12),
      ], [city(0, 5, { GreatWorkCount: 0 }), city(0, 5, { Name: 'Lyon', GreatWorkCount: 0 }, 12)]);
      expect(story.article('our-great-work-created')).toBeDefined();
      expect(story.article(added)).toBeDefined();
      expect(story.value(added, 'added', 'city/10')).toBe(0);
      expect(story.value(added, 'added', 'city/12')).toBe(1);
    });

    it('should report one named creation instead of the matching great person expenditure', async () => {
      const created = 'our-great-work-created', expended = 'great-person-expended';
      const story = await check([
        event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' }),
        event('GreatPersonExpended', { PlayerID: 0, Person: 'Homer' }, 10, 101),
        event('GreatPersonExpended', { PlayerID: 1, Person: 'Ptolemy' }, 10, 102),
        event('GreatPersonExpended', { PlayerID: 0, Person: 'Hypatia' }, 9, 103),
      ]);
      expect(story.article(created)).toBeDefined();
      expect(story.outcome(expended, 'event/101')).toBe('false');
      expect(story.outcome(expended, 'event/102')).toBe('fired');
      expect(story.outcome(expended, 'event/103')).toBe('fired');
    });

    it.each([
      ['Great General', 'Sun Tzu', true],
      ['Khan', 'Subutai', true],
      ['InDuna', 'Mnyamana', true],
      ['Great Admiral', 'Yi Sun-sin', true],
      ['Great Scientist', 'Hypatia', false],
    ])('should print the expended %s by name in a military story only for a commander: %s', async (unit, person, military) => {
      const rule = 'great-person-expended';
      const story = await check([
        event('GreatPersonExpended', { PlayerID: 0, Unit: unit, Person: person }),
        // A Great Work on the same turn must not pull a commander into the general account.
        // A civilian spent on the turn of a named creation is reported as that creation, so the work is left out.
        ...(military ? [event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' }, 10, 101)] : []),
      ], [], [], { only: rule });
      const article = story.article(rule);
      expect(JSON.stringify(article)).toContain(person);
      expect(article?.tags.includes('military')).toBe(military);
    });
  });

  describe('discovery and science', () => {
    it('should reserve first discovery for our team and keep the general report for later discoveries', async () => {
      const first = 'natural-wonder-first-discovered';
      const general = 'natural-wonder-discovered';
      const story = await check([
        event('NaturalWonderDiscovered', { TeamID: 100, Feature: 'Krakatoa', IsFirst: 1 }),
        event('NaturalWonderDiscovered', { TeamID: 100, Feature: 'Old Faithful', IsFirst: false }, 10, 101),
        event('NaturalWonderDiscovered', { TeamID: 101, Feature: 'Uluru', IsFirst: true }, 10, 102),
      ]);
      expect(story.outcome(first)).toBe('fired');
      expect(story.outcome(general)).toBe('false');
      expect(story.outcome(first, 'event/101')).toBe('false');
      expect(story.outcome(general, 'event/101')).toBe('fired');
      expect(story.outcome(first, 'event/102')).toBe('false');
      expect(JSON.stringify(story.article(first))).toContain('Krakatoa');
    });

    it('should report a technology lost by our team and disregard gains and foreign losses', async () => {
      const rule = 'our-team-loses-technology';
      const story = await check([
        event('TeamTechResearched', { TeamID: 100, Tech: 'Writing', ChangeAmount: -1 }),
        event('TeamTechResearched', { TeamID: 100, Tech: 'Mining', ChangeAmount: 1 }, 10, 101),
        event('TeamTechResearched', { TeamID: 101, Tech: 'Pottery', ChangeAmount: -1 }, 10, 102),
      ]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.outcome(rule, 'event/101')).toBe('false');
      expect(story.outcome(rule, 'event/102')).toBe('false');
      expect(JSON.stringify(story.article(rule))).toContain('Writing');
    });
  });
});
