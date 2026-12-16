/** Validate authored constants and resolve game-speed-dependent expression bindings. */
import { parse } from 'acorn';
import { z } from 'zod';
import { editorialShortcutSubjects } from '../shared/expressions.js';

const reservedValueNames = new Set([
  ...editorialShortcutSubjects, 'world', 'self', 'cities', 'players', 'events', 'eventsOf', 'findEvent', 'unitReportBucket', 'pairs', 'incidents',
  'turn', 'game', 'activeResolution', 'held', 'crossed', 'dropped', 'pct', 'changed', 'majorsWith', 'key', 'matches',
  'press', 'printed', 'story', 'access', 'nameOf',
  'values', 'triggerValues', 'group', 'example', 'subject', 'period', '$kind',
  'cityId', 'playerId', 'pairId', 'eventId', 'incidentId', 'ownerId',
  'globalThis', 'undefined', 'Infinity', 'NaN', '__proto__', 'constructor',
  'Object', 'Function', 'Boolean', 'Symbol', 'Number', 'BigInt', 'String', 'Array', 'RegExp',
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError',
  'AggregateError', 'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry',
  'Math', 'JSON', 'Reflect', 'Proxy', 'Iterator', 'Date', 'Promise', 'parseInt', 'parseFloat',
  'isFinite', 'isNaN', 'encodeURI', 'encodeURIComponent', 'decodeURI', 'decodeURIComponent', 'escape', 'unescape',
]);

/** Identifier names must be usable as unescaped bindings in strict JavaScript. */
function isBindingName(name: string): boolean {
  if (!/^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(name)) return false;
  try {
    parse(`"use strict"; let ${name};`, { ecmaVersion: 'latest' });
    return true;
  } catch {
    return false;
  }
}

const identifierSchema = z.string().refine(isBindingName, 'Expected a JavaScript identifier.');
const constantNameSchema = identifierSchema.refine(
  name => !reservedValueNames.has(name) && name !== 'distance' && name !== 'count',
  'Name collides with an expression binding.',
);
/** The documented distance and count values are local to a rule and may reuse those names. */
export const editorialValueNameSchema = identifierSchema.refine(
  name => !reservedValueNames.has(name), 'Name collides with an expression binding.',
);
const shortcutNameSchema = identifierSchema.refine(name => !['knows', 'get', 'relations', 'toJSON'].includes(name), 'Name is reserved by the fact view.');
const spanSchema = z.number().positive();
const shortcutGroupSchema = z.record(shortcutNameSchema, z.string().refine(source => source.trim().length > 0, 'Expected an expression.'));
const termGroupSchema = z.record(
  constantNameSchema, z.string().refine(source => source.trim().length > 0, 'Expected an expression.')
);

export const editorialConstantGroups = ['distances', 'spans', 'sizes', 'shares', 'types', 'tiers', 'weights'] as const;

/**
 * Score adjustments for how the receiver knows a subject, keyed by access source. Diplomats and spies earn one
 * more point per `diplomatPoints` or `spyPoints` network points, up to their caps.
 */
export const editorialAccessScoresSchema = z.strictObject({
  party: z.number().finite(),
  public: z.number().finite(),
  met: z.number().finite(),
  embassy: z.number().finite(),
  friendship: z.number().finite(),
  researchAgreement: z.number().finite(),
  defensivePact: z.number().finite(),
  diplomatPoints: z.number().positive(),
  diplomatMax: z.number().finite(),
  unrevealed: z.number().finite(),
  revealed: z.number().finite(),
  tradeRoute: z.number().finite(),
  sight: z.number().finite(),
  spy: z.number().finite(),
  spyPoints: z.number().positive(),
  spyMax: z.number().finite(),
  unmet: z.number().finite(),
});
export type EditorialAccessScores = z.infer<typeof editorialAccessScoresSchema>;

