import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { CheckCoverage, TemplateFunnel } from '../../../../src/newspaper/contracts/coverage.js';
import { createInitialPublicationState, type PublicationState, type PublishedItemRecord } from '../../../../src/newspaper/contracts/publication.js';
import { scaleEditorialConstants } from '../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions, parseEditorialConfig } from '../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { summarizeCheckCoverage, summarizeRunCoverage } from '../../../../src/newspaper/editorial/coverage.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { evaluateTriggerRules } from '../../../../src/newspaper/editorial/rules/evaluate.js';
import { computeFeedback } from '../../../../src/newspaper/editorial/selection/feedback.js';
import { fillPages } from '../../../../src/newspaper/editorial/selection/fill.js';
import { matchTemplates } from '../../../../src/newspaper/editorial/selection/templates.js';
import { newspaperCoverageProblems } from '../../../helpers/newspaper-invariants.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

const variant = { id: 'account', headline: 'News from {{city}}', body: ['Reported on {{period.to}}.'], weight: { base: 1 } };

/** Build one authored template on the given rules. */
function template(id: string, triggers: string[], weight = 1, variants: unknown[] = [variant]) {
  return { id, triggers, tags: ['cities'], weight: { base: weight }, variants };
}

const triggers = [
  { id: 'all', subject: 'city', tier: 'filler', when: 'true' },
  { id: 'large', subject: 'city', tier: 'filler', when: ['true', 'city.population >= 3'] },
  { id: 'never', subject: 'city', tier: 'filler', when: ['true', 'city.population > 100'] },
  { id: 'first', subject: 'city', tier: 'filler', when: 'city.id === 0' },
  { id: 'last', subject: 'city', tier: 'filler', when: 'city.id === 3' },
  { id: 'staged', subject: 'city', tier: 'filler', when: ['city.population >= 2', 'city.population >= 4', 'false'] },
];
// Six strong candidates compete for the front, so the weak one is outranked.
const templates = [
  template('many', ['all'], 50),
  template('lead', ['large'], 50),
  template('weak', ['first']),
  template('zero', ['large'], 0),
  { ...template('closed', ['large'], 5), when: 'false' },
  template('blank', ['large'], 1, [{ ...variant, headline: 'News from {{city}} and {{missingName}}' }]),
  template('apart', ['first', 'last']),
  template('silent', ['never']),
];

type Extra = { triggers?: unknown[]; templates?: unknown[]; defaults?: Partial<EditorialConfig['defaults']> };

/** Run triggers and template matching for four visible cities with populations 1 to 4. */
async function prepare(extra: Extra = {}) {
  const base = await stockEditorialConfig();
  const config = await parseEditorialConfig({
    ...base, defaults: { ...base.defaults, ...extra.defaults },
    triggers: [...triggers, ...extra.triggers ?? []], templates: [...templates, ...extra.templates ?? []],
  });
  const cities: NewspaperEvidence['cities'] = Array.from({ length: 4 }, (_, id) => ({
    subjectID: id,
    source: { table: 'CityInformations', id, turn: 10, createdAt: 10 },
    values: { Name: `City ${id}`, OwnerID: 0, Population: id + 1 },
  }));
  const players = [{ subjectID: 0, source: { table: 'PlayerSummaries' as const, id: 2, turn: 10, createdAt: 10 }, values: {} }];
  const facts = buildNewspaperFacts({
    request: { receiverPlayerID: 0, cutoffTurn: 10, previousCheckTurn: 8, historyFromTurn: 5 },
    players, cities, events: [], comparisons: { players: [], cities: [] },
    history: { fromTurn: 5, baseline: { players: [], cities: [] }, snapshots: { players, cities }, events: [], gaps: [] },
  }, { playerIdentities: { 0: { name: 'France', major: true } } });
  const compiled = await getEditorialExpressions(config);
  const rules = await evaluateTriggerRules({ rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1 });
  const funnel = new Map<string, TemplateFunnel>();
  const candidates = await matchTemplates(rules.developments, config, compiled,
    { facts, constants: scaleEditorialConstants(config.constants, 1) }, undefined, undefined, funnel);
  return { config, rules, funnel, candidates };
}

