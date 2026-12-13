/** Check how copy freshness and style repeat factors steer which variant prints. */
import { describe, expect, it } from 'vitest';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { editorialConfigSchema, type EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import {
  presentationCandidate, presentationConfig, presentFixture, renderIssue,
} from '../../../../helpers/newspaper-presentation.js';

/** Give the second variant a wire voice and a letter genre beside the default general report. */
function styledConfig(styleRepeat: EditorialConfig['defaults']['styleRepeat'], genres = ['report', 'letter']) {
  const config = presentationConfig();
  config.styles = { voice: [{ id: 'general' }, { id: 'wire' }], stance: [{ id: 'neutral' }],
    genre: genres.map(id => ({ id })), rules: [] };
  config.defaults.styleRepeat = styleRepeat;
  Object.assign(config.templates[0].variants[1], { voice: 'wire', stance: 'neutral', genre: genres.at(-1) });
  return config;
}

describe('variant freshness and style repeats', () => {
  it('prefers unused copy, discounts the last edition and falls back when the pool is exhausted', async () => {
    const config = presentationConfig();
    Object.assign(config.defaults.styleRepeat, { variant: 0, previousVariant: 0.15 });
    const candidates = ['a', 'b', 'c', 'd'].map(id => presentationCandidate(config, id));
    candidates[3].templateIds = ['other'];
    const state = createInitialPublicationState();
    state.issues.push({ issueId: 'prior', turn: 1, designId: 'early-account', items: [{
      id: 'prior/1', issueId: 'prior', turn: 1, variantId: 'first', templateIds: ['coverage'],
      triggerIds: [], seriesKeys: [], tags: [], importance: 1, headline: [], evidenceSummary: '', sources: [], fingerprint: 'prior',
    }] });
    // At a draw of 0.2, the plain weights (first 1, second 2) would print "first" for every story.
    const result = await presentFixture(config, candidates, { state, proseRandom: () => 0.2 });
    expect(Object.values(result.variants)).toEqual(['second', 'first', 'first', 'first']);
    // The discounted "first" (0.15 of 2.15) still prints for a draw below its share.
    const low = await presentFixture(config, candidates, { state, proseRandom: () => 0.05 });
    expect(Object.values(low.variants)[0]).toBe('first');
  });

  // The first story can print only the general report, so the second story's draw sees one earlier
  // general voice and report genre. Each draw sits between the adjusted and unadjusted thresholds.
  it.each([
    { name: 'a voice factor above one favors a repeated voice', repeat: { voice: 2, stance: 1, genre: 1 }, draw: 0.5, expected: 'first' },
    { name: 'factors of one leave the weights unadjusted', repeat: { voice: 1, stance: 1, genre: 1 }, draw: 0.49, expected: 'first' },
  ])('should apply style repeat factors: $name', async ({ repeat, draw, expected }) => {
    const config = styledConfig(repeat);
    const candidates = ['first', 'second', 'third', 'fourth'].map(id => presentationCandidate(config, id));
    candidates[0].variantWeights = { first: 1, second: 0 };
    candidates[1].variantWeights = { first: 1, second: 1 };
    const draws = [0.5, draw, 0, 0];
    const result = await presentFixture(config, candidates, { proseRandom: () => draws.shift()! });
    const [opening, next] = result.issue.items;
    expect(result.variants[opening.id]).toBe('first');
    expect(result.variants[next.id]).toBe(expected);
  });

  it('should discourage repeated genres as the style mix changes and report each printed style', async () => {
    const config = styledConfig({ voice: 1, stance: 1, genre: 0.5 });
    const candidates = ['first', 'second', 'third', 'fourth'].map(id => presentationCandidate(config, id));
    candidates[0].variantWeights = { first: 1, second: 0 };
    candidates[1].variantWeights = candidates[2].variantWeights = { first: 1, second: 1 };
    // After one report, the second story weighs the report at half (threshold 1/3), so 0.4 prints the letter.
    // After a report and a letter, both genres are halved (threshold 1/2), so the third story's 0.4 prints the report.
    const draws = [0.5, 0.4, 0.4, 0];
    const result = await presentFixture(config, candidates, { proseRandom: () => draws.shift()! });
    expect(result.issue.items.slice(0, 3).map(item => result.variants[item.id])).toEqual(['first', 'second', 'first']);
    expect(result.issue.items.slice(0, 3).map(item => result.styles[item.id])).toEqual([
      { voice: 'general', stance: 'neutral', genre: 'report' },
      { voice: 'wire', stance: 'neutral', genre: 'letter' },
      { voice: 'general', stance: 'neutral', genre: 'report' },
    ]);
  });

  it('should apply a voice override while keeping the default factor for other voices', async () => {
    const config = styledConfig({ voice: 2, voiceOverrides: { general: 0.5 }, stance: 1, genre: 1 }, ['report']);
    const candidates = ['first', 'second', 'third', 'fourth'].map(id => presentationCandidate(config, id));
    candidates[0].variantWeights = { first: 1, second: 0 };
    candidates[1].variantWeights = { first: 0, second: 1 };
    candidates[2].variantWeights = { first: 1, second: 1 };

    const result = await renderIssue(editorialConfigSchema.parse(config), candidates);
    expect(result.variantDraws[result.issue.items[2].id]).toEqual([
      { id: 'first', drawWeight: 0.5 },
      { id: 'second', drawWeight: 2 },
    ]);
  });
});
