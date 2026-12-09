import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ArchiveIssue } from '../contracts/archive.js';
import { inlineText } from '../contracts/issue-text.js';
import type { EditorialDecisionRecord } from '../contracts/publication.js';
import type { VariantStyle } from '../contracts/style.js';
import type { EditorialConfig } from '../editorial/config/schema.js';
import { resolveVariantStyle } from '../editorial/config/styles.js';

export const variantAuditJson = 'variant-audit.json';
export const variantAuditMarkdown = 'variant-audit.md';
const favoriteThreshold = 0.75;
const kinds = ['voice', 'stance'] as const;

/** Identity and schedule that must match when comparing two recordings. */
interface AuditRecording {
  sha256: string;
  player: number;
  from: number;
  to: number;
  every: number;
  comparison: number;
}

/** One printed article with its eligible, styled choices. */
export interface VariantAuditDraw {
  turn: number;
  articleId: string;
  pool: string;
  headline: string;
  selected: string;
  options: { id: string; drawWeight: number; style: VariantStyle }[];
}

interface DrawCounts {
  articles: number;
  single: number;
  strong: number;
}
type StyleCounts = { tag: string; printed: number; expected: number; eligible: number };

/** Resolve variant IDs within the article's ordinary or merge pool in the saved catalogue. */
export function replayVariantDraws(decision: EditorialDecisionRecord, archive: ArchiveIssue): VariantAuditDraw[] {
  const config = decision.configurationSnapshot as EditorialConfig;
  const templates = new Map(config.templates.map(template => [template.id, template]));
  const headlines = new Map(archive.issue.items.map(item => [item.id, inlineText(item.headline)]));
  return archive.articles.map(article => {
    const selected = decision.selectedVariants[article.id];
    const options = decision.variantDraws?.[article.id];
    const pools = article.templateIds.flatMap(id => {
      const template = templates.get(id);
      return template === undefined ? [] : [
        { id, variants: template.variants },
        ...(template.merge ? [{ id: id + '#merge', variants: template.merge.variants }] : []),
      ];
    });
    const pool = pools.find(({ variants }) => variants.some(variant => variant.id === selected));
    if (!options || !pool) throw new Error(`Missing variant draw for article ${article.id} at turn ${decision.cutoffTurn}.`);
    const styles = new Map(pool.variants.map(variant => [variant.id, resolveVariantStyle(variant)]));
    return {
      turn: decision.cutoffTurn, articleId: article.id, pool: pool.id, headline: headlines.get(article.id) ?? '',
      selected, options: options.map(option => {
        const style = styles.get(option.id);
        if (!style) throw new Error(`Unknown variant ${option.id} for article ${article.id} in ${pool.id}.`);
        return { ...option, style };
      }),
    };
  });
}

/** Count print results and sum each tag's probability across all articles. */
export function summarizeVariantDraws(draws: readonly VariantAuditDraw[]) {
  const totals: DrawCounts = { articles: draws.length, single: 0, strong: 0 };
  const pools = new Map<string, DrawCounts & { pool: string }>();
  const styles = { voice: new Map<string, StyleCounts>(), stance: new Map<string, StyleCounts>() };
  const singles: Pick<VariantAuditDraw, 'turn' | 'articleId' | 'pool' | 'headline' | 'selected'>[] = [];
  for (const { turn, articleId, pool, headline, options, selected } of draws) {
    const sum = options.reduce((weight, option) => weight + option.drawWeight, 0);
    const counts = pools.get(pool) ?? { pool, articles: 0, single: 0, strong: 0 };
    pools.set(pool, counts);
    counts.articles++;
    if (options.length === 1) {
      counts.single++;
      totals.single++;
      singles.push({ turn, articleId, pool, headline, selected });
    } else if (options.some(option => option.drawWeight / sum >= favoriteThreshold)) {
      counts.strong++;
      totals.strong++;
    }
    for (const kind of kinds) {
      const eligible = new Set<string>();
      for (const option of options) {
        const tag = option.style[kind];
        const row = styles[kind].get(tag) ?? { tag, printed: 0, expected: 0, eligible: 0 };
        styles[kind].set(tag, row);
        row.expected += option.drawWeight / sum;
        if (option.id === selected) row.printed++;
        if (!eligible.has(tag)) row.eligible++;
        eligible.add(tag);
      }
    }
  }
  return { totals, pools: [...pools.values()], singles, voice: [...styles.voice.values()], stance: [...styles.stance.values()] };
}

