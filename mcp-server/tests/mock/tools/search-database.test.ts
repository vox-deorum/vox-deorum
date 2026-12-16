import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTool } from '../../../src/tools/index.js';
import createSearchDatabaseTool from '../../../src/tools/general/search-database.js';
import { connectToolClient, type ToolClient } from '../tool-client.js';

vi.mock('../../../src/tools/index.js', () => ({ getTool: vi.fn() }));

/** Supply the search tool with shared catalog summaries or a catalog read error. */
function supplyCatalogs(catalogs: Record<string, Record<string, unknown>[] | Error>) {
  vi.mocked(getTool).mockImplementation(name => {
    const rows = catalogs[name];
    if (!rows) return undefined;
    return {
      /** Return the same rows on later calls, as a cached catalog would. */
      async getSummaries() {
        if (rows instanceof Error) throw rows;
        return rows;
      },
    } as ReturnType<typeof getTool>;
  });
}

describe('search-database', () => {
  let client: ToolClient;

  beforeEach(async () => {
    client = await connectToolClient(createSearchDatabaseTool());
  });
  afterEach(async () => {
    await client.close();
    vi.mocked(getTool).mockReset();
  });

  it('ranks the exact name ahead of a secondary-field match and keeps useful summary data', async () => {
    supplyCatalogs({
      getTechnology: [
        { Name: 'Pottery', Type: 'TECH_POTTERY', Cost: 35, Era: 'Ancient' },
        {
          Name: 'Clay Pots', Type: 'TECH_EARLY_POTTERY', Help: 'Pottery stores grain.',
          Description: 'Clay pottery keeps food dry.', Strategy: 'Use pottery to trade oil.',
        },
        { Name: 'Writing', Type: 'TECH_WRITING', Help: 'Records laws.' },
      ],
    });

    const result = await client.call({ Keywords: ['Pottery'] });
    expect(Object.keys(result)).toEqual(['Technology: Pottery', 'Technology: Clay Pots']);
    expect(result['Technology: Pottery']).toMatchObject({
      Name: 'Pottery', Cost: 35, Era: 'Ancient', Relevance: expect.any(Number),
    });
    expect(result['Technology: Pottery']).not.toHaveProperty('Type');
    expect(result['Technology: Pottery'].Relevance).toBeGreaterThan(result['Technology: Clay Pots'].Relevance);
  });

  it('finds sparse localized names and stable case-insensitive identifiers', async () => {
    supplyCatalogs({
      getCivilization: [
        { Name: '罗马', Type: 'CIVILIZATION_ROME', Leader: '奥古斯都', Uniques: [] },
        { Name: '中国', Type: 'CIVILIZATION_CHINA', Leader: '武则天' },
      ],
      getTechnology: [
        { Name: '农业', Type: 'TECH_AGRICULTURE', Cost: 20, Help: '耕种粮食' },
        { Name: '农业研究', Type: 'TECH_AGRICULTURE_RESEARCH' },
        { Name: '농업', Type: 'TECH_KOREAN_AGRICULTURE', Cost: 20 },
        { Name: 'Pottery', Type: 'TECH_POTTERY', Help: 'Make ceramics', Cost: 35 },
      ],
    });

    for (const [keyword, label] of [
      ['罗马', 'Civilization: 罗马'],
      ['civilization_rOmE', 'Civilization: 罗马'],
      ['农业', 'Technology: 农业'],
      ['tech_aGrIcUlTuRe', 'Technology: 农业'],
      ['농업', 'Technology: 농업'],
      ['pOtTeRy', 'Technology: Pottery'],
    ]) {
      expect(Object.keys(await client.call({ Keywords: [keyword] })), keyword).toEqual([label]);
    }
  });

  it('fuses keyword ranks before applying the default and explicit limits', async () => {
    supplyCatalogs({
      getBuilding: [
        { Name: 'Workshop', Type: 'BUILDING_WORKSHOP', Cost: 100 },
        { Name: 'Pottery Workshop', Type: 'BUILDING_POTTERY_WORKSHOP', Help: 'A workshop for firing clay.' },
        ...Array.from({ length: 10 }, (_, i) => ({
          Name: `Workshop ${i + 1}`, Type: `BUILDING_WORKSHOP_${i + 1}`, Help: 'A workshop for local artisans.',
        })),
      ],
    });
    const workshopOnly = await client.call({ Keywords: ['Workshop'] });
    expect(Object.keys(workshopOnly)[0]).toBe('Building: Workshop');

    const args = { Keywords: ['Workshop', 'Pottery Workshop'] };
    const fused = await client.call(args);
    expect(Object.keys(fused)).toHaveLength(10);
    expect(Object.keys(fused).slice(0, 2)).toEqual(['Building: Pottery Workshop', 'Building: Workshop']);
    expect(fused['Building: Pottery Workshop'].Relevance).toBeGreaterThan(fused['Building: Workshop'].Relevance);
    expect(Object.keys(await client.call({ ...args, MaxResults: 20 }))).toHaveLength(12);
    expect(Object.keys(await client.call({ ...args, MaxResults: 1 }))).toEqual(['Building: Pottery Workshop']);
  });

  it('labels every searchable family and excludes economic and military strategies', async () => {
    supplyCatalogs({
      getTechnology: [{ Name: 'Archives', Cost: 35 }],
      getPolicy: [{ Name: 'Archives', Branch: 'Tradition' }],
      getBuilding: [{ Name: 'Archives', Help: 'Stores records.' }],
      getProject: [{ Name: 'Archives', PrereqTech: 'Writing' }],
      getCivilization: [{ Name: 'Archives', Leader: 'Augustus' }],
      getUnit: [{ Name: 'Archives', Combat: 10 }],
      getFlavors: [{ Name: 'Archives', Description: 'Prefers record-keeping.' }],
      getEconomicStrategy: [{ Name: 'Archives' }],
      getMilitaryStrategy: [{ Name: 'Archives' }],
    });

    expect(Object.keys(await client.call({ Keywords: ['Archives'] })).sort()).toEqual([
      'Building: Archives', 'Civilization: Archives', 'Flavor: Archives', 'Policy: Archives',
      'Project: Archives', 'Technology: Archives', 'Unit: Archives',
    ]);
  });

  it('can find a previously returned entry by its stable identifier', async () => {
    supplyCatalogs({
      getProject: [{ Name: 'Apollo Program', Type: 'PROJECT_APOLLO_PROGRAM', Cost: 1500 }],
    });
    const byName = await client.call({ Keywords: ['Apollo Program'] });
    expect(Object.keys(byName)).toEqual(['Project: Apollo Program']);
    expect(await client.call({ Keywords: ['PROJECT_APOLLO_PROGRAM'] })).toEqual(byName);
  });

  it('returns no results for unmatched or absent keywords', async () => {
    supplyCatalogs({ getTechnology: [{ Name: 'Pottery', Type: 'TECH_POTTERY' }] });
    expect(await client.call({ Keywords: ['zzzzzzzz'] })).toEqual({});
    expect(await client.call({ Keywords: [] })).toEqual({});
  });

  it('returns matches even if another catalog fails and others are missing', async () => {
    supplyCatalogs({
      getTechnology: [{ Name: 'Pottery', Type: 'TECH_POTTERY' }],
      getPolicy: new Error('Catalog offline'),
    });
    expect(Object.keys(await client.call({ Keywords: ['Pottery'] }))).toEqual(['Technology: Pottery']);
  });

  it('reports a fault outside any one catalog as an error instead of no results', async () => {
    vi.mocked(getTool).mockImplementation(() => { throw new Error('Tool registry broken'); });
    await expect(client.call({ Keywords: ['Pottery'] })).rejects.toThrow();
  });

  it('uses Type to label an entry with no display name', async () => {
    supplyCatalogs({ getTechnology: [{ Type: 'TECH_POTTERY', Cost: 35 }] });
    const result = await client.call({ Keywords: ['TECH_POTTERY'] });
    expect(Object.keys(result)).toEqual(['Technology: TECH_POTTERY']);
    expect(result['Technology: TECH_POTTERY']).not.toHaveProperty('Type');
  });

  it('rejects a non-string keyword', async () => {
    await expect(client.call({ Keywords: [123] })).rejects.toThrow();
  });
});
