/** Check which visual design an issue prints in, across a run of issues. */
import { describe, expect, it } from 'vitest';
import {
  createInitialPublicationState, editorialDecisionRecordSchema, publicationStateSchema,
} from '../../../../../src/newspaper/contracts/publication.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { prepareFrontLayouts, type PresentationWeights } from '../../../../../src/newspaper/editorial/presentation/eligibility.js';
import { choosePressRunDesign } from '../../../../../src/newspaper/editorial/presentation/issue.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import {
  presentationCandidate, presentationConfig, presentationWeights, renderIssue,
} from '../../../../helpers/newspaper-presentation.js';

/** List the designs whose title and front layouts can print, in catalogue order. */
function eligibleDesigns(config: EditorialConfig, weights: PresentationWeights) {
  return [...prepareFrontLayouts(config, weights).keys()];
}

describe('design eligibility', () => {
  it('should require a visible receiver era before selecting the modern design', async () => {
    const config = presentationConfig();
    config.designs.push({
      ...structuredClone(config.designs[0]), id: 'modern-journal', when: "self.era === 'Modern Era'", weight: { base: 100, adjustments: [] },
    });
    const unknown = await presentationWeights(config);
    expect(eligibleDesigns(config, unknown).map(design => design.id)).toEqual(['early-account']);
    const modern = await presentationWeights(config, 'Modern Era');
    expect(eligibleDesigns(config, modern).map(design => design.id)).toEqual(['early-account', 'modern-journal']);
  });
});

