/** Catalogue discovery: stock groups, overlay file order, and documents the loader refuses. */
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { editorialConfigVersion, type EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { readTemplateSources } from '../../../../../src/newspaper/editorial/config/template-sources.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { useCatalogueOverlay } from './overlay.js';

const legacy = { op: 'always' };

describe('editorial catalogue discovery', () => {
  const overlay = useCatalogueOverlay();

  it('should load stock templates whose triggers all exist and designs with ordinary and breaking layouts', async () => {
    const base = await stockEditorialConfig();
    expect(base.version).toBe(editorialConfigVersion);
    expect(base.templates.length).toBeGreaterThan(0);
    const triggerIds = new Set(base.triggers.map(rule => rule.id));
    const missing = base.templates.flatMap(template => template.triggers).filter(id => !triggerIds.has(id));
    expect(missing).toEqual([]);
    for (const design of base.designs)
      expect(design.layouts.map(layout => layout.variant)).toEqual(expect.arrayContaining(['ordinary', 'breaking']));
  });

  it('should apply section files in filename order after the flat file of the same section', async () => {
    const base = await stockEditorialConfig();
    const design = base.designs[0];
    const template = { id: 'local', triggers: ['custom-trigger'], tags: ['trade'], weight: { base: 3 }, variants: [
      { id: 'primary', headline: 'Original', body: ['Original'], weight: { base: 1 } },
    ] };
    await overlay.write('templates.json', [template]);
    await overlay.write('templates/z-last.json', [{
      id: 'last', triggers: ['custom-trigger'], tags: ['trade'], weight: { base: 2 }, variants: [],
    }]);
    await overlay.write('templates/a-first.json', [
      { id: template.id, weight: { base: 7 }, variants: [{ id: 'primary', body: ['Replacement'] }] },
      { id: 'first', triggers: ['custom-trigger'], tags: ['trade'], weight: { base: 1 }, variants: [] },
    ]);
    await overlay.write('triggers/trade.json', [{
      id: 'custom-trigger', subject: 'world', tier: 'filler', adjust: '-28', when: 'true',
    }]);
    await overlay.write('designs/custom.json', [{ id: design.id, title: 'Custom title' }]);

    const loaded = await overlay.load();
    expect(loaded.templates.find(entry => entry.id === 'local')).toMatchObject({
      weight: { base: 7 },
      variants: [{ id: 'primary', headline: 'Original', body: ['Replacement'] }],
    });
    expect(loaded.templates.slice(base.templates.length).map(entry => entry.id)).toEqual(['local', 'first', 'last']);
    expect(loaded.triggers.at(-1)).toMatchObject({ id: 'custom-trigger', tier: 'filler', adjust: '-28' });
    expect(loaded.designs.find(entry => entry.id === design.id)).toEqual({ ...design, title: 'Custom title' });
  });

  it('should ignore non-JSON files and nested folders inside a section folder', async () => {
    const base = await stockEditorialConfig();
    await overlay.writeText('templates/notes.txt', 'Ignored non-JSON document');
    await overlay.write('templates/ignored.json/nested.json', [{ id: 'nested', variants: [] }]);
    const loaded = await overlay.load();
    expect(loaded.templates).toEqual(base.templates);
  });

  it('should let a local variant override omit the corresponding stock template file', async () => {
    const stock = await stockEditorialConfig();
    const template = stock.templates.find(entry => entry.variants.length > 0)!;
    const original = template.variants[0];
    await overlay.write('templates/war-variants.json', [{
      id: template.id, variants: [{ id: original.id, weight: { base: 0 } }],
    }]);
    const loaded = await overlay.load();
    expect(loaded.templates.find(entry => entry.id === template.id)!.variants).toEqual([
      { ...original, weight: { ...original.weight, base: 0 } }, ...template.variants.slice(1),
    ]);
  });

  it('should ignore leftover flat and combined style files while grouped style files still load', async () => {
    const base = await stockEditorialConfig();
    const flatRule = { id: 'flat-letters', match: { genre: 'flat-mail' }, when: 'true', multiplier: 2 };
    const rule = { id: 'letters', match: { genre: 'reader-mail' }, when: 'true', multiplier: 2 };
    await overlay.write('styles.json', { genre: [{ id: 'flat-mail' }], rules: [flatRule] });
    await overlay.writeText('styles/rules.json', '{');
    await overlay.write('styles/genre.json', [{ id: 'reader-mail' }]);
    await overlay.write('styles/genre-rules.json', [rule]);
    const loaded = await overlay.load();
    expect(loaded.styles?.genre).toEqual([...base.styles!.genre, { id: 'reader-mail' }]);
    expect(loaded.styles?.rules).toEqual([...base.styles!.rules, rule]);
  });

  it('should reject a template whose tags no section takes', async () => {
    const { id } = (await stockEditorialConfig()).templates[0];
    await overlay.write('templates.json', [{ id, tags: [] }]);
    await expect(overlay.load()).rejects.toThrow(id);
  });

  it('should reject snapshots that predate the current catalogue version', async () => {
    const base = await stockEditorialConfig();
    await expect(parseEditorialConfig({ ...base, version: editorialConfigVersion - 1 })).rejects.toThrow('version');
  });

  /** Valid local template that a legacy field is added to. */
  const trial = (base: EditorialConfig) => ({
    id: 'trial', triggers: [base.triggers[0].id], tags: ['trade'], weight: { base: 1 }, variants: [],
  });

  it.each<{ label: string; field: string; document: (base: EditorialConfig) => [string, unknown] }>([
    ...[['minItems', 4], ['frontPageItems', 5], ['designSelection', 'pressRun'], ['designStickiness', 0.6]]
      .map(([field, value]) => ({ label: `the defaults setting ${field}`, field: String(field),
        document: (): [string, unknown] => ['defaults.json', { [field]: value }] })),
    { label: 'a page minimum', field: 'minimum', document: () => ['pages.json', [{ id: 'home', minimum: 2 }]] },
    ...['frontSlots', 'sectionSlots'].map(field => ({ label: `the layout field ${field}`, field,
      document: (): [string, unknown] => ['designs.json', [{
        id: 'endless-scroll', layouts: [{ id: 'custom-layout', variant: 'ordinary', [field]: 4, weight: { base: 1 } }],
      }]] })),
    ...[
      ['triggerIds', (base: EditorialConfig) => ({ triggerIds: trial(base).triggers })],
      ['compositeOf', () => ({ compositeOf: [] })],
      ['condition', () => ({ condition: legacy })],
      ['when', () => ({ when: legacy })],
      ['condition', () => ({ weight: { base: 1, adjustments: [{ condition: legacy, add: 2 }] } })],
      ['condition', () => ({ variants: [{ id: 'extra', headline: 'News', body: ['Report'], weight: { base: 1 }, condition: legacy }] })],
    ].map(([field, change], index) => ({ label: `legacy template field ${field} (${index + 1})`, field: field as string,
      document: (base: EditorialConfig): [string, unknown] =>
        ['templates/local.json', [{ ...trial(base), ...(change as (base: EditorialConfig) => object)(base) }]] })),
    { label: 'a legacy design condition', field: 'condition',
      document: base => ['designs.json', [{ id: base.designs[0].id, condition: legacy }]] },
    { label: 'a legacy layout condition', field: 'condition',
      document: base => ['designs.json', [{ id: base.designs[0].id,
        layouts: [{ id: base.designs[0].layouts[0].id, condition: legacy }] }]] },
    { label: 'a legacy page condition', field: 'condition',
      document: base => ['pages.json', [{ id: base.pages[0].id, condition: legacy }]] },
  ])('should reject $label', async ({ field, document }) => {
    await overlay.write(...document(await stockEditorialConfig()));
    await expect(overlay.load()).rejects.toThrow(field);
  });

  it('should load the local template the legacy rows extend when it has no legacy field', async () => {
    const base = await stockEditorialConfig();
    await overlay.write('templates/local.json', [trial(base)]);
    await expect(overlay.load()).resolves.toMatchObject({ templates: expect.arrayContaining([expect.objectContaining({ id: 'trial' })]) });
  });

  it.each<{ label: string; reject: (base: EditorialConfig) => Promise<unknown>; error: string | RegExp | object }>([
    { label: 'a template naming an unknown trigger', error: 'absent-trigger', reject: async () => {
      await overlay.write('templates/trade.json', [{ id: 'missing', triggers: ['absent-trigger'], tags: ['trade'], weight: { base: 1 }, variants: [] }]);
      return overlay.load();
    } },
    { label: 'a trigger naming a value group missing from its file', error: /missing.*shared\.json.*shared-test/, reject: async () => {
      await overlay.write('triggers/shared.json', { valueGroups: {}, rules: [{ id: 'shared-test', useValues: 'missing' }] });
      return overlay.load();
    } },
    { label: 'a masthead label for an unknown page', error: { issues: expect.arrayContaining([expect.objectContaining({ path: ['mastheadRules', 0, 'pageLabels', 'absent'] })]) },
      reject: base => parseEditorialConfig({ ...base, mastheadRules: [{ id: 'trial', title: 'Trial', when: 'true', weight: { base: 1 }, pageLabels: { absent: 'Absent' } }] }) },
    { label: 'a masthead rule for an unknown design', error: { issues: expect.arrayContaining([expect.objectContaining({ path: ['mastheadRules', 0, 'designs', 0] })]) },
      reject: base => parseEditorialConfig({ ...base, mastheadRules: [{ id: 'trial', title: 'Trial', when: 'true', weight: { base: 1 }, designs: ['absent-design'] }] }) },
  ])('should reject $label', async ({ reject, error }) => {
    const result = reject(await stockEditorialConfig());
    if (typeof error === 'object' && !(error instanceof RegExp)) await expect(result).rejects.toMatchObject(error);
    else await expect(result).rejects.toThrow(error);
  });

  it.each<{ label: string; reject: (base: EditorialConfig) => Promise<unknown>; path?: unknown[]; id?: string }>([
    { label: 'style rules in two local files', path: ['styles', 'genre-rules.json', 0, 'id'], reject: async () => {
      const rule = { id: 'duplicate', when: 'true', multiplier: 2 };
      await overlay.write('styles/voice-rules.json', [{ ...rule, match: { voice: 'general' } }]);
      await overlay.write('styles/genre-rules.json', [{ ...rule, match: { genre: 'report' } }]);
      return overlay.load();
    } },
    { label: 'masthead rules in two local files', id: 'stock', reject: async base => {
      const stockId = base.mastheadRules![0].id;
      await overlay.write('mastheads/ideology.json', [{ id: stockId, title: 'A local title' }]);
      await overlay.write('mastheads/newsroom.json', [{ id: stockId, when: 'false' }]);
      return overlay.load();
    } },
    { label: 'masthead rules in a saved catalogue', path: ['mastheadRules', 1, 'id'], reject: base => {
      const rule = { id: 'trial', title: 'Trial', when: 'true', weight: { base: 1 } };
      return parseEditorialConfig({ ...base, mastheadRules: [rule, rule] });
    } },
  ])('should reject duplicate IDs among $label', async ({ reject, path, id }) => {
    const base = await stockEditorialConfig();
    const result = reject(base);
    if (path) await expect(result).rejects.toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path })]) });
    if (id) await expect(result).rejects.toThrow(base.mastheadRules![0].id);
  });

  it('should name a section document that is not a list', async () => {
    await overlay.write('templates/trade.json', { id: 'an-array-is-required' });
    await expect(overlay.load()).rejects.toThrow('templates/trade.json');
  });

  it('should name a template source file that is not a list', async () => {
    await overlay.write('templates/trade.json', { id: 'an-array-is-required' });
    await expect(readTemplateSources(path.join(overlay.directory(), 'templates'))).rejects.toThrow('trade.json');
  });

  it('should reject a section document that is not valid JSON', async () => {
    await overlay.writeText('templates/trade.json', '{');
    await expect(overlay.load()).rejects.toBeInstanceOf(SyntaxError);
  });
});