/** Fill the pages for prepared candidates and return a coverage summarizer for the check. */
async function select({ config, rules, funnel, candidates }: Awaited<ReturnType<typeof prepare>>,
  state: PublicationState = createInitialPublicationState()) {
  const fill = await fillPages({
    candidates, state, config, feedback: computeFeedback(state, config), turn: 10,
    sections: config.pages.filter(page => !page.front),
  });
  const selected = fill.pages.flatMap(page => page.stories);
  /** Summarize the check as if the given candidates reached the page, by default every filled one. */
  const summarize = (status: 'published' | 'skipped', page: Partial<Pick<Parameters<typeof summarizeCheckCoverage>[0], 'printed' | 'mergedInto' | 'roundups'>> = {}) =>
    summarizeCheckCoverage({
      turn: 10, status, audit: rules.audit, funnel, candidates,
      scores: new Map(fill.scores.map(({ id, score }) => [id, score])), outcomes: fill.outcomes,
      printed: new Set(status === 'published' ? selected.map(candidate => candidate.id) : []), mergedInto: new Map(),
      ...page,
    });
  return { config, summarize, candidates, selected };
}

/** Record an article printed in an earlier issue. */
function printedItem(id: string, fingerprint: string, ruleIds: string[] = []): PublishedItemRecord {
  return { id, issueId: 'earlier', turn: 9, tags: ['cities'], seriesKeys: [], templateIds: [], triggerIds: [], ruleIds,
    importance: 50, headline: [{ type: 'text', text: 'Earlier headline' }], evidenceSummary: 'Audit detail', sources: [], fingerprint };
}

