import { describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { ruleSubjectKey } from '../../../../../src/newspaper/editorial/rules/subjects.js';
import { withEditionBriefs } from '../../../../helpers/newspaper-briefs.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { context, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import {
  cityRow, editorialEvidence, gameEvent, playerIdentitiesFrom, runStockCheck,
} from '../../../../helpers/newspaper-editorial.js';
import { eligibleConditions } from './copy-conditions.js';

const config = await stockEditorialConfig();
const playerIdentities = playerIdentitiesFrom(context);

/** Supply the receiver's view of Brazil, and optionally that Brazil is fighting India. */
function fixture(cities: NewspaperSnapshot[], before: NewspaperSnapshot[] = [], events: NewspaperEvent[] = [],
  diplomaticState: 'peace' | 'war' = 'peace', friendly = false): NewspaperEvidence {
  const diplomacy = [snapshot(0, 10, [relationship(1, diplomaticState, friendly ? { friendship: true } : {})])];
  return editorialEvidence({ cities, before, events, diplomacy });
}

/** Run the complete stock editor on fresh publication state. */
async function check(input: NewspaperEvidence, catalogue: EditorialConfig = config) {
  const published = await runStockCheck(input, catalogue, { playerIdentities });
  expect(published.choiceErrors).toEqual([]);
  return published;
}

/** Read every node a printed story shows in its headline and body. */
function copy(story: { headline: unknown[]; body: unknown[][] }) {
  return [...story.headline, ...story.body.flat()] as { text?: string; target?: { type: string; cityId?: string } }[];
}

const grievance = 'cities-share-grievance';

/**
 * Replay the stock grievance story on the next check with three updated city reports. These checks carry
 * publication state from one check to the next, so they keep their own wrapper instead of the fresh-state helper.
 */
async function grievanceRound(turn: number, causes: (Record<string, number> | undefined)[],
  state = createInitialPublicationState(), speedMultiplier = 1, briefs = 4) {
  const input = fixture(causes.map((cause, index) => cityRow(index + 10, turn, index * 4, 0, `City ${index}`,
    cause === undefined ? {} : { UnhappinessSources: cause })));
  input.request = { ...input.request, cutoffTurn: turn, previousCheckTurn: state.reportingThroughTurn ?? 5 };
  const prepared = withEditionBriefs(input, {
    ...config,
    triggers: config.triggers.filter(rule => rule.id === grievance),
    templates: config.templates.filter(template => template.triggers.includes(grievance)),
  }, briefs);
  const result = await runEditorialCheck({
    campaignId: 'fixture', timelineId: 'city-desk', receiver: { playerId: 0, label: 'France' },
    ...prepared, facts: buildNewspaperFacts(prepared.evidence, { playerIdentities }), speedMultiplier, state,
  });
  const audit = result.decision.triggerAudit.find(rule => rule.rule === grievance)!;
  const printed = result.status === 'published'
    ? result.state.issues.at(-1)!.items.filter(item => item.ruleIds?.includes(grievance)) : [];
  return { audit, printed, state: result.state };
}

const home = cityRow(10, 10, 0, 0, 'Tours');
const settlers = gameEvent(100, 'CityTrained', 7, {
  PlayerID: 0, CityID: 10, CityX: 0, CityY: 2, Unit: 'Pioneer', WithGold: false, WithFaith: false,
});

