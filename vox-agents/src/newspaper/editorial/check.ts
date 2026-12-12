/** Editorial dispatch and validation boundary; orchestration owns atomic persistence. */
import type { NewspaperEvidence, NewspaperSourceReference } from '../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { IssueDocument, IssueReceiver } from '../contracts/issue.js';
import type {
  PublicationState,
  EditorialDecisionRecord,
  PublishedItemRecord,
} from '../contracts/publication.js';
import type { TemplateFunnel } from '../contracts/coverage.js';
import type { EditorialConfig } from './config/schema.js';
import { summarizeCheckCoverage } from './coverage.js';
import type {
  CompiledTriggerExpressions,
  EditorialTerm,
  EditorialTerms,
} from './config/expressions.js';
import { getEditorialExpressions } from './config/load.js';
import { scaleEditorialConstants } from './config/constants.js';
import { resolveCivicVocabulary } from './facts/civic-terms.js';
import { addDiplomacyFacts, addPressFacts, type NewspaperFactModel } from './facts/index.js';
import { evaluateTriggerRules, ruleHistoryTurns } from './rules/evaluate.js';
import { buildPress } from './rules/press.js';
import { computeFeedback } from './selection/feedback.js';
import { fillPages, publishedFingerprints } from './selection/fill.js';
import { createStoryMerger } from './selection/merge.js';
import { advanceSeries, decaySeries } from './selection/series.js';
import { matchTemplates, type EditorialCandidate } from './selection/templates.js';
import { applyStylePreferences } from './selection/styles.js';
import type { EditorialContext } from './shared/context.js';
import type { ExpressionBatch } from './shared/expressions.js';
import { recordChoiceError, type ChoiceExpressionErrors } from './shared/eligibility.js';
import { configurationHash, createProseDraw } from './shared/determinism.js';
import { summarizeSources, uniqueSources } from './shared/sources.js';
import { developmentObservationTurns, presentIssue } from './presentation/issue.js';
import { evaluatePresentation, fittingFrontLayouts, prepareFrontLayouts } from './presentation/eligibility.js';
import { frontBriefCount, planPage } from './presentation/page-plan.js';
import { selectMastheadRule } from './presentation/masthead-rules.js';
import { validateEditorialIssue } from './presentation/validation.js';
import { inferWarAndPeace } from './diplomacy/war-peace.js';

export interface EditorialCheckInput {
  campaignId: string;
  timelineId: string;
  receiver: IssueReceiver;
  evidence: NewspaperEvidence;
  facts: NewspaperFactModel;
  speedMultiplier: number;
  state: PublicationState;
  config: EditorialConfig;
  configurationId?: string;
  context?: EditorialContext;
}
export type EditorialCheckResult =
  | {
      status: 'published';
      issue: IssueDocument;
      state: PublicationState;
      decision: EditorialDecisionRecord;
    }
  | {
      status: 'skipped';
      reason: string;
      state: PublicationState;
      decision: EditorialDecisionRecord;
    };

const configurationCache = new WeakMap<EditorialConfig, { snapshot: EditorialConfig; hash: string }>();

/** Keep a detached snapshot and hash for each loaded catalogue. A config object must not be changed in place after its first check. */
function cachedConfiguration(config: EditorialConfig) {
  let entry = configurationCache.get(config);
  if (!entry) {
    entry = { snapshot: structuredClone(config), hash: configurationHash(config) };
    configurationCache.set(config, entry);
  }
  return entry;
}

/** Evaluate configured terms once per check and keep only printable values with their evidence. */
export async function evaluateEditorialTerms(
  compiled: CompiledTriggerExpressions,
  batch: Pick<ExpressionBatch, 'facts' | 'constants'>,
  choiceErrors?: ChoiceExpressionErrors
): Promise<EditorialTerms> {
  const entries = [...compiled.terms.entries()];
  if (!entries.length) return new Map();
  const [[results]] = await compiled.runner.evaluate({
    ...batch,
    groups: [{ expressions: entries.map(([, slot]) => slot), subjects: [{}] }],
  });
  const terms = new Map<string, EditorialTerm>();
  entries.forEach(([name, slot], index) => {
    const result = results[index];
    if ('error' in result) {
      recordChoiceError(result, slot, choiceErrors);
      return;
    }
    const value = result.value;
    if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isFinite(value))) return;
    terms.set(name, { value, sources: result.sources ?? [] });
  });
  return terms;
}

