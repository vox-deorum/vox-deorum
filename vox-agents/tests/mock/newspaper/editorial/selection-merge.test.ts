/** Behavioral checks for combining authored stories during selection. */
import { beforeAll, describe, expect, it } from 'vitest';
import { editorialConfigSchema, type EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { check, engineConfig, fixture } from '../../../helpers/newspaper-engine.js';
import { newspaperCoverageProblems, newspaperPageProblems } from '../../../helpers/newspaper-invariants.js';

let config: EditorialConfig;

describe('editorial engine merges', () => {
  beforeAll(async () => {
    config = await engineConfig();
  });

  it('should publish a full front whether or not a merge closes the importance gap', async () => {
    const catalogue = editorialConfigSchema.parse({
      ...config,
      templates: [...config.templates, {
        id: 'roundup', triggers: ['balance'], tags: ['roundup'], weight: { base: 1 }, variants: [],
        merge: {
          match: "member.templateIds.includes('culture')", min: 1,
          variants: [{ id: 'combined', headline: 'Roundup', body: ['Reports combined.'], weight: { base: 1 } }],
        },
      }],
    });
    const evidence = fixture();
    const unmerged = await check(evidence, undefined, config, 'branch', 'campaign', 2);
    if (unmerged.status !== 'published') throw new Error(unmerged.reason);
    expect(newspaperPageProblems(unmerged.issue)).toEqual([]);
    expect(newspaperCoverageProblems(unmerged.decision.coverage!.candidates)).toEqual([]);
    const merged = await check(evidence, undefined, catalogue, 'branch', 'campaign', 2);
    if (merged.status !== 'published') throw new Error(merged.reason);
    expect(newspaperPageProblems(merged.issue)).toEqual([]);
    expect(newspaperCoverageProblems(merged.decision.coverage!.candidates)).toEqual([]);
    expect(Object.values(merged.decision.selectedVariants)).toContain('combined');
  });

  it('should print a merged story once with the sources of its originals and its own headline', async () => {
    const catalogue = editorialConfigSchema.parse({
      ...config,
      templates: [...config.templates, {
        id: 'roundup', triggers: ['balance'], tags: ['roundup'], weight: { base: 1 }, variants: [],
        merge: {
          match: "lead.subject.kind === member.subject.kind && (member.templateIds.includes('ledger') || member.templateIds.includes('culture'))",
          min: 2,
          values: {
            missing: 'self.happinessPercentage',
            total: 'merge.members.reduce((sum, member) => sum + (member.$balance ?? member.amount), 0)',
          },
          variants: [{
            id: 'combined', when: 'merge.count === 2 && merge.values.total > 0',
            headline: 'Roundup: {{merge.values.total}}', body: ['Reports combined.'], weight: { base: 1 },
          }],
        },
      }],
    });
    // The same stories without the merge need no leader and still print a full front.
    const withoutMerge = editorialConfigSchema.parse({
      ...catalogue,
      templates: catalogue.templates.map(template => template.id === 'roundup' ? {
        ...template, merge: null,
        variants: [{ id: 'roundup', headline: 'Roundup', body: ['Reports combined.'], weight: { base: 1 } }],
      } : template),
    });
    const leadless = await check(fixture(), undefined, withoutMerge, 'branch', 'campaign', 4);
    if (leadless.status !== 'published') throw new Error(leadless.reason);
    expect(newspaperPageProblems(leadless.issue)).toEqual([]);

    const result = await check(fixture(), undefined, catalogue, 'branch', 'campaign', 4);
    if (result.status !== 'published') throw new Error(result.reason);
    expect(newspaperPageProblems(result.issue)).toEqual([]);
    // Ledger and culture each appear only inside the roundup.
    const records = result.state.issues[0].items;
    const covering = records.filter(item => item.templateIds.includes('ledger') || item.templateIds.includes('culture'));
    expect(covering).toHaveLength(1);
    const [record] = covering;
    expect(record.ruleIds).toEqual(expect.arrayContaining(['balance', 'ledger', 'culture']));
    // The treasury of 20 gold and the foreign culture of 12 add up to 32.
    const article = result.issue.items.find(entry => entry.id === record.id)!;
    expect(article.headline).toContainEqual({ type: 'text', text: '32' });
    expect(record.sources).toEqual(expect.arrayContaining(fixture().players.map(player => player.source)));
  });

  it('should leave a competing original the only story credited to its series', async () => {
    const catalogue = editorialConfigSchema.parse({
      ...config,
      templates: [...config.templates, {
        id: 'roundup', triggers: ['balance'], tags: ['economy'], weight: { base: 1 }, variants: [],
        merge: {
          match: "member.templateIds.includes('ledger') || member.templateIds.includes('culture')",
          min: 2,
          variants: [{ id: 'combined', headline: 'Roundup', body: ['Combined reports.'], weight: { base: 1 } }],
        },
      }, {
        id: 'balance-report', triggers: ['balance'], tags: ['economy'], weight: { base: 1 },
        variants: [{ id: 'balance', headline: 'Balance', body: ['Independent report.'], weight: { base: 1 } }],
      }],
    });
    const result = await check(fixture(), undefined, catalogue, 'branch', 'campaign', 4);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    expect(newspaperPageProblems(result.issue)).toEqual([]);
    const records = result.state.issues[0].items;
    const merged = records.find(record => record.coveredFingerprints)!;
    const [balanceSeries] = records.find(record => record.templateIds.includes('balance-report'))!.seriesKeys;
    expect(merged.ruleIds).toContain('balance');
    expect(merged.seriesKeys).not.toContain(balanceSeries);
  });

  it('should retain ordinary stories if merged prose cannot print', async () => {
    const catalogue = editorialConfigSchema.parse({
      ...config,
      templates: [...config.templates, {
        id: 'roundup', triggers: ['balance'], tags: ['roundup'], weight: { base: 1 }, variants: [],
        merge: {
          match: 'true', min: 2, variants: [{
            id: 'combined', headline: '{{merge.values.missing}}', body: ['Reports combined.'], weight: { base: 1 },
          }],
        },
      }],
    });
    // A clear leader makes the front need a fifth story even when the merge cannot print.
    const leadCatalogue = editorialConfigSchema.parse({
      ...catalogue,
      triggers: catalogue.triggers.map(trigger => trigger.id === 'ledger' ? { ...trigger, adjust: '25' } : trigger),
    });
    const ready = await check(fixture(), undefined, leadCatalogue);
    expect(ready.status).toBe('published');
    if (ready.status !== 'published') return;
    expect(newspaperPageProblems(ready.issue)).toEqual([]);
    expect(ready.decision.candidateScores.some(score => score.selected)).toBe(true);
    expect(ready.decision.candidateScores.every(score => !score.mergedInto)).toBe(true);
  });

  it('should let a higher priority selected lead absorb only the original reports it matches', async () => {
    const lead = config.templates[0];
    const catalogue = editorialConfigSchema.parse({
      ...config,
      templates: [
        {
          id: 'lower', triggers: ['balance'], tags: ['roundup'], weight: { base: 1 }, variants: [],
          merge: {
            match: 'true', min: 2,
            variants: [{ id: 'lower', headline: 'Other roundup', body: ['Reports combined.'], weight: { base: 1 } }],
          },
        },
        {
          ...lead,
          merge: {
            priority: 10, match: "member.templateIds.includes('culture')", min: 1,
            values: { amount: 'merge.members[0].amount' },
            variants: [{
              id: 'higher', when: 'merge.count === 1',
              headline: 'Treasury and culture', body: ['{{merge.values.amount}}'], weight: { base: 1 },
            }],
          },
        },
        config.templates[1],
      ],
    });
    const result = await check(fixture(10, 5, 100), undefined, catalogue, 'branch', 'campaign', 4);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    expect(newspaperPageProblems(result.issue)).toEqual([]);
    const record = result.state.issues[0].items.find(entry => entry.coveredFingerprints)!;
    expect(result.issue.items.find(item => item.id === record.id)?.body).toEqual([[{ type: 'text', text: '12' }]]);
    expect(record.templateIds).toEqual(['ledger', 'culture']);
    expect(record.coveredFingerprints).toHaveLength(2);
  });

  it('should leave an oversized merge available to a lower-priority merge that keeps a full front', async () => {
    const catalogue = editorialConfigSchema.parse({
      ...config,
      templates: [
        {
          ...config.templates[0],
          merge: {
            match: "member.templateIds.includes('culture')", min: 1,
            variants: [{ id: 'two-reports', headline: 'Two reports', body: ['Combined coverage.'], weight: { base: 1 } }],
          },
        },
        config.templates[1],
        {
          id: 'broad-roundup', triggers: ['balance'], tags: [], weight: { base: 1 }, variants: [],
          merge: {
            priority: 10, min: 4,
            match: "member.templateIds.some(id => ['culture', 'fixture-brief-0', 'fixture-brief-1', 'fixture-brief-2'].includes(id))",
            variants: [{ id: 'too-many', headline: 'Four reports', body: ['Combined coverage.'], weight: { base: 1 } }],
          },
        },
      ],
    });
    const result = await check(fixture(), undefined, catalogue, 'branch', 'campaign', 4);
    if (result.status !== 'published') throw new Error(result.reason);
    expect(newspaperPageProblems(result.issue)).toEqual([]);
    expect(Object.values(result.decision.selectedVariants)).toContain('two-reports');
    expect(Object.values(result.decision.selectedVariants)).not.toContain('too-many');
    expect(result.state.issues[0].items.filter(item => item.coveredFingerprints).map(item => item.templateIds))
      .toEqual([['ledger', 'culture']]);
  });

  it('should admit an urgent merge anchor only when a breaking front fits', async () => {
    const endlessScroll = config.designs.find(design => design.id === 'endless-scroll')!;
    const catalogue = editorialConfigSchema.parse({
      ...config,
      mastheadRules: [],
      designs: [{ ...endlessScroll, when: undefined, weight: { base: 1 } }],
      // A near tie keeps the regular front at four stories, so only the urgent merge needs a fifth.
      triggers: config.triggers.map(trigger =>
        trigger.id === 'balance' ? { ...trigger, urgent: 'true' } :
          trigger.id === 'culture' ? { ...trigger, adjust: '20' } : trigger),
      templates: [...config.templates, {
        id: 'urgent-roundup', triggers: ['balance'], tags: [], weight: { base: 1 }, variants: [],
        merge: {
          match: "member.templateIds.includes('culture')", min: 1,
          variants: [{ id: 'urgent-roundup', headline: 'Urgent roundup', body: ['Combined coverage.'], weight: { base: 1 } }],
        },
      }],
    });
    const regular = await check(fixture(), undefined, catalogue, 'branch', 'campaign', 2);
    if (regular.status !== 'published') throw new Error(regular.reason);
    expect(newspaperPageProblems(regular.issue)).toEqual([]);
    expect(Object.values(regular.decision.selectedVariants)).toContain('culture');
    expect(Object.values(regular.decision.selectedVariants)).not.toContain('urgent-roundup');

    const breaking = await check(fixture(), undefined, catalogue, 'branch', 'campaign', 3);
    if (breaking.status !== 'published') throw new Error(breaking.reason);
    expect(newspaperPageProblems(breaking.issue)).toEqual([]);
    expect(Object.values(breaking.decision.selectedVariants)).toContain('urgent-roundup');
  });
});