describe('stock city desk', () => {
  it('should let a changed grievance print after the wait without spending an unprinted match', async () => {
    const culture = { Culture: 3 };
    const distress = { Distress: 3 };
    const first = await grievanceRound(10, [culture, culture, culture]);
    expect(first.printed).toHaveLength(1);
    const early = await grievanceRound(15, [distress, distress, distress], first.state);
    expect(early.audit.subjects.map(subject => subject.outcome)).toEqual(['repeat', 'repeat', 'repeat']);

    const mixed = await grievanceRound(20, [distress, distress, culture], early.state);
    expect(mixed.audit.groups).toMatchObject([{ key: 'distress', outcome: 'too-small' }]);
    expect(mixed.audit.subjects).toContainEqual(expect.objectContaining({ subject: 'city/12', outcome: 'repeat' }));
    expect(mixed.printed).toEqual([]);

    const missed = await grievanceRound(25, [distress, distress, distress], mixed.state, 1, 0);
    expect(missed.audit.groups).toMatchObject([{ key: 'distress', outcome: 'fired' }]);
    expect(missed.printed).toEqual([]);
    expect(missed.state.triggerRepeats).toEqual(mixed.state.triggerRepeats);
    const later = await grievanceRound(30, [distress, distress, distress], missed.state);
    expect(later.printed).toHaveLength(1);
    expect(later.state.triggerRepeats[ruleSubjectKey(grievance, 'city/12')]).toEqual({
      lastTurn: 30, armed: false, groupKey: 'distress',
    });
  });

  it('should rearm an old city entry on a visible clear and still honor game speed', async () => {
    const culture = { Culture: 3 };
    const first = await grievanceRound(10, [culture, culture, culture], undefined, 1.5);
    const legacy = {
      ...first.state,
      triggerRepeats: Object.fromEntries(Object.entries(first.state.triggerRepeats).map(([key, { lastTurn, armed }]) =>
        [key, { lastTurn, armed }])),
    };
    const clear = await grievanceRound(15, [{}, {}, undefined], legacy, 1.5);
    expect(clear.state.triggerRepeats[ruleSubjectKey(grievance, 'city/10')].armed).toBe(true);
    expect(clear.state.triggerRepeats[ruleSubjectKey(grievance, 'city/12')].armed).toBe(false);
    const early = await grievanceRound(20, [culture, culture, culture], clear.state, 1.5);
    expect(early.audit.groups).toEqual([]);

    const distress = { Distress: 3 };
    const late = await grievanceRound(25, [distress, distress, distress], early.state, 1.5);
    expect(late.audit.groups).toMatchObject([{ key: 'distress', outcome: 'too-small' }]);
    expect(late.audit.subjects).toContainEqual(expect.objectContaining({ subject: 'city/12', outcome: 'repeat' }));
    const lastClear = await grievanceRound(30, [distress, distress, {}], late.state, 1.5);
    const later = await grievanceRound(35, [distress, distress, distress], lastClear.state, 1.5);
    expect(later.printed).toHaveLength(1);
  });

  it('should cover a neighboring annexation only when the owner remains the same', async () => {
    const annexed = cityRow(20, 10, 4, 1, 'Recife', { IsPuppet: false, IsOccupied: true });
    const puppet = cityRow(20, 5, 4, 1, 'Recife', { IsPuppet: true });
    const result = await check(fixture([home, annexed], [puppet]));
    expect(result.stories('neighbor-puppet-annexed')).toHaveLength(1);
    expect(result.audit('neighbor-puppet-annexed').subjects).toContainEqual(expect.objectContaining({
      subject: 'city/20', outcome: 'fired', sources: expect.arrayContaining([puppet.source, annexed.source]),
    }));
    const transferred = { ...puppet, values: { ...puppet.values, OwnerID: 0 } };
    expect((await check(fixture([home, annexed], [transferred]))).stories('neighbor-puppet-annexed')).toEqual([]);
  });

  it.each([
    ['falling', -3, /happinessDelta'\) < 0/],
    ['rising', 2, /happinessDelta'\) > 0/],
    ['steady', 0, /^!city\.get\('happinessDelta'\)$/],
    ['unknown', undefined, /^!city\.get\('happinessDelta'\)$/],
  ] as const)('should route %s local happiness to the matching settler copy with a city link', async (_mood, happiness, mood) => {
    const before = cityRow(10, 5, 0, 0, 'Tours', { Population: 8 });
    const now = { ...home, values: { ...home.values, Population: 6, FoodPerTurn: 2,
      ...(happiness === undefined ? {} : { HappinessDelta: happiness }) } };
    const published = await check(fixture([now], [before], [settlers]));
    const stories = published.stories('settler-departure');
    expect(stories).toHaveLength(1);
    expect(copy(stories[0])).toContainEqual(expect.objectContaining({
      type: 'link', target: { type: 'city', cityId: '10' },
    }));
    // Of the copy written for a change in happiness, only the one for this change is eligible.
    const moods = eligibleConditions(published.result, config, stories[0].id).filter(when => when.includes('happinessDelta'));
    expect(moods).toHaveLength(1);
    expect(moods[0]).toMatch(mood);
  });

  it('should leave a smaller city out of the settler story when there is no witnessed training', async () => {
    const before = cityRow(10, 5, 0, 0, 'Tours', { Population: 8 });
    const now = { ...home, values: { ...home.values, Population: 6, FoodPerTurn: 2 } };
    const result = await check(fixture([now], [before]));
    expect(result.fired('settler-departure')).toEqual([]);
    expect(result.stories('settlers-built')).toEqual([]);
  });

  it('should cover the exact settler training in a shrinking city and leave other production for the fallback', async () => {
    const before = cityRow(10, 5, 0, 0, 'Tours', { Population: 8 });
    const shrunk = { ...home, values: { ...home.values, Population: 6, FoodPerTurn: 2 } };
    const otherBefore = cityRow(11, 5, 4, 0, 'Lyon', { Population: 5 });
    const other = cityRow(11, 10, 4, 0, 'Lyon', { Population: 5, FoodPerTurn: 2 });
    const colonist = gameEvent(110, 'CityTrained', 7, {
      PlayerID: 0, CityID: 11, CityX: 4, CityY: 2, Unit: 'Colonist', WithGold: false, WithFaith: false,
    });
    /** Read the event sources behind a printed story for a rule. */
    const eventIds = (published: Awaited<ReturnType<typeof check>>, rule: string) => published.stories(rule)
      .flatMap(story => published.result.state.issues[0].items.find(item => item.id === story.id)?.sources ?? [])
      .filter(source => source.table === 'GameEvents').map(source => source.id);

    const covered = await check(fixture([shrunk, other], [before, otherBefore], [settlers, colonist]));
    expect(covered.stories('settler-departure')).toHaveLength(1);
    expect(eventIds(covered, 'settler-departure')).toContain(settlers.source.id);
    expect(covered.stories('settlers-built')).toHaveLength(1);
    expect(eventIds(covered, 'settlers-built')).toEqual([colonist.source.id]);

    const steady = { ...home, values: { ...home.values, Population: 8, FoodPerTurn: 2 } };
    const unchanged = gameEvent(111, 'CityTrained', 7, { ...settlers.values });
    const fallback = await check(fixture([steady], [before], [unchanged]));
    expect(fallback.stories('settler-departure')).toEqual([]);
    expect(eventIds(fallback, 'settlers-built')).toEqual([111]);

    const unseen = gameEvent(112, 'CityTrained', 7, { ...settlers.values, CityID: 11, CityX: 20 });
    const missing = await check(fixture([steady], [before], [unseen]));
    expect(missing.stories('settler-departure')).toEqual([]);
    expect(eventIds(missing, 'settlers-built')).toEqual([112]);
  });

  it('should print the food shortage only for a damaged city in wartime', async () => {
    const damaged = { ...home, values: { ...home.values, HitPoints: 95, MaxHitPoints: 200, FoodStored: 3, FoodPerTurn: -2 } };
    const result = await check(fixture([damaged], [], [], 'war'));
    expect(result.stories('besieged-and-starving')).toHaveLength(1);
    expect(result.audit('besieged-and-starving').subjects).toMatchObject([{ subject: 'city/10', outcome: 'fired', urgent: true }]);
    expect((await check(fixture([damaged]))).stories('besieged-and-starving')).toEqual([]);
    const ampleFood = { ...damaged, values: { ...damaged.values, FoodStored: 20 } };
    expect((await check(fixture([ampleFood], [], [], 'war'))).stories('besieged-and-starving')).toEqual([]);
  });

  it('should run one conversion report only when three nearby cities change to the same faith', async () => {
    const before = [20, 21, 22].map((id, index) => cityRow(id, 5, index + 3, 1, `Port ${id}`, { MajorityReligion: 'Taoism' }));
    const now = before.map((row, index) => cityRow(row.subjectID, 10, index + 3, 1, String(row.values.Name), { MajorityReligion: 'Buddhism' }));
    const result = await check(fixture([home, ...now], before));
    const stories = result.stories('neighbors-convert');
    expect(stories).toHaveLength(1);
    expect(copy(stories[0]).map(node => node.text ?? '').join('')).toContain('Buddhism');
    expect(result.audit('neighbors-convert').groups).toMatchObject([{
      key: 'Buddhism', outcome: 'fired', matches: [{ subject: 'city/20' }, { subject: 'city/21' }, { subject: 'city/22' }],
    }]);
    const different = { ...now[2], values: { ...now[2].values, MajorityReligion: 'Islam' } };
    const split = await check(fixture([home, ...now.slice(0, 2), different], before));
    expect(split.stories('neighbors-convert')).toEqual([]);
    expect(split.audit('neighbors-convert').groups.map(group => group.outcome)).toEqual(['too-small', 'too-small']);
  });

  it('should keep one capture story per city when a plot changes hands repeatedly', async () => {
    const rule = 'city-capture-involving-us';
    const capture = (id: number, turn: number, x: number, from: number, to: number) => gameEvent(id, 'CityCaptureComplete', turn, {
      OldOwnerID: from, NewOwnerID: to, CityX: x, CityY: 2, IsConquest: true,
    });
    const result = await check(fixture([cityRow(30, 10, 6, 0, 'Lyon'), cityRow(31, 10, 8, 0, 'Lyon')], [], [
      capture(201, 6, 6, 1, 0), capture(202, 7, 6, 0, 1), capture(203, 8, 6, 1, 0), capture(204, 7, 8, 1, 0),
    ]));
    const stories = result.stories(rule);
    expect(stories).toHaveLength(2);
    const cityIds = stories.map(story => [...new Set(copy(story).flatMap(node =>
      node.target?.type === 'city' ? [node.target.cityId] : []))]);
    expect(cityIds.flat().sort()).toEqual(['30', '31']);
    const records = result.result.state.issues[0].items;
    const repeated = stories.find(story => records.find(item => item.id === story.id)!.sources
      .some(source => source.table === 'GameEvents' && source.id === 201))!;
    expect(copy(repeated)).toContainEqual(expect.objectContaining({
      type: 'link', target: expect.objectContaining({ type: 'city', cityId: '30' }),
    }));
    const eventIds = records.find(item => item.id === repeated.id)!.sources
      .filter(source => source.table === 'GameEvents').map(source => source.id);
    expect(eventIds).toEqual(expect.arrayContaining([201, 202, 203]));
    expect(eventIds).not.toContain(204);
  });

  it('should separate a distant foreign founding from a forward settlement and report the named settlement urgently', async () => {
    const distant = cityRow(20, 10, 10, 1, 'Recife');
    const distantUnit = gameEvent(303, 'UnitCityFounded', 7, { PlayerID: 1, PlotX: 10, PlotY: 2 });
    const result = await check(fixture([home, distant], [], [distantUnit]));
    const stories = result.stories('foreign-city-founded');
    expect(stories).toHaveLength(1);
    expect(copy(stories[0])).toContainEqual(expect.objectContaining({ target: { type: 'city', cityId: '20' } }));
    expect(result.result.state.issues[0].items.find(item => item.id === stories[0].id)?.sources).toContainEqual(distantUnit.source);
    expect(result.fired('forward-settle')).toEqual([]);

    // Both hooks report the nearby settlement; the player hook's account is the one that counts.
    const nearby = cityRow(20, 10, 2, 1, 'Recife');
    const playerFounded = gameEvent(301, 'PlayerCityFounded', 7, { PlayerID: 1, PlotX: 2, PlotY: 2 });
    const nearbyUnit = gameEvent(302, 'UnitCityFounded', 7, { PlayerID: 1, PlotX: 2, PlotY: 2 });
    const both = await check(fixture([home, nearby], [], [playerFounded, nearbyUnit]));
    expect(both.audit('forward-settle').subjects.filter(subject => subject.outcome === 'fired'))
      .toMatchObject([{ subject: 'event/301', urgent: true }]);
    expect(both.fired('foreign-city-founded')).toEqual([]);
    const printed = both.stories('forward-settle');
    expect(printed).toHaveLength(1);
    const [forward] = printed;
    const text = copy(forward).map(node => node.text ?? '').join(' ');
    for (const name of ['Brazil', 'Tours', 'Recife']) expect(text).toContain(name);
    expect(copy(forward)).toContainEqual(expect.objectContaining({ target: { type: 'city', cityId: '20' } }));

    expect((await check(fixture([home, nearby], [], [nearbyUnit]))).fired('forward-settle')).toEqual(['event/302']);
    const unnamed = await check(fixture([home], [], [playerFounded]));
    expect(unnamed.audit('forward-settle').subjects).toMatchObject([{ subject: 'event/301', outcome: 'false' }]);
    expect((await check(fixture([home, nearby], [], [playerFounded], 'peace', true))).stories('forward-settle')).toEqual([]);
  });
});
