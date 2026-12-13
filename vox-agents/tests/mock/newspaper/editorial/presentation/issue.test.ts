/** Check how a presented issue places its stories, pages and layouts. */
import { describe, expect, it } from 'vitest';
import {
  fillWith, presentationCandidate, presentationConfig, presentFixture, renderIssue,
} from '../../../../helpers/newspaper-presentation.js';

describe('issue presentation', () => {
  it('should omit unpublished section items when the section condition cannot read a visible fact', async () => {
    const config = presentationConfig();
    const candidates = ['home', 'trade', 'culture', 'science', 'war', 'war-two'].map(id => presentationCandidate(config, id));
    candidates[4].tags = candidates[5].tags = ['military'];
    const shown = await renderIssue(config, candidates);
    expect(shown.issue.items).toHaveLength(6);
    const visible = structuredClone(config);
    visible.pages[1].when = "self.era === 'Modern Era'";
    const hidden = await renderIssue(visible, candidates);
    expect(hidden.issue.pages.map(page => page.id)).toEqual(['front']);
    expect([...hidden.itemCandidates.values()].map(candidate => candidate.id)).toEqual(['home', 'trade', 'culture', 'science']);
    expect(Object.keys(hidden.variants)).toHaveLength(4);
    expect(Object.keys(hidden.styles)).toEqual(hidden.issue.items.map(item => item.id));
  });

  it.each([
    { gap: 'five stories, fifteen points', importances: [60, 45, 35, 25, 15], printed: 5, lead: true },
    { gap: 'five stories, fourteen points', importances: [60, 46, 35, 25, 15], printed: 4, lead: false },
    { gap: 'four stories, fifteen points', importances: [60, 45, 35, 25], printed: 4, lead: false },
  ])('should lead an ordinary front only with a fifth story fifteen points ahead ($gap)', async ({ importances, printed, lead }) => {
    const config = presentationConfig();
    const stories = importances.map((importance, index) => ({
      ...presentationCandidate(config, `front-${index}`), importance, ruleIds: [`rule-${index}`],
    }));
    const filled = await fillWith(config, stories, undefined, 5);
    const result = await presentFixture(config, stories, { pages: filled.pages });
    const front = result.issue.pages[0];
    expect(front.itemIds.map(id => result.itemCandidates.get(id)?.id)).toEqual(stories.slice(0, printed).map(story => story.id));
    expect(front.layout).toBe('ordinary');
    expect(front.hasLead).toBe(lead);
  });

  it('should print a two-story section without a lead even when one story is far ahead', async () => {
    const config = presentationConfig();
    const candidates = ['home', 'trade', 'culture', 'science', 'war', 'war-two'].map(id => presentationCandidate(config, id));
    candidates[4].tags = candidates[5].tags = ['military'];
    // Even front stories keep the front at four; the section stories are fifteen points apart.
    for (const candidate of candidates.slice(0, 4)) candidate.importance = 50;
    candidates[4].importance = 40;
    candidates[5].importance = 25;
    const result = await renderIssue(config, candidates);
    const section = result.issue.pages.find(page => page.id === 'military')!;
    expect(section.itemIds.map(id => result.itemCandidates.get(id)?.id)).toEqual(['war', 'war-two']);
    expect(section.hasLead).toBe(false);
  });

  it('should print a different subject second on the front and leave out stories no page took', async () => {
    const config = presentationConfig();
    const candidates = ['front-a', 'front-b', 'front-c', 'front-d', 'unused', 'section-a', 'section-b']
      .map(id => presentationCandidate(config, id));
    candidates[5].tags = candidates[6].tags = ['military'];
    candidates[1].subject = candidates[0].subject;
    const result = await presentFixture(config, candidates);
    /** Name the stories printed on one page, in page order. */
    const printed = (index: number) => result.issue.pages[index].itemIds.map(id => result.itemCandidates.get(id)?.id);
    expect(printed(0)).toEqual(['front-a', 'front-c', 'front-b', 'front-d']);
    expect(printed(1)).toEqual(['section-a', 'section-b']);
    expect([...result.itemCandidates.values()].map(candidate => candidate.id)).not.toContain('unused');
  });

  it('should preserve selected prose when only layouts and presentation weights change', async () => {
    const original = presentationConfig();
    const tuned = structuredClone(original);
    tuned.designs[0].layouts = [
      ...tuned.designs[0].layouts,
      { id: 'analysis', variant: 'analysis', weight: { base: 1000, adjustments: [] } },
    ];
    tuned.pages[1].order = 20;
    for (const seed of ['first-seed', 'second-seed', 'third-seed']) {
      const candidates = [presentationCandidate(original, 'home'), presentationCandidate(original, 'trade')];
      const before = await renderIssue(original, candidates, seed);
      const after = await renderIssue(tuned, candidates, seed);
      expect(after.variants).toEqual(before.variants);
      expect(after.issue.items).toEqual(before.issue.items);
      expect(before.issue.pages[0].layout).toBe('ordinary');
      expect(after.issue.pages[0].layout).toBe('analysis');
    }
  });

  it('should place an incoming threat ahead of higher scoring domestic coverage on a breaking front page', async () => {
    const config = presentationConfig();
    const candidates = [presentationCandidate(config, 'domestic'), presentationCandidate(config, 'war', true)];
    const result = await renderIssue(config, candidates);
    const front = result.issue.pages[0];
    expect(result.itemCandidates.get(front.itemIds[0])?.id).toBe('war');
    expect(front.layout).toBe('breaking');
    expect(front.hasLead).toBe(true);
    expect(new Set(front.itemIds.map(id => result.itemCandidates.get(id)?.subject)).size).toBe(5);
  });

  it('should reject conditional or nonpositive layouts even when their base selection weight dominates', async () => {
    const config = presentationConfig();
    config.designs[0].layouts.push(
      { id: 'unavailable', variant: 'analysis', when: 'false', weight: { base: 10000, adjustments: [] } },
      { id: 'disabled', variant: 'analysis', weight: { base: 10000, adjustments: [{ when: 'self.id === 0', add: -10000 }] } },
    );
    const result = await renderIssue(config, [presentationCandidate(config, 'domestic')]);
    expect(result.issue.pages[0].layout).toBe('ordinary');
    expect(result.layouts.front).toBe('ordinary');
  });
});
