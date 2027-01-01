/** Stories for the capital link, blockade and monopoly changes only our own paper is told. */
import { describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { check, city, event, evidence, player, records, type StoryResult } from '../../../../helpers/newspaper-rule-stories.js';

const cutOff = 'city-capital-cut-off', linkChanged = 'city-capital-link-changed';
const blockaded = 'city-blockade-begins', lifted = 'city-blockade-lifted';
const monopoly = 'resource-monopoly-changes';
const names = ['York', 'Leeds', 'Hull'];

/** Our three cities as read on one turn. */
const ourCities = (turn: number) => names.map((name, index) => city(100 + index, 0, turn, 4 * index, name));

/** Read France and one rival around the reporting period, with our cities on both turns. */
const world = (events: NewspaperEvent[], cities: NewspaperSnapshot[] = [...ourCities(18), ...ourCities(20)]) => {
  const input = evidence({ players: [18, 20].flatMap(turn => [player(0, turn), player(1, turn)]), cities, events });
  return { ...input, cities: cities.filter(row => row.source.turn === 20) };
};

/** A change to one of our cities as MCP projects it. */
const cityChange = (type: string, id: number, turn: number, name: string, values: NewspaperEvent['values']) => {
  const index = names.indexOf(name);
  return event(type, id, turn,
    { PlayerID: 0, CityID: 100 + index, CityX: 4 * index, CityY: 0, City: { Name: name }, ...values });
};
const link = (id: number, turn: number, name: string, OldLink: string, NewLink: string) =>
  cityChange('CityCapitalConnectionChanged', id, turn, name, { OldLink, NewLink });
const blockade = (id: number, name: string, Status: boolean) =>
  cityChange('CityBlockadeChanged', id, 20, name, { Status });

/** One monopoly change, with the earlier tier MCP attaches when the recording holds one. */
const award = (Status: string, previous?: string): NewspaperEvent => ({
  ...event('ResourceMonopolyChanged', 900, 20,
    { PlayerID: 0, Resource: 'Iron', Status, ControlledCopies: 18, TotalCopies: 40 }),
  ...(previous ? { previousStatus: { status: previous, source: { table: 'GameEvents', id: 400, turn: 6, createdAt: 620 } } } : {}),
});

/** Read every printed story a rule supported: its template, prose, city links and citations. */
function stories(result: StoryResult, rule: string) {
  const items = result.status === 'published' ? result.issue.items : [];
  return records(result, rule).map(record => {
    const item = items.find(entry => entry.id === record.id)!;
    const parts = [...item.headline, ...item.body.flat()];
    const headline = item.headline.map(part => part.text).join('');
    const body = item.body.map(line => line.map(part => part.text).join('')).join(' ');
    expect(`${headline} ${body}`).not.toMatch(/\{\{|undefined|null|NaN/);
    return {
      template: record.templateIds[0], headline, body,
      cityLinks: [...new Set(parts.flatMap(part => part.target?.type === 'city' ? [String(part.target.cityId)] : []))],
      sources: record.sources.filter(source => source.table === 'GameEvents').map(source => source.id).sort((a, b) => a - b),
    };
  });
}

describe('capital link stories', () => {
  it('should group the cities cut off on one turn and note a lost industrial connection', async () => {
    const result = await check([cutOff, linkChanged], world([
      link(501, 20, 'York', 'Connected', 'Disconnected'), link(502, 20, 'Leeds', 'Industrial', 'Disconnected'),
    ]));
    const [story, ...others] = stories(result, cutOff);
    expect(others).toEqual([]);
    expect(story!.headline).toBe('York and Leeds lose access to the capital');
    expect(story!.body).toContain('The industrial connection at Leeds is lost as well.');
    expect(story!.body).not.toContain('York is lost');
    expect(story!.sources).toEqual([501, 502]);
    expect(records(result, linkChanged)).toEqual([]);
  });

  it('should tell separate turns apart and link a city cut off alone', async () => {
    const result = await check([cutOff], world([
      link(501, 19, 'York', 'Connected', 'Disconnected'), link(502, 20, 'Leeds', 'Connected', 'Disconnected'),
    ]));
    const printed = stories(result, cutOff).sort((a, b) => a.sources[0]! - b.sources[0]!);
    expect(printed.map(story => story.headline))
      .toEqual(['York loses access to the capital', 'Leeds loses access to the capital']);
    expect(printed[0]!.cityLinks).toEqual(['100']);
    expect(printed[0]!.body).not.toContain('industrial');
  });

  it.each([
    ['Disconnected', 'Connected', 'York is connected to the capital'],
    ['Disconnected', 'Industrial', 'York gains an industrial connection to the capital'],
    ['Connected', 'Industrial', 'York gains an industrial connection'],
    ['Industrial', 'Connected', 'York loses its industrial connection'],
  ])('should word a change from %s to %s', async (from, to, headline) => {
    const result = await check([cutOff, linkChanged], world([link(501, 20, 'York', from, to)]));
    expect(stories(result, linkChanged)).toMatchObject([{ headline, cityLinks: ['100'], sources: [501] }]);
    expect(records(result, cutOff)).toEqual([]);
  });

  it('should keep the name at the event and link no other city at its plot', async () => {
    const renamed = [...ourCities(18), city(100, 0, 20, 0, 'New York')];
    const kept = await check([linkChanged], world([link(501, 20, 'York', 'Disconnected', 'Connected')], renamed));
    expect(stories(kept, linkChanged)).toMatchObject([
      { headline: 'York is connected to the capital', cityLinks: ['100'] }]);

    // A later city on the same plot is another place, even under the same owner.
    const replaced = [...ourCities(18), city(777, 0, 20, 0, 'Jorvik')];
    const other = await check([linkChanged], world([link(501, 20, 'York', 'Disconnected', 'Connected')], replaced));
    expect(stories(other, linkChanged)).toMatchObject([{ headline: 'York is connected to the capital', cityLinks: [] }]);
  });
});

describe('blockade stories', () => {
  it('should report a full blockade and its lifting separately', async () => {
    const result = await check([blockaded, lifted], world([blockade(501, 'York', true), blockade(502, 'Leeds', false)]));
    expect(stories(result, blockaded)).toMatchObject([
      { headline: 'York is fully blockaded', cityLinks: ['100'], sources: [501] }]);
    const [end] = stories(result, lifted);
    expect(end).toMatchObject({ headline: 'The blockade of Leeds ends', sources: [502] });
    expect(end!.body).toContain('Some approaches to the city may still be closed.');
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
  ])('should word %s after %s as one story citing both changes', async (status, previous, headline, kind) => {
    const result = await check([monopoly], world([award(status, previous)]));
    const printed = stories(result, monopoly);
    expect(printed).toMatchObject([{ template: `resource-monopoly-${kind}-account`, headline, sources: [400, 900] }]);
    expect(printed[0]!.body).toContain('18');
    expect(printed[0]!.body).toContain('40');
  });

  it('should say the strategic bonus remains after losing the global monopoly', async () => {
    const [story] = stories(await check([monopoly], world([award('Strategic', 'Global')])), monopoly);
    expect(story!.body).toContain('We lose the global Iron monopoly but retain the strategic bonus.');
  });

  it.each([
    ['Global', 'We hold the global Iron monopoly'],
    ['Strategic', 'We hold the strategic Iron monopoly'],
    ['NoMonopoly', 'We lose our Iron monopoly'],
  ])('should claim no earlier tier for %s without a recorded predecessor', async (status, headline) => {
    const result = await check([monopoly], world([award(status)]));
    expect(stories(result, monopoly)).toMatchObject([{ headline, sources: [900] }]);
  });
});
