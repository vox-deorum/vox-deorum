/** Loading style tags and style rules from grouped overlay files. */
import { describe, expect, it } from 'vitest';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { useCatalogueOverlay } from './overlay.js';

const match = { voice: 'resident', stance: 'supportive', genre: 'reader-mail' };
const rule = { id: 'letters', match, when: 'true', multiplier: 2 };

describe('editorial style rule files', () => {
  const overlay = useCatalogueOverlay();

  /** Register the three local tags and tag the first stock variant with the given styles. */
  async function writeLocalStyles(tags: Record<string, string>, rules: unknown[] = [rule]) {
    const template = (await stockEditorialConfig()).templates[0];
    await overlay.write('styles/voice.json', [{ id: match.voice }]);
    await overlay.write('styles/stance.json', [{ id: match.stance }]);
    await overlay.write('styles/genre.json', [{ id: match.genre }]);
    await overlay.write('styles/mixed-rules.json', rules);
    await overlay.write('templates.json', [{ id: template.id, variants: [{ id: template.variants[0].id, ...tags }] }]);
  }

  it('should add local style tags and rules after the stock ones and let a variant use them', async () => {
    const base = await stockEditorialConfig();
    await writeLocalStyles(match);
    const loaded = await overlay.load();
    expect(loaded.styles?.genre).toEqual([...base.styles!.genre, { id: match.genre }]);
    expect(loaded.styles?.rules).toEqual([...base.styles!.rules, rule]);
    expect(loaded.templates[0].variants[0]).toMatchObject(match);
  });

  it.each([
    { label: 'a partial set of local tags', tags: { voice: 'general' }, rules: [rule], path: ['templates', 0, 'variants', 0] },
    { label: 'a genre ID used as a stance', tags: { ...match, stance: match.genre }, rules: [rule], path: ['templates', 0, 'variants', 0, 'stance'] },
    { label: 'a negative multiplier', tags: match, rules: [{ ...rule, multiplier: -1 }], path: ['styles', 'mixed-rules.json', 0, 'multiplier'] },
  ])('should reject $label', async ({ tags, rules, path }) => {
    await writeLocalStyles(tags, rules);
    await expect(overlay.load()).rejects.toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path })]),
    });
  });

  it.each([
    { label: 'a list of known tags', stance: ['neutral', 'pro-government'], loads: true },
    { label: 'a list with an unknown tag', stance: ['neutral', 'absent-stance'], loads: false },
    { label: 'an empty list', stance: [], loads: false },
  ])('should load a stance rule matching $label only when every tag is known', async ({ stance, loads }) => {
    const listed = { id: 'listed', match: { stance }, when: 'true', multiplier: 2 };
    await overlay.write('styles/stance-rules.json', [listed]);
    if (loads) {
      expect((await overlay.load()).styles?.rules).toContainEqual(listed);
      return;
    }
    await expect(overlay.load()).rejects.toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path: ['styles', 'stance-rules.json', 0, 'match', 'stance'] })]),
    });
  });

  it('should load voice, stance, genre and mixed rules in that order after stock rules', async () => {
    const base = await stockEditorialConfig();
    const fields = { when: 'true', multiplier: 2 };
    const voice = [
      { ...fields, id: 'voice-z', match: { voice: 'general' } },
      { ...fields, id: 'voice-a', match: { voice: 'general' } },
    ];
    const stance = { ...fields, id: 'stance-pref', match: { stance: 'neutral' } };
    const genre = { ...fields, id: 'genre-pref', match: { genre: 'report' } };
    const mixed = { ...fields, id: 'mixed-pref', match: { voice: 'general', genre: 'report' } };
    await overlay.write('styles/mixed-rules.json', [mixed]);
    await overlay.write('styles/genre-rules.json', [genre]);
    await overlay.write('styles/stance-rules.json', [stance]);
    await overlay.write('styles/voice-rules.json', voice);
    const loaded = await overlay.load();
    expect(loaded.styles?.rules).toEqual([...base.styles!.rules, ...voice, stance, genre, mixed]);
  });

  it.each([
    { file: 'voice-rules.json', match: { stance: 'neutral' } },
    { file: 'voice-rules.json', match: { voice: 'general', stance: 'neutral' } },
    { file: 'mixed-rules.json', match: { stance: ['neutral', 'pro-government'] } },
    { file: 'mixed-rules.json', match: {} },
  ])('should reject misplaced style rule matches in $file: $match', async ({ file, match }) => {
    await overlay.write(`styles/${file}`, [{ id: 'misplaced', match, when: 'true', multiplier: 2 }]);
    await expect(overlay.load()).rejects.toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path: ['styles', file, 0, 'match'] })]),
    });
  });
});
