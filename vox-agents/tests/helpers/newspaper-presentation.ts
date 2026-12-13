/** Builders shared by the newspaper presentation and selection tests. */
import type {
  NewspaperAccess, NewspaperEvidence, NewspaperSnapshot,
} from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState, type PublicationState } from '../../src/newspaper/contracts/publication.js';
import type { RuleDevelopment } from '../../src/newspaper/contracts/triggers.js';
import { scaleEditorialConstants } from '../../src/newspaper/editorial/config/constants.js';
import { prepareEditorialExpressions, type EditorialTerms } from '../../src/newspaper/editorial/config/expressions.js';
import { getEditorialExpressions, parseEditorialConfig } from '../../src/newspaper/editorial/config/load.js';
import { editorialConfigSchema, editorialConfigVersion, type EditorialConfig } from '../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../src/newspaper/editorial/facts/index.js';
import { evaluatePresentation, type PresentationWeights } from '../../src/newspaper/editorial/presentation/eligibility.js';
import { presentIssue } from '../../src/newspaper/editorial/presentation/issue.js';
import { pageAccepts, pageComplete } from '../../src/newspaper/editorial/presentation/page-plan.js';
import { evaluateTriggerRules } from '../../src/newspaper/editorial/rules/evaluate.js';
import { createProseDraw } from '../../src/newspaper/editorial/shared/determinism.js';
import { computeFeedback } from '../../src/newspaper/editorial/selection/feedback.js';
import { fillPages, type FilledPage } from '../../src/newspaper/editorial/selection/fill.js';
import type { StoryMerger } from '../../src/newspaper/editorial/selection/merge.js';
import { matchTemplates, type EditorialCandidate } from '../../src/newspaper/editorial/selection/templates.js';
import { stockEditorialConfig } from './newspaper-config.js';

/** Defaults every small presentation catalogue shares. */
export const presentationDefaults = {
  frequencyStandardTurns: 5, llmEnabled: false, publicationTitle: 'Publication',
  importanceMax: 100, decayPerTurn: 0.9,
  seriesWeight: 1, noveltyBonus: 1, varietyBonus: 1,
  feedback: { window: 50, series: 3, tag: 1, bound: 10 },
};

/** Constants every small presentation catalogue shares. */
export const presentationConstants = {
  distances: {}, spans: { long: 40 }, sizes: {}, shares: {}, types: {}, shortcuts: {}, stakes: {}, tiers: { filler: 30 }, weights: {},
};

/** Build a complete small catalogue whose choices can be varied independently. */
export function presentationConfig(): EditorialConfig {
  return editorialConfigSchema.parse({
    version: editorialConfigVersion,
    defaults: presentationDefaults,
    constants: presentationConstants,
    triggers: [
      { id: 'war', subject: 'world', tier: 'filler', when: 'true', tags: ['military', 'foreign'] },
      { id: 'peace', subject: 'world', tier: 'filler', when: 'true', tags: ['diplomacy'] },
    ],
    templates: [{
      id: 'coverage', triggers: ['war'], tags: ['military'], weight: { base: 1 },
      variants: [
        { id: 'first', headline: '{{name}} A', body: ['First {{name}}', 'Second {{name}}'], weight: { base: 1 } },
        { id: 'second', headline: '{{name}} B', body: ['Other {{name}}'], weight: { base: 2 } },
      ],
    }],
    pages: [
      { id: 'front', label: 'Front', tags: [], order: 0, front: true },
      { id: 'military', label: 'Military', tags: ['military'], order: 1 },
    ],
    designs: [{
      id: 'early-account', version: '1', title: 'Account', weight: { base: 1 },
      presentation: { schemaVersion: 1, rendererFamily: 'broadsheet', tokens: { paperColor: '#eeeecc' } },
      layouts: [
        { id: 'ordinary', variant: 'ordinary', weight: { base: 1 } },
        { id: 'breaking', variant: 'breaking', weight: { base: 1 } },
      ],
    }],
  });
}

/** Build a prequalified candidate from the catalogue's first template, as the template matcher supplies it. */
export function presentationCandidate(config: EditorialConfig, id: string, urgent = false): EditorialCandidate {
  const { variants } = config.templates[0];
  return {
    id, subject: id, period: { from: 1, to: 5 }, triggerIds: [`trigger/${id}`], ruleIds: ['trigger'],
    templateIds: [config.templates[0].id], seriesKeys: [`series/${id}`],
    tags: [urgent ? 'military' : 'economy'], tier: 'filler', importance: urgent ? 1 : 20, urgent,
    weight: 1, variants, variantWeights: Object.fromEntries(variants.map(variant => [variant.id, variant.weight.base])),
    variantSources: {}, values: { name: id }, sources: [], fingerprint: id,
  };
}