describe('press run design selection', () => {
  /** Provide a lead, an alternative at exactly half its weight, and a weaker printable alternative. */
  function catalogue() {
    const config = presentationConfig();
    const [account] = config.designs;
    account.weight.base = 80;
    config.designs.push(
      { ...structuredClone(account), id: 'illuminated-town-book', weight: { base: 40, adjustments: [] } },
      { ...structuredClone(account), id: 'dispatch', weight: { base: 39, adjustments: [] } },
    );
    return config;
  }

  /** Simulate saved issues without populating unrelated article or series records. */
  function history(...ids: string[]) {
    const state = createInitialPublicationState();
    state.issues = ids.map((designId, turn) => ({ issueId: `issue/${turn}`, turn, items: [], designId }));
    return publicationStateSchema.parse(state);
  }

  it('should keep the incumbent after one or two issues and draw by weight after three', async () => {
    const config = catalogue();
    const weights = await presentationWeights(config);
    const designs = eligibleDesigns(config, weights);
    const strong = 'early-account';
    // In the competitive pool sorted by ID, a draw of 0.99 lands on the last design.
    expect(choosePressRunDesign(designs, weights, history(), () => 0.99).design?.id).toBe('illuminated-town-book');
    for (const count of [1, 2]) {
      const result = choosePressRunDesign(designs, weights, history(...Array(count).fill(strong)), () => 0.99);
      expect(result.design?.id).toBe(strong);
      expect(result.audit).toMatchObject({ previousId: strong, priorRunLength: count, reason: 'protected' });
    }
    const state = history(strong, strong, strong);
    const continuation = choosePressRunDesign(designs, weights, state, () => 0.65);
    expect(continuation.design?.id).toBe(strong);
    // The design below half the top weight is left out of the draw.
    expect(continuation.audit).toMatchObject({
      reason: 'weighted',
      candidates: [
        { id: 'dispatch', rawWeight: 39, drawWeight: 0 },
        { id: strong, rawWeight: 80, drawWeight: 80 },
        { id: 'illuminated-town-book', rawWeight: 40, drawWeight: 40 },
      ],
    });
    expect(choosePressRunDesign(designs, weights, state, () => 0.7).design?.id).toBe('illuminated-town-book');
  });

  it('should require a switch after six issues only when another design fits', async () => {
    const config = catalogue();
    const weights = await presentationWeights(config);
    const strong = 'early-account';
    const state = history(...Array(8).fill(strong));
    const result = choosePressRunDesign(eligibleDesigns(config, weights), weights, state, () => 0);
    expect(result.design?.id).toBe('illuminated-town-book');
    expect(result.audit).toMatchObject({ priorRunLength: 6, reason: 'run-limit' });
    expect(result.audit.candidates.find(candidate => candidate.id === strong)?.drawWeight).toBe(0);

    // With only the incumbent and a design below the competitive cutoff, the incumbent stays.
    const withoutAlternative = eligibleDesigns(config, weights).filter(design => design.id !== 'illuminated-town-book');
    const singleton = choosePressRunDesign(withoutAlternative, weights, state, () => 0.99);
    expect(singleton.design?.id).toBe(strong);
    expect(singleton.audit.candidates.map(candidate => candidate.id)).toEqual(['dispatch', strong]);
  });

  it('should redraw for weak or ineligible incumbents and count only consecutive issues', async () => {
    const config = catalogue();
    const weights = await presentationWeights(config);
    const designs = eligibleDesigns(config, weights);
    const weak = choosePressRunDesign(designs, weights, history('dispatch'), () => 0);
    expect(weak.design?.id).toBe('early-account');
    expect(weak.audit.reason).toBe('weak-incumbent');
    const ineligible = choosePressRunDesign(designs, weights, history('unavailable'), () => 0);
    expect(ineligible.design?.id).toBe('early-account');
    expect(ineligible.audit.reason).toBe('ineligible-incumbent');

    const mixed = history('early-account', 'early-account', 'illuminated-town-book', 'early-account');
    expect(choosePressRunDesign(designs, weights, mixed, () => 0.99).audit.priorRunLength).toBe(1);
  });

  it('should keep a protected incumbent when its layout fits the planned front', async () => {
    const config = presentationConfig();
    const [short] = config.designs;
    const long = structuredClone(short);
    long.id = 'larger';
    config.designs.push(long);
    const weights = await presentationWeights(config);
    const state = createInitialPublicationState();
    state.issues.push({ issueId: 'prior', turn: 1, items: [], designId: long.id });

    const prepared = eligibleDesigns(config, weights);
    expect(prepared.map(design => design.id)).toEqual([short.id, long.id]);
    const choice = choosePressRunDesign(prepared, weights, state, () => 0);
    expect(choice.design?.id).toBe(long.id);
    expect(choice.audit).toMatchObject({ reason: 'protected' });
  });

  it('should keep design and page draws stable when masthead copy and catalogue order change', async () => {
    const config = catalogue();
    for (const design of config.designs) {
      design.layouts.push({ id: 'analysis', variant: 'analysis', weight: { base: 1, adjustments: [] } });
    }
    const revised = structuredClone(config);
    revised.designs.reverse();
    for (const design of revised.designs) {
      design.title = `Revised ${design.title}`;
      design.motto = 'Updated masthead';
    }
    revised.pages.splice(1, 0, {
      ...structuredClone(revised.pages[1]), id: 'extra', tags: ['culture'], order: 0,
    });
    const seen = new Set();
    // These seeds together draw both competitive designs.
    for (const seed of ['a', 'b', 'c']) {
      const candidates = ['home', 'trade', 'culture', 'war', 'war-a', 'war-b', 'art-a', 'art-b'].map(id => presentationCandidate(config, id));
      for (const entry of candidates.slice(4, 6)) entry.tags = ['military'];
      for (const entry of candidates.slice(6)) entry.tags = ['culture'];
      const before = await renderIssue(config, candidates, seed);
      const after = await renderIssue(revised, candidates, seed);
      seen.add(before.issue.publication.designId);
      expect(after.issue.publication.designId).toBe(before.issue.publication.designId);
      expect(after.issue.publication.title).not.toBe(before.issue.publication.title);
      expect(after.layouts).toMatchObject(before.layouts);
      expect(after.layouts).toHaveProperty('extra');
      expect(after.variants).toMatchObject(before.variants);
    }
    expect(seen).toEqual(new Set(['early-account', 'illuminated-town-book']));
  });

  it('should save published designs and retain a skipped check audit without spending a slot', async () => {
    const config = catalogue();
    config.triggers[0].repeat = 1;
    for (const id of ['brief-a', 'brief-b', 'brief-c']) {
      config.triggers.push({ ...config.triggers[0], id });
      config.templates.push({ ...structuredClone(config.templates[0]), id, triggers: [id] });
    }
    for (const variant of config.templates.flatMap(template => template.variants)) {
      variant.headline = 'Printable headline';
      variant.body = ['Printable article.'];
    }
    /** Run a check with fresh eligible stories, or make every design ineligible for the skip. */
    async function check(turn: number, state: ReturnType<typeof history>, printable: boolean) {
      const current = structuredClone(config);
      if (!printable) current.designs.forEach(design => { design.when = 'false'; });
      const evidence = {
        request: { receiverPlayerID: 0, previousCheckTurn: state.reportingThroughTurn ?? 0, cutoffTurn: turn },
        players: [], cities: [], comparisons: { players: [], cities: [] }, events: [],
      };
      return runEditorialCheck({
        campaignId: 'campaign', timelineId: 'branch', receiver: { playerId: 0, label: 'Receiver' },
        evidence, facts: buildNewspaperFacts(evidence), speedMultiplier: 1, state, config: current,
      });
    }
    const first = await check(5, history(), true);
    expect(first.status).toBe('published');
    expect(first.state.issues[0].designId).toBe(first.decision.designId);
    expect(first.decision.designSelection).toMatchObject({ reason: 'opening', priorRunLength: 0 });
    const skipped = await check(10, first.state, false);
    expect(skipped.status).toBe('skipped');
    expect(skipped.state.issues).toEqual(first.state.issues);
    expect(editorialDecisionRecordSchema.parse(skipped.decision).designSelection).toEqual({
      previousId: first.decision.designId, priorRunLength: 1, reason: 'no-eligible', candidates: [],
    });
    const next = await check(15, publicationStateSchema.parse(skipped.state), true);
    expect(next.status).toBe('published');
    expect(next.decision.designId).toBe(first.decision.designId);
    expect(next.decision.designSelection).toMatchObject({ reason: 'protected', priorRunLength: 1 });
  });
});
