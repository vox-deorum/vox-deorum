/** Evaluate catalogue rules on one permission-filtered check and return the next repeat state. */
import { newspaperAccessLevels } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type {
  RuleDevelopment, RuleGroupMatch, RuleScalar, TriggerRepeatState, TriggerRuleAudit,
} from '../../contracts/triggers.js';
import { resolveEditorialSpan, scaleEditorialConstants, type EditorialConstants } from '../config/constants.js';
import type { CompiledTriggerExpressions, TriggerExpressionSlots } from '../config/expressions.js';
import type { EditorialTriggerRule } from '../config/schema.js';
import type { NewspaperFactModel } from '../facts/index.js';
import { stableDraw } from '../shared/determinism.js';
import type { ExpressionBatch, ExpressionResult } from '../shared/expressions.js';
import { uniqueSources } from '../shared/sources.js';
import { canEvaluateRepeat, repeatPolicy } from './repeat.js';
import { listRuleSubjects, ruleSubjectKey } from './subjects.js';

interface EvaluateRulesInput {
  rules: readonly EditorialTriggerRule[];
  compiled: CompiledTriggerExpressions;
  facts: NewspaperFactModel;
  constants: EditorialConstants;
  scaledConstants?: ReturnType<typeof scaleEditorialConstants>;
  speedMultiplier: number;
  repeatState?: TriggerRepeatState;
  /** Check identity used by optional chance draws; omitted callers keep the previous shape. */
  identitySeed?: string;
}

type Group = ExpressionBatch['groups'][number];
type Sources = RuleDevelopment['sources'];
type AuditSubject = TriggerRuleAudit['subjects'][number];
type AuditGroup = TriggerRuleAudit['groups'][number];
type ExpressionAudit = TriggerRuleAudit['subjects'][number]['expressions'][number];
type NamedStep = { slot: number | undefined; field: string; source: string; bind?: string; adjustment?: true; optional?: true };

interface SubjectMatch extends RuleGroupMatch {
  sources: Sources;
}

interface SubjectGroup {
  key: RuleScalar;
  matches: SubjectMatch[];
}

/** Tell replay how much evidence to load beyond the reporting period. */
export function ruleHistoryTurns(
  rules: readonly EditorialTriggerRule[], constants: EditorialConstants, speedMultiplier: number,
): number {
  let longest = resolveEditorialSpan('long', constants, speedMultiplier);
  for (const rule of rules)
    if (rule.enabled !== false && rule.window !== undefined)
      longest = Math.max(longest, resolveEditorialSpan(rule.window, constants, speedMultiplier));
  return longest;
}

/** Map rating fields to compiled steps; literal tiers need no evaluation. */
function ratingSteps(rule: EditorialTriggerRule, slots: TriggerExpressionSlots): NamedStep[] {
  const steps: NamedStep[] = [];
  if (slots.tier !== undefined)
    steps.push({ slot: slots.tier, field: 'tier', source: rule.tier });
  if (rule.urgent !== undefined)
    steps.push({ slot: slots.urgent, field: 'urgent', source: rule.urgent });
  // An unreadable access level leaves the story at its subject's level rather than dropping it.
  if (rule.access !== undefined)
    steps.push({ slot: slots.access, field: 'access', source: rule.access, optional: true });
  const adjustments = typeof rule.adjust === 'string' ? [rule.adjust] : rule.adjust ?? [];
  steps.push(...adjustments.map((source, index) => ({
    slot: slots.adjust[index], field: typeof rule.adjust === 'string' ? 'adjust' : `adjust[${index}]`,
    source, adjustment: true as const,
  })));
  return steps;
}

/** Validate adjustments as finite numbers and evaluate their failures independently. */
function adjustmentSlots(steps: readonly NamedStep[]): number[] {
  return steps.flatMap((step, index) => step.adjustment ? [index] : []);
}

/** List the steps whose failure leaves the development in place. */
function optionalSlots(steps: readonly NamedStep[]): number[] {
  return steps.flatMap((step, index) => step.adjustment || step.optional ? [index] : []);
}

/** Select compiled indices for the authored fields; catalogue and runner must match. */
function indices(steps: readonly NamedStep[]): number[] {
  return steps.map(({ slot, field }) => {
    if (slot === undefined) throw new Error(`Missing compiled expression for "${field}".`);
    return slot;
  });
}
/** Read a scalar runner result that already passed error handling. */
function scalar(result: ExpressionResult | undefined) {
  return result && 'value' in result ? result.value : undefined;
}