/** Record one player observation with its own evidence row at the given turn, optionally graded. */
export function playerRow(
  subjectID: number, values: Record<string, unknown> = {}, turn = 10, access?: NewspaperAccess,
): NewspaperSnapshot {
  return {
    subjectID, values, ...(access ? { access } : {}),
    source: { table: 'PlayerSummaries', id: turn * 100 + subjectID, turn, createdAt: turn },
  };
}

/** Record the receiver's own player row and build its facts, with the ideologies the stock catalogue knows. */
export function receiverFacts(values: Record<string, unknown>, { name, turn = 10 }: { name?: string; turn?: number } = {}) {
  const row = playerRow(0, values, turn);
  const facts = buildNewspaperFacts({
    request: { receiverPlayerID: 0, previousCheckTurn: turn - 5, cutoffTurn: turn },
    players: [row], cities: [], comparisons: { players: [], cities: [] }, events: [],
  }, { playerIdentities: { 0: { name, major: true } } }, { ideologies: ['Order', 'Freedom', 'Autocracy'] });
  return { facts, source: row.source };
}

/** Evaluate presentation weights for a receiver with an optional era, beside a foreign player in the Modern Era. */
export async function presentationWeights(config: EditorialConfig, receiverEra?: string) {
  const facts = buildNewspaperFacts({
    request: { receiverPlayerID: 0, previousCheckTurn: 1, cutoffTurn: 5 },
    players: [
      { subjectID: 0, values: receiverEra ? { Era: receiverEra } : {}, source: { table: 'PlayerSummaries', id: 1, turn: 5, createdAt: 1 } },
      { subjectID: 1, values: { Era: 'Modern Era' }, source: { table: 'PlayerSummaries', id: 2, turn: 5, createdAt: 2 } },
    ],
    cities: [], comparisons: { players: [], cities: [] }, events: [],
  });
  return evaluatePresentation(config, await prepareEditorialExpressions(config), { facts });
}

/** Keep the stories the front accepts, in order. */
export function frontOf(stories: readonly EditorialCandidate[]): EditorialCandidate[] {
  const front: EditorialCandidate[] = [];
  for (const story of stories) if (pageAccepts(front, story, true)) front.push(story);
  return front;
}

/** Build the front and every eligible section from selected stories, keeping sections that fit. */
export function pagesFor(
  config: EditorialConfig, candidates: readonly EditorialCandidate[], weights: PresentationWeights,
): FilledPage[] {
  const frontPage = config.pages.find(page => page.front)!;
  const front = frontOf(candidates);
  const sections = config.pages
    .filter(page => !page.front && (weights.get(page) ?? 0) > 0)
    .sort((left, right) => left.order - right.order)
    .map(page => ({ page, stories: [] as EditorialCandidate[] }));
  for (const candidate of candidates.filter(candidate => !front.includes(candidate))) {
    const section = sections.find(({ page, stories }) =>
      candidate.tags.some(tag => page.tags.includes(tag)) && pageAccepts(stories, candidate, false));
    section?.stories.push(candidate);
  }
  return [
    { page: frontPage, stories: front },
    ...sections.filter(({ stories }) => pageComplete(stories, false)),
  ];
}

type PresentInput = Parameters<typeof presentIssue>[0];

export interface PresentFixtureOptions extends Partial<Omit<PresentInput, 'config'>> {
  turn?: number;
  state?: PublicationState;
}

/** Present stories through the real presentation boundary, filling the pages as the editor would unless pages are given. */
export async function presentFixture(
  config: EditorialConfig, candidates: readonly EditorialCandidate[], options: PresentFixtureOptions = {},
) {
  const turn = options.turn ?? 5;
  const weights = options.weights ?? await presentationWeights(config);
  const result = await presentIssue({
    checkId: `check/${turn}`, issueId: `issue/${turn}`, campaignId: 'campaign', timelineId: 'branch',
    receiver: { playerId: 0, label: 'Receiver' }, state: createInitialPublicationState(), proseRandom: () => 0,
    ...options, turn, config, weights, pages: options.pages ?? pagesFor(config, candidates, weights),
  });
  return { ...result!, weights };
}

