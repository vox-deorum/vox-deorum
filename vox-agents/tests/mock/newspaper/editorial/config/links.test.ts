/** Template links: root templates, inheritance, replacement and clearing across overlays. */
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { configurationHash } from '../../../../../src/newspaper/editorial/shared/determinism.js';
import { useCatalogueOverlay } from './overlay.js';

const city = { placeholder: 'city', label: '{{city}}', target: { type: 'city', cityId: '{{cityId}}' } };
const owner = { placeholder: 'owner', label: '{{owner}}', target: { type: 'civilization', civilizationId: '{{playerId}}' } };
const localCity = { ...city, target: { ...city.target, cityId: '{{seatCityId}}' } };
const story = { headline: '{{city}} and {{owner}}', body: ['News from {{city}}.'], weight: { base: 1 } };
const report = { id: 'link-test', triggers: ['link-test-trigger'], tags: ['economy'], weight: { base: 1 } };

describe('editorial template links', () => {
  const overlay = useCatalogueOverlay();

  beforeEach(async () => {
    await overlay.write('triggers.json', [{ id: 'link-test-trigger', subject: 'world', tier: 'routine', when: 'true' }]);
  });

  /** Write a local root that replaces the stock city root, and templates that extend it. */
  async function writeCityRootTemplates() {
    await overlay.write('root-templates.json', [{ id: 'city', links: [localCity] }]);
    await overlay.write('templates.json', [{
      ...report, extends: 'city', variants: [
        { ...story, id: 'root' },
        { ...story, id: 'own', links: [owner] },
        { ...story, id: 'plain', links: [] },
      ],
      merge: { match: 'true', min: 2, variants: [{ ...story, id: 'combined' }] },
    }, {
      ...report, id: 'link-test-template-list', extends: 'city', links: [owner], variants: [{ ...story, id: 'template' }],
    }, {
      ...report, id: 'link-test-template-empty', extends: 'city', links: [], variants: [{ ...story, id: 'template' }],
    }]);
  }

  it('should replace stock roots by ID and take the nearest link list for each variant', async () => {
    await writeCityRootTemplates();
    const loaded = await overlay.load();
    const links = (id: string) => loaded.templates.find(template => template.id === id)!;
    expect(links(report.id).variants.map(variant => variant.links)).toEqual([[localCity], [owner], []]);
    expect(links(report.id).merge?.variants[0].links).toEqual([localCity]);
    expect(links('link-test-template-list').variants[0].links).toEqual([owner]);
    expect(links('link-test-template-empty').variants[0].links).toEqual([]);
  });

  it('should save resolved links so a replay restores them without the root files', async () => {
    await writeCityRootTemplates();
    const loaded = await overlay.load();
    expect(loaded.templates.find(template => template.id === report.id)).not.toHaveProperty('extends');
    expect(loaded.templates.find(template => template.id === 'link-test-template-list')).not.toHaveProperty('links');
    expect(loaded).not.toHaveProperty('rootTemplates');
    await rm(path.join(overlay.directory(), 'root-templates.json'));
    const replay = await parseEditorialConfig(JSON.parse(JSON.stringify(loaded)));
    expect(replay.templates).toEqual(loaded.templates);
    expect(configurationHash(replay)).toBe(configurationHash(loaded));
  });

  it('should keep previous values on omission and resume inheritance on null', async () => {
    await overlay.write('root-templates.json', [{ id: 'link-test-root', links: [city] }]);
    await overlay.write('templates.json', [{
      ...report, extends: 'link-test-root', links: [city, owner], variants: [
        { ...story, id: 'plain', links: [] },
        { ...story, id: 'reset', links: [owner] },
        { ...story, id: 'explicit', links: [owner] },
      ],
      merge: { match: 'true', min: 2, variants: [{ ...story, id: 'combined', links: [owner] }] },
    }]);
    await overlay.write('templates/links.json', [{
      id: report.id, links: null, variants: [
        { id: 'plain', weight: { base: 2 } },
        { id: 'reset', links: null },
      ],
      merge: { variants: [{ id: 'combined', links: null }] },
    }]);
    const inherited = (await overlay.load()).templates.find(template => template.id === report.id)!;
    expect(inherited.variants.map(variant => variant.links)).toEqual([[], [city], [owner]]);
    expect(inherited.merge?.variants[0].links).toEqual([city]);

    await overlay.write('templates/z-clear.json', [{ id: report.id, extends: null }]);
    const cleared = (await overlay.load()).templates.find(template => template.id === report.id)!;
    expect(cleared.variants.map(variant => variant.links)).toEqual([[], [], [owner]]);
    expect(cleared.merge?.variants[0].links).toEqual([]);
  });

  it.each([
    ['a non-array document', { id: 'link-test-root', links: [] }, 'expected array'],
    ['a root extending another root', [{ id: 'link-test-root', links: [], extends: 'city' }], 'extends'],
    ['a root without its own links', [{ id: 'link-test-root' }], 'links'],
    ['a malformed link destination', [{ id: 'link-test-root', links: [{ ...city, target: { type: 'city' } }] }], 'cityId'],
    ['duplicate IDs in one file', [{ id: 'link-test-root', links: [city] }, { id: 'link-test-root', links: [] }], 'link-test-root'],
  ])('should reject %s', async (_label, document, detail) => {
    await overlay.write('root-templates.json', document);
    await expect(overlay.load()).rejects.toThrow(detail);
  });

  it('should reject an unresolved root after applying overlays', async () => {
    await overlay.write('templates.json', [{ ...report, extends: 'unresolved-link-root', variants: [{ ...story, id: 'root' }] }]);
    await expect(overlay.load()).rejects.toThrow('unresolved-link-root');
    await overlay.write('templates/links.json', [{ id: report.id, extends: null }]);
    const loaded = await overlay.load();
    expect(loaded.templates.find(template => template.id === report.id)?.variants[0].links).toEqual([]);
  });
});
