/** Check how rule penalties and rule fatigue rank stories against each other. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createInitialPublicationState, type PublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { editorialConfigSchema, type EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import type { EditorialCandidate } from '../../../../../src/newspaper/editorial/selection/templates.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { fillWith, selectionStory as story } from '../../../../helpers/newspaper-presentation.js';

let config: EditorialConfig;

beforeAll(async () => {
  const base = await stockEditorialConfig();
  // This suite owns the tunable rules, so it names every setting it depends on.
  config = editorialConfigSchema.parse({
    ...base,
    defaults: { ...base.defaults, sections: 2, rulePenalty: 15, ruleFatigue: 10, decayPerTurn: 0.94 },
  });
});

/** Fill every configured section from the given stories. */
function fill(candidates: readonly EditorialCandidate[], state?: PublicationState) {
  return fillWith(config, candidates, state);
}

/** Record one earlier issue that printed a story from the given rule. */
function printedIssue(turn: number, ruleId: string): PublicationState['issues'][number] {
  const issueId = `issue-${turn}`;
  return {
    issueId, turn, designId: 'endless-scroll',
    items: [{
      id: `old-${turn}`, issueId, turn, tags: [], seriesKeys: [], templateIds: ['old'],
      triggerIds: [ruleId], ruleIds: [ruleId], importance: 50,
      headline: [{ type: 'text', text: 'Earlier headline' }], evidenceSummary: 'Earlier audit detail',
      sources: [], fingerprint: `old-${turn}`,
    }],
  };
}

describe('story ranking', () => {
  it('should penalize a third story from the same rule below a lower-importance story from another rule', async () => {
    const repeated = [0, 1, 2].map(index => story(`repeat-${index}`, {
      importance: 60, ruleIds: ['shared'], subject: `repeat-subject/${index}`,
    }));
    const other = story('other', { importance: 40, ruleIds: ['other-rule'], subject: 'other-subject' });

    const result = await fill([...repeated, other]);
    const placed = result.pages[0].stories.map(entry => entry.id);
    expect(placed.indexOf('other')).toBeLessThan(placed.indexOf('repeat-2'));
    const scores = new Map(result.scores.map(entry => [entry.id, entry.score]));
    expect(scores.get('repeat-2')).toBeLessThan(scores.get('other')!);
  });

  it('should lower the score of a rule printed in an earlier issue, less so as turns pass', async () => {
    const candidate = story('candidate', { importance: 50, ruleIds: ['shared'] });
    const older = createInitialPublicationState();
    older.issues = [printedIssue(1, 'shared')];
    const recent = createInitialPublicationState();
    recent.issues = [printedIssue(9, 'shared')];

    const cleanScore = (await fill([candidate])).scores[0].score;
    const olderScore = (await fill([candidate], older)).scores[0].score;
    const recentScore = (await fill([candidate], recent)).scores[0].score;
    expect(cleanScore).toBeGreaterThan(olderScore);
    expect(olderScore).toBeGreaterThan(recentScore);
  });
});