describe('newspaper template coverage', () => {
  let base: Awaited<ReturnType<typeof select>>;
  beforeAll(async () => {
    base = await select(await prepare());
  });

  it('should place each template at the furthest stage it failed to pass', () => {
    const { config, summarize } = base;
    const coverage = summarize('published');
    expect(newspaperCoverageProblems(coverage.candidates)).toEqual([]);
    const run = summarizeRunCoverage([coverage], config, new Map([['lead', 'cities-test']]));
    const stages = Object.fromEntries(run.templates.map(entry => [entry.id, entry.stage]));
    expect(stages).toEqual({
      many: 'printed', lead: 'printed', weak: 'passed-over', zero: 'weighted-out', closed: 'weighted-out', blank: 'unprintable', apart: 'not-together', silent: 'not-fired',
    });
    const byId = new Map(run.templates.map(entry => [entry.id, entry]));
    expect(byId.get('lead')).toMatchObject({ desk: 'cities-test', printed: 1, printedTurns: [10] });
    expect(byId.get('many')!.funnel).toMatchObject({ matched: 4, candidates: 4 });
    expect(byId.get('weak')!.desk).toBe('other');
    expect(byId.get('apart')!.funnel.partial).toBe(2);
    expect(byId.get('zero')!.funnel).toMatchObject({ zeroWeight: 2, ineligible: 0 });
    expect(byId.get('closed')!.funnel).toMatchObject({ zeroWeight: 0, ineligible: 2 });
    expect(run).toMatchObject({ checks: 1, published: 1, turns: { from: 10, to: 10 }, uncoveredIssues: 0 });
  });

  it('should compare a passed-over template with the weakest printed story', () => {
    const { config, summarize } = base;
    const coverage = summarize('published');
    const weak = summarizeRunCoverage([coverage], config).templates.find(entry => entry.id === 'weak')!;
    expect(weak.outcomes).toEqual({ outranked: 1 });
    expect(weak).toMatchObject({ scoreTurn: 10, floor: coverage.printedFloor });
    expect(weak.bestScore!).toBeLessThan(weak.floor!);
  });

  it('should report the score and floor of the one check where a template came closest', () => {
    /** One published check where the weak template lost with the given score. */
    const lost = (turn: number, score: number, printedFloor: number): CheckCoverage => ({
      turn, status: 'published', printedFloor, rules: {}, templates: {},
      candidates: [{ id: `weak/${turn}`, template: 'weak', subject: 'city/0', rules: ['first'], importance: 10, score, outcome: 'outranked' }],
    });
    const weak = summarizeRunCoverage([lost(20, 70, 90), lost(25, 10, 40)], base.config).templates.find(entry => entry.id === 'weak')!;
    expect(weak).toMatchObject({ scoreTurn: 20, bestScore: 70, floor: 90 });
  });

  it('should tell stories without a slot apart from those in a skipped check', () => {
    const { summarize, selected } = base;
    const coverage = summarize('published', { printed: new Set(selected.slice(1).map(candidate => candidate.id)) });
    expect(coverage.candidates.find(candidate => candidate.id === selected[0].id)!.outcome).toBe('unplaced');
  });

  it('should credit a roundup to its merge template and its absorbed stories as merged', () => {
    const { config, summarize, candidates, selected } = base;
    const anchor = candidates.find(candidate => candidate.templateIds[0] === 'weak')!;
    const member = selected[1];
    const roundup = { ...anchor, id: 'roundup', mergedCandidateIds: [member.id] };
    const coverage = summarize('published', {
      printed: new Set(selected.filter(candidate => candidate !== member).map(candidate => candidate.id)),
      mergedInto: new Map([[member.id, 'roundup']]), roundups: [{ story: roundup, score: 999 }],
    });
    expect(coverage.candidates.find(candidate => candidate.id === member.id)).toMatchObject({ outcome: 'merged', mergedInto: 'roundup' });
    expect(coverage.candidates.find(candidate => candidate.id === 'roundup')).toMatchObject({ template: 'weak', outcome: 'printed', score: 999 });
    expect(summarizeRunCoverage([coverage], config).templates.find(entry => entry.id === 'weak')!.stage).toBe('printed');
  });

  it('should list the stops of a rule in guard order with how many subjects reached each', () => {
    const { config, summarize } = base;
    const staged = summarizeRunCoverage([summarize('published')], config).rules.find(rule => rule.id === 'staged')!;
    expect(staged.stops.map(({ guard, reached, count }) => ({ guard, reached, count }))).toEqual([
      { guard: 0, reached: 4, count: 1 }, { guard: 1, reached: 3, count: 2 }, { guard: 2, reached: 1, count: 1 },
    ]);
    // Every outcome of one guard counts against the subjects that reached that guard.
    const coverage: CheckCoverage = {
      turn: 10, status: 'skipped', printedFloor: null, templates: {}, candidates: [],
      rules: { staged: { subjects: 10, fired: 0, stops: { 'false:0': 5, 'false:1': 2, 'hidden:1': 1, 'false:2': 2 } } },
    };
    const mixed = summarizeRunCoverage([coverage], config).rules.find(rule => rule.id === 'staged')!;
    expect(mixed.stops.map(({ key, reached }) => [key, reached])).toEqual([['false:0', 10], ['false:1', 5], ['hidden:1', 5], ['false:2', 2]]);
  });

  it('should name the guard that stopped a rule and how many subjects it stopped', () => {
    const { config, summarize } = base;
    const rules = new Map(summarizeRunCoverage([summarize('published')], config).rules.map(rule => [rule.id, rule]));
    expect(rules.get('never')).toMatchObject({ subject: 'city', checks: 1, subjects: 4, fired: 0, firedChecks: 0 });
    expect(rules.get('never')!.stops).toEqual([{ key: 'false:1', kind: 'false', guard: 1, source: 'city.population > 100', reached: 4, count: 4 }]);
    expect(rules.get('large')).toMatchObject({ subjects: 4, fired: 2, stops: [{ kind: 'false', guard: 1, count: 2 }] });
  });

  it('should mark selected stories as unpublished when the check skips', () => {
    const { config, summarize, selected } = base;
    const coverage = summarize('skipped');
    expect(coverage.printedFloor).toBeNull();
    expect(coverage.candidates.filter(candidate => candidate.outcome === 'unpublished')).toHaveLength(selected.length);
    const run = summarizeRunCoverage([coverage], config);
    expect(run.published).toBe(0);
    expect(run.templates.find(entry => entry.id === 'lead')!.stage).toBe('passed-over');
  });

  describe('selection outcomes', () => {
    let coverage: CheckCoverage;
    beforeAll(async () => {
      // An echo of the lead story covers the same development; a faint story on its own rule
      // scores nothing once the rule's earlier article fades in, with no novelty or variety bonus;
      // a roundup with only merged prose has nothing to print on its own.
      const prepared = await prepare({
        defaults: { noveltyBonus: 0, varietyBonus: 0 },
        triggers: [{ id: 'faint', subject: 'city', tier: 'filler', when: 'city.id === 1', adjust: '-100' }],
        templates: [template('echo', ['large']), template('faint', ['faint']), {
          ...template('roundup', ['first'], 1, []),
          merge: { match: 'true', min: 99, variants: [{ ...variant, id: 'combined' }] },
        }],
      });
      // The earlier issue printed every development of the many template.
      const state = createInitialPublicationState();
      state.issues = [{ issueId: 'earlier', turn: 9, designId: 'endless-scroll', items: [
        ...prepared.candidates.filter(candidate => candidate.templateIds[0] === 'many')
          .map(candidate => printedItem(candidate.id, candidate.fingerprint)),
        printedItem('faint-before', 'faint-before', ['faint']),
      ] }];
      coverage = (await select(prepared, state)).summarize('published');
    });

    it.each([
      ['conflict', 'echo'],
      ['printed-before', 'many'],
      ['not-positive', 'faint'],
      ['no-variants', 'roundup'],
    ])('should record %s for the %s template', (outcome, id) => {
      const outcomes = coverage.candidates.filter(candidate => candidate.template === id).map(candidate => candidate.outcome);
      expect(outcomes).toContain(outcome);
    });
  });
});
