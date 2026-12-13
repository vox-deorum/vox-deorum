/** Shared catalogue, evidence and check runner for the authored editorial engine tests. */
import type { NewspaperEvidence, NewspaperSnapshot } from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState, type PublicationState, type PublishedItemRecord } from '../../src/newspaper/contracts/publication.js';
import type { RuleDevelopment } from '../../src/newspaper/contracts/triggers.js';
import { runEditorialCheck } from '../../src/newspaper/editorial/check.js';
import { editorialConfigSchema, type EditorialConfig } from '../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../src/newspaper/editorial/facts/index.js';
import { stockEditorialConfig } from './newspaper-config.js';

let engine: Promise<EditorialConfig> | undefined;

/** Load the stock catalogue with three authored rules: a ledger, a foreign culture report and a balance. */
export function engineConfig(): Promise<EditorialConfig> {
  return engine ??= stockEditorialConfig().then(base => editorialConfigSchema.parse({
    ...base,
    // Most fixture stories share a rule; the repetition penalties have their own tests in fill.test.ts.
    defaults: { ...base.defaults, rulePenalty: 0, ruleFatigue: 0 },
    triggers: [
      { id: 'ledger', subject: 'player', tier: 'notable', when: ['player.self', 'player.gold > 0'], values: { $balance: 'player.gold' }, adjust: '10', urgent: '$balance >= 100' },
      { id: 'culture', subject: 'player', tier: 'routine', adjust: '5', when: ['!player.self', 'player.culturePerTurn > 0'], values: { amount: 'player.culturePerTurn' } },
      { id: 'balance', subject: 'player', tier: 'notable', when: ['player.self', 'player.gold > 10'], values: { amount: 'player.gold - 10' }, adjust: '5' },
    ],
    templates: [
      { id: 'ledger', triggers: ['ledger'], tags: ['economy'], weight: { base: 1 }, variants: [{ id: 'ledger', headline: 'Treasury: {{$balance}}', body: ['The account stood at {{$balance}} gold.'], weight: { base: 1 } }] },
      { id: 'culture', triggers: ['culture'], tags: ['culture'], weight: { base: 1 }, variants: [{ id: 'culture', headline: 'New work', body: ['Cultural output reached {{amount}}.'], weight: { base: 1 } }] },
    ],
  }));
}

/** Build a permitted snapshot with a predictable row reference. */
export function snapshot(subjectID: number, turn: number, values: Record<string, unknown>): NewspaperSnapshot {
  return { subjectID, values, source: { table: 'PlayerSummaries', id: turn * 100 + subjectID, turn, createdAt: turn * 1000 } };
}

/** Give the first two known players independent facts for authored stories. */
export function fixture(turn = 10, previousCheckTurn = 5, gold = 20, Era = 'Ancient Era'): NewspaperEvidence {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn, cutoffTurn: turn },
    players: [snapshot(0, turn, { Era, Gold: gold }), snapshot(1, turn, { CulturePerTurn: 12 })],
    cities: [], comparisons: { players: [], cities: [] }, events: [],
  };
}

/** Supply independent, lower-ranked briefs when testing the publication of a particular story. */
export function withBriefs(catalogue: EditorialConfig, count: number): EditorialConfig {
  const briefs = Array.from({ length: count }, (_, index) => `fixture-brief-${index}`);
  return editorialConfigSchema.parse({
    ...catalogue,
    triggers: [...briefs.map(id => ({ id, subject: 'world', tier: 'filler', when: 'true', adjust: '-29', repeat: 1 })), ...catalogue.triggers],
    templates: [...catalogue.templates, ...briefs.map(id => ({
      id, triggers: [id], tags: [], weight: { base: 1 },
      variants: [{ id, headline: 'A brief update', body: ['A background report.'], weight: { base: 1 } }],
    }))],
  });
}

// Reuse each briefed catalogue so its compiled expressions are reused too.
const briefed = new WeakMap<EditorialConfig, Map<number, EditorialConfig>>();

/** Return the catalogue with briefs added, building it once per catalogue and count. */
function cachedBriefs(catalogue: EditorialConfig, count: number): EditorialConfig {
  let byCount = briefed.get(catalogue);
  if (!byCount) briefed.set(catalogue, byCount = new Map());
  let config = byCount.get(count);
  if (!config) byCount.set(count, config = withBriefs(catalogue, count));
  return config;
}

/** Run the real editor on a single fact model, with the engine catalogue by default. */
export async function check(evidence: NewspaperEvidence, state: PublicationState = createInitialPublicationState(),
  catalogue?: EditorialConfig, timelineId = 'branch', campaignId = 'campaign', briefs = 3) {
  const config = catalogue ?? await engineConfig();
  return runEditorialCheck({ campaignId, timelineId, receiver: { playerId: 0, label: 'France' },
    evidence, facts: buildNewspaperFacts(evidence), speedMultiplier: 1, state,
    config: briefs ? cachedBriefs(config, briefs) : config });
}

/** Build minimal history for feedback calculations. */
export function historyItem(id: string, tags: string[], seriesKeys = ['trade/0/1']): PublishedItemRecord {
  return { id, issueId: 'old', turn: 1, tags, seriesKeys, templateIds: ['authored'], triggerIds: ['observed'],
    importance: 100, headline: [{ type: 'text', text: 'Earlier headline' }], evidenceSummary: 'Audit detail', sources: [], fingerprint: id };
}

/** Let selection tests control developments without running or reproducing rule evaluation. */
export function development(definitionId: string, subject: string, importance = 50): RuleDevelopment {
  const id = `${definitionId}/${subject}`;
  return { id, definitionId, subject, period: { from: 5, to: 10 }, seriesKeys: [id], tier: 'routine', importance, urgent: false,
    tags: [definitionId], values: { amount: 20, $balance: 20 }, sources: [snapshot(0, 10, {}).source], fingerprint: id };
}
