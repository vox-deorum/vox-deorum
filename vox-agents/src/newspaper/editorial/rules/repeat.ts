/** Decide when a rule's subject can produce another development. */
import { resolveEditorialSpan, type EditorialConstants } from '../config/constants.js';
import type { EditorialTriggerRule } from '../config/schema.js';
import type { TriggerRepeatState } from '../../contracts/triggers.js';

type Repeat = 'once' | 'rearm' | number | { groupChangeAfter: number };

/** Use recorded turns for repeat intervals; events and incidents occur once in a reporting period. */
export function repeatPolicy(rule: EditorialTriggerRule, constants: EditorialConstants, speed: number): Repeat {
  const policy = rule.repeat ?? 'rearm';
  if (rule.subject === 'event' || rule.subject === 'incident') return 'once';
  if (policy === 'once' || policy === 'rearm') return policy;
  if (typeof policy === 'object')
    return { groupChangeAfter: resolveEditorialSpan(policy.groupChangeAfter, constants, speed) };
  return resolveEditorialSpan(policy, constants, speed);
}

/** Decide whether a subject can reach the group key or the other steps after the guards. */
export function canEvaluateRepeat(entry: TriggerRepeatState[string] | undefined, policy: Repeat, turn: number): boolean {
  if (!entry) return true;
  if (policy === 'rearm') return entry.armed;
  if (policy === 'once') return false;
  return turn - entry.lastTurn >= (typeof policy === 'number' ? policy : policy.groupChangeAfter);
}
