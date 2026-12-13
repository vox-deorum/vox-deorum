/** Fixture and audit readers shared by the politics desk rule tests. */
import type {
  NewspaperCongressObservation, NewspaperDiplomacySnapshot, NewspaperEvidence, NewspaperSnapshot,
} from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { TriggerRuleAudit } from '../../src/newspaper/contracts/triggers.js';
import { createInitialPublicationState } from '../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../src/newspaper/editorial/check.js';
import type { EditorialConfig } from '../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../src/newspaper/editorial/facts/index.js';
import { withEditionBriefs } from './newspaper-briefs.js';
import { stockEditorialConfig } from './newspaper-config.js';
import { context, relationship, snapshot } from './newspaper-diplomacy.js';
import { cityRow, playerIdentitiesFrom } from './newspaper-editorial.js';

/** Every stock rule the politics desk tests cover. */
export const politicsRuleIds = [
  'denounced-by-major', 'becomes-vassal', 'gains-vassal', 'score-leader-changes',
  'falls-to-last-place', 'golden-age-begins', 'faith-drifts', 'treasury-falls-into-deficit',
  'treasury-reserve-recovers', 'unhappiness-sets-in', 'revolt-threshold-crossed', 'war-weariness-sets-in',
  'war-turns-against-us', 'war-turns-our-way',
  'ideology-adopted', 'rival-adopts-ideology', 'policy-branch-opened', 'religion-founded', 'pantheon-founded',
  'new-era', 'happiness-recovers', 'treasury-returns-to-surplus', 'golden-age-ends', 'peace-returns',
  'happiness-crosses-20', 'happiness-crosses-90',
  'cities-share-grievance', 'city-pillaged-unrest', 'city-famine-unrest',
  'congress-session-approaching', 'congress-session-imminent', 'congress-voting-opens', 'congress-new-proposals',
  'congress-resolution-passed', 'congress-resolution-defeated', 'congress-sanctions-on-us',
  'congress-world-ideology', 'congress-world-religion', 'congress-world-project',
  'trade-network-opens', 'last-trade-route-ends',
];

const playerIdentities = playerIdentitiesFrom(context);
let politics: Promise<EditorialConfig> | undefined;

/** Load the stock catalogue narrowed to the politics desk rules and their templates. */
export function politicsConfig(): Promise<EditorialConfig> {
  return politics ??= stockEditorialConfig().then(stock => ({
    ...stock,
    triggers: stock.triggers.filter(candidate => politicsRuleIds.includes(candidate.id)),
    templates: stock.templates.filter(template => template.triggers.some(id => politicsRuleIds.includes(id))),
  }));
}

/** Record a dated player snapshot whose source identity can match a diplomacy observation. */
export function playerRow(id: number, turn: number, values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return { subjectID: id, values, source: { table: 'PlayerSummaries', id: turn * 100 + id, turn, createdAt: turn * 1000 } };
}

/** Record one public Congress observation at a source turn. */
export function congressObservation(
  turn: number, id: number, fields: Partial<NewspaperCongressObservation> = {},
): NewspaperCongressObservation {
  return {
    source: { table: 'VictoryProgress', id, turn, createdAt: turn * 10 + id },
    available: true, votingNow: false, proposals: [], activeResolutions: [], ...fields,
  };
}

/** Build an evidence envelope with explicit cutoff, prior history, diplomacy and Congress records. */
export function fixture({
  cutoff = 10, previous = 5, players = [playerRow(0, cutoff)], beforePlayers = [],
  cities = [], beforeCities = [], events = [], diplomacy = [], congress,
}: {
  cutoff?: number;
  previous?: number;
  players?: NewspaperSnapshot[];
  beforePlayers?: NewspaperSnapshot[];
  cities?: NewspaperSnapshot[];
  beforeCities?: NewspaperSnapshot[];
  events?: NewspaperEvidence['events'];
  diplomacy?: NewspaperDiplomacySnapshot[];
  congress?: NewspaperEvidence['congress'];
} = {}): NewspaperEvidence {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: previous, cutoffTurn: cutoff, historyFromTurn: -1 },
    players, cities, comparisons: { players: [], cities: beforeCities }, events,
    history: {
      fromTurn: -1, baseline: { players: [], cities: [] },
      snapshots: { players: [...beforePlayers, ...players], cities: [...beforeCities, ...cities] },
      events, gaps: [],
    },
    ...(diplomacy.length ? { diplomacy: { fromTurn: -1, baseline: [], history: diplomacy, gaps: [] } } : {}),
    ...(congress ? { congress } : {}),
  };
}

/** Build a continuous war pair with optional directional score and weariness readings. */
export function warEvidence(
  extra: Partial<NewspaperDiplomacySnapshot['relationships'][number]> = {},
  distance = 4,
): NewspaperEvidence {
  const cutoff = 10;
  return fixture({
    cutoff, previous: 5,
    players: [playerRow(0, cutoff), playerRow(1, cutoff)],
    cities: [
      cityRow(10, cutoff, 0, 0, 'Tours'),
      cityRow(20, cutoff, distance, 1, 'Recife'),
    ],
    diplomacy: [
      snapshot(0, cutoff, [relationship(1, 'war', extra)]),
      snapshot(1, cutoff, [relationship(0, 'war')]),
    ],
  });
}

/** Evaluate a fixture with the given catalogue. */
async function runCheck(evidence: NewspaperEvidence, catalogue: EditorialConfig) {
  const facts = buildNewspaperFacts(evidence, { playerIdentities },
    { ideologies: catalogue.constants.types.ideologies });
  return runEditorialCheck({
    campaignId: 'fixture', timelineId: 'politics-desk', receiver: { playerId: 0, label: 'France' },
    evidence, facts, config: catalogue, speedMultiplier: 1, state: createInitialPublicationState(), context,
  });
}

/** Read how the politics rules, or another catalogue, evaluated the fixture. */
export async function check(evidence: NewspaperEvidence, catalogue?: EditorialConfig): Promise<TriggerRuleAudit[]> {
  return (await runCheck(evidence, catalogue ?? await politicsConfig())).decision.triggerAudit;
}

/** Publish the fixture with briefs to fill the issue and find the story carrying the rule. */
export async function publishedArticle(evidence: NewspaperEvidence, ruleId: string) {
  const edition = withEditionBriefs(evidence, await politicsConfig());
  const result = await runCheck(edition.evidence, edition.config);
  const report = result.state.issues[0]?.items.find(item => item.ruleIds?.includes(ruleId));
  return result.status === 'published' ? result.issue.items.find(entry => entry.id === report?.id) : undefined;
}

/** Read the visible headline and body together without requiring specific stock wording. */
export function articleText(article: Awaited<ReturnType<typeof publishedArticle>>) {
  return article ? [...article.headline, ...article.body.flat()].map(part => part.text).join(' ') : '';
}

/** Select one rule's audit record. */
export function rule(audit: readonly TriggerRuleAudit[], id: string): TriggerRuleAudit {
  const entry = audit.find(candidate => candidate.rule === id);
  if (!entry) throw new Error(`Missing audit for ${id}.`);
  return entry;
}

/** Read the subjects that fired for one rule. */
export function firedSubjects(record: TriggerRuleAudit) {
  return record.subjects.filter(subject => subject.outcome === 'fired');
}

/** Read one named value from an audit subject. */
export function subjectValue(record: TriggerRuleAudit['subjects'][number], name: string) {
  const expression = record.expressions.find(entry => entry.field === `values.${name}`);
  if (!expression) throw new Error(`Missing value ${name}.`);
  return expression.value;
}
