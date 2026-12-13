import { beforeAll, describe, expect, it } from 'vitest';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { stockRules, storyCheck, storyCity as city, storyEvent as event } from '../../../../helpers/newspaper-event-stories.js';

let config: EditorialConfig;

/** Run the religion and civic rules against these observations. */
const check = (...args: Parameters<typeof storyCheck> extends [EditorialConfig, ...infer Rest] ? Rest : never) =>
  storyCheck(config, ...args);

describe('religion and civic stories', () => {
  beforeAll(async () => {
    config = await stockRules(['state-religion-dropped', 'city-celebration-ends', 'scripted-event-choice']);
  });

  it.each([0, 1])('should report secularization by known player %s', async player => {
    const rule = 'state-religion-dropped';
    const story = await check([
      event('PlayerSecularizes', { PlayerID: player, StateReligion: 'Taoism', IsSecularizing: true }),
      event('PlayerSecularizes', { PlayerID: player, StateReligion: 'Taoism', IsSecularizing: false }, 10, 101),
      event('PlayerSecularizes', { PlayerID: 2, StateReligion: 'Taoism', IsSecularizing: true }, 10, 102),
    ]);
    expect(story.outcome(rule)).toBe('fired');
    expect(story.outcome(rule, 'event/101')).toBe('false');
    expect(story.outcome(rule, 'event/102')).toBe('false');
    expect(JSON.stringify(story.article(rule))).toContain('Taoism');
  });

  it('should report a named celebration ending only for the receiver', async () => {
    const rule = 'city-celebration-ends';
    const story = await check([
      event('CityEndsWLTKD', { OwnerID: 0, CityName: 'Tours', CityX: 10, CityY: 2 }),
      event('CityEndsWLTKD', { OwnerID: 1, CityName: 'Recife' }, 10, 101),
      event('CityEndsWLTKD', { OwnerID: 0 }, 10, 102),
    ], [city(0, 10)]);
    expect(story.outcome(rule)).toBe('fired');
    expect(story.outcome(rule, 'event/101')).toBe('false');
    expect(story.outcome(rule, 'event/102')).toBe('false');
    const article = story.article(rule);
    expect([...article!.headline, ...article!.body.flat()]).toContainEqual(expect.objectContaining({
      type: 'link', text: 'Tours', target: { type: 'city', cityId: '10' },
    }));
  });

  it('should print our risky city choice as a decision', async () => {
    const rule = 'scripted-event-choice';
    const story = await check([event('CityEventChoiceActivated', {
      PlayerID: 0, ChoiceName: 'Fund the Brigade', CityName: 'Tours', MayFail: true,
    })]);
    expect(story.outcome(rule)).toBe('fired');
    expect(story.value(rule, 'choice')).toBe('Fund the Brigade');
    expect(story.value(rule, 'eventLabel')).toContain('Tours');
    expect(story.article(rule)?.observedTurn).toBe(10);
  });

  it('should report an admitted world choice and reject unmet or risky foreign choices', async () => {
    const rule = 'scripted-event-choice';
    const story = await check([
      event('EventChoiceActivated', { PlayerID: 1, ChoiceName: 'Open the Granaries' }),
      event('EventChoiceActivated', { PlayerID: 2, ChoiceName: 'Private Choice' }, 10, 101),
      event('EventChoiceActivated', { PlayerID: 1, ChoiceName: 'Risky Choice', MayFail: true }, 10, 102),
    ]);
    expect(story.outcome(rule)).toBe('fired');
    expect(story.outcome(rule, 'event/101')).toBe('false');
    expect(story.outcome(rule, 'event/102')).toBe('false');
    const article = JSON.stringify(story.article(rule));
    expect(article).toContain('Brazil');
    expect(article).toContain('Open the Granaries');
  });
});
