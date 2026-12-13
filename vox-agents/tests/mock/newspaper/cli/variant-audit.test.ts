import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ArchiveIssue } from '../../../../src/newspaper/contracts/archive.js';
import type { EditorialDecisionRecord } from '../../../../src/newspaper/contracts/publication.js';
import {
  formatReplayVariantAudit, readVariantAuditBaseline, replayVariantDraws, summarizeVariantDraws,
} from '../../../../src/newspaper/cli/variant-audit.js';

const recording = { sha256: 'abc', player: 0, from: 0, to: 20, every: 5, comparison: 10 };

/** Read the cells of the hotspot row for one pool in a written report. */
function poolRow(report: string, pool: string): string[] {
  const line = report.split('\n').find(row => row.startsWith(`| \`${pool}\``))!;
  return line.split('|').slice(2, -1).map(cell => cell.trim());
}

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

  it('should place ordinary and merged articles in separate pools with their own hotspots', () => {
    const decision = {
      cutoffTurn: 15,
      configurationSnapshot: { templates: [{
        id: 'battle',
        variants: [{ id: 'dispatch', voice: 'press' }, { id: 'notice', stance: 'hawkish' }],
        merge: { variants: [{ id: 'roundup' }] },
      }] },
      selectedVariants: { single: 'dispatch', combined: 'roundup' },
      variantDraws: {
        single: [{ id: 'dispatch', drawWeight: 3 }, { id: 'notice', drawWeight: 1 }],
        combined: [{ id: 'roundup', drawWeight: 1 }],
      },
    } as unknown as EditorialDecisionRecord;
    const archive = {
      issue: { items: [
        { id: 'single', headline: [{ type: 'text', text: 'Battle at the ford' }] },
        { id: 'combined', headline: [{ type: 'text', text: 'Three battles' }] },
      ] },
      articles: [{ id: 'single', templateIds: ['battle'] }, { id: 'combined', templateIds: ['battle'] }],
    } as unknown as ArchiveIssue;

    const draws = replayVariantDraws(decision, archive);
    expect(draws.map(({ articleId, pool, headline }) => ({ articleId, pool, headline }))).toEqual([
      { articleId: 'single', pool: 'battle', headline: 'Battle at the ford' },
      { articleId: 'combined', pool: 'battle#merge', headline: 'Three battles' },
    ]);
    expect(summarizeVariantDraws(draws).pools).toEqual([
      { pool: 'battle', articles: 1, single: 0, strong: 1 },
      { pool: 'battle#merge', articles: 1, single: 1, strong: 0 },
    ]);
  });

  it('should compare with a baseline of the same replay and refuse one from another schedule', async () => {
    // A version 1 summary as an earlier run saved it: one article with a single eligible variant.
    const before = {
      totals: { articles: 1, single: 1, strong: 0 },
      pools: [{ pool: 'battle', articles: 1, single: 1, strong: 0 }],
      singles: [{ turn: 5, articleId: 'old', pool: 'battle', headline: 'Old battle', selected: 'dispatch' }],
      voice: [{ tag: 'press', printed: 1, expected: 1, eligible: 1 }],
      stance: [{ tag: 'neutral', printed: 1, expected: 1, eligible: 1 }],
    };
    const directory = await mkdtemp(path.join(tmpdir(), 'vd-variant-audit-'));
    try {
      await writeFile(path.join(directory, 'variant-audit.json'), JSON.stringify({ schemaVersion: 1, recording, summary: before }));
      const baseline = await readVariantAuditBaseline(directory, recording);
      expect(baseline).toEqual(before);
      await expect(readVariantAuditBaseline(directory, { ...recording, every: 10 })).rejects.toThrow();

      const summary = summarizeVariantDraws([{
        turn: 5, articleId: 'new', pool: 'battle', headline: 'New battle', selected: 'dispatch',
        options: [
          { id: 'dispatch', drawWeight: 3, style: { voice: 'press', stance: 'neutral', genre: 'report' } },
          { id: 'notice', drawWeight: 1, style: { voice: 'press', stance: 'hawkish', genre: 'notice' } },
        ],
      }]);
      const report = formatReplayVariantAudit({ schemaVersion: 1, recording, summary, baseline });
      // Articles, single before, strong before, single now, strong now.
      expect(poolRow(report, 'battle')).toEqual(['1', '1', '0', '0', '1']);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
