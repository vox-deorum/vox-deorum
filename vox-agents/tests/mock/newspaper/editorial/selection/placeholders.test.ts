/** Check how placeholders, links and units print in authored copy. */
import { describe, expect, it } from 'vitest';
import { inlineTextSchema } from '../../../../../src/newspaper/contracts/issue.js';
import { renderAuthoredText } from '../../../../../src/newspaper/editorial/presentation/issue.js';
import { printable, substitute } from '../../../../../src/newspaper/editorial/selection/templates.js';
import { matchFixture, standardTemplate } from '../../../../helpers/newspaper-presentation.js';

describe('newspaper placeholder printing', () => {
  it('should resolve a Civilopedia link to the printed entry name', () => {
    const variant = {
      ...standardTemplate.variants[0],
      links: [{ placeholder: 'tech', label: '{{tech}}', target: { type: 'pedia' as const, entry: '{{tech}}' } }],
    };
    const nodes = renderAuthoredText('Researchers discovered {{tech}}.', { tech: 'Mining' }, variant);
    expect(inlineTextSchema.parse(nodes)).toContainEqual({
      type: 'link', text: 'Mining', target: { type: 'pedia', entry: 'Mining' },
    });
  });

  it('should require a link label value only when the variant prints the link', () => {
    const variant = {
      ...standardTemplate.variants[0],
      headline: 'Research update', body: ['The academy has sent word.'],
      links: [{ placeholder: 'tech', label: '{{tech}}', target: { type: 'pedia' as const, entry: '{{tech}}' } }],
    };
    const linked = { ...variant, byline: 'Details on {{tech}}' };
    expect(printable(variant, {})).toBe(true);
    expect(printable(linked, {})).toBe(false);
    expect(printable(linked, { tech: 'Mining' })).toBe(true);
  });

  it('should print a name as plain text when its link destination has no value', () => {
    const variant = {
      ...standardTemplate.variants[0],
      body: ['{{city}} was razed.'],
      links: [{ placeholder: 'city', label: '{{city}}', target: { type: 'city' as const, cityId: '{{cityId}}' } }],
    };
    const values = { city: 'Mecca' };
    expect(printable(variant, values)).toBe(true);
    const nodes = renderAuthoredText('{{city}} was razed.', values, variant, ['city']);
    expect(nodes.some(node => node.type === 'link')).toBe(false);
    expect(nodes).toContainEqual({ type: 'text', text: 'Mecca', isName: true });
    expect(renderAuthoredText('{{city}} was razed.', { ...values, cityId: 7 }, variant, ['city']))
      .toContainEqual({ type: 'link', text: 'Mecca', target: { type: 'city', cityId: '7' }, isName: true });
  });

  it('should capitalize terms according to where they print in the sentence', () => {
    const body = '“{{terms.civic.people}} greet their {{office}}.” {{office}} makes an announcement.';
    const variant = {
      ...standardTemplate.variants[0],
      links: [{
        placeholder: 'office', label: '{{player.civic.government}}',
        target: { type: 'city' as const, cityId: '{{terms.capitalId}}' },
      }],
    };
    const nodes = renderAuthoredText(body, {
      'terms.civic.people': 'citizens', 'player.civic.government': 'war council', 'terms.capitalId': 'city-a',
    }, variant);

    expect(nodes.map(node => node.text).join(''))
      .toBe('“Citizens greet their war council.” War council makes an announcement.');
    expect(nodes.filter(node => node.type === 'link').map(node => node.target))
      .toEqual([{ type: 'city', cityId: 'city-a' }, { type: 'city', cityId: 'city-a' }]);
  });

  it('should choose a singular or plural label from the value', () => {
    expect(substitute('{{count|branch|branches}}', { count: 1 })).toBe('1 branch');
    expect(substitute('{{count|branch|branches}}', { count: 3 })).toBe('3 branches');
    expect(substitute('{{count|branch|branches}}', {})).toBe('{{count|branch|branches}}');
  });

  it.each([
    ['turn spans and distances', '{{turnsLeft}} at {{routeDistance}}', { turnsLeft: 1, routeDistance: 3 }, '1 turn at 3 tiles'],
    ['a percentage', '{{happinessPercentage}}', { happinessPercentage: 62 }, '62 percent'],
    ['a percent', '{{wearinessPercent}}', { wearinessPercent: 60 }, '60 percent'],
    ['points', '{{dropPoints}}', { dropPoints: 5 }, '5 points'],
    ['a single point', '{{unrestPoints}}', { unrestPoints: -1 }, '-1 point'],
    ['a distance', '{{nearestDistance}}', { nearestDistance: 3 }, '3 tiles'],
    ['a citizen count, which keeps its scale', '{{faminePopulation}}', { faminePopulation: 3 }, '3'],
    ['a citizen count beside a term', '{{faminePopulation}} {{terms.civic.people}}', { faminePopulation: 3, 'terms.civic.people': 'citizens' }, '3 citizens'],
    ['a strength without a unit', '{{wallStrength}} of {{maxWallStrength}}', { wallStrength: 100, maxWallStrength: 300 }, '100 of 300'],
    ['rates and spans that mention turns', '{{goldPerTurn}} gold, {{turnsLeft}} left', { goldPerTurn: 7, turnsLeft: 3 }, '7 gold, 3 turns left'],
    ['bare and qualified tourism, but not ratios', '{{tourism}}, {{merge.values.tourism}}, {{tourismCultureRatio}}',
      { tourism: 600, 'merge.values.tourism': 1, tourismCultureRatio: 8 }, '600 tourism points per turn, 1 tourism point per turn, 8'],
    ['a plain span of turns', 'war in {{turns}}, city {{distance}}', { turns: 3, distance: 2 }, 'war in 3 turns, city 2 tiles'],
  ])('should infer the unit of %s from the placeholder name', (_, text, values, expected) => {
    expect(substitute(text, values)).toBe(expected);
  });

  it('should convert city size to residents using the game census scale', () => {
    // Civ V estimates residents as 1,000 x size^2.8, printed to two significant figures:
    // size 20 is about 4,393,000, size 12 about 1,051,000 and size 10 about 631,000.
    expect(substitute('{{population}}', { population: 20 })).toBe('4.4 million');
    expect(substitute('{{population}}', { population: 12 })).toBe('1.1 million');
    expect(substitute('{{largestPopulation}}', { largestPopulation: 10 })).toBe('630,000');
  });

  it.each([
    ['inside a sentence', undefined, '{{observedTurn}} at {{period.to}} and {{merge.values.foundedTurn}}',
      { observedTurn: 42, 'period.to': 43, 'merge.values.foundedTurn': 41 }, 'turn 42 at turn 43 and turn 41'],
    ['at the start of a sentence', '', '{{observedTurn}}: the entry for {{city}}', { observedTurn: 42, city: 'Paris' }, 'Turn 42: the entry for Paris'],
    ['later in an opening sentence', '', 'the entry arrives on {{observedTurn}}', { observedTurn: 42 }, 'the entry arrives on turn 42'],
  ])('should print turn points, period bounds and merge values as turn labels %s', (_, before, text, values, expected) => {
    expect(substitute(text, values, before)).toBe(expected);
  });

  it('should print the current turn as turn', async () => {
    const template = {
      ...standardTemplate, triggers: ['report'],
      variants: [{ ...standardTemplate.variants[0], id: 'dated', headline: '{{turn}}: the entry', body: ['Reported on {{turn}}.'] }],
    };
    const selected = await matchFixture(0, [{ id: 'report', subject: 'world', tier: 'filler', when: 'true' }], template);
    expect(selected).toHaveLength(1);
    const [variant] = selected[0].variants;
    // The fixture's evidence cutoff is turn 10.
    expect(substitute(variant.headline, selected[0].values, '')).toBe('Turn 10: the entry');
    expect(substitute(variant.body[0], selected[0].values, '')).toBe('Reported on turn 10.');
  });

  it('should carry matched values and both reporting bounds into authored prose with their units', async () => {
    const template = {
      ...standardTemplate, triggers: ['report'],
      variants: [{
        ...standardTemplate.variants[0],
        headline: '{{population}} people at {{happinessPercentage}}, famine at {{faminePopulation}}, war in {{turns}}, city {{distance}}',
        body: ['After {{period.from}} and by {{period.to}}.'],
      }],
    };
    const selected = await matchFixture(0, [{
      id: 'report', subject: 'world', tier: 'filler', when: 'true',
      values: { population: '12', happinessPercentage: '62', faminePopulation: '1', turns: '3', distance: '2' },
    }], template);
    const [variant] = selected[0].variants;
    const headline = inlineTextSchema.parse(
      renderAuthoredText(variant.headline, selected[0].values, variant, selected[0].names),
    );
    expect(headline.map(node => node.text).join(''))
      .toBe('1.1 million people at 62 percent, famine at 1, war in 3 turns, city 2 tiles');
    // The fixture's previous check is turn 8 and its cutoff turn 10.
    const body = renderAuthoredText(variant.body[0], selected[0].values, variant);
    expect(body.map(node => node.text).join('')).toBe('After turn 8 and by turn 10.');
  });
});
