/** Behavioral checks for authored issue presentation: credits, designs, layouts and mastheads. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createInitialPublicationState } from '../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../src/newspaper/editorial/check.js';
import { editorialConfigSchema, type EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { check, engineConfig, fixture, snapshot, withBriefs } from '../../../helpers/newspaper-engine.js';
import { newspaperPageProblems } from '../../../helpers/newspaper-invariants.js';

let config: EditorialConfig;

describe('editorial engine issue presentation', () => {
  beforeAll(async () => {
    config = await engineConfig();
  });

  it('should require printable credits and keep the evidence for a credit printed as a link', async () => {
    const revised = editorialConfigSchema.parse({
      ...config,
      constants: { ...config.constants, terms: { cityDesk: 'self.capital.name' } },
      triggers: [config.triggers[0]],
      templates: [{
        ...config.templates[0], variants: [
          { ...config.templates[0].variants[0], id: 'missing-deck', subheadline: '{{missingDeck}}' },
          { ...config.templates[0].variants[0], id: 'missing-credit', byline: '{{missingCredit}}' },
          { ...config.templates[0].variants[0], id: 'credited', subheadline: 'Balance: {{$balance}}',
            byline: 'By {{desk}}', links: [{
              placeholder: 'desk', label: 'the {{terms.cityDesk}} desk', target: { type: 'screen', screen: 'map' },
            }] },
        ],
      }],
    });
    const evidence = fixture();
    const citySource = { table: 'CityInformations' as const, id: 42, turn: 10, createdAt: 10_000 };
    evidence.cities.push({ subjectID: 2, source: citySource, values: { OwnerID: 0, Name: 'Tours', IsCapital: 1 } });
    const result = await check(evidence, createInitialPublicationState(), revised, 'branch', 'campaign', 4);
    if (result.status !== 'published') throw new Error(result.reason);
    const record = result.state.issues[0].items.find(entry => entry.templateIds.includes('ledger'));
    if (!record) throw new Error('The credit story did not print.');
    const article = result.issue.items.find(entry => entry.id === record.id)!;
    expect(result.decision.selectedVariants[article.id]).toBe('credited');
    expect(article.subheadline).toContainEqual({ type: 'text', text: '20' });
    expect(article.byline).toContainEqual({
      type: 'link', text: 'the Tours desk', target: { type: 'screen', screen: 'map' },
    });
    expect(record.sources).toContainEqual(citySource);
  });

  it('should preserve issue presentation and the configuration snapshot after later catalogue changes', async () => {
    const revised = withBriefs(config, 3);
    const result = await check(fixture(), createInitialPublicationState(), revised, 'branch', 'campaign', 0);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const presentation = structuredClone(result.issue.publication);
    const snapshot = structuredClone(result.decision.configurationSnapshot);
    const active = revised.designs.find(design => design.id === result.issue.publication.designId)!;
    active.presentation.tokens!.paperColor = '#123456';
    revised.defaults.sections = 1;
    expect(result.issue.publication).toEqual(presentation);
    expect(result.decision.configurationSnapshot).toEqual(snapshot);
  });

  it('should reject a missing masthead font in an authored design and name the font', () => {
    const revised = structuredClone(config);
    revised.designs[0].presentation.tokens!.mastheadFontAssetId = 'missing-masthead-font';
    const refused = editorialConfigSchema.safeParse(revised);
    expect(refused.success).toBe(false);
    expect(refused.error?.message).toContain('missing-masthead-font');
    revised.designs[0].presentation.tokens!.mastheadFontAssetId = 'font-unifrakturmaguntia-400';
    expect(editorialConfigSchema.safeParse(revised).success).toBe(true);
  });

  it('should lead with a rule marked urgent and record heuristic fallback', async () => {
    const state = createInitialPublicationState({ llmEnabled: true });
    state.templateBonuses.culture = 100;
    const result = await check(fixture(10, 5, 150), state);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const lead = result.state.issues[0].items.find(item => item.id === result.issue.pages[0].itemIds[0]);
    expect(lead?.templateIds).toEqual(['ledger']);
    expect(result.issue.pages[0].layout).toBe('breaking');
    expect(result.issue.pages[0].hasLead).toBe(true);
    expect(newspaperPageProblems(result.issue)).toEqual([]);
    expect(result.decision.fallbackReason).toBeTruthy();
  });

  it('should retain the endless scroll design when a published Information Era run reaches the Future Era', async () => {
    const endlessScrollOnly = { ...config, mastheadRules: [], designs: config.designs.filter(design => design.id === 'endless-scroll') };
    const first = await check(fixture(10, 5, 0, 'Information Era'), createInitialPublicationState(), endlessScrollOnly, 'branch', 'campaign', 4);
    expect(first.status).toBe('published');
    expect(first.state.issues[0].designId).toBe('endless-scroll');
    const future = await check(fixture(20, 10, 25, 'Future Era'), first.state, config, 'branch', 'campaign', 4);
    if (future.status !== 'published') throw new Error(future.reason);
    expect(future.issue.publication.designId).toBe('endless-scroll');
  });

  it('should save a skipped check when no design is eligible', async () => {
    const revised = editorialConfigSchema.parse({
      ...config,
      designs: config.designs.map(design => ({ ...design, when: 'false' })),
    });
    const result = await check(fixture(), createInitialPublicationState(), revised);
    expect(result.status).toBe('skipped');
    expect(result.state.lastCheckTurn).toBe(10);
    expect(result.state.issues).toHaveLength(0);
    expect(result.decision.designId).toBeNull();
    expect(result.decision).not.toHaveProperty('choiceErrors');
    expect(result.decision.triggerAudit.some(rule => rule.subjects.some(subject => subject.outcome === 'fired')))
      .toBe(true);
  });

  it('should save a design runtime error when it causes publication to skip', async () => {
    const [design] = config.designs;
    const revised = editorialConfigSchema.parse({
      ...config,
      mastheadRules: [],
      designs: [{ ...design, when: '(() => { throw new Error("design failure"); })()' }],
    });
    const result = await check(fixture(), createInitialPublicationState(), revised);
    expect(result.status).toBe('skipped');
    expect(result.decision.choiceErrors).toEqual([
      { choice: `design ${design.id}`, field: 'when', message: 'design failure' },
    ]);
  });

  it('should keep a masthead rule across turns and branches and replace it on an ideology switch', async () => {
    const design = {
      ...config.designs.find(entry => entry.id === 'endless-scroll')!,
      civilizationTitles: null,
      title: 'Controlled Design',
      motto: 'Design Motto',
    };
    const catalogue = editorialConfigSchema.parse({
      ...config,
      designs: [design],
      mastheadRules: [
        { id: 'order-first', title: 'Order first of {{terms.civilization}}',
          pageLabels: { front: 'Order Front' }, when: "self.ideology === 'Order'", weight: { base: 10 } },
        { id: 'order-second', title: 'Order second of {{terms.civilization}}',
          pageLabels: { front: 'Second Front' }, when: "self.ideology === 'Order'", weight: { base: 10 } },
        { id: 'freedom-only', title: 'Freedom of {{terms.civilization}}', motto: 'Freedom motto',
          pageLabels: { front: 'Freedom Front' }, when: "self.ideology === 'Freedom'", weight: { base: 10 } },
      ],
    });
    const titles = {
      'order-first': 'Order first of France',
      'order-second': 'Order second of France',
    };
    const labels = { 'order-first': 'Order Front', 'order-second': 'Second Front' };
    const briefed = withBriefs(catalogue, 3);
    /** Publish one edition with the receiver's recorded ideology at a chosen cutoff and branch. */
    async function publish(ideology: string | null, turn: number, timelineId = 'branch') {
      const evidence = fixture(turn, turn - 5);
      evidence.players[0].values.Era = 'Information Era';
      evidence.players[0].values.PolicyBranches = ideology === null ? null : { [ideology]: [] };
      const facts = buildNewspaperFacts(
        evidence,
        { playerIdentities: { 0: { name: 'France', major: true } } },
        { ideologies: catalogue.constants.types.ideologies },
      );
      const result = await runEditorialCheck({
        campaignId: 'campaign', timelineId, receiver: { playerId: 0, label: 'France' },
        evidence, facts, speedMultiplier: 1, state: createInitialPublicationState(), config: briefed,
      });
      if (result.status !== 'published') throw new Error(result.reason);
      return result;
    }
    const order = await publish('Order', 10);
    const later = await publish('Order', 20, 'other-branch');
    expect(order.decision.mastheadRuleId).toBeDefined();
    expect(later.decision.mastheadRuleId).toBe(order.decision.mastheadRuleId);
    expect(later.issue.publication.title).toBe(order.issue.publication.title);
    const ruleId = order.decision.mastheadRuleId as keyof typeof titles;
    expect(order.issue.publication.title).toBe(titles[ruleId]);
    expect(order.issue.publication.motto).toBeUndefined();
    expect(order.issue.pages[0].label).toBe(labels[ruleId]);
    expect(order.decision.evidence).toContainEqual(snapshot(0, 10, {}).source);

    const freedom = await publish('Freedom', 10);
    expect(freedom.decision.mastheadRuleId).toBe('freedom-only');
    expect(freedom.issue.publication).toMatchObject({ title: 'Freedom of France', motto: 'Freedom motto' });
    expect(freedom.issue.pages[0].label).toBe('Freedom Front');

    const none = await publish(null, 10);
    expect(none.decision.mastheadRuleId).toBeUndefined();
    expect(none.issue.publication).toMatchObject({ title: 'Controlled Design', motto: 'Design Motto' });
  });
});