/** Pad the front with independent briefs and present it with a seeded prose draw. */
export async function renderIssue(
  config: EditorialConfig, candidates: EditorialCandidate[], seed = 'campaign/receiver/5',
  terms: EditorialTerms = new Map(),
) {
  const ready = [...candidates];
  for (const id of ['market', 'schools', 'science', 'industry', 'travel', 'weather']) {
    const front = frontOf(ready);
    if (pageComplete(front, true)) break;
    const filler = presentationCandidate(config, id);
    if (!pageAccepts(front, filler, true)) break;
    ready.push(filler);
  }
  return presentFixture(config, ready, { checkId: seed, proseRandom: createProseDraw(seed, config), terms });
}

/** Build a printable candidate with explicit placement facts and one variant of its own. */
export function selectionStory(id: string, facts: Partial<EditorialCandidate> = {}): EditorialCandidate {
  const variantId = `${id}-variant`;
  return {
    id, subject: facts.subject ?? `subject/${id}`, period: { from: 5, to: 10 },
    triggerIds: [], ruleIds: [], templateIds: [id], seriesKeys: [],
    tier: 'routine', tags: [], importance: 50, urgent: false, weight: 0,
    variants: [{ id: variantId, headline: id, body: [id], links: [], weight: { base: 1, adjustments: [] } }],
    variantWeights: { [variantId]: 1 }, variantSources: {}, values: {}, sources: [], fingerprint: id,
    ...facts,
  };
}

/** Fill the front and every configured section from the given stories. */
export function fillWith(
  config: EditorialConfig,
  candidates: readonly EditorialCandidate[],
  state: PublicationState = createInitialPublicationState(),
  turn = 10,
  merge?: StoryMerger,
) {
  return fillPages({
    candidates, state, config, feedback: computeFeedback(state, config), turn, merge,
    sections: config.pages.filter(page => !page.front),
  });
}

/** A one-variant template for the matching tests, which add their own triggers and variants. */
export const standardTemplate = {
  id: 'report', tags: [], weight: { base: 1 },
  variants: [{ id: 'account', headline: 'News from {{city}}', body: ['Published on {{period.to}}.'], weight: { base: 1 } }],
};

export interface MatchFixtureOptions {
  adjust?: (developments: RuleDevelopment[]) => RuleDevelopment[];
  receiverName?: string;
  receiverLeader?: string;
  rivals?: string[];
  events?: NewspaperEvidence['events'];
}

/** Match one template over the stock catalogue against receiver-owned cities, as a check would. */
export async function matchFixture(totalCities: number, triggers: unknown[], template: unknown,
  { adjust, receiverName = 'France', receiverLeader, rivals = [], events = [] }: MatchFixtureOptions = {}) {
  const base = await stockEditorialConfig();
  const config = await parseEditorialConfig({ ...base, triggers, templates: [template] });
  const cities: NewspaperEvidence['cities'] = Array.from({ length: totalCities }, (_, id) => ({
    subjectID: id,
    source: { table: 'CityInformations', id, turn: 10, createdAt: 10 },
    values: { Name: `City ${id}`, OwnerID: 0, Population: id + 1, MajorityReligion: 'Buddhism' },
  }));
  const names = [receiverName, ...rivals];
  const players = names.map((_, subjectID) => ({
    subjectID, source: { table: 'PlayerSummaries' as const, id: subjectID + 2, turn: 10, createdAt: 10 }, values: {},
  }));
  const facts = buildNewspaperFacts({
    request: { receiverPlayerID: 0, cutoffTurn: 10, previousCheckTurn: 8, historyFromTurn: 5 },
    players, cities, events, comparisons: { players: [], cities: [] },
    history: { fromTurn: 5, baseline: { players: [], cities: [] },
      snapshots: { players, cities }, events: [], gaps: [] },
  }, { playerIdentities: Object.fromEntries(names.map((name, id) =>
    [id, { name, major: true, leader: id === 0 ? receiverLeader : undefined }]
  )) });
  const compiled = await getEditorialExpressions(config);
  const rules = await evaluateTriggerRules({
    rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1,
  });
  const batch = { facts, constants: scaleEditorialConstants(config.constants, 1) };
  return matchTemplates(adjust?.(rules.developments) ?? rules.developments, config, compiled, batch);
}
