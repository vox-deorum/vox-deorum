/** Check which templates and variants match a rule's developments, and the values they see. */
import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { inlineTextSchema } from '../../../../../src/newspaper/contracts/issue.js';
import { renderAuthoredText } from '../../../../../src/newspaper/editorial/presentation/issue.js';
import { substitute } from '../../../../../src/newspaper/editorial/selection/templates.js';
import { matchFixture, standardTemplate } from '../../../../helpers/newspaper-presentation.js';

describe('newspaper template matching', () => {
  it.each([
    ['The Aztecs', ['generic', 'mesoamerican']],
    ['The Maya', ['generic', 'mesoamerican']],
    ['Indonesia', ['generic', 'southeastAsianAndPacific']],
    ['Polynesia', ['generic', 'southeastAsianAndPacific']],
    ['France', ['generic']],
  ] as const)('should offer the eligible regional variants to %s', async (receiverName, expected) => {
    const variant = { ...standardTemplate.variants[0], headline: 'News' };
    const selected = await matchFixture(0, [{ id: 'report', subject: 'world', tier: 'filler', when: 'true' }], {
      ...standardTemplate, triggers: ['report'],
      variants: [
        { ...variant, id: 'generic' },
        { ...variant, id: 'mesoamerican', when: 'self.is.mesoamerican' },
        { ...variant, id: 'southeastAsianAndPacific', when: 'self.is.southeastAsianAndPacific' },
      ],
    }, { receiverName });
    expect(selected).toHaveLength(1);
    expect(selected[0].variants.map(({ id }) => id)).toEqual(expected);
  });

  it('should match a template on a shared city subject after more than one hundred matches of another rule', async () => {
    const selected = await matchFixture(130, [
      { id: 'all', subject: 'city', tier: 'filler', when: 'true', values: { population: 'city.population' } },
      { id: 'last', subject: 'city', tier: 'filler', when: 'city.id === 129' },
    ], {
      ...standardTemplate, triggers: ['all', 'last'],
      when: 'period.from === 8 && values.population === city.population && subject.id === 129',
      weight: { base: 0, adjustments: [{ when: 'triggerValues.all.population === 130', add: 2 }] },
      variants: [{ ...standardTemplate.variants[0], headline: 'News from {{city}} in {{owner}}' }],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({
      subject: 'city/129', weight: 2,
      values: { city: 'City 129', cityId: 129, owner: 'France', ownerId: 0, 'period.to': 10 },
    });
    expect(selected[0].triggerIds).toHaveLength(2);
    expect(selected[0].variantSources.account).toEqual([
      expect.objectContaining({ table: 'CityInformations', id: 129 }),
      expect.objectContaining({ table: 'PlayerSummaries', id: 2 }),
    ]);
  });

  it('should print and source a visible leader name in the body while preserving named links', async () => {
    const triggers = [{ id: 'report', subject: 'city', tier: 'filler', when: 'true' }];
    const template = {
      ...standardTemplate, triggers: ['report'], names: ['city', 'city.owner.leader'],
      variants: [
        {
          ...standardTemplate.variants[0], id: 'named',
          body: ['{{city.owner.leader}} visits {{city}} on {{period.to}}.'],
          links: [{ placeholder: 'city', label: '{{city}}', target: { type: 'city', cityId: '{{cityId}}' } }],
        },
        standardTemplate.variants[0],
      ],
    };
    const [candidate] = await matchFixture(1, triggers, template, { receiverLeader: 'Napoleon' });
    const [variant] = candidate.variants;
    const body = inlineTextSchema.parse(renderAuthoredText(variant.body[0], candidate.values, variant, candidate.names));
    expect(body.filter(node => node.type === 'text' || node.type === 'link').filter(node => node.isName))
      .toEqual([
        { type: 'text', text: 'Napoleon', isName: true },
        { type: 'link', text: 'City 0', isName: true, target: { type: 'city', cityId: '0' } },
      ]);
    expect(candidate.variantSources.named).toContainEqual(expect.objectContaining({ table: 'PlayerSummaries', id: 2 }));

    const [withoutLeader] = await matchFixture(1, triggers, template);
    expect(withoutLeader.variants.map(choice => choice.id)).toEqual(['account']);
  });

  it('should expose group totals and each member’s values without treating a member as the group', async () => {
    const selected = await matchFixture(3, [
      { id: 'conversions', subject: 'city', tier: 'filler', when: 'true', values: { population: 'city.population' },
        group: { by: 'city.majorityReligion', min: 3 } },
    ], {
      ...standardTemplate, triggers: ['conversions'],
      when: 'group.count === 3 && group.matches[1].city.name === "City 1" && typeof city === "undefined"',
      variants: [
        { id: 'valid', headline: '{{group.key}} spreads to {{count}} cities', body: ['{{period.to}}.'],
          when: 'group.matches[2].values.population === 3 && !Object.hasOwn(values, "population")',
          weight: { base: 0, adjustments: [{ when: 'group.matches.every(m => m.city.id >= 0)', add: 1 }] } },
        { id: 'false', headline: '{{key}} spreads', body: ['Observed this turn.'],
          when: 'group.matches[0].values.population > 10', weight: { base: 100 } },
        { id: 'missing', headline: 'Missing {{city}}', body: ['Observed this turn.'], weight: { base: 100 } },
      ],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0].variants.map((variant) => variant.id)).toEqual(['valid']);
    expect(selected[0].values).toMatchObject({ key: 'Buddhism', count: 3 });
    expect(selected[0].values).not.toHaveProperty('population');
  });

  it.each([
    { secondVictim: 1, expected: 'Brazil' },
    { secondVictim: 2, expected: undefined },
  ])('should expose a combat group victim only when both losses name the same player ($secondVictim)',
    async ({ secondVictim, expected }) => {
      const events: NewspaperEvidence['events'] = [1, secondVictim].map((victim, id) => ({
        type: 'UnitKilledInCombat', source: { table: 'GameEvents', id, turn: 10, createdAt: 10 },
        values: { KillerPlayerID: 0, KilledPlayerID: victim },
      }));
      const [candidate] = await matchFixture(0, [{
        id: 'losses', subject: 'event', event: 'UnitKilledInCombat', tier: 'filler', when: 'true',
        group: { by: 'event.killerPlayer.id' }, values: { victim: 'event.killedPlayer.name' },
      }], {
        ...standardTemplate, triggers: ['losses'], variants: [
          { ...standardTemplate.variants[0], id: 'summary', headline: '{{count}}' },
          { ...standardTemplate.variants[0], id: 'named', headline: '{{victim}}', body: ['{{triggerValues.losses.victim}}'],
            when: 'victim === values.victim && victim === triggerValues.losses.victim && !Object.hasOwn(values, "matches")' },
        ],
      }, { events, rivals: ['Brazil', 'India'] });
      expect(candidate.values.count).toBe(2);
      const named = candidate.variants.find(variant => variant.id === 'named');
      if (expected === undefined) {
        expect(named).toBeUndefined();
        expect(candidate.values).not.toHaveProperty('victim');
        expect(candidate.values).not.toHaveProperty(['triggerValues.losses.victim']);
      } else {
        expect(named).toBeDefined();
        expect(substitute(named!.headline, candidate.values)).toBe(expected);
        expect(substitute(named!.body[0], candidate.values)).toBe(expected);
      }
    });

  it('should skip direct reads of an unavailable subject name but keep a variant whose link destination is unavailable', async () => {
    const selected = await matchFixture(0, [
      { id: 'generic', subject: 'world', tier: 'filler', when: 'true', values: { empty: '""' } },
    ], {
      ...standardTemplate, triggers: ['generic'],
      variants: [
        { id: 'valid', headline: 'News', body: ['{{period.to}}.'],
          when: '!subject.knows("name") && subject.kind === "world"', weight: { base: 1 } },
        { id: 'missing-name', headline: 'News', body: ['No city named.'],
          when: '!subject.name', weight: { base: 100 } },
        { id: 'missing-id', headline: 'News from city {{cityId}}', body: ['No city named.'],
          weight: { base: 100 } },
        { id: 'invalid-link', headline: 'News', body: ['See {{location}}.'], weight: { base: 100 },
          links: [{ placeholder: 'location', label: 'our city', target: { type: 'city', cityId: '{{empty}}' } }] },
      ],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0].variants.map((variant) => variant.id)).toEqual(['valid', 'invalid-link']);
  });

  it('should give each grouped rule its own membership and suppress ambiguous group placeholders', async () => {
    const selected = await matchFixture(3, [
      { id: 'conversions', subject: 'city', tier: 'filler', when: 'true',
        group: { by: 'city.majorityReligion', min: 2 }, values: { label: '"conversions"' } },
      { id: 'growth', subject: 'city', tier: 'filler', when: 'city.population > 1',
        group: { by: 'city.majorityReligion', min: 2 }, values: { label: '"growth"' } },
    ], {
      ...standardTemplate, triggers: ['conversions', 'growth'],
      when: 'typeof group === "undefined" && typeof count === "undefined" && typeof label === "undefined" && triggerValues.growth.matches[0].city.id === 1',
      variants: [
        { ...standardTemplate.variants[0], id: 'ambiguous', headline: '{{count}} cities' },
        { ...standardTemplate.variants[0], id: 'ambiguous-key', headline: '{{group.key}} spreads' },
        { ...standardTemplate.variants[0], id: 'ambiguous-label', headline: '{{label}}' },
        { ...standardTemplate.variants[0], id: 'qualified',
          headline: '{{triggerValues.conversions.key}} reaches {{triggerValues.conversions.count}} cities',
          body: ['{{triggerValues.conversions.label}} and {{triggerValues.growth.label}}'],
          when: 'triggerValues.conversions.matches.length === 3 && triggerValues.growth.count === 2' },
      ],
    });
    expect(selected).toHaveLength(1);
    expect(selected[0]).toMatchObject({ subject: 'group/city/"Buddhism"',
      values: { 'triggerValues.conversions.count': 3, 'triggerValues.growth.count': 2,
        'triggerValues.conversions.label': 'conversions', 'triggerValues.growth.label': 'growth' } });
    expect(selected[0].variants.map((variant) => variant.id)).toEqual(['qualified']);
  });

  it('should use qualified scalar names and match only intersecting rule windows', async () => {
    const rules = [
      { id: 'ledger', subject: 'city', tier: 'filler', window: 5, when: 'true', values: { amount: '2' } },
      { id: 'growth', subject: 'city', tier: 'filler', when: 'true', values: { amount: '3' } },
    ];
    const template = {
      ...standardTemplate, triggers: ['ledger', 'growth'],
      when: 'typeof amount === "undefined" && !Object.hasOwn(values, "amount") && triggerValues.ledger.amount === 2',
      variants: [
        { ...standardTemplate.variants[0], id: 'ambiguous', headline: '{{amount}}' },
        { ...standardTemplate.variants[0], id: 'qualified', headline: '{{triggerValues.ledger.amount}} and {{triggerValues.growth.amount}}' },
      ],
    };
    const overlapping = await matchFixture(1, rules, template);
    expect(overlapping).toHaveLength(1);
    expect(overlapping[0]).toMatchObject({ period: { from: 8, to: 10 },
      values: { 'triggerValues.ledger.amount': 2, 'triggerValues.growth.amount': 3 } });
    expect(overlapping[0].variants.map((variant) => variant.id)).toEqual(['qualified']);

    const adjacent = await matchFixture(1, rules, template, {
      adjust: (developments) => developments.map((development) =>
        development.definitionId === 'ledger' ? { ...development, period: { from: 5, to: 8 } } : development
      ),
    });
    expect(adjacent).toEqual([]);
  });
});
