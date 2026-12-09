import { describe, expect, it } from 'vitest';
import { summarizeVariantDraws } from '../../../../src/newspaper/cli/variant-audit.js';

describe('newspaper variant audit', () => {
  it('should count a shared stance once for eligibility and sum its variants’ chances', () => {
    const report = { id: 'report', drawWeight: 3, style: { voice: 'press', stance: 'neutral', genre: 'report' } };
    const notice = { id: 'notice', drawWeight: 1, style: { voice: 'press', stance: 'neutral', genre: 'notice' } };
    const editorial = { id: 'editorial', drawWeight: 4, style: { voice: 'pamphlet', stance: 'hawkish', genre: 'editorial' } };
    const story = { turn: 10, pool: 'event', headline: 'An event' };
    const { totals, voice, stance, singles } = summarizeVariantDraws([
      { ...story, articleId: 'mixed', selected: notice.id, options: [report, notice, editorial] },
      { ...story, articleId: 'forced', selected: editorial.id, options: [editorial] },
      { ...story, articleId: 'favored', selected: notice.id, options: [report, notice] },
    ]);

    expect(totals).toEqual({ articles: 3, single: 1, strong: 1 });
    expect(singles.map(article => article.articleId)).toEqual(['forced']);
    expect(stance).toContainEqual({ tag: 'neutral', printed: 2, expected: 1.5, eligible: 2 });
    expect(voice).toContainEqual({ tag: 'pamphlet', printed: 1, expected: 1.5, eligible: 2 });
  });
});