/** Reshape only successful evaluations for templates, discarding unavailable placeholders. */
function matchValues(results: readonly ExpressionResult[], steps: readonly NamedStep[]): RuleGroupMatch['values'] {
  return Object.fromEntries(steps.flatMap(({ bind }, index) => {
    const value = scalar(results[index]);
    return bind === undefined || value === undefined ? [] : [[bind, value]];
  }));
}

/** Record the authored expression, result or reason for failure, and permitted source rows. */
function auditSteps(steps: readonly NamedStep[], results: readonly ExpressionResult[]): ExpressionAudit[] {
  return results.flatMap<ExpressionAudit>((result, index) => {
    const { field, source } = steps[index];
    if ('error' in result) {
      if (result.error.unreached) return [];
      return [{
        field, source, error: result.error.message,
        ...(result.error.hidden === undefined ? {} : { hidden: result.error.hidden }),
        ...(result.sources?.length ? { sources: result.sources } : {}),
      }];
    }
    return [{
      field, source,
      ...(result.value === undefined ? {} : { value: result.value }),
      ...(result.sources?.length ? { sources: result.sources } : {}),
    }];
  });
}

/** Build a fresh repeat state, evaluating eligible subjects together before rating grouped matches. */
export async function evaluateTriggerRules({
  rules, compiled, facts, constants, speedMultiplier, repeatState = {},
  scaledConstants = scaleEditorialConstants(constants, speedMultiplier),
  identitySeed = '',
}: EvaluateRulesInput): Promise<{
  developments: RuleDevelopment[]; audit: TriggerRuleAudit[]; repeatState: TriggerRepeatState;
}> {
  const nextState: TriggerRepeatState = { ...repeatState };
  const plans = rules.filter(rule => rule.enabled !== false).map(rule => {
    const slots = compiled.slots.get(rule.id);
    if (!slots) throw new Error(`Missing compiled rule "${rule.id}".`);
    const subjects = listRuleSubjects(rule, facts);
    const conflictBySubject = new Map(subjects.map(subject => [subject.key, subject.conflictKey]));
    const policy = repeatPolicy(rule, constants, speedMultiplier);
    const limit = rule.window === undefined ? facts.previous : Math.max(-1,
      facts.turn - resolveEditorialSpan(rule.window, constants, speedMultiplier));
    const keys = subjects.map(subject => ruleSubjectKey(rule.id, subject.key));
    const allowed = keys.map(key => canEvaluateRepeat(repeatState[key], policy, facts.turn));
    // Ungrouped chance is known before the batch, so a failed draw stops rating and value steps.
    const chanceFailed = subjects.map(subject =>
      rule.group === undefined && rule.chance !== undefined &&
      stableDraw(identitySeed, rule.id, subject.key) >= rule.chance);
    const when = typeof rule.when === 'string' ? [rule.when] : rule.when;
    const guards = when.map((source, index) => ({
      slot: slots.when[index], field: typeof rule.when === 'string' ? 'when' : `when[${index}]`, source,
    }));
    const values = Object.entries(rule.values ?? {}).map(([name, source]) => ({
      slot: slots.values.get(name), field: `values.${name}`, bind: name, source,
    }));
    const rate = ratingSteps(rule, slots);
    const groupValues = Object.entries(rule.group?.values ?? {}).map(([name, source]) => ({
      slot: slots.groupValues.get(name), field: `group.values.${name}`, bind: name, source,
    }));
    const tail = rule.group ? [{ slot: slots.groupBy, field: 'group.by', source: rule.group.by }] : rate;
    const steps: NamedStep[] = [...guards, ...values, ...tail];
    const adjustments = adjustmentSlots(steps);
    const batch: Group = {
      windowFromTurn: limit, expressions: indices(steps),
      subjects: subjects.map(subject => subject.bindings),
      ordered: {
        guardCount: guards.length,
        bind: Object.fromEntries(steps.flatMap((step, index) => step.bind === undefined ? [] : [[index, step.bind]])),
        limits: subjects.map((_, index) => allowed[index] && !chanceFailed[index] ? steps.length : guards.length),
        numeric: adjustments,
        optional: optionalSlots(steps),
      },
    };
    return {
      rule, subjects, conflictBySubject, policy, limit, keys, allowed, chanceFailed,
      guards, values, groupValues, rate, steps, batch, literalTier: slots.literalTier,
    };
  });
  const checks = await compiled.runner.evaluate({ constants: scaledConstants, facts, groups: plans.map(plan => plan.batch) });
  const pending: { batch: Group; complete(results: ExpressionResult[]): void }[] = [];
  const outcomes = plans.map((plan, planIndex) => {
    const { rule, subjects, conflictBySubject, policy, limit, keys, allowed, chanceFailed,
      guards, values, groupValues, rate, steps, literalTier } = plan;
    const developments: RuleDevelopment[] = [];
    const audit: TriggerRuleAudit = {
      rule: rule.id, windowFromTurn: limit, subjectCount: subjects.length, subjects: [], groups: [],
    };
    const partitions = new Map<RuleScalar, SubjectGroup>();

    /** Create one development and remember only subjects that actually contributed to it. */
    function emit(subject: string, memberSubjects: string[], placeholders: RuleDevelopment['values'], sources: Sources,
      rating: readonly ExpressionResult[], record: AuditSubject | AuditGroup, groupKey?: RuleScalar) {
      const tier = literalTier ?? scalar(rating[rate.findIndex(step => step.field === 'tier')]);
      if (typeof tier !== 'string' || !Object.hasOwn(constants.tiers, tier)) {
        const expression = record.expressions.find(step => step.field === 'tier');
        const error = typeof tier === 'string' ? `Unknown editorial tier "${tier}".` : 'Expected an editorial tier name.';
        if (expression) expression.error = error;
        else record.expressions.push({ field: 'tier', source: rule.tier, error });
        record.outcome = 'error';
        return;
      }
      record.tier = tier;
      record.tierBase = constants.tiers[tier];
      record.adjustments = rate.flatMap(({ adjustment, source }, index) => {
        if (!adjustment) return [];
        const result = rating[index];
        if ('error' in result) return [{
          source, points: 0, error: result.error.message,
          ...(result.error.hidden === undefined ? {} : { hidden: result.error.hidden }),
        }];
        return [{ source, points: result.value as number }];
      });
      record.importance = Math.min(100, Math.max(0,
        record.adjustments.reduce((total, { points }) => total + points, record.tierBase)));
      record.urgent = !!scalar(rating[rate.findIndex(step => step.field === 'urgent')]);
      const access = scalar(rating[rate.findIndex(step => step.field === 'access')]);
      record.outcome = 'fired';
      const periodSubject = rule.subject === 'event' || rule.subject === 'incident';
      const fingerprint = JSON.stringify([rule.id, subject, ...(periodSubject ? memberSubjects : [facts.turn])]);
      const seriesKeys = memberSubjects.map(member => ruleSubjectKey(rule.id, member));
      const conflictKeys = memberSubjects.flatMap(member => {
        const key = conflictBySubject.get(member);
        return key === undefined ? [] : [key];
      });
      developments.push({
        id: fingerprint, fingerprint, definitionId: rule.id, subject, seriesKeys,
        ...(conflictKeys.length ? { conflictKeys } : {}),
        period: { from: limit, to: facts.turn }, tier, importance: record.importance,
        urgent: record.urgent, tags: [...rule.tags],
        ...(newspaperAccessLevels.find(level => level === access) ? { access: access as RuleDevelopment['access'] } : {}),
        values: placeholders, sources,
      });
      if (!periodSubject)
        for (const key of seriesKeys) nextState[key] = {
          lastTurn: facts.turn, armed: false,
          ...(typeof policy === 'object' && groupKey !== undefined ? { groupKey } : {}),
        };
    }

    for (const [index, subject] of subjects.entries()) {
      const results = checks[planIndex][index];
      const expressions = auditSteps(steps, results);
      const sources = uniqueSources([
        ...(subject.sources ?? []), ...expressions.flatMap(expression => expression.sources ?? []),
      ]);
      const record: AuditSubject = { subject: subject.key, outcome: 'matched', expressions, sources };
      audit.subjects.push(record);
      const previous = repeatState[keys[index]];
      if (previous) record.repeat = previous;
      const guardFailure = results.slice(0, guards.length).findIndex(result => !scalar(result));
      if (guardFailure >= 0) {
        const result = results[guardFailure];
        record.failedWhen = guardFailure;
        record.outcome = 'error' in result ? result.error.hidden ? 'hidden' : 'error' : 'false';
        if (record.outcome === 'false' && (policy === 'rearm' || typeof policy === 'object') && previous)
          nextState[keys[index]] = record.repeat = { ...previous, armed: true };
        continue;
      }
      if (!allowed[index]) {
        record.outcome = 'repeat';
        continue;
      }
      if (chanceFailed[index]) {
        record.outcome = 'chance';
        continue;
      }
      const failure = results.find((result, offset) => 'error' in result && !steps[offset].adjustment && !steps[offset].optional);
      if (failure && 'error' in failure) {
        record.outcome = failure.error.hidden ? 'hidden' : 'error';
        continue;
      }
      const placeholders = matchValues(results.slice(guards.length), values);
      // Dated subjects carry their own date; an authored value may select a different observation.
      if (subject.observedTurn !== undefined && rule.values?.observedTurn === undefined)
        placeholders.observedTurn = subject.observedTurn;
      const tail = results.slice(guards.length + values.length);
      if (!rule.group) {
        emit(subject.key, [subject.key], placeholders, sources, tail, record);
        if (nextState[keys[index]]) record.repeat = nextState[keys[index]];
        continue;
      }
      const key = scalar(tail[0]);
      if (key === undefined) {
        record.outcome = 'error';
        expressions[expressions.length - 1].error = 'Expected a grouping key.';
        continue;
      }
      if (typeof policy === 'object' && previous && !previous.armed &&
          (previous.groupKey === undefined || previous.groupKey === key)) {
        record.outcome = 'repeat';
        continue;
      }
      let partition = partitions.get(key);
      if (!partition) {
        partition = { key, matches: [] };
        partitions.set(key, partition);
      }
      partition.matches.push({ subject: subject.key, values: placeholders, sources });
    }

    for (const { key, matches } of partitions.values()) {
      const subject = `group/${rule.subject}/${JSON.stringify(key)}`;
      const entries: RuleGroupMatch[] = matches.map(({ subject, values: matchValues }) => ({ subject, values: matchValues }));
      const record: AuditGroup = {
        subject, key, matches: entries, outcome: 'too-small', expressions: [],
        sources: uniqueSources(matches.flatMap(match => match.sources)),
      };
      audit.groups.push(record);
      if (matches.length < (rule.group?.min ?? 2)) continue;
      // A grouped chance draw happens once per group, before rating or repeat memory.
      if (rule.chance !== undefined &&
          stableDraw(identitySeed, rule.id, subject) >= rule.chance) {
        record.outcome = 'chance';
        continue;
      }
      const shared = Object.fromEntries(Object.entries(entries[0].values).filter(([name, value]) =>
        entries.every(({ values }) => Object.hasOwn(values, name) && values[name] === value)
      ));
      const placeholders = { ...shared, matches: entries, count: matches.length, key };
      // Group values run first so the rating can read them.
      const groupSteps: NamedStep[] = [...groupValues, ...rate];
      /** Combine both evaluation phases' evidence before emitting the group. */
      const complete = (results: ExpressionResult[]) => {
        record.expressions = auditSteps(groupSteps, results);
        record.sources = uniqueSources([
          ...record.sources, ...record.expressions.flatMap(expression => expression.sources ?? []),
        ]);
        const error = results.find((result, offset) =>
          'error' in result && !groupSteps[offset].adjustment && !groupSteps[offset].optional);
        if (error && 'error' in error) {
          record.outcome = error.error.hidden ? 'hidden' : 'error';
          return;
        }
        const summary = matchValues(results.slice(0, groupValues.length), groupValues);
        emit(subject, entries.map(entry => entry.subject), { ...placeholders, ...summary }, record.sources,
          results.slice(groupValues.length), record, key);
      };
      if (groupSteps.length) pending.push({
        batch: {
          windowFromTurn: limit, expressions: indices(groupSteps), subjects: [placeholders],
          ordered: {
            guardCount: 0, numeric: adjustmentSlots(groupSteps), optional: optionalSlots(groupSteps),
            bind: Object.fromEntries(groupValues.map((step, index) => [index, step.bind])),
          },
        },
        complete,
      });
      else complete([]);
    }
    return { audit, developments };
  });
  if (pending.length) {
    const ratings = await compiled.runner.evaluate({ constants: scaledConstants, facts, groups: pending.map(task => task.batch) });
    pending.forEach(({ complete }, index) => complete(ratings[index][0]));
  }
  return {
    audit: outcomes.map(outcome => outcome.audit),
    developments: outcomes.flatMap(outcome => outcome.developments),
    repeatState: nextState,
  };
}
