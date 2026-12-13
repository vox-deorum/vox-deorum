/** Expression and rule validation at load time, and how prepared choices evaluate afterwards. */
import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { ChoiceExpressionError } from '../../../../../src/newspaper/contracts/publication.js';
import { getEditorialExpressions, parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { editorialConfigSchema, type EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { reference } from '../../../../../src/newspaper/editorial/facts/model.js';
import { evaluateTriggerRules } from '../../../../../src/newspaper/editorial/rules/evaluate.js';
import { evaluateChoices } from '../../../../../src/newspaper/editorial/shared/eligibility.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { cityRow, editorialEvidence } from '../../../../helpers/newspaper-editorial.js';
import { useCatalogueOverlay } from './overlay.js';

/** Two readable receiver cities at turn 12. */
const twoCities: NewspaperEvidence = {
  request: { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 12 },
  cities: ['Boston', 'Philadelphia'].map((name, index) => ({
    subjectID: index,
    source: { table: 'CityInformations', id: index + 100, turn: 12, createdAt: 1 },
    values: { OwnerID: 0, Name: name, Population: 6 },
  })),
  players: [{ subjectID: 0, values: { Gold: 40 }, source: { table: 'PlayerSummaries', id: 1, turn: 12, createdAt: 1 } }],
  comparisons: { cities: [], players: [] }, events: [],
};

describe('editorial expression validation', () => {
  const overlay = useCatalogueOverlay();

  it.each([
    { detector: 'warTransition' }, { subject: 'event' }, { event: 'DealMade' },
    { subject: 'event', event: [] }, { window: 'unknown' }, { repeat: 'unknown' },
    { repeat: 0 }, { when: [] }, { tier: undefined }, { tier: 'unknownTier' }, { importance: 10 }, { group: { by: 'city.owner.id', min: 0 } },
    { values: { city: 'true' } }, { values: { neighboring: 'true' } },
    ...['values', 'triggerValues', 'group', 'subject', 'period', '$kind', 'story'].map(name => ({ values: { [name]: '1' } })),
    ...['Math', 'undefined', 'NaN', 'JSON'].map(name => ({ values: { [name]: '1' } })),
  ])('should reject a city trigger changed by %o', async change => {
    const base = await stockEditorialConfig();
    const rule = base.triggers.find(entry => entry.subject === 'city' && !entry.event)!;
    expect(editorialConfigSchema.safeParse({ ...base, triggers: [{ ...rule, ...change }], templates: [] }).success).toBe(false);
  });

  it('should reject listing the same required trigger twice in one template', async () => {
    const base = await stockEditorialConfig();
    const id = base.triggers[0].id;
    await overlay.write('templates/local.json', [{ id: 'trial', triggers: [id, id], tags: [], weight: { base: 1 }, variants: [] }]);
    await expect(overlay.load()).rejects.toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path: ['templates', base.templates.length, 'triggers'] })]),
    });
  });

  it.each([
    { label: 'a city rule grouped the same way', secondary: { subject: 'city', group: { by: 'city.owner.id' } }, valid: true },
    { label: 'an ungrouped city rule', secondary: { subject: 'city' }, valid: false },
    { label: 'a player rule', secondary: { subject: 'player', group: { by: 'player.id' } }, valid: false },
  ])('should accept a second template trigger that is $label only when it can match the same subject', async ({ secondary, valid }) => {
    const base = await stockEditorialConfig();
    const primary = { id: 'primary', subject: 'city', tier: 'filler', when: 'true', group: { by: 'city.owner.id' } };
    const template = { id: 'report', triggers: ['primary', 'secondary'], tags: [], weight: { base: 1 }, variants: [] };
    const result = parseEditorialConfig({
      ...base, templates: [template], triggers: [primary, { id: 'secondary', tier: 'filler', when: 'true', ...secondary }],
    });
    if (valid) await expect(result).resolves.toBeDefined();
    else await expect(result).rejects.toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path: ['templates', 0, 'triggers'] })]),
    });
  });

  it.each(['cityId', 'playerId', 'pairId', 'eventId', 'incidentId', 'ownerId'])(
    'should reserve the canonical subject ID %s as a size or value name', async name => {
      const base = await stockEditorialConfig();
      const constants = { ...base.constants, sizes: { ...base.constants.sizes, [name]: 4 } };
      expect(editorialConfigSchema.safeParse({ ...base, constants }).success).toBe(false);
      const triggers = [{ ...base.triggers[0], values: { [name]: 'city.id' } }];
      expect(editorialConfigSchema.safeParse({ ...base, triggers, templates: [] }).success).toBe(false);
    },
  );

  it.each([
    { label: 'a custom ID name', values: { largestCityId: 'city.id' } },
    { label: 'the documented local names distance and count', values: { distance: '2', count: 'distance + 1' } },
  ])('should accept $label as trigger values', async ({ values }) => {
    const base = await stockEditorialConfig();
    const triggers = [{ id: 'rated', subject: 'world', tier: 'filler', when: 'true', values }];
    await expect(parseEditorialConfig({ ...base, triggers, templates: [] })).resolves.toMatchObject({ triggers });
  });

  it('should evaluate a catalogue restored from saved JSON like the authored one', async () => {
    const base = await stockEditorialConfig();
    const trigger = { id: 'large-city', subject: 'city', tier: 'filler', when: 'city.population >= 8', values: { size: 'city.population' } };
    const authored = await parseEditorialConfig({ ...base, triggers: [trigger], templates: [] });
    const saved = JSON.parse(JSON.stringify(authored));
    expect(saved).toEqual(authored);
    const restored = await parseEditorialConfig(saved);
    const facts = buildNewspaperFacts(editorialEvidence({
      cities: [cityRow(1, 10, 0, 0, 'Paris', { Population: 4 }), cityRow(2, 10, 4, 0, 'Lyon', { Population: 9 })],
    }));
    for (const config of [authored, restored]) {
      const { audit, developments } = await evaluateTriggerRules({
        rules: config.triggers, compiled: await getEditorialExpressions(config),
        constants: config.constants, facts, speedMultiplier: 1,
      });
      expect(audit[0].subjects.map(({ subject, outcome }) => [subject, outcome])).toEqual([['city/1', 'false'], ['city/2', 'fired']]);
      expect(developments.map(({ subject, values }) => [subject, values.size])).toEqual([['city/2', 9]]);
    }
  });

  it.each<{ label: string; error: string | RegExp; load: (base: EditorialConfig) => Promise<unknown> }>([
    { label: 'a trigger overlay', error: 'urgent', load: async base => {
      await overlay.write('triggers.json', [{ id: base.triggers[0].id, urgent: 'city.own &&' }]);
      return overlay.load();
    } },
    { label: 'a saved trigger', error: 'urgent',
      load: base => parseEditorialConfig({ ...base, triggers: [{ ...base.triggers[0], urgent: 'city.own &&' }], templates: [] }) },
    { label: 'a term overlay', error: 'constants.terms.broken', load: async () => {
      await overlay.write('constants.json', { terms: { broken: 'true &&' } });
      return overlay.load();
    } },
    { label: 'a shortcut overlay', error: 'shortcuts.city.neighbor', load: async () => {
      await overlay.write('constants.json', { shortcuts: { city: { neighbor: 'city.foreign &&' } } });
      return overlay.load();
    } },
    { label: 'a saved shortcut', error: 'shortcuts.city.neighbor', load: base => parseEditorialConfig({
      ...base, constants: { ...base.constants, shortcuts: { city: { neighbor: 'city.foreign &&' } } },
    }) },
    { label: 'a saved layout adjustment', error: /trial-layout.*adjustments\[0\].when/, load: base => parseEditorialConfig({
      ...base, mastheadRules: [], designs: [{ ...base.designs[0], id: 'trial-design', when: 'true', weight: { base: 1 },
        layouts: [...base.designs[0].layouts, {
          id: 'trial-layout', variant: 'ordinary', weight: { base: 1, adjustments: [{ add: 3, when: 'turn >' }] },
        }] }],
    }) },
  ])('should reject a malformed expression in $label, naming where it was authored', async ({ load, error }) => {
    const base = await stockEditorialConfig();
    const result = load(base);
    await expect(result).rejects.toThrow(error);
    if (error === 'urgent') await expect(result).rejects.toThrow(base.triggers[0].id);
  });

  it('should require front and fallback layouts that need no fact evaluation', async () => {
    const base = await stockEditorialConfig();
    const pages = base.pages.map(page => page.front ? { ...page, when: 'self.era === "Ancient"' } : page);
    expect(editorialConfigSchema.safeParse({ ...base, pages }).success).toBe(false);
    const [design] = base.designs;
    for (const change of [
      { when: 'turn > 10' },
      { weight: { base: 1, adjustments: [{ when: 'true', add: -1 }] } },
      { weight: { base: 0 } },
    ]) {
      const layouts = design.layouts.map(layout => layout.variant === 'breaking' ? { ...layout, ...change } : layout);
      expect(editorialConfigSchema.safeParse({ ...base, mastheadRules: [], designs: [{ ...design, layouts }] }).success).toBe(false);
    }
  });

  it('should evaluate prepared choices with separate subjects and only apply known adjustments', async () => {
    const base = await stockEditorialConfig();
    const config = await parseEditorialConfig({
      ...base,
      templates: [{
        id: 'update', triggers: [base.triggers[0].id], tags: [], when: 'city.population >= needed',
        weight: { base: 3, adjustments: [
          { when: 'invisible.cities > 0', add: 20 },
          { when: 'city.population >= 8', add: 2 },
          { when: 'false', add: 100 },
        ] },
        variants: [{ id: 'trial', when: 'false', weight: { base: 50 }, headline: 'News', body: ['Report'] }],
      }],
    });
    const prepared = await getEditorialExpressions(config);
    const template = prepared.templates.get('update')!;
    const choice = (population: number) => ({ choice: template, bindings: { city: { population } } });
    const results = await evaluateChoices(prepared.runner, { constants: { needed: 4 } }, [
      choice(8), choice(4), choice(2), { choice: template }, { choice: template.variants.get('trial')! },
    ]);
    expect(results.map(result => result.weight)).toEqual([5, 3, 0, 0, 0]);
  });

  it('should report authored runtime failures once per choice expression and omit hidden or false checks', async () => {
    const base = await stockEditorialConfig();
    const makeTemplate = (id: string, when: string) => ({
      id, when, triggers: [base.triggers[0].id], tags: [], weight: { base: 1 }, variants: [],
    });
    const config = await parseEditorialConfig({
      ...base,
      templates: [makeTemplate('error', 'city.name()'), makeTemplate('hidden', 'city.missing'), makeTemplate('false', 'false')],
    });
    const facts = buildNewspaperFacts(twoCities);
    const prepared = await getEditorialExpressions(config);
    const choices = [...prepared.templates.values()].flatMap(choice =>
      [0, 1].map(id => ({ choice, bindings: { city: reference('city', id) } })));
    const choiceErrors = new Map<number, ChoiceExpressionError>();
    for (let i = 0; i < 2; i++) {
      const results = await evaluateChoices(prepared.runner, { facts }, choices, choiceErrors);
      expect(results.every(result => result.weight === 0)).toBe(true);
    }
    expect([...choiceErrors.values()]).toEqual([
      { choice: 'template error', field: 'when', message: expect.any(String) },
    ]);
  });

  it('should weigh masthead rules with their adjustments and name a failing rule in its diagnostic', async () => {
    const base = await stockEditorialConfig();
    const config = await parseEditorialConfig({
      ...base,
      mastheadRules: [
        { id: 'trial', title: 'Trial', when: 'true', weight: { base: 2, adjustments: [{ when: 'true', add: 3 }] } },
        { id: 'broken-rule', title: 'Trial', when: '(() => { throw new Error("masthead failure"); })()', weight: { base: 1 } },
      ],
    });
    const prepared = await getEditorialExpressions(config);
    const choiceErrors = new Map<number, ChoiceExpressionError>();
    const [trial] = await evaluateChoices(prepared.runner, {}, [
      { choice: prepared.mastheadRules.get('trial')! }, { choice: prepared.mastheadRules.get('broken-rule')! },
    ], choiceErrors);
    expect(trial.weight).toBe(5);
    expect([...choiceErrors.values()]).toEqual([
      { choice: expect.stringContaining('broken-rule'), field: 'when', message: 'masthead failure' },
    ]);
  });
});
