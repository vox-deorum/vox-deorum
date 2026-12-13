/** Check masthead titles, mottos and page labels: design copy, civilization titles and masthead rules. */
import { describe, expect, it } from 'vitest';
import { prepareEditorialExpressions, type EditorialTerms } from '../../../../../src/newspaper/editorial/config/expressions.js';
import { editorialConfigSchema, editorialConfigVersion, type EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { prepareFrontLayouts } from '../../../../../src/newspaper/editorial/presentation/eligibility.js';
import { resolveMasthead } from '../../../../../src/newspaper/editorial/presentation/masthead.js';
import { selectMastheadRule } from '../../../../../src/newspaper/editorial/presentation/masthead-rules.js';
import type { ChoiceExpressionErrors } from '../../../../../src/newspaper/editorial/shared/eligibility.js';
import {
  presentationCandidate, presentationConfig, presentationConstants, presentationDefaults, presentationWeights,
  presentFixture, receiverFacts, renderIssue,
} from '../../../../helpers/newspaper-presentation.js';

/** Build a small catalogue with one front page, two sections and two designs, plus optional masthead rules. */
function mastheadConfig(rules?: EditorialConfig['mastheadRules']): EditorialConfig {
  return editorialConfigSchema.parse({
    version: editorialConfigVersion,
    defaults: presentationDefaults,
    constants: presentationConstants,
    triggers: [{ id: 'coverage', subject: 'world', tier: 'filler', when: 'true', tags: ['economy'] }],
    templates: [{
      id: 'coverage', triggers: ['coverage'], tags: ['economy'], weight: { base: 1 },
      variants: [{ id: 'standard', headline: 'Headline', body: ['Body'], weight: { base: 1 } }],
    }],
    pages: [
      { id: 'front', label: 'Front', tags: [], order: 0, front: true },
      { id: 'desk', label: 'Desk', tags: ['economy'], order: 1 },
      { id: 'unused', label: 'Unused', tags: ['international'], order: 2 },
    ],
    designs: [
      {
        id: 'endless-scroll', version: '1', title: 'Design Title', motto: 'Design Motto', weight: { base: 1 },
        presentation: { schemaVersion: 1, rendererFamily: 'feed', tokens: { paperColor: '#ffffff' } },
        layouts: [
          { id: 'ordinary', variant: 'ordinary', weight: { base: 1 } },
          { id: 'breaking', variant: 'breaking', weight: { base: 1 } },
        ],
        pageLabels: { desk: 'Design Desk' },
      },
      {
        id: 'steam-press-broadsheet', version: '1', title: 'Other Title', weight: { base: 0 },
        presentation: { schemaVersion: 1, rendererFamily: 'broadsheet', tokens: { paperColor: '#eeeecc' } },
        layouts: [
          { id: 'broadsheet', variant: 'ordinary', weight: { base: 1 } },
          { id: 'war-edition', variant: 'breaking', weight: { base: 1 } },
        ],
      },
    ],
    ...(rules ? { mastheadRules: rules } : {}),
  });
}

const france: EditorialTerms = new Map([['civilization', { value: 'France', sources: [] }]]);

/** Select a masthead rule for one design the way a check does, with the receiver's policy branches. */
async function selectFor(config: EditorialConfig, designIndex: number, options: {
  branches?: Record<string, string[]>; turn?: number; terms?: EditorialTerms; choiceErrors?: ChoiceExpressionErrors;
} = {}) {
  const compiled = await prepareEditorialExpressions(config);
  const facts = options.branches
    ? receiverFacts({ PolicyBranches: options.branches }, { name: 'France', turn: options.turn }).facts : undefined;
  return selectMastheadRule({
    campaignId: 'campaign', receiverPlayerId: 0, design: config.designs[designIndex],
    rules: config.mastheadRules!, compiled, batch: { facts, constants: {} },
    terms: options.terms ?? france, choiceErrors: options.choiceErrors,
  });
}

describe('design masthead copy', () => {
  it('should use the civilization title, then its pattern, then the base title', async () => {
    const config = presentationConfig();
    config.designs[0].civilizationTitles = {
      France: 'Special edition',
      Rome: 'The {{terms.capital}} Register',
      '*': '{{terms.civilization}} Register',
    };
    const source = { table: 'PlayerSummaries' as const, id: 99, turn: 5, createdAt: 500 };
    const candidate = presentationCandidate(config, 'home');

    for (const [name, title] of [['France', 'Special edition'], ['Rome', 'Rome Register']] as const) {
      const result = await renderIssue(config, [candidate], 'masthead', new Map([
        ['civilization', { value: name, sources: [source] }],
      ]));
      expect(result.issue.publication.title).toBe(title);
      expect(result.mastheadSources).toEqual([source]);
    }

    const fallback = await renderIssue(config, [candidate]);
    expect(fallback.issue.publication.title).toBe('Account');
    expect(fallback.mastheadSources).toEqual([]);
  });

  it('should leave out a design while its title or motto has an unresolved term', async () => {
    const config = presentationConfig();
    config.designs[0].title = 'The {{terms.capital}} Herald';
    config.designs.push({
      ...structuredClone(config.designs[0]), id: 'fallback', title: 'Fallback', motto: undefined,
    });
    const weights = await presentationWeights(config);
    /** List the designs that can print with the given terms. */
    const printable = (terms?: EditorialTerms) => [...prepareFrontLayouts(config, weights, terms).keys()].map(design => design.id);
    expect(printable()).toEqual(['fallback']);

    const capital: EditorialTerms = new Map([['capital', { value: 'Paris', sources: [] }]]);
    expect(printable(capital)).toEqual(['early-account', 'fallback']);

    config.designs[0].title = 'Stable title';
    config.designs[0].motto = 'A journal of {{terms.master}}';
    expect(printable(capital)).toEqual(['fallback']);
    expect(printable(new Map([...capital, ['master', { value: 'Persia', sources: [] }]]))).toEqual(['early-account', 'fallback']);
  });

  it('should resolve the masthead without attributing terms to unrelated articles', async () => {
    const config = presentationConfig();
    config.designs[0].title = 'The {{terms.ruler}} Times';
    config.designs[0].motto = '{{terms.amount}} voices';
    const source = { table: 'PlayerSummaries' as const, id: 99, turn: 5, createdAt: 500 };
    const terms: EditorialTerms = new Map([
      ['ruler', { value: 'Party', sources: [source] }],
      ['amount', { value: 0, sources: [source] }],
    ]);
    const result = await renderIssue(config, [presentationCandidate(config, 'home')], 'masthead', terms);

    expect(result.issue.publication).toMatchObject({ title: 'The Party Times', motto: '0 voices' });
    expect(result.mastheadSources).toEqual([source]);
    const printed = result.itemCandidates.get(result.issue.items[0].id)!;
    expect(printed.sources).not.toEqual(expect.arrayContaining([source]));
  });

  it('should capitalize terms that start a sentence in a masthead', () => {
    const terms = new Map([['ruler', { value: 'the Party', sources: [] }]]);
    const masthead = resolveMasthead({
      title: '{{terms.ruler}} Dispatch',
      motto: 'News from {{terms.ruler}}. {{terms.ruler}} listens.',
    }, terms);
    expect(masthead).toMatchObject({
      title: 'The Party Dispatch', motto: 'News from the Party. The Party listens.',
    });
  });
});

describe('masthead rule selection', () => {
  it('should keep the same winner for the same campaign and design across turns', async () => {
    const config = mastheadConfig([
      { id: 'beta-rule', title: 'Beta of {{terms.civilization}}', when: "self.ideology === 'Order'", weight: { base: 10 } },
      { id: 'alpha-rule', title: 'Alpha of {{terms.civilization}}', when: "self.ideology === 'Order'", weight: { base: 10 } },
    ]);
    const first = await selectFor(config, 0, { branches: { Order: [] }, turn: 10 });
    const later = await selectFor(config, 0, { branches: { Order: [] }, turn: 20 });
    const repeated = await selectFor(config, 0, { branches: { Order: [] }, turn: 10 });
    expect(first?.rule.id).toBeDefined();
    expect(later?.rule.id).toBe(first?.rule.id);
    expect(repeated?.rule.id).toBe(first?.rule.id);
    expect(later?.title).toBe(first?.title);
  });

  it('should evaluate only rules for the selected design and require a recorded policy', async () => {
    const config = mastheadConfig([
      { id: 'wire-order', title: 'Wire {{terms.civilization}}', designs: ['endless-scroll'], when: "self.ideology === 'Order'", weight: { base: 1 } },
      { id: 'victorian-policy', title: 'Policy {{terms.civilization}}', designs: ['steam-press-broadsheet'], when: "self.hasPolicy('Five-Year Plan')", weight: { base: 100 } },
      { id: 'victorian-broken', title: 'Broken {{terms.civilization}}', designs: ['steam-press-broadsheet'], when: "(() => { throw new Error('should not run'); })()", weight: { base: 100 } },
    ]);
    const errors: ChoiceExpressionErrors = new Map();
    expect((await selectFor(config, 0, { branches: { Order: [] }, choiceErrors: errors }))?.rule.id).toBe('wire-order');
    expect(errors.size).toBe(0);
    expect(await selectFor(config, 1, { branches: { Order: [] } })).toBeUndefined();
    expect((await selectFor(config, 1, { branches: { Order: ['Five-Year Plan'] } }))?.rule.id).toBe('victorian-policy');
  });

  it('should leave masthead copy to the design when no rule can print', async () => {
    const config = mastheadConfig([
      { id: 'missing-title', title: '{{terms.missing}}', when: 'true', weight: { base: 100 } },
      { id: 'missing-motto', title: 'Printable {{terms.civilization}}', motto: '{{terms.missing}}', when: 'true', weight: { base: 100 } },
      { id: 'zero-weight', title: 'Zero {{terms.civilization}}', when: 'true', weight: { base: 0 } },
      { id: 'false-rule', title: 'False {{terms.civilization}}', when: 'false', weight: { base: 100 } },
    ]);
    expect(await selectFor(config, 0)).toBeUndefined();
  });

  it('should cite the winning condition and printed title and motto terms', async () => {
    const config = mastheadConfig([
      { id: 'sourced', title: '{{terms.civilization}} Herald', motto: '{{terms.motto}}', when: "self.ideology === 'Order'", weight: { base: 1 } },
    ]);
    const conditionSource = receiverFacts({}, { turn: 10 }).source;
    const titleSource = { table: 'PlayerSummaries' as const, id: 901, turn: 10, createdAt: 9001 };
    const mottoSource = { table: 'PlayerSummaries' as const, id: 902, turn: 10, createdAt: 9002 };
    const result = await selectFor(config, 0, {
      branches: { Order: [] },
      terms: new Map([
        ['civilization', { value: 'France', sources: [titleSource] }],
        ['motto', { value: 'Printed motto', sources: [mottoSource] }],
      ]),
    });
    expect(result).toMatchObject({ title: 'France Herald', motto: 'Printed motto' });
    expect(result?.sources).toEqual(expect.arrayContaining([conditionSource, titleSource, mottoSource]));
  });
});

describe('masthead presentation', () => {
  it('should print the winning masthead and use fallbacks for missing page labels', async () => {
    const config = mastheadConfig([
      {
        id: 'winner', title: '{{terms.civilization}} Rule', motto: 'Rule Motto',
        pageLabels: { front: '{{terms.frontName}}', desk: '{{terms.deskName}}', unused: '{{terms.unusedName}}' },
        when: "self.ideology === 'Order'", weight: { base: 1 },
      },
    ]);
    config.pages.push({ ...config.pages[1], id: 'markets', label: 'Page Default', order: 3 });
    const { facts, source: conditionSource } = receiverFacts({ PolicyBranches: { Order: [] } }, { name: 'France' });
    const titleSource = { table: 'PlayerSummaries' as const, id: 802, turn: 10, createdAt: 8002 };
    const frontSource = { table: 'PlayerSummaries' as const, id: 803, turn: 10, createdAt: 8003 };
    const unusedSource = { table: 'PlayerSummaries' as const, id: 804, turn: 10, createdAt: 8004 };
    const terms: EditorialTerms = new Map([
      ['civilization', { value: 'France', sources: [titleSource] }],
      ['frontName', { value: 'Rule Front', sources: [frontSource] }],
      ['unusedName', { value: 'Unused Label', sources: [unusedSource] }],
    ]);
    const compiled = await prepareEditorialExpressions(config);
    const candidates = Array.from({ length: 10 }, (_, index) => presentationCandidate(config, String(index)));
    const result = await presentFixture(config, candidates, {
      turn: 10, terms,
      selectMasthead: design => selectMastheadRule({
        campaignId: 'campaign', receiverPlayerId: 0, design, rules: config.mastheadRules!, compiled,
        batch: { facts, constants: {} }, terms,
      }),
    });
    expect(result.issue.publication).toMatchObject({ title: 'France Rule', motto: 'Rule Motto' });
    expect(result.issue.pages.map(page => [page.id, page.label])).toEqual([
      ['front', 'Rule Front'],
      ['desk', 'Design Desk'],
      ['markets', 'Page Default'],
    ]);
    expect(result.issue.pages.map(page => page.hasLead)).toEqual([false, false, false]);
    expect(result.mastheadRuleId).toBe('winner');
    expect(result.mastheadSources).toHaveLength(3);
    expect(result.mastheadSources).toEqual(expect.arrayContaining([conditionSource, titleSource, frontSource]));
  });

  it('should keep the design title, motto and page labels when no rule wins', async () => {
    const config = mastheadConfig();
    const candidates = Array.from({ length: 6 }, (_, index) => presentationCandidate(config, String(index)));
    const result = await presentFixture(config, candidates, { turn: 10, selectMasthead: async () => undefined });
    expect(result.issue.publication).toMatchObject({ title: 'Design Title', motto: 'Design Motto' });
    expect(result.issue.pages.map(page => [page.id, page.label])).toEqual([
      ['front', 'Front'],
      ['desk', 'Design Desk'],
    ]);
    expect(result.issue.pages.map(page => page.hasLead)).toEqual([false, false]);
    expect(result.mastheadRuleId).toBeUndefined();
    expect(result.mastheadSources).toEqual([]);
  });
});
