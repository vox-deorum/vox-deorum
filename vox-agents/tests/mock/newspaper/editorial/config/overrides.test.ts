/** Local overlays merging over the stock catalogue by ID, by field or by replacement. */
import { describe, expect, it } from 'vitest';
import { parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { editorialConfigSchema } from '../../../../../src/newspaper/editorial/config/schema.js';
import { configurationHash } from '../../../../../src/newspaper/editorial/shared/determinism.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { useCatalogueOverlay } from './overlay.js';

describe('editorial catalogue overrides', () => {
  const overlay = useCatalogueOverlay();

  it('should merge settings by field, triggers by ID with replaced arrays, and append new pages', async () => {
    const base = await stockEditorialConfig();
    const [trigger, ...others] = base.triggers;
    await overlay.write('defaults.json', { feedback: { tag: 0.25 }, styleRepeat: { genre: 0.5 } });
    await overlay.write('triggers.json', [{ id: trigger.id, tags: ['cities'], enabled: false }]);
    await overlay.write('triggers/local.json', [{ id: trigger.id, when: ['city.own', 'true'] }]);
    await overlay.write('pages.json', [{ id: 'additional', label: 'Extra', tags: ['extra'], order: 20 }]);

    const loaded = await overlay.load();
    expect(loaded.defaults.feedback).toEqual({ ...base.defaults.feedback, tag: 0.25 });
    expect(loaded.defaults.styleRepeat).toEqual({ ...base.defaults.styleRepeat, genre: 0.5 });
    expect(loaded.triggers[0]).toEqual({ ...trigger, tags: ['cities'], enabled: false, when: ['city.own', 'true'] });
    expect(loaded.triggers.slice(1)).toEqual(others);
    expect(loaded.pages.map(page => page.id)).toEqual([...base.pages.map(page => page.id), 'additional']);
    expect(loaded.designs).toEqual(base.designs);
  });

  it('should leave voice and stance neutral and still discourage a repeated genre when a saved catalogue omits style repeat factors', async () => {
    const base = await stockEditorialConfig();
    const { styleRepeat: _omitted, ...defaults } = base.defaults;
    const { styleRepeat } = (await parseEditorialConfig({ ...base, defaults })).defaults;
    expect(styleRepeat.voice).toBe(1);
    expect(styleRepeat.stance).toBe(1);
    expect(styleRepeat.genre).toBeGreaterThan(0);
    expect(styleRepeat.genre).toBeLessThan(1);
  });

  it('should still load a saved catalogue or local overlay that sets the retired importance cap', async () => {
    const base = await stockEditorialConfig();
    const restored = await parseEditorialConfig({ ...base, defaults: { ...base.defaults, importanceMax: 100 } });
    expect(restored.triggers).toEqual(base.triggers);
    await overlay.write('defaults.json', { importanceMax: 50 });
    expect((await overlay.load()).defaults.decayPerTurn).toBe(base.defaults.decayPerTurn);
  });

  it('should expand shared trigger values before layering rule overrides and saving a replay', async () => {
    await overlay.write('triggers.json', [{ id: 'shared-test', values: { quantity: '2' } }]);
    await overlay.write('triggers/shared.json', {
      valueGroups: { sample: { quantity: '3', doubled: 'quantity * 2' } },
      rules: [
        { id: 'shared-test', subject: 'world', tier: 'routine', when: 'true', useValues: 'sample' },
        { id: 'local-test', subject: 'world', tier: 'routine', when: 'true', useValues: 'sample',
          values: { quantity: '4', total: 'doubled + 1' } },
      ],
    });
    const loaded = await overlay.load();
    const shared = loaded.triggers.find(rule => rule.id === 'shared-test')!;
    const local = loaded.triggers.find(rule => rule.id === 'local-test')!;
    expect(shared.values).toEqual({ quantity: '3', doubled: 'quantity * 2' });
    expect(local.values).toEqual({ quantity: '4', doubled: 'quantity * 2', total: 'doubled + 1' });
    expect(Object.keys(local.values!)).toEqual(['quantity', 'doubled', 'total']);
    expect(await parseEditorialConfig(JSON.parse(JSON.stringify(loaded)))).toEqual(loaded);
  });

  it('should expand a shared value group into group values', async () => {
    await overlay.write('triggers/shared.json', {
      valueGroups: { summary: { total: 'count * 2' } },
      rules: [{ id: 'grouped-test', subject: 'world', tier: 'routine', when: 'true',
        group: { by: '"all"', useValues: 'summary', values: { label: 'total + " items"' } } }],
    });
    const loaded = await overlay.load();
    expect(loaded.triggers.find(rule => rule.id === 'grouped-test')!.group)
      .toEqual({ by: '"all"', values: { total: 'count * 2', label: 'total + " items"' } });
  });

  describe('civic vocabulary', () => {
    it('should layer civic vocabulary by slot and refuse a misspelled term', async () => {
      expect((await stockEditorialConfig()).civicTerms?.branches?.Fealty).toBeDefined();
      await overlay.write('civic-terms.json', {
        defaults: { messenger: 'envoy' },
        branches: { Fealty: { terms: { government: 'crown council', messenger: 'herald' } }, Artistry: null },
        civilizations: { 'Local Kingdom': { branches: { Fealty: { messenger: 'royal courier' } } } },
      });
      const loaded = (await overlay.load()).civicTerms!;
      expect(loaded.branches?.Fealty).toMatchObject({
        tier: 2, terms: { government: 'crown council', people: 'subjects', messenger: 'herald' },
      });
      expect(loaded.branches?.Artistry).toBeNull();
      expect(loaded.defaults.messenger).toBe('envoy');
      expect(loaded.civilizations?.['Local Kingdom']?.branches?.Fealty.messenger).toBe('royal courier');

      await overlay.write('civic-terms.json', { branches: { Fealty: { terms: { goverment: 'crown council' } } } });
      await expect(overlay.load()).rejects.toMatchObject({
        issues: expect.arrayContaining([expect.objectContaining({ path: expect.arrayContaining(['Fealty', 'goverment']) })]),
      });
    });

    it.each(['civicTerms', 'mastheadRules'] as const)(
      'should keep an older saved catalogue without %s valid and its hash unchanged', async field => {
        const { [field]: _omitted, ...older } = await stockEditorialConfig();
        const restored = await parseEditorialConfig(JSON.parse(JSON.stringify(older)));
        expect(Object.hasOwn(restored, field)).toBe(false);
        expect(configurationHash(restored)).toBe(configurationHash(older));
      },
    );
  });

  describe('designs', () => {
    it('should keep built-in asset metadata and browser-only labels out of the effective catalogue and its hash', async () => {
      const base = await stockEditorialConfig();
      expect(base.designs.some(design => Object.hasOwn(design, 'assetDefinitions') || Object.hasOwn(design, 'rendering'))).toBe(false);
      await overlay.write('designs/override.json', [{ id: base.designs[0].id, label: 'Preview label' }]);
      const loaded = await overlay.load();
      expect(loaded.designs).toEqual(base.designs);
      expect(configurationHash(loaded)).toBe(configurationHash(base));
    });

    it('should reject asset declarations in a design overlay', async () => {
      await overlay.write('designs/override.json', [{ id: 'steam-press-broadsheet', assetDefinitions: [] }]);
      await expect(overlay.load()).rejects.toMatchObject({
        issues: expect.arrayContaining([expect.objectContaining({
          code: 'unrecognized_keys', keys: ['assetDefinitions'],
        })]),
      });
    });
  });

  describe('masthead rules', () => {
    it('should merge rules from several local files by ID and ignore a flat masthead-rules.json', async () => {
      const base = await stockEditorialConfig();
      const existing = base.mastheadRules![0];
      const added = {
        id: 'local-review', title: 'The {{terms.civilization}} Review',
        pageLabels: { front: 'Local Front' }, when: 'true', weight: { base: 1 },
      };
      await overlay.write('masthead-rules.json', [
        { id: existing.id, title: 'Flat title', when: 'false' },
        { id: 'flat-gazette', title: 'Flat Gazette', when: 'true', weight: { base: 1 } },
      ]);
      await overlay.write('mastheads/ideology.json', [{ id: existing.id, title: 'Local masthead title', weight: { base: 20 } }]);
      await overlay.write('mastheads/newsroom.json', [added]);
      const loaded = await overlay.load();
      expect(loaded.mastheadRules?.find(rule => rule.id === existing.id)).toMatchObject({
        title: 'Local masthead title', when: existing.when, weight: { ...existing.weight, base: 20 },
      });
      expect(loaded.mastheadRules?.find(rule => rule.id === added.id)).toMatchObject(added);
      expect(loaded.mastheadRules?.some(rule => rule.id === 'flat-gazette')).toBe(false);
    });

    it.each([
      [{ title: '   ' }, 'title'],
      [{ motto: '   ' }, 'motto'],
      [{ pageLabels: { front: '   ' } }, 'pageLabels'],
    ] as const)('should reject blank authored copy %o', async (change, field) => {
      const base = await stockEditorialConfig();
      const rule = { id: 'trial', title: 'Trial', when: 'true', weight: { base: 1 } };
      const result = editorialConfigSchema.safeParse({ ...base, mastheadRules: [{ ...rule, ...change }] });
      expect(result.success).toBe(false);
      expect(result.error?.issues.some(issue => issue.path.slice(0, 3).join('/') === `mastheadRules/0/${field}`)).toBe(true);
    });
  });
});
