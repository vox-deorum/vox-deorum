/**
 * @module agents/models/model-reference
 *
 * Parses and formats provider-qualified model references with optional reasoning effort.
 */

import type { Model, ReasoningEffort } from '../../types/index.js';
import { ReasoningEfforts } from '../../types/config.js';

/** The normalized parts of a model reference. */
export interface ModelReference {
  fullKey: string;
  provider: string;
  name: string;
  reasoningEffort?: ReasoningEffort;
}

/** Parses a model reference, preserving native names with unrecognized @ suffixes. */
export function parseModelReference(reference: string): ModelReference {
  const atIndex = reference.lastIndexOf('@');
  const suffix = atIndex === -1 ? undefined : reference.slice(atIndex + 1).toLowerCase();
  const reasoningEffort = suffix && (ReasoningEfforts as readonly string[]).includes(suffix)
    ? suffix as ReasoningEffort
    : undefined;
  const fullKey = atIndex !== -1 && (reasoningEffort || suffix === '') ? reference.slice(0, atIndex) : reference;
  const slashIndex = fullKey.indexOf('/');

  return {
    fullKey,
    provider: slashIndex === -1 ? fullKey : fullKey.slice(0, slashIndex),
    name: slashIndex === -1 ? fullKey : fullKey.slice(slashIndex + 1),
    ...(reasoningEffort ? { reasoningEffort } : {}),
  };
}

/** Where a reference leads through the names in `llms`. */
export interface FollowedReference {
  /** The names passed on the way, in order. A loop ends with the name it returned to, and a missing name comes last, as written. */
  names: string[];
  end: 'definition' | 'missing' | 'loop';
  /** The model at the end, if there is one. */
  model?: Model;
  /** The name that nobody defines, without its reasoning effort. */
  missing?: string;
}

/**
 * Follows a reference through names that point to other names. Each step tries the exact name, then the name without
 * its reasoning effort until there is none left, so `small@high` leads where `small` leads. The portal uses this too,
 * so both agree on what a setting means.
 */
export function followReference(reference: string, lookup: (name: string) => Model | string | undefined): FollowedReference {
  const names: string[] = [];
  let current = reference;
  for (;;) {
    let name = current;
    for (let shorter = parseModelReference(name).fullKey; lookup(name) === undefined && shorter !== name;) {
      name = shorter;
      shorter = parseModelReference(name).fullKey;
    }
    const entry = lookup(name);
    if (entry === undefined) return { names: [...names, current], end: 'missing', missing: name };
    const visited = names.includes(name);
    names.push(name);
    if (visited) return { names, end: 'loop' };
    if (typeof entry !== 'string') return { names, end: 'definition', model: entry };
    current = entry;
  }
}

/** Formats a resolved model for telemetry and replay references. */
export function formatModelReference(model: Model): string {
  const reasoningEffort = model.options?.reasoningEffort;
  return `${model.provider}/${model.name}${reasoningEffort ? `@${reasoningEffort}` : ''}`;
}
