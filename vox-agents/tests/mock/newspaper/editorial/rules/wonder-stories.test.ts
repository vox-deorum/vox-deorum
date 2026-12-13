import { beforeAll, describe, expect, it } from 'vitest';
import { newspaperAnonymousSubject } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import {
  construction, stockRules, storyCheck, storyCity as city, storyEvent as event, type StoryOptions,
} from '../../../../helpers/newspaper-event-stories.js';

let config: EditorialConfig;

/** Run the wonder rules against these observations. */
const check = (...args: Parameters<typeof storyCheck> extends [EditorialConfig, ...infer Rest] ? Rest : never) =>
  storyCheck(config, ...args);

describe('wonder stories', () => {
  beforeAll(async () => {
    config = await stockRules(['our-wonder-completed', 'foreign-wonder-completed', 'enemy-wonder-nearby',
      'our-national-wonder-completed', 'foreign-building-completed', 'world-wonder-race-lost']);
  });

  describe('wonder completions', () => {
    it('should report a national wonder at home and keep it out of the world wonder report', async () => {
      const story = await check([construction(0, 'National Epic', { NationalWonder: true })],
        [city(0, 10, { Wonders: ['National Epic'] })], [city(0, 5)]);
      expect(story.outcome('our-national-wonder-completed')).toBe('fired');
      expect(story.outcome('our-wonder-completed')).toBe('false');
      expect(JSON.stringify(story.article('our-national-wonder-completed'))).toContain('National Epic');
    });

    it('should report a cataloged world wonder even before it appears in the city list', async () => {
      const story = await check([construction(0, 'Petra', { WorldWonder: true })], [city(0, 10)], [city(0, 5)]);
      expect(story.outcome('our-wonder-completed')).toBe('fired');
      expect(story.outcome('our-national-wonder-completed')).toBe('false');
    });

    it.each([false, true])('should distinguish foreign wonders with war set to %s', async war => {
      const listed = [city(0, 10), city(1, 10, { Wonders: ['National Epic'] })];
      const earlier = [city(0, 5), city(1, 5)];
      const options: StoryOptions = { war };
      const chosen = war ? 'enemy-wonder-nearby' : 'foreign-wonder-completed';
      const other = war ? 'foreign-wonder-completed' : 'enemy-wonder-nearby';
      const national = await check([construction(1, 'National Epic', { NationalWonder: true })], listed, earlier, options);
      expect(national.outcome(chosen, 'city/11')).toBe('false');
      expect(national.outcome('our-national-wonder-completed')).toBe('false');
      // A cataloged foreign national wonder is not ordinary building news either.
      expect(national.outcome('foreign-building-completed')).toBe('false');
      const world = await check([construction(1, 'Petra', { WorldWonder: true })],
        [city(0, 10), city(1, 10)], earlier, options);
      expect(world.outcome(chosen, 'city/11')).toBe('fired');
      expect(world.outcome(other, 'city/11')).toBe('false');
      const legacy = await check([construction(1, 'National Epic')], listed, earlier, options);
      expect(legacy.outcome(chosen, 'city/11')).toBe('fired');
      const snapshotOnly = await check([], listed, earlier, options);
      expect(snapshotOnly.outcome(chosen, 'city/11')).toBe('fired');
    });

    it('should use the legacy list only when neither wonder flag is present', async () => {
      const listed = [city(0, 10, { Wonders: ['Petra'] })];
      const earlier = [city(0, 5)];
      const legacy = await check([construction(0, 'Petra')], listed, earlier);
      const explicit = await check([construction(0, 'Petra', { WorldWonder: false })], listed, earlier);
      expect(legacy.outcome('our-wonder-completed')).toBe('fired');
      expect(explicit.outcome('our-wonder-completed')).toBe('false');
    });
  });

  describe('wonder races', () => {
    const rule = 'world-wonder-race-lost';
    const unknownBuilder = 'the Fixture Strangers';

    it.each([false, true])('should report a dated production match with the builder anonymous: %s', async anonymous => {
      const completion = anonymous ? {
        ...event('CityConstructed', { OwnerID: newspaperAnonymousSubject, Building: 'Petra', WorldWonder: true }, 9),
        access: { level: 'rumor', source: 'unmet' } as const,
      } : construction(1, 'Petra', { WorldWonder: true }, 9);
      const labelled = { ...config, defaults: { ...config.defaults, anonymousNames: [unknownBuilder] } };
      const story = await storyCheck(labelled, [completion], [city(0, 10, { CurrentProduction: 'Market' })],
        [city(0, 5, { CurrentProduction: 'Library' }), city(0, 8, { CurrentProduction: 'Petra' })],
        { met: !anonymous, only: rule });
      expect(story.outcome(rule, 'city/10')).toBe('fired');
      const printed = story.article(rule);
      expect(printed?.observedTurn).toBe(9);
      const article = JSON.stringify(printed);
      expect(article).toContain('Petra');
      expect(article).toContain('Tours');
      if (anonymous) {
        expect(article).not.toContain('Brazil');
        expect(article.toLowerCase()).toContain(unknownBuilder.toLowerCase());
      } else {
        expect(article).toContain('Brazil');
      }
    });

    it('should skip a different project, a national wonder, and our own completion', async () => {
      const earlier = [city(0, 8, { CurrentProduction: 'Petra' })];
      for (const completion of [
        construction(1, 'Oracle', { WorldWonder: true }, 9),
        construction(1, 'Petra', { NationalWonder: true }, 9),
        construction(0, 'Petra', { WorldWonder: true }, 9),
      ]) {
        const story = await check([completion], [city(0, 10)], earlier, { only: rule });
        expect(story.outcome(rule, 'city/10')).toBe('false');
      }
    });

    it('should skip production that started after the rival completed the wonder', async () => {
      const story = await check([construction(1, 'Petra', { WorldWonder: true }, 9)],
        [city(0, 10, { CurrentProduction: 'Petra' })], [city(0, 8, { CurrentProduction: 'Market' })], { only: rule });
      expect(story.outcome(rule, 'city/10')).toBe('false');
    });
  });
});