type AuditSummary = ReturnType<typeof summarizeVariantDraws>;
export interface ReplayVariantAudit {
  schemaVersion: 1;
  recording: AuditRecording;
  summary: AuditSummary;
  baseline?: AuditSummary;
}

/** Load a comparable audit without retaining any comparison it may have made. */
export async function readVariantAuditBaseline(directory: string, recording: AuditRecording): Promise<AuditSummary> {
  const file = path.join(directory, variantAuditJson);
  const audit = JSON.parse(await readFile(file, 'utf8')) as ReplayVariantAudit | null;
  if (audit?.schemaVersion !== 1 || !audit.recording || !audit.summary)
    throw new Error(`Unsupported variant audit: ${file}.`);
  if ((Object.keys(recording) as (keyof AuditRecording)[]).some(key => recording[key] !== audit.recording[key]))
    throw new Error('The baseline must use the same recording, player, turns, frequency, and comparison window.');
  return audit.summary;
}

/** Write the human report, with all tag counts and the pools most in need of alternatives. */
export function formatReplayVariantAudit({ recording, summary, baseline }: ReplayVariantAudit): string {
  const { totals, singles, pools } = summary;
  const previous = baseline ? 'Before | ' : '';
  const divider = baseline ? '---: | ' : '';
  const lines = [
    '# Newspaper variant audit', '',
    `Player ${recording.player}, turns ${recording.from} through ${recording.to}.`, '',
    `| Measure | ${previous}Current |`, `| --- | ${divider}---: |`,
    ...([['Articles', 'articles'], ['Single eligible variant', 'single'], ['Favorite at 75% or more (multiple options)', 'strong']] as const)
      .map(([label, key]) => `| ${label} | ${baseline ? `${baseline.totals[key]} | ` : ''}${totals[key]} |`),
    '', '## Hotspots', '',
    `| Pool | Articles | ${baseline ? 'Single before | Strong before | ' : ''}Single | Strong |`,
    `| --- | ---: | ${divider}${divider}---: | ---: |`,
  ];
  const oldPools = new Map(baseline?.pools.map(pool => [pool.pool, pool]));
  const ranked = new Map([...oldPools].map(([id]) => [id, { pool: id, articles: 0, single: 0, strong: 0 }]));
  for (const pool of pools) ranked.set(pool.pool, pool);
  for (const pool of [...ranked.values()].filter(p => p.single || p.strong || oldPools.get(p.pool)?.single || oldPools.get(p.pool)?.strong)
    .sort((a, b) => b.single + b.strong - a.single - a.strong || a.pool.localeCompare(b.pool))) {
    const old = oldPools.get(pool.pool);
    lines.push(`| \u0060${pool.pool}\u0060 | ${pool.articles} | ${baseline ? `${old?.single ?? 0} | ${old?.strong ?? 0} | ` : ''}${pool.single} | ${pool.strong} |`);
  }
  for (const kind of kinds) {
    lines.push('', `## ${kind === 'voice' ? 'Voice' : 'Stance'}`, '',
      `| Tag | ${baseline ? 'Printed before | Expected before | ' : ''}Printed | Expected | Eligible articles |`,
      `| --- | ${divider}${divider}---: | ---: | ---: |`);
    const oldTags = new Map(baseline?.[kind].map(tag => [tag.tag, tag]));
    const tags = new Map([...oldTags].map(([tag]) => [tag, { tag, printed: 0, expected: 0, eligible: 0 }]));
    for (const tag of summary[kind]) tags.set(tag.tag, tag);
    for (const tag of [...tags.values()].sort((a, b) => b.printed - a.printed || a.tag.localeCompare(b.tag))) {
      const old = oldTags.get(tag.tag);
      lines.push(`| ${tag.tag} | ${baseline ? `${old?.printed ?? 0} | ${(old?.expected ?? 0).toFixed(1)} | ` : ''}${tag.printed} | ${tag.expected.toFixed(1)} | ${tag.eligible} |`);
    }
  }
  lines.push('', 'Expected counts sum each article’s draw probabilities. Eligibility counts may overlap across tags.',
    '', '## Articles with a single option', '');
  for (const row of singles) lines.push(`- Turn ${row.turn}: ${row.headline} (\u0060${row.selected}\u0060, \u0060${row.pool}\u0060)`);
  if (!singles.length) lines.push('None.');
  return lines.join('\n') + '\n';
}