/** Run one immutable, deterministic check and return its complete transactional checkpoint. */
export async function runEditorialCheck(input: EditorialCheckInput): Promise<EditorialCheckResult> {
  const { config, evidence, facts } = input;
  const turn = evidence.request.cutoffTurn;
  if (evidence.request.receiverPlayerID !== input.receiver.playerId)
    throw new Error('Evidence and receiver do not match.');
  if (facts.turn !== turn || facts.previous !== evidence.request.previousCheckTurn ||
      facts.receiverId !== input.receiver.playerId)
    throw new Error('Facts must use the same cutoff, reporting period and receiver as the evidence.');
  if (
    [
      ...evidence.players,
      ...evidence.cities,
      ...evidence.comparisons.players,
      ...evidence.comparisons.cities,
      ...evidence.events,
      ...(evidence.history?.baseline.players ?? []),
      ...(evidence.history?.baseline.cities ?? []),
      ...(evidence.history?.snapshots.players ?? []),
      ...(evidence.history?.snapshots.cities ?? []),
      ...(evidence.history?.events ?? []),
      ...(evidence.diplomacy?.baseline ?? []),
      ...(evidence.diplomacy?.history ?? []),
      ...(evidence.diplomacy?.gaps ?? []),
      ...(evidence.tacticalZones ?? []),
      ...(evidence.tacticalZones ?? []).flatMap(zone => zone.previousPosture ? [zone.previousPosture] : []),
      ...(evidence.tacticalPostureChanges ?? []),
      ...(evidence.tacticalPostureChanges ?? []).map(change => change.previousPosture),
      ...(evidence.culturalInfluence?.baseline ? [evidence.culturalInfluence.baseline] : []),
      ...(evidence.culturalInfluence?.observations ?? []),
      ...(evidence.congress?.baseline ? [evidence.congress.baseline] : []),
      ...(evidence.congress?.observations ?? []),
    ].some((record) => record.source.turn > turn)
  )
    throw new Error('Evidence includes observations after the cutoff.');
  if (input.state.lastCheckTurn !== null && turn <= input.state.lastCheckTurn)
    throw new Error('The editorial cutoff must follow the last completed check.');
  if (
    input.state.reportingThroughTurn !== null &&
    evidence.request.previousCheckTurn !== input.state.reportingThroughTurn
  )
    throw new Error('Evidence must start at the open reporting window.');
  const scope = `${encodeURIComponent(input.campaignId)}/${encodeURIComponent(input.timelineId)}/receiver/${input.receiver.playerId}`;
  const checkId = `${scope}/check/${turn}`;
  const identitySeed = `${encodeURIComponent(input.campaignId)}/receiver/${input.receiver.playerId}/${turn}`;
  const state: PublicationState = {
    ...input.state,
    lastCheckTurn: turn,
    series: decaySeries(input.state.series, turn, config.defaults.decayPerTurn),
    issues: [...input.state.issues],
    votes: { ...input.state.votes },
    preferences: { ...input.state.preferences },
  };
  const feedback = computeFeedback(state, config);
  const diplomacy = inferWarAndPeace(evidence, {
    ...input.context,
    standardTurnsPerGameTurn: 1 / input.speedMultiplier,
  }, input.state.diplomacy, ruleHistoryTurns(config.triggers, config.constants, input.speedMultiplier));
  const compiled = await getEditorialExpressions(config);
  const choiceErrors: ChoiceExpressionErrors = new Map();
  const batch = {
    facts: addPressFacts(addDiplomacyFacts(facts, diplomacy), buildPress(input.state)),
    constants: scaleEditorialConstants(config.constants, input.speedMultiplier),
  };
  const rules = await evaluateTriggerRules({
    rules: config.triggers,
    compiled,
    facts: batch.facts,
    constants: config.constants,
    scaledConstants: batch.constants,
    speedMultiplier: input.speedMultiplier,
    repeatState: input.state.triggerRepeats,
    identitySeed,
  });
  const terms = new Map(await evaluateEditorialTerms(compiled, batch, choiceErrors));
  if (config.civicTerms)
    for (const [slot, term] of resolveCivicVocabulary(
      facts.players[input.receiver.playerId]?.current,
      config.civicTerms
    ))
      terms.set(`civic.${slot}`, term);
  const triggers = rules.developments;
  const funnel = new Map<string, TemplateFunnel>();
  const candidates = (await matchTemplates(triggers, config, compiled, batch, choiceErrors, terms, funnel)).map((candidate) => ({
    ...candidate,
    seriesKeys: candidate.seriesKeys.map((key) => `${scope}/${key}`),
  }));
  const weights = await evaluatePresentation(config, compiled, batch, choiceErrors);
  const selection = await fillPages({
    candidates, state, config, feedback, turn,
    sections: config.pages.filter(page => !page.front && (weights.get(page) ?? 0) > 0),
    merge: createStoryMerger(candidates, config, compiled, batch, choiceErrors, publishedFingerprints(state), terms),
  });
  const front = selection.pages[0].stories;
  const originalScores = new Map(selection.scores.map(({ id, score }) => [id, score]));
  const { snapshot, hash } = cachedConfiguration(config);
  const decision: EditorialDecisionRecord = {
    checkId,
    cutoffTurn: turn,
    configurationId: input.configurationId ?? hash,
    configurationSnapshot: snapshot,
    seed: identitySeed,
    editor: 'heuristic',
    ...(state.preferences.llmEnabled
      ? { fallbackReason: 'LLM editor is unavailable; used authored heuristic editing.' }
      : {}),
    status: 'skipped',
    candidateScores: selection.scores,
    selectedVariants: {},
    designId: null,
    layouts: {},
    evidence: uniqueSources(selection.pages.flatMap(({ stories }) => stories.flatMap((candidate) => candidate.sources))),
    feedback,
    diplomacyInference: diplomacy.audit,
    triggerAudit: rules.audit,
    evidenceRequest: { ...evidence.request },
  };
  /** Archive choice failures only when authoring diagnostics exist. */
  const recordChoiceErrors = () => {
    const errors = [...choiceErrors.values()];
    if (errors.length) decision.choiceErrors = errors;
  };
  /** Commit observed resets and spend repeats only for series that actually printed. */
  const commitRepeats = (published: readonly PublishedItemRecord[]) => {
    const printed = new Set(published.flatMap(item => item.seriesKeys.map(key => key.slice(scope.length + 1))));
    state.triggerRepeats = { ...input.state.triggerRepeats };
    for (const [key, current] of Object.entries(rules.repeatState))
      if (current.armed || printed.has(key)) state.triggerRepeats[key] = current;
  };
  /** Reward each missed template once and clear all templates credited in the final issue. */
  const commitTemplateBonuses = (published: readonly PublishedItemRecord[]) => {
    const bonuses = new Map(Object.entries(input.state.templateBonuses));
    for (const template of selection.competingTemplates) bonuses.set(template, (bonuses.get(template) ?? 0) + 1);
    for (const item of published) for (const template of item.templateIds) bonuses.delete(template);
    state.templateBonuses = Object.fromEntries(bonuses);
  };
  /** Record where every template stopped in this check, given the candidates that reached the page. */
  const recordCoverage = (
    printed: ReadonlySet<string>, mergedInto: ReadonlyMap<string, string>,
    roundups: { story: EditorialCandidate; score: number }[] = [],
  ) => {
    decision.coverage = summarizeCheckCoverage({
      turn, status: decision.status, reason: decision.reason, audit: rules.audit, funnel, candidates,
      scores: originalScores, outcomes: selection.outcomes, printed, mergedInto, roundups,
    });
  };
  /** Leave matches and diplomacy available for the next check. */
  const skip = (reason: string): EditorialCheckResult => {
    commitRepeats([]);
    commitTemplateBonuses([]);
    decision.reason = reason;
    recordChoiceErrors();
    recordCoverage(new Set(), new Map());
    return { status: 'skipped', reason: decision.reason, state, decision };
  };
  const plan = planPage(front, true);
  if (!selection.frontComplete)
    return skip(`Only ${front.length} ready articles fit the front page, which needs ${frontBriefCount} briefs${plan.leadId ? ' and a lead' : ''}.`);
  const fittingFronts = fittingFrontLayouts(prepareFrontLayouts(config, weights, terms), plan.breaking);
  let styleSources = new Map<string, NewspaperSourceReference[]>();
  const presentation = await presentIssue({
    checkId,
    issueId: `${scope}/issue/${turn}`,
    campaignId: input.campaignId,
    timelineId: input.timelineId,
    receiver: input.receiver,
    turn,
    observationTurns: developmentObservationTurns(triggers, batch.facts),
    pages: selection.pages,
    state,
    config,
    weights,
    proseRandom: createProseDraw(identitySeed, config),
    fittingFronts,
    prepareProse: async (candidates) => {
      const { selected, sources } = await applyStylePreferences(candidates, compiled, batch, choiceErrors);
      styleSources = sources;
      return selected;
    },
    recordDesignSelection: (audit) => { decision.designSelection = audit; },
    terms,
    selectMasthead: (design) => selectMastheadRule({
      campaignId: input.campaignId,
      receiverPlayerId: input.receiver.playerId,
      design,
      rules: config.mastheadRules ?? [],
      compiled,
      batch,
      choiceErrors,
      terms,
    }),
  });
  if (!presentation)
    return skip(`No eligible ${plan.breaking ? 'breaking' : 'regular'} front layout for ${front.length} ready articles.`);
  const issue = validateEditorialIssue(presentation, config, weights);
  const records: PublishedItemRecord[] = issue.items.map((item) => {
    const candidate = presentation.itemCandidates.get(item.id)!;
    return {
      id: item.id,
      issueId: issue.issueId,
      turn,
      tags: item.tags,
      seriesKeys: item.seriesKeys,
      templateIds: candidate.templateIds,
      variantId: presentation.variants[item.id],
      triggerIds: candidate.triggerIds,
      ruleIds: candidate.ruleIds,
      ...(candidate.ruleSubjects ? { ruleSubjects: candidate.ruleSubjects } : {}),
      subject: candidate.subject,
      importance: candidate.importance,
      headline: item.headline,
      evidenceSummary: summarizeSources(candidate.sources),
      sources: candidate.sources,
      fingerprint: candidate.fingerprint,
      ...(candidate.coveredFingerprints ? { coveredFingerprints: candidate.coveredFingerprints } : {}),
      accessLevel: candidate.presentation?.level ?? 'exact',
      rumorWrapper: candidate.presentation?.wrap === true,
    };
  });
  state.reportingThroughTurn = turn;
  state.diplomacy = diplomacy.memory;
  commitRepeats(records);
  commitTemplateBonuses(records);
  state.series = advanceSeries(state.series, records, turn);
  state.issues.push({ issueId: issue.issueId, turn, items: records, designId: issue.publication.designId });
  decision.status = 'published';
  const displayedCandidates = new Set<string>();
  const mergedInto = new Map<string, string>();
  const roundups: { story: EditorialCandidate; score: number }[] = [];
  for (const candidate of presentation.itemCandidates.values()) {
    displayedCandidates.add(candidate.id);
    if (!candidate.mergedCandidateIds) continue;
    for (const id of candidate.mergedCandidateIds) mergedInto.set(id, candidate.id);
    // The merge is a presentation choice, so its audit score reports the strongest original.
    const score = Math.max(...candidate.mergedCandidateIds.map(id => originalScores.get(id)!));
    decision.candidateScores.push({ id: candidate.id, score, selected: true });
    roundups.push({ story: candidate, score });
  }
  decision.candidateScores = decision.candidateScores.map((entry) => {
    const replacement = mergedInto.get(entry.id);
    return { ...entry, selected: displayedCandidates.has(entry.id), ...(replacement ? { mergedInto: replacement } : {}) };
  });
  decision.evidence = uniqueSources([
    ...records.flatMap((item) => item.sources),
    ...presentation.mastheadSources,
    ...[...styleSources.values()].flat(),
  ]);
  decision.selectedVariants = presentation.variants;
  decision.variantDraws = presentation.variantDraws;
  decision.selectedStyles = presentation.styles;
  decision.designId = issue.publication.designId;
  if (presentation.mastheadRuleId !== undefined) decision.mastheadRuleId = presentation.mastheadRuleId;
  decision.layouts = presentation.layouts;
  recordChoiceErrors();
  recordCoverage(displayedCandidates, mergedInto, roundups);
  return { status: 'published', issue, state, decision };
}
