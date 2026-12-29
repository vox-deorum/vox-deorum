import { describe, expect, it } from 'vitest';
import { check, city, event, fired, records } from '../../../../helpers/newspaper-rule-stories.js';
import { bound, daily, firing, printedStory, rememberFrom, scene, type Tie } from '../../../../helpers/newspaper-scenes.js';

const everyone = { 0: {}, 1: {}, 2: {}, 3: {}, 4: {}, 5: {} };

describe('state of the world', () => {
  describe('first war', () => {
    const first = 'first-war-seen', nearby = 'foreign-war-nearby';
    const declaration = event('DeclareWar', 40, 9, { OriginatingPlayerID: 1, TargetTeamID: 102, IsAggressor: true });
    const war: Tie[] = [[1, 2, 'war']];

    it('should print the first war once, in place of the ordinary foreign war report', async () => {
      const result = await check([first, nearby], scene([{ turn: 8 }, { turn: 10, ties: war }], [declaration]));
      expect(fired(result, nearby)).toHaveLength(1);
      expect(records(result, nearby)).toEqual([]);
      expect(bound(result, first)).toMatchObject({ first: 'Brazil', second: 'India' });
      printedStory(result, first);
    });

    it('should report a first war seen only in the national summaries', async () => {
      const result = await check([first], scene([{ turn: 8 }, { turn: 10, ties: war }]));
      expect(bound(result, first)).toMatchObject({ first: 'Brazil', second: 'India' });
      printedStory(result, first);
    });

    it('should not present a first war that has already ended as current', async () => {
      const input = scene([{ turn: 8 }, { turn: 10, ties: war }, { turn: 20 }], [declaration], 8);
      expect(await firing(first, input)).toEqual([]);
    });

    it('should leave a later war to the ordinary report', async () => {
      const players = { 0: {}, 1: {}, 2: {}, 3: {} };
      const earlier: Tie = [1, 3, 'war'];
      const result = await check([first, nearby], scene([
        { turn: 5, players, ties: [earlier] }, { turn: 8, players, ties: [earlier] }, { turn: 10, players, ties: [earlier, ...war] },
      ], [declaration]));
      expect(fired(result, first)).toEqual([]);
      expect(records(result, nearby)).toHaveLength(1);
    });

    it('should not call a war first once older history may have left the record', async () => {
      expect(await firing(first, scene([{ turn: 58 }, { turn: 60, ties: war }],
        [event('DeclareWar', 40, 59, { OriginatingPlayerID: 1, TargetTeamID: 102, IsAggressor: true })]))).toEqual([]);
    });
  });

  describe('world at war', () => {
    const rule = 'world-at-war';
    /** Check six known majors under the given wars. */
    const under = (ties: Tie[]) => scene([{ turn: 18, players: everyone }, { turn: 20, players: everyone, ties }]);

    it('should count wars and the civilizations fighting them', async () => {
      const result = await check([rule], under([[1, 2, 'war'], [3, 4, 'war'], [0, 1, 'war']]));
      expect(bound(result, rule)).toMatchObject({ warCount: 3, belligerentCount: 5, majorCount: 6, involved: true });
      printedStory(result, rule);
    });

    it('should leave eliminated civilizations out of the known majors', async () => {
      const living = { 0: { Cities: 1 }, 1: { Cities: 1 }, 2: { Cities: 1 }, 3: { Cities: 1 } };
      const wars: Tie[] = [[1, 2, 'war'], [2, 3, 'war'], [1, 3, 'war']];
      const input = scene([{ turn: 17, players: { ...living, 4: { Cities: 1 }, 5: { Cities: 1 } } },
        { turn: 18, players: { ...living, 4: { Cities: 0 }, 5: { Cities: 0 } } }, { turn: 20, players: living, ties: wars }]);
      expect(bound(await check([rule], input), rule)).toMatchObject({ belligerentCount: 3, majorCount: 4 });
    });

    it('should not count a war between civilizations that left the national summaries', async () => {
      const { 4: _, 5: __, ...survivors } = everyone;
      const wars: Tie[] = [[1, 2, 'war'], [2, 3, 'war']];
      expect(await firing(rule, scene([{ turn: 18, players: everyone, ties: [...wars, [4, 5, 'war']] },
        { turn: 20, players: survivors, ties: wars }]))).toEqual([]);
    });

    it.each<{ name: string; ties: Tie[] }>([
      { name: 'only two wars', ties: [[1, 2, 'war'], [3, 4, 'war']] },
      { name: 'mostly our own wars', ties: [[0, 1, 'war'], [0, 2, 'war'], [3, 4, 'war']] },
    ])('should stay silent with $name', async ({ ties }) => {
      expect(await firing(rule, under(ties))).toEqual([]);
    });
  });

  it('should drop the wars of a civilization eliminated before the loaded history', async () => {
    const { 5: _, ...survivors } = everyone;
    const stale: Tie = [5, 1, 'war'];
    /** Follow Orissa's last war with forty turns of other news, remembering only those. */
    const after = (ties: Tie[]) => rememberFrom(25, scene([...daily(18, 20, { players: everyone, ties: [stale, ...ties] }),
      ...daily(21, 40, { players: survivors, ties }), ...daily(41, 65, { players: survivors, ties: ties.slice(0, 2) })]));
    expect(await firing('world-at-war', after([[1, 2, 'war'], [3, 4, 'war']]))).toEqual([]);
    const settled = scene([...daily(18, 20, { players: everyone, ties: [stale] }), ...daily(21, 50, { players: survivors, ties: [[1, 2, 'war']] }),
      ...daily(51, 65, { players: survivors })]);
    expect(await firing('known-world-at-peace', rememberFrom(25, settled))).toEqual(['world']);
  });

  describe('known world at peace', () => {
    const rule = 'known-world-at-peace';
    const war: Tie[] = [[1, 2, 'war']];

    it('should report peace once it has held after a recent war', async () => {
      const result = await check([rule], scene([...daily(15, 20, { ties: war }), ...daily(21, 28, {})]));
      expect(bound(result, rule)).toMatchObject({ quietTurns: 8, majorCount: 3 });
      printedStory(result, rule);
    });

    it('should not take a war that left the record for peace', async () => {
      const apart = daily(21, 28, { ties: [[1, 2, 'unknown', {}, {}]] });
      expect(await firing(rule, scene([...daily(15, 20, { ties: war }), ...apart]))).toEqual([]);
      // A missing city count is no proof that India was eliminated.
      const counted = { 0: { Cities: 2 }, 1: { Cities: 2 }, 2: { Cities: 2 }, 3: { Cities: 2 } };
      const uncounted = daily(21, 28, { players: { ...counted, 2: {} }, ties: [[1, 2, 'unknown', {}, {}]] });
      expect(await firing(rule, scene([...daily(15, 20, { players: counted, ties: war }), ...uncounted]))).toEqual([]);
    });

    it('should wait while the peace is new and ignore a world that saw no war', async () => {
      expect(await firing(rule, scene([...daily(15, 20, { ties: war }), ...daily(21, 23, {})]))).toEqual([]);
      expect(await firing(rule, scene(daily(5, 28, {})))).toEqual([]);
    });
  });

  describe('religions', () => {
    const lost = 'faith-loses-last-known-city', leads = 'faith-leads-known-world';
    /** List the religions reported as leading. */
    const led = async (input: ReturnType<typeof scene>) => fired(await check([leads], input), leads, true).map(entry => entry.key);
    /** Record cities that follow the listed religions. */
    const faiths = (turn: number, ...followed: (string | null)[]) => followed.map((MajorityReligion, index) =>
      city(100 + index, index % 3, turn, 3 * index, `City ${index}`, { MajorityReligion }));

    it.each([{ ours: true, tier: 'major' }, { ours: false, tier: 'notable' }])(
      'should report a religion with no known city left as $tier when ours is $ours', async ({ ours, tier }) => {
        const players = { 0: { FoundedReligion: ours ? 'Buddhism' : 'Islam' }, 1: {}, 2: {} };
        const result = await check([lost], scene([
          { turn: 18, players, cities: faiths(18, 'Buddhism', 'Islam') }, { turn: 20, players, cities: faiths(20, 'Islam', 'Islam') },
        ]));
        expect(bound(result, lost)).toEqual({ faiths: 'Buddhism', ours });
        expect(fired(result, lost)[0]).toMatchObject({ tier });
        printedStory(result, lost);
      });

    it('should not report a religion that kept or regained a known city', async () => {
      expect(await firing(lost, scene([
        { turn: 18, cities: faiths(18, 'Buddhism', 'Buddhism') }, { turn: 20, cities: faiths(20, 'Islam', 'Buddhism') },
      ]))).toEqual([]);
      expect(await firing(lost, scene([
        { turn: 17, cities: faiths(17, 'Buddhism', 'Islam') }, { turn: 18, cities: faiths(18, 'Islam', 'Islam') },
        { turn: 20, cities: faiths(20, 'Islam', 'Buddhism') },
      ], [], 17))).toEqual([]);
    });

    it('should not report a loss after an unseen city converted back', async () => {
      const lostOn = (turn: number) => event('CityConvertsReligion', turn, turn, { OwnerID: 1, CityX: 60, CityY: 9, Religion: 'Buddhism' });
      const days = [{ turn: 17, cities: faiths(17, 'Buddhism', 'Islam') }, { turn: 18, cities: faiths(18, 'Islam', 'Islam') },
        { turn: 19, cities: faiths(19, 'Islam', 'Islam') }, { turn: 20, cities: faiths(20, 'Islam', 'Islam') }];
      expect(await firing(lost, scene(days, [], 17))).toEqual(['world']);
      expect(await firing(lost, scene(days, [lostOn(19)], 17))).toEqual([]);
    });

    it('should report a new leading religion, but not the same one again', async () => {
      const [buddhist, muslim] = [['Buddhism', 5, 'Islam', 3], ['Buddhism', 3, 'Islam', 5]].map(([one, first, other, second]) =>
        [...Array<string>(Number(first)).fill(String(one)), ...Array<string>(Number(second)).fill(String(other))]);
      const days = [{ turn: 18 }, { turn: 20, cities: faiths(20, ...buddhist) }];
      const opening = await check([leads], scene(days));
      printedStory(opening, leads);
      const next = (followed: string[]) => check([leads], scene([...days, { turn: 26, cities: faiths(26, ...followed) }]), opening.state);
      expect(fired(await next(buddhist), leads, true)).toEqual([]);
      expect(bound(await next(muslim), leads)).toMatchObject({ faith: 'Islam', faithCities: 5 });
    });

    it('should name a religion that leads more than half of at least eight known cities', async () => {
      const buddhists = Array<string>(5).fill('Buddhism');
      const result = await check([leads], scene([{ turn: 18 }, { turn: 20, cities: faiths(20, ...buddhists, 'Islam', 'Islam', null) }]));
      expect(bound(result, leads)).toMatchObject({ faith: 'Buddhism', faithCities: 5, knownCities: 8, cityPercentage: 63 });
      printedStory(result, leads);
      expect(await led(scene([{ turn: 18 },
        { turn: 20, cities: faiths(20, ...buddhists.slice(1), 'Islam', 'Islam', null, null) }]))).toEqual([]);
      expect(await led(scene([{ turn: 18 }, { turn: 20, cities: faiths(20, ...buddhists) }]))).toEqual([]);
    });

    it('should not count cities that converted after their last reading', async () => {
      const cities = faiths(20, ...Array<string>(5).fill('Buddhism'), 'Islam', 'Islam', null);
      /** Convert the first cities on the cutoff turn, after the city readings. */
      const converted = (count: number) => cities.slice(0, count).map((row, index) => event('CityConvertsReligion', 60 + index, 20,
        { OwnerID: row.values.OwnerID, CityX: row.values.X, CityY: row.values.Y, Religion: 'Islam' }));
      const days = [{ turn: 18 }, { turn: 20, cities }];
      expect(await led(scene(days, converted(0)))).toEqual(['Buddhism']);
      expect(await led(scene(days, converted(1)))).toEqual([]);
      const all = await check([lost, leads], scene(days, converted(5)));
      expect(fired(all, leads, true)).toEqual([]);
      expect(fired(all, lost)).toHaveLength(1);

      // A city that converts and returns before its final reading still counts for its religion.
      const [{ values }] = cities;
      const back = event('CityConvertsReligion', 70, 20, { OwnerID: values.OwnerID, CityX: values.X, CityY: values.Y, Religion: 'Buddhism' });
      expect(await led(scene(days, [...converted(1), back]))).toEqual(['Buddhism']);
      // A last conversion to an unreadable religion leaves the city's faith unknown.
      const { Religion: _, ...unnamed } = back.values;
      expect(await led(scene(days, [{ ...back, values: unnamed }]))).toEqual([]);
    });
  });

  it('should count the last civilizations only after the paper has printed an obituary', async () => {
    const rule = 'few-civilizations-remain', obituary = 'civilization-obituary';
    const counts = (turn: number, brazil: number) => ({ turn, players: { 0: { Cities: 3 }, 1: { Cities: brazil }, 2: { Cities: 2 }, 3: { Cities: 4 } } });
    const death = await check([rule, obituary], scene([counts(18, 1), counts(20, 0)]));
    expect(records(death, obituary)).toHaveLength(1);
    expect(fired(death, rule)).toEqual([]);

    const later = scene([counts(18, 1), counts(20, 0), counts(25, 0)]);
    const result = await check([rule, obituary], later, death.state);
    expect(bound(result, rule)).toEqual({ remainingCount: 3, remaining: 'France, India, and Iroquois' });
    expect(fired(await check([rule, obituary], later), rule)).toEqual([]);
  });

  it('should remember an elimination that has left the loaded history', async () => {
    const rule = 'few-civilizations-remain', obituary = 'civilization-obituary';
    const four = { 0: { Cities: 3 }, 1: { Cities: 1 }, 2: { Cities: 2 }, 3: { Cities: 4 } };
    const { 1: _, ...three } = four;
    const capture = event('CityCaptureComplete', 70, 20, { OldOwnerID: 1, NewOwnerID: 2, CityID: 9, X: 3, Y: 0 });
    // Brazil's last summary still lists one city, since the recorder skips eliminated civilizations.
    const days = [...daily(18, 19, { players: four }), ...daily(20, 65, { players: three })];
    const death = await check([rule, obituary], scene(days.slice(0, 3), [capture]));
    expect(records(death, obituary)).toHaveLength(1);
    // Quieter issues since then have moved the reporting window on.
    const state = { ...death.state, lastCheckTurn: 64, reportingThroughTurn: 64 };
    const later = rememberFrom(25, scene(days, [capture]));
    expect(bound(await check([rule, obituary], later, state), rule)).toMatchObject({ remainingCount: 3 });

    const uncounted = rememberFrom(25, scene([...days.slice(0, -1), { turn: 65, players: { ...three, 3: {} } }], [capture]));
    expect(fired(await check([rule, obituary], uncounted, state), rule)).toEqual([]);
  });

  it('should not count a civilization that lost several cities at once and left the national summaries', async () => {
    const rule = 'few-civilizations-remain', obituary = 'civilization-obituary';
    const four = { 0: { Cities: 3 }, 1: { Cities: 1 }, 2: { Cities: 2 }, 3: { Cities: 4 } };
    const { 1: _, ...three } = four;
    const { 3: __, ...two } = three;
    const captured = (id: number, turn: number, from: number, X: number) =>
      event('CityCaptureComplete', id, turn, { OldOwnerID: from, NewOwnerID: 0, CityID: id, X, Y: 0 });
    const days = [...daily(18, 19, { players: four }), ...daily(20, 25, { players: three })];
    const death = await check([rule, obituary], scene(days.slice(0, 3), [captured(70, 20, 1, 3)]));
    expect(records(death, obituary)).toHaveLength(1);
    // The Iroquois hold four cities in their last summary and none by the next one.
    const falls = [0, 3, 6, 9].map((X, index) => captured(80 + index, 26, 3, X));
    const later = scene([...days, ...daily(26, 28, { players: two })], falls, 20);
    expect(bound(await check([rule, obituary], later, death.state), rule)).toEqual({ remainingCount: 2, remaining: 'France and India' });
  });

  it('should not revive the old wars of a civilization that returns', async () => {
    const four = { 0: {}, 1: {}, 2: {}, 3: {} };
    const { 3: _, ...three } = four;
    const input = scene([...daily(8, 10, { players: four, ties: [[3, 1, 'war']] }), ...daily(11, 59, { players: three }),
      ...daily(60, 65, { players: four })]);
    expect(await firing('known-world-at-peace', rememberFrom(25, input))).toEqual([]);
  });

  describe('eras', () => {
    const rule = 'known-world-leaves-era';
    /** Record the era of France, Brazil and India. */
    const eras = (turn: number, ...names: string[]) => ({ turn, players: Object.fromEntries(names.map((name, id) => [id, { Era: `${name} Era` }])) });

    it('should close an era when its last known civilization moves on', async () => {
      const result = await check([rule], scene([eras(18, 'Renaissance', 'Medieval', 'Industrial'), eras(20, 'Renaissance', 'Renaissance', 'Industrial')]));
      expect(bound(result, rule)).toMatchObject({ era: 'Medieval', nextEra: 'Renaissance', lastCivilizations: 'Brazil', lastId: 1, ours: false });
      printedStory(result, rule);
    });

    it('should print two eras that end in consecutive issues', async () => {
      const days = [eras(18, 'Renaissance', 'Medieval', 'Industrial'), eras(20, 'Renaissance', 'Renaissance', 'Industrial')];
      const opening = await check([rule], scene(days));
      expect(records(opening, rule)).toHaveLength(1);
      const next = scene([...days, eras(22, 'Industrial', 'Industrial', 'Industrial')]);
      expect(bound(await check([rule], next, opening.state), rule)).toMatchObject({ era: 'Renaissance' });
    });

    it('should name every civilization that left the era together', async () => {
      const result = await check([rule], scene([eras(18, 'Medieval', 'Medieval', 'Industrial'), eras(20, 'Renaissance', 'Renaissance', 'Industrial')]));
      expect(bound(result, rule)).toMatchObject({ lastCivilizations: 'France and Brazil', lastId: null, ours: true });
      printedStory(result, rule);
    });

    it('should not wait for a civilization that was eliminated in an older era', async () => {
      const named = (names: string[], cities: number[]) => Object.fromEntries(names.map((name, id) => [id, { Era: `${name} Era`, Cities: cities[id] }]));
      const result = await check([rule], scene([
        { turn: 15, players: named(['Industrial', 'Renaissance', 'Industrial', 'Medieval'], [2, 2, 2, 1]) },
        { turn: 16, players: named(['Industrial', 'Renaissance', 'Industrial', 'Medieval'], [2, 2, 2, 0]) },
        { turn: 18, players: named(['Industrial', 'Renaissance', 'Industrial'], [2, 2, 2]) },
        { turn: 20, players: named(['Industrial', 'Industrial', 'Industrial'], [2, 2, 2]) },
      ]));
      expect(bound(result, rule)).toMatchObject({ era: 'Renaissance', lastCivilizations: 'Brazil' });
    });

    it('should wait for the last civilization and need three known majors', async () => {
      expect(await firing(rule, scene([eras(18, 'Medieval', 'Medieval', 'Industrial'), eras(20, 'Renaissance', 'Medieval', 'Industrial')]))).toEqual([]);
      expect(await firing(rule, scene([eras(18, 'Medieval', 'Renaissance'), eras(20, 'Renaissance', 'Renaissance')]))).toEqual([]);
    });
  });
});
