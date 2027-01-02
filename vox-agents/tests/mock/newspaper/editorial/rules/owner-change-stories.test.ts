/** Stories for the capital link, blockade and monopoly changes only our own paper is told. */
import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { check, city, story, evidence, player, records, type StoryResult } from '../../../../helpers/newspaper-rule-stories.js';

const cutOff = 'city-capital-cut-off', linkChanged = 'city-capital-link-changed';
const blockaded = 'city-blockade-begins', lifted = 'city-blockade-lifted';
const monopoly = 'resource-monopoly-changes';

/** Supply the boundary and cutoff city lists with the owner's capital. */
function world(rows: NewspaperSnapshot[], moved = false) {
  const cities = [...rows, city(50, 0, 18, 12, 'Paris', { IsCapital: 1 }),
    city(moved ? 51 : 50, 0, 20, 12, moved ? 'Tours' : 'Paris', { IsCapital: 1 })];
  const input = evidence({ players: [player(0, 18), player(0, 20)], cities });
  return { ...input, cities: cities.filter(row => row.source.turn === 20) };
}

/** Record a private state for York or Leeds. */
function reading(turn: number, CapitalLink: string, FullBlockade = false, id = 100) {
  return city(id, 0, turn, id - 100, id === 100 ? 'York' : 'Leeds', { CapitalLink, FullBlockade });
}

type Tier = 'Global' | 'Strategic' | 'NoMonopoly';

/** Compare two award checkpoints with unchanged map and controlled counts. */
function awards(previous: Tier, current: Tier, from = 18, silk = false): NewspaperEvidence {
  const players = [player(0, from), player(0, from + 2)];
  return { ...evidence({ players, from, to: from + 2 }), monopolies: players.map(({ source }, i) => ({
    source, readings: {
      Iron: { Status: i ? current : previous, ControlledCopies: 18, TotalCopies: 40 },
      ...(silk && { Silk: { Status: from === 18 && !i ? 'Global' : 'NoMonopoly', ControlledCopies: 2, TotalCopies: 7 } }),
    },
  })) };
}

/** Read every printed story a rule supported: its template, prose, city links and citations. */
function stories(result: StoryResult, rule: string) {
  const items = result.status === 'published' ? result.issue.items : [];
  return records(result, rule).map(record => {
    const item = items.find(entry => entry.id === record.id)!;
    const parts = [...item.headline, ...item.body.flat()];
    const headline = item.headline.map(part => part.text).join('');
    const body = item.body.map(line => line.map(part => part.text).join('')).join(' ');
    expect(`${headline} ${body}`).not.toMatch(/\{\{|undefined|null|NaN|Turn 20/);
    return {
      template: record.templateIds[0], headline, body,
      cityLinks: [...new Set(parts.flatMap(part => part.target?.type === 'city' ? [String(part.target.cityId)] : []))],
      sources: record.sources.filter(source => source.table === (rule === monopoly ? 'PlayerSummaries' : 'CityInformations')).map(source => source.id).sort((a, b) => a - b),
    };
  });
}

describe('owner city comparisons', () => {
  it('groups all continuing cutoffs and cites both endpoints for each city and capital', async () => {
    const result = await check([cutOff], world([
      reading(18, 'Connected'), reading(18, 'Industrial', false, 101),
      reading(20, 'Disconnected'), reading(20, 'Disconnected', false, 101),
    ]));
    expect(stories(result, cutOff)).toMatchObject([{
      cityLinks: expect.any(Array), sources: [1850, 1900, 1901, 2050, 2100, 2101],
      headline: expect.stringMatching(/York.*Leeds/), body: expect.stringMatching(/industrial.*Leeds/),
    }]);
  });

  it('resets links alone when the capital moves and prints both blockade directions', async () => {
    const result = await check([cutOff, blockaded, lifted], world([
      reading(18, 'Connected'), reading(18, 'Connected', true, 101),
      reading(20, 'Disconnected', true), reading(20, 'Connected', false, 101),
    ], true));
    expect(records(result, cutOff)).toEqual([]);
    expect(stories(result, blockaded)).toMatchObject([{ cityLinks: ['100'], sources: [1900, 2100] }]);
    expect(stories(result, lifted)).toMatchObject([{ cityLinks: ['101'], sources: [1901, 2101] }]);
  });

  it('ignores restoration, stale observations and interrupted ownership', async () => {
    for (const rows of [
      [reading(18, 'Connected'), reading(19, 'Disconnected', true), reading(20, 'Connected')],
      [reading(17, 'Connected'), reading(20, 'Disconnected', true)],
      [reading(18, 'Connected'), city(100, 1, 19, 0, 'York'), reading(20, 'Disconnected', true)],
    ]) {
      const result = await check([cutOff, blockaded], world(rows));
      expect(records(result, cutOff)).toEqual([]);
      expect(records(result, blockaded)).toEqual([]);
    }
  });

  it.each([
    ['Disconnected', 'Connected', 'York is connected to the capital'],
    ['Disconnected', 'Industrial', 'York gains an industrial connection to the capital'],
    ['Connected', 'Industrial', 'York gains an industrial connection'],
    ['Industrial', 'Connected', 'York loses its industrial connection'],
  ])('should word a change from %s to %s', async (from, to, headline) => {
    const result = await check([cutOff, linkChanged], world([reading(18, from), reading(20, to)]));
    expect(stories(result, linkChanged)).toMatchObject([{ headline, cityLinks: ['100'], sources: [1850, 1900, 2050, 2100] }]);
    expect(records(result, cutOff)).toEqual([]);
  });

});

describe('resource monopoly stories', () => {
  it.each([
    ['Strategic', 'Global', 'We lose the global Iron monopoly', 'downgraded'],
    ['Global', 'Strategic', 'We gain the global Iron monopoly', 'upgraded'],
    ['Global', 'NoMonopoly', 'We gain the global Iron monopoly', 'gained'],
    ['Strategic', 'NoMonopoly', 'We gain the strategic Iron monopoly', 'gained'],
    ['NoMonopoly', 'Global', 'We lose the global Iron monopoly', 'lost'],
    ['NoMonopoly', 'Strategic', 'We lose the strategic Iron monopoly', 'lost'],
  ] as const)('should word %s after %s as one story citing both changes', async (status, previous, headline, kind) => {
    const result = await check([monopoly], awards(previous, status));
    const printed = stories(result, monopoly);
    expect(printed).toMatchObject([{ template: `resource-monopoly-${kind}-account`, headline, sources: [1800, 2000] }]);
    expect(printed[0]!.body).toContain('18');
    expect(printed[0]!.body).toContain('40');
  });

  it('selects two resources independently and allows another loss next edition', async () => {
    const result = await check([monopoly], awards('Global', 'Strategic', 18, true));
    expect(story(result, monopoly, 'monopoly/Iron')).toBeDefined();
    expect(story(result, monopoly, 'monopoly/Silk')).toBeDefined();
    expect(stories(result, monopoly).map(item => item.body)).toEqual(expect.arrayContaining([
      expect.stringMatching(/Iron.*18.*40/), expect.stringMatching(/Silk.*2.*7/),
    ]));
    const next = await check([monopoly], awards('Strategic', 'NoMonopoly', 20, true), result.state);
    expect(story(next, monopoly, 'monopoly/Iron')).toBeDefined();
    expect(story(next, monopoly, 'monopoly/Silk')).toBeUndefined();
  });

  it('starts silently on first reveal', async () => {
    const input = awards('NoMonopoly', 'Global');
    input.monopolies![0]!.readings = {};
    expect(records(await check([monopoly], input), monopoly)).toEqual([]);
  });
});