/** Coarse words by ascending upper bound; the last entry, without a bound, covers everything above. */
const coarseBucketsSchema = z.array(z.strictObject({
  upTo: z.number().finite().optional(),
  word: z.string().trim().min(1),
})).min(1).refine(buckets => buckets.every((bucket, index) => (bucket.upTo === undefined) === (index === buckets.length - 1)),
  'Give every bucket but the last an upper bound.')
  .refine(buckets => buckets.every((bucket, index) => index === 0 || bucket.upTo === undefined ||
    bucket.upTo > buckets[index - 1].upTo!), 'List bucket bounds in increasing order.');

/** Words that replace numbers in coarse and rumor stories. */
export const editorialCoarseWordsSchema = z.strictObject({
  numbers: coarseBucketsSchema,
  population: coarseBucketsSchema,
  percentages: coarseBucketsSchema,
});
export type EditorialCoarseWords = z.infer<typeof editorialCoarseWordsSchema>;

/** Authoring format and serialized replay format. Spans are always stored in Standard turns. */
export const editorialConstantsSchema = z.strictObject({
  distances: z.record(constantNameSchema, z.number().int().nonnegative()),
  spans: z.record(constantNameSchema, spanSchema).and(z.object({ long: spanSchema })),
  sizes: z.record(constantNameSchema, z.number().int().nonnegative()),
  shares: z.record(constantNameSchema, z.number().min(0).max(1)),
  types: z.record(constantNameSchema, z.array(z.string().min(1))),
  tiers: z.record(constantNameSchema, z.number().finite()),
  weights: z.record(constantNameSchema, z.number().finite()).default({}),
  stakes: z.partialRecord(z.enum(editorialShortcutSubjects), shortcutGroupSchema),
  shortcuts: z.partialRecord(z.enum(editorialShortcutSubjects), shortcutGroupSchema),
  terms: termGroupSchema.optional(),
  access: editorialAccessScoresSchema.optional(),
  coarse: editorialCoarseWordsSchema.optional(),
}).superRefine((constants, ctx) => {
  const seen = new Set<string>();
  for (const group of editorialConstantGroups) {
    for (const name of Object.keys(constants[group])) {
      if (seen.has(name)) ctx.addIssue({
        code: 'custom', path: [group, name], message: `Duplicate expression constant "${name}".`,
      });
      seen.add(name);
    }
  }
});

export type EditorialConstants = z.infer<typeof editorialConstantsSchema>;
type ScaledEditorialConstants = Readonly<Record<string, number | string | readonly string[]> & { long: number }>;

/** Resolve a named span or a literal in Standard turns to a positive whole recorded count. */
export function resolveEditorialSpan(
  span: string | number,
  constants: EditorialConstants,
  speedMultiplier: number,
): number {
  if (typeof span === 'string' && !Object.hasOwn(constants.spans, span))
    throw new RangeError(`Unknown editorial span "${span}".`);
  const standardTurns = typeof span === 'number' ? span : constants.spans[span];
  if (!Number.isFinite(standardTurns) || standardTurns <= 0 || !Number.isFinite(speedMultiplier) || speedMultiplier <= 0)
    throw new RangeError('Editorial spans and game speed multipliers must be finite and positive.');
  const turns = Math.max(1, Math.round(standardTurns * speedMultiplier));
  if (!Number.isSafeInteger(turns)) throw new RangeError('Editorial span has too many recorded turns.');
  return turns;
}

/** Flatten constants for expressions without changing the saved Standard turn spans. */
export function scaleEditorialConstants(constants: EditorialConstants, speedMultiplier: number): ScaledEditorialConstants {
  return {
    ...constants.distances, ...constants.sizes, ...constants.shares, ...constants.types, ...constants.weights,
    ...Object.fromEntries(Object.keys(constants.tiers).map(name => [name, name])),
    ...Object.fromEntries(Object.keys(constants.spans).map(name => [
      name, resolveEditorialSpan(name, constants, speedMultiplier),
    ])),
    long: resolveEditorialSpan('long', constants, speedMultiplier),
  };
}
