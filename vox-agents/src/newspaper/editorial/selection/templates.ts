/** Match templates against developments with a common visible subject and reporting period. */
import type { NewspaperSourceReference } from '../../../../../mcp-server/dist/newspaper/evidence.js';
import { linkTargetSchema } from '../../contracts/issue.js';
import type { RuleDevelopment, RuleScalar } from '../../contracts/triggers.js';
import type { TemplateFunnel } from '../../contracts/coverage.js';
import type { CompiledEditorialExpressions, EditorialTerms } from '../config/expressions.js';
import type { EditorialCivicTerms } from '../config/civic-terms.js';
import type { EditorialConfig, EditorialTemplate, AuthoredVariant } from '../config/schema.js';
import { storyIdentity, storySubject } from '../facts/story.js';
import { evaluateChoices } from '../shared/eligibility.js';
import type { ExpressionBatch, ExpressionBindings, ExpressionCheckBudget } from '../shared/expressions.js';
import { uniqueSources } from '../shared/sources.js';

type TemplateValues = Record<string, RuleScalar>;
type Period = RuleDevelopment['period'];
type BatchFacts = Pick<ExpressionBatch, 'constants' | 'facts'>;
/** A placeholder's printed unit. */
export type PlaceholderUnit = { kind: 'turn' } | { kind: 'population' }
  | { kind: 'unit'; singular: string; plural?: string };

/** Built-in unit patterns keyed by placeholder name; `*` matches any text. */
const unitPatterns: Readonly<Record<string, string>> = {
  '*happiness*': 'percent',
  '*weariness*': 'percent',
  '*percentage': 'percent',
  '*points*': 'point|points',
  '*turns*': 'turn|turns',
  '*distance*': 'tile|tiles',
};

/** Compile a case-insensitive placeholder name pattern with `*` wildcards into an anchored matcher. */
function formatPattern(pattern: string): RegExp {
  const source = pattern.split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}$`, 'i');
}

/** Precompiled built-in unit matchers in declaration order. */
const unitMatchers = Object.entries(unitPatterns)
  .map(([pattern, unit]) => ({ pattern: formatPattern(pattern), unit }));

/** Resolve the printed unit for a placeholder name. */
export function placeholderUnit(name: string): PlaceholderUnit | undefined {
  // A turn point is `turn` or a name ending in `Turn`; rates such as goldPerTurn and spans such as turnsLeft are not.
  const last = name.split('.').at(-1) ?? name;
  if (name === 'period.from' || name === 'period.to' || last === 'turn' ||
    (last.endsWith('Turn') && !last.endsWith('PerTurn')))
    return { kind: 'turn' };
  if (last === 'population' || last === 'largestPopulation') return { kind: 'population' };
  const unit = unitMatchers.find((entry) => entry.pattern.test(name))?.unit;
  if (unit === undefined) return undefined;
  const [singular, plural] = unit.split('|');
  return { kind: 'unit', singular, ...(plural === undefined ? {} : { plural }) };
}
export const placeholderPattern = /\{\{([^{}]+)\}\}/g;

/** A complete, evidence-supported authored choice available to an editor. */
export interface EditorialCandidate {
  id: string;
  subject: string;
  period: Period;
  triggerIds: string[];
  /** Trigger definition IDs supporting the candidate, retained for printed-article memory. */
  ruleIds: string[];
  templateIds: string[];
  seriesKeys: string[];
  conflictKeys?: string[];
  tags: string[];
  tier: string;
  importance: number;
  urgent: boolean;
  weight: number;
  variants: AuthoredVariant[];
  variantWeights: Record<string, number>;
  variantSources: Record<string, NewspaperSourceReference[]>;
  /** Placeholders that print names in this template's prose. */
  names?: readonly string[];
  /** Check-local fact bindings used by style rules after the story is selected. */
  variantBindings?: ExpressionBindings;
  /** Visible identity fields available to merged prose. */
  mergeIdentity?: ReturnType<typeof storyIdentity>;
  /** Fingerprints of the anchor and original selections covered by this merged story. */
  coveredFingerprints?: string[];
  /** Original candidate IDs replaced by this merged story. */
  mergedCandidateIds?: string[];
  /** Original rule and subject pairs used by publication memory. */
  ruleSubjects?: { ruleId: string; subject: string }[];
  values: TemplateValues;
  sources: NewspaperSourceReference[];
  fingerprint: string;
}

/** Read the value name from a placeholder, including a plural form such as `count|branch|branches`. */
export function placeholderName(key: string): string {
  const separator = key.indexOf('|');
  return separator === -1 ? key : key.slice(0, separator);
}

/** Print a value with its placeholder unit. */
function formatted(value: RuleScalar, unit: PlaceholderUnit | undefined): string {
  if (unit === undefined) return String(value);
  if (unit.kind === 'turn') return `turn ${value}`;
  if (unit.kind === 'population') {
    if (typeof value !== 'number') return String(value);
    // Civ V's CvCity::getRealPopulation converts city size to thousands of residents.
    const thousands = Math.floor(value ** 2.8);
    return thousands < 1000 ? (thousands * 1000).toLocaleString('en-US')
      : `${Number((thousands / 1000).toFixed(1))} million`;
  }
  const label = unit.plural !== undefined && Math.abs(Number(value)) !== 1 ? unit.plural : unit.singular;
  return `${String(value)} ${label}`;
}

/** Capitalize a printed term, civic word or turn label at the start of a sentence, allowing for surrounding quotes. */
function termSentenceCase(name: string, printed: string, precedingText: string): string {
  if (!(name.startsWith('terms.') || civicPlaceholder(name) || placeholderUnit(name)?.kind === 'turn')) return printed;
  if (!/(?:^|[.!?][\p{Pe}\p{Pf}"']*\s+)[\s\p{Ps}\p{Pi}"']*$/u.test(precedingText)) return printed;
  return printed.replace(/^([\s\p{Ps}\p{Pi}"']*)(\p{L})/u,
    (_match, opening, letter) => opening + letter.toUpperCase());
}

/** Substitute placeholders and units. Pass the preceding prose when rendering display text. */
export function substitute(text: string, values: TemplateValues, precedingText?: string): string {
  let cursor = 0;
  return text.replace(placeholderPattern, (whole, key: string, position: number) => {
    const [name, singular, plural, ...rest] = key.split('|');
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    const unit = value == null ? undefined : placeholderUnit(name);
    let printed = value == null ? whole : formatted(value, unit);
    if (value != null && singular !== undefined && plural !== undefined && !rest.length)
      printed += ` ${Number(value) === 1 ? singular : plural}`;
    if (precedingText !== undefined) {
      precedingText += text.slice(cursor, position);
      if (typeof value === 'string' || unit?.kind === 'turn')
        printed = termSentenceCase(name, printed, precedingText);
      precedingText += printed;
      cursor = position + whole.length;
    }
    return printed;
  });
}

/** Expose resolved terms under the `terms.` prefix used by authored placeholders. */
export function termPlaceholders(terms?: EditorialTerms): Record<string, string | number> {
  return Object.fromEntries([...(terms ?? [])].map(([name, term]) => [`terms.${name}`, term.value]));
}

/** Substitute destination fields using the same authored placeholders as prose. */
function substituteTarget(
  target: AuthoredVariant['links'][number]['target'],
  values: TemplateValues
): Record<string, unknown> {
  return Object.fromEntries(Object.entries(target).map(([key, value]) =>
    [key, typeof value === 'string' ? substitute(value, values) : value]
  ));
}

/** Resolve a validated link for the publication. */
export function resolveLinkTarget(
  target: AuthoredVariant['links'][number]['target'],
  values: TemplateValues
): AuthoredVariant['links'][number]['target'] {
  return linkTargetSchema.parse(substituteTarget(target, values));
}

/** Check that every prose and link placeholder has a visible scalar value. */
export function printable(variant: AuthoredVariant, values: TemplateValues): boolean {
  const augmented = {
    ...values,
    ...Object.fromEntries(variant.links.map((link) => [link.placeholder, substitute(link.label, values)])),
  };
  if (variantText(variant).some((source) => substitute(source, augmented).match(placeholderPattern)))
    return false;
  return variant.links.every((link) => {
    const label = substitute(link.label, values);
    if (!label || label.match(placeholderPattern)) return false;
    const target = linkTargetSchema.safeParse(substituteTarget(link.target, values));
    return target.success && !JSON.stringify(target.data).match(placeholderPattern);
  });
}

/** List the prose fields checked for placeholders and their evidence. */
function variantText({ headline, subheadline, byline, body }: AuthoredVariant): string[] {
  return [headline, subheadline, byline, ...body].filter(value => value !== undefined);
}

/** Require every named rule and intersect their windows, whose lower bounds are exclusive. */
function supportingMatch(ids: readonly string[], rules: ReadonlyMap<string, RuleDevelopment>) {
  const parts: RuleDevelopment[] = [];
  let from = -Infinity;
  let to = Infinity;
  for (const id of ids) {
    const part = rules.get(id);
    if (!part) return undefined;
    from = Math.max(from, part.period.from);
    to = Math.min(to, part.period.to);
    if (from >= to) return undefined;
    parts.push(part);
  }
  return { parts, period: { from, to } };
}

/** Expose the first nonempty value per field as an optional example from a group. */
function groupExamples(matches: readonly { values: TemplateValues }[]): TemplateValues {
  const examples: TemplateValues = Object.create(null);
  for (const match of matches) {
    for (const [name, value] of Object.entries(match.values)) {
      if (value == null || (typeof value === 'string' && value.trim() === '')) continue;
      if (!Object.hasOwn(examples, name)) examples[name] = value;
    }
  }
  return examples;
}

/** Build candidate bindings and printable values without flattening members of a group. */
function templateFacts(
  parts: readonly RuleDevelopment[], period: Period, facts?: BatchFacts['facts'], terms?: EditorialTerms,
  civicTerms?: EditorialCivicTerms
) {
  const subject = storySubject(parts[0].subject, facts);
  const identity = storyIdentity(subject, facts, civicTerms);
  const triggerValues: Record<string, ExpressionBindings> = Object.create(null);
  const values: TemplateValues = Object.create(null);
  const qualified: TemplateValues = Object.create(null);
  const repeated = new Set<string>();
  const groups = [];
  for (const part of parts) {
    const { matches } = part.values;
    const entries = Object.entries(part.values).filter((entry): entry is [string, RuleScalar] => !Array.isArray(entry[1]));
    triggerValues[part.definitionId] = Object.fromEntries(entries);
    for (const [name, value] of entries) {
      qualified[`triggerValues.${part.definitionId}.${name}`] = value;
      if (Object.hasOwn(values, name)) repeated.add(name);
      values[name] = value;
    }
    if (!Array.isArray(matches)) continue;
    const group = {
      key: part.values.key as RuleScalar, count: matches.length,
      matches: matches.map((match) => {
        const member = storySubject(match.subject, facts);
        return {
          subject: match.subject, values: match.values,
          ...(member.ref ? { [member.kind]: member.ref } : {}),
        };
      }),
    };
    groups.push(group);
    Object.assign(triggerValues[part.definitionId], group);
  }
  for (const name of repeated) delete values[name];
  const group = groups.length === 1 ? groups[0] : undefined;
  const example = group && groupExamples(group.matches);
  const bindings: ExpressionBindings = {
    ...values,
    ...(group ? { group, key: group.key, count: group.count, example } : {}),
    ...(subject.ref ? { [subject.kind]: subject.ref } : {}),
    subject: { $kind: 'subject', key: subject.key, kind: subject.kind, ...(subject.ref ? { ref: subject.ref } : {}) },
    period, values, triggerValues,
  };

  // Unqualified names are convenient only when their source is unambiguous.
  const identityValues = Object.fromEntries(Object.entries(identity)
    .filter(([key]) => !repeated.has(key))
    .map(([key, field]) => [key, field.value as RuleScalar]));
  const placeholders: TemplateValues = {
    ...termPlaceholders(terms),
    ...identityValues,
    ...values,
    ...qualified,
    ...Object.fromEntries(Object.entries(identityValues).filter(([key]) => key.includes('.') || key.endsWith('Id'))),
    'subject.key': subject.key, 'subject.kind': subject.kind,
    // The current turn is the inclusive end of every reporting period.
    turn: period.to, 'period.from': period.from, 'period.to': period.to,
    ...(group ? {
      key: group.key, count: group.count,
      'group.key': group.key, 'group.count': group.count,
    } : {}),
    ...(example && Object.fromEntries(Object.entries(example).map(([name, value]) => [`example.${name}`, value]))),
  };
  return { bindings, placeholders, identity };
}

/** List the placeholder names used by one authored text. */
function textPlaceholders(text: string): string[] {
  return [...text.matchAll(placeholderPattern)].map((match) => placeholderName(match[1]));
}

/** Whether a placeholder prints civic vocabulary rather than a legacy term or identity. */
function civicPlaceholder(key: string): boolean {
  return key.startsWith('civic.') || key.includes('.civic.');
}

/** Find source rows for the visible identities actually printed by a variant. */
export function placeholderSources(
  variant: AuthoredVariant,
  choice: Pick<ReturnType<typeof templateFacts>, 'identity' | 'placeholders'>,
  terms?: EditorialTerms
): NewspaperSourceReference[] {
  const proseKeys = new Set(variantText(variant).flatMap(textPlaceholders));
  const used = [
    ...proseKeys,
    ...variant.links.flatMap((link) => {
      const keys = [link.label, ...Object.values(link.target)].flatMap(textPlaceholders);
      // A declared link that never prints still supports a legacy identity or named term.
      return proseKeys.has(link.placeholder) ? keys : keys.filter((key) => !civicPlaceholder(key));
    }),
  ];
  return used.flatMap((key) => {
    if (key.startsWith('terms.')) return terms?.get(key.slice('terms.'.length))?.sources ?? [];
    const field = choice.identity[key];
    return field?.value === choice.placeholders[key] ? field?.sources ?? [] : [];
  });
}

/** Return a template's funnel counters, creating them on first use. */
function funnelFor(funnel: Map<string, TemplateFunnel>, id: string): TemplateFunnel {
  let entry = funnel.get(id);
  if (!entry) {
    entry = { partial: 0, matched: 0, unprintable: 0, ineligible: 0, zeroWeight: 0, noVariants: 0, candidates: 0 };
    funnel.set(id, entry);
  }
  return entry;
}

/**
 * Match trigger alternatives separately, or require all named triggers on the same subject.
 * When `funnel` is given, count how far each template's matches got for coverage diagnostics.
 */
export async function matchTemplates(
  triggers: readonly RuleDevelopment[],
  config: EditorialConfig,
  compiled: CompiledEditorialExpressions,
  batch: BatchFacts,
  budget?: ExpressionCheckBudget,
  terms?: EditorialTerms,
  funnel?: Map<string, TemplateFunnel>
): Promise<EditorialCandidate[]> {
  const retainBindings = compiled.styleRules.length || config.templates.some(template => template.merge);
  const bySubject = new Map<string, Map<string, RuleDevelopment>>();
  for (const part of triggers) {
    const rules = bySubject.get(part.subject) ?? new Map<string, RuleDevelopment>();
    bySubject.set(part.subject, rules);
    rules.set(part.definitionId, part);
  }
  const plans = [];
  for (const template of config.templates) {
    if (template.mode === 'llmOnly') continue;
    const prepared = compiled.templates.get(template.id)!;
    const triggerLists = template.triggerMatch === 'any' ? template.triggers.map(id => [id]) : [template.triggers];
    for (const rules of bySubject.values()) {
      for (const ids of triggerLists) {
        const match = supportingMatch(ids, rules);
        if (!match) {
          if (funnel && ids.some((id) => rules.has(id))) funnelFor(funnel, template.id).partial++;
          continue;
        }
        if (funnel) funnelFor(funnel, template.id).matched++;
        const choice = templateFacts(match.parts, match.period, batch.facts, terms, config.civicTerms);
        const variants = template.variants.filter((variant) => printable(variant, choice.placeholders));
        if (variants.length || template.merge) plans.push({ template, prepared, ...match, choice, variants });
        else if (funnel) funnelFor(funnel, template.id).unprintable++;
      }
    }
  }
  const templateWeights = await evaluateChoices(compiled.runner, batch, plans.map((plan) => ({
    choice: plan.prepared, bindings: plan.choice.bindings, windowFromTurn: plan.period.from,
  })), budget);
  const active = plans.flatMap((plan, index) => {
    if (templateWeights[index].weight > 0) return [{ ...plan, rating: templateWeights[index] }];
    if (funnel) funnelFor(funnel, plan.template.id)[templateWeights[index].ineligible ? 'ineligible' : 'zeroWeight']++;
    return [];
  });
  const variantWeights = await evaluateChoices(compiled.runner, batch, active.flatMap((plan) =>
    plan.variants.map((variant) => ({
      choice: plan.prepared.variants.get(variant.id)!,
      bindings: plan.choice.bindings, windowFromTurn: plan.period.from,
    }))
  ), budget);
  let offset = 0;
  return active.flatMap(({ template, parts, period, choice, variants, rating }) => {
    const weights: Record<string, number> = Object.create(null);
    const sources: EditorialCandidate['variantSources'] = Object.create(null);
    const eligible = variants.filter((variant) => {
      const result = variantWeights[offset++];
      if (result.weight <= 0) return false;
      weights[variant.id] = result.weight;
      sources[variant.id] = uniqueSources([...result.sources, ...placeholderSources(variant, choice, terms)]);
      return true;
    });
    if (!eligible.length && !template.merge) {
      if (funnel) funnelFor(funnel, template.id).noVariants++;
      return [];
    }
    if (funnel) funnelFor(funnel, template.id).candidates++;
    return [candidate(
      template, parts, period, choice.placeholders, rating, eligible, weights, sources,
      retainBindings ? choice.bindings : undefined,
      template.merge ? choice.identity : undefined,
    )];
  });
}

/** Join the supporting developments while preserving their conflict and continuing-series keys. */
function candidate(
  template: EditorialTemplate, parts: readonly RuleDevelopment[], period: Period, values: TemplateValues,
  rating: { weight: number; sources: NewspaperSourceReference[] }, variants: AuthoredVariant[],
  variantWeights: EditorialCandidate['variantWeights'], variantSources: EditorialCandidate['variantSources'],
  variantBindings?: ExpressionBindings,
  mergeIdentity?: EditorialCandidate['mergeIdentity'],
): EditorialCandidate {
  const strongest = parts.reduce((best, part) => part.importance > best.importance ? part : best);
  return {
    id: `${template.id}/${parts.map((part) => part.id).join('+')}`,
    subject: parts[0].subject,
    period,
    triggerIds: parts.map((part) => part.id),
    ruleIds: [...new Set(parts.map((part) => part.definitionId))],
    templateIds: [template.id],
    seriesKeys: [...new Set(parts.flatMap((part) => part.seriesKeys))],
    conflictKeys: [...new Set(parts.flatMap((part) => part.conflictKeys ?? []))],
    tags: [...new Set([...template.tags, ...parts.flatMap((part) => part.tags)])],
    tier: strongest.tier,
    importance: strongest.importance,
    urgent: parts.some((part) => part.urgent),
    weight: rating.weight,
    variants, variantWeights, variantSources, values,
    ...(template.names === undefined ? {} : { names: template.names }),
    ...(variantBindings === undefined ? {} : { variantBindings }),
    ...(mergeIdentity === undefined ? {} : { mergeIdentity }),
    sources: uniqueSources([...parts.flatMap((part) => part.sources), ...rating.sources]),
    fingerprint: parts.map((part) => part.fingerprint).sort().join('+'),
  };
}
