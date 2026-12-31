/**
 * @module agents/models/resolution
 *
 * Verifies unregistered model IDs against provider catalogs before long-running work starts.
 */

import { config } from '../config/load.js';
import { modelTiers, type Model, type ModelSize } from '../../types/config.js';
import { isSynthesizableModelId } from '../../types/constants.js';
import { createLogger } from '../../utils/logger.js';
import { DiscoveryError, discoverModels, allowsUnlistedModelReferences } from './discovery.js';
import { parseModelReference } from './model-reference.js';
import type { DiscoveredModel } from '../../types/api.js';

/** In-memory, process-lifetime configurations verified by provider discovery. */
const runtimeModels = new Map<string, Model>();

/** One in-flight or completed provider catalog fetch for each process lifetime. */
const catalogCache = new Map<string, Promise<DiscoveredModel[]>>();

/** What to do when a reference ends at `default` and nobody chose a Main AI. Shared by preflight and runtime selection. */
export const noMainModelMessage = 'No Main AI is set. Choose one in the Setup wizard, or set `llms.default` in config.json.';

/** Runtime-resolution diagnostics without configuration values or credentials. */
const resolutionLogger = createLogger('model-resolution');

/** Returns a configuration verified during this process, if one exists. */
export function getRuntimeModel(name: string): Model | undefined {
  return runtimeModels.get(name);
}

/** Asks a provider for its list again at the next check, after the portal read a newer one. */
export function forgetCatalog(provider: string): void {
  catalogCache.delete(provider);
}

/** Forgets everything verified with a provider, after its credentials or address changed. */
export function forgetProvider(provider: string): void {
  forgetCatalog(provider);
  for (const name of runtimeModels.keys()) if (name.startsWith(`${provider}/`)) runtimeModels.delete(name);
}

/** Clears process-lifetime resolver state for isolated tests. */
export function resetRuntimeModels(): void {
  runtimeModels.clear();
  catalogCache.clear();
}

/** Gets a provider catalog once, allowing later calls to retry a failed discovery. */
function getCatalog(provider: string): Promise<DiscoveredModel[]> {
  const existing = catalogCache.get(provider);
  if (existing) return existing;

  const catalog = discoverModels(provider, {}).catch((error: unknown) => {
    if (catalogCache.get(provider) === catalog) catalogCache.delete(provider);
    throw error;
  });
  catalogCache.set(provider, catalog);
  return catalog;
}

/** Gets a provider's catalog as of now. One that was forgotten during the lookup may come from another server. */
async function currentCatalog(provider: string): Promise<DiscoveredModel[]> {
  for (;;) {
    const lookup = getCatalog(provider);
    const catalog = await lookup;
    if (catalogCache.get(provider) === lookup) return catalog;
  }
}

/**
 * Selects an agent's model reference before normal alias and model-ID resolution.
 * For the `default` tier, explicit agent assignments take precedence over size
 * aliases across both seat and global scopes. For the `small` and `large` tiers
 * the tier wins: `<name>.<tier>` (overrides then config), then `<tier>`
 * (overrides then config), then the agent's own `<name>` (overrides then
 * config), then `default`. `getModelConfig` handles the final default fallback.
 *
 * An agent name is not itself a model reference, so preflight must verify the
 * selected assignment rather than treating the bare agent name as a model.
 * Runtime selection (`VoxAgent.getModel`, via the `models.ts` re-export) and
 * preflight share this single implementation so they cannot disagree on the
 * selected reference. Callers pass the agent's `modelSize` (the agent registry
 * is not imported here, to avoid the cycle documented in `resolve-negotiator.ts`).
 */
export function selectModelReference(
  name: string,
  size: ModelSize = 'default',
  overrides?: Record<string, Model | string>,
): string {
  if (size !== 'default') {
    const tierKey = `${name}.${size}`;
    if (overrides?.[tierKey] !== undefined) return tierKey;
    if (config.llms[tierKey] !== undefined) return tierKey;
    if (overrides?.[size] !== undefined) return size;
    if (config.llms[size] !== undefined) return size;
  }
  if (overrides?.[name] !== undefined) return name;
  if (config.llms[name] !== undefined) return name;
  if (overrides?.[size] !== undefined) return size;
  if (config.llms[size] !== undefined) return size;
  return 'default';
}

/**
 * Selects an agent's evaluation-model reference for triage: `<name>.evaluator`
 * (overrides then config), then the shared `evaluator` alias (overrides then
 * config), or undefined when neither is registered. It never falls back to
 * `default`, because that would add an evaluator call to every seat that only
 * configured a chat model.
 */
export function selectEvaluatorReference(
  name: string,
  overrides?: Record<string, Model | string>,
): string | undefined {
  const agentKey = `${name}.evaluator`;
  if (overrides?.[agentKey] !== undefined) return agentKey;
  if (config.llms[agentKey] !== undefined) return agentKey;
  if (overrides?.evaluator !== undefined) return 'evaluator';
  if (config.llms.evaluator !== undefined) return 'evaluator';
  return undefined;
}

/** Follows configured aliases until reaching a model (undefined) or a missing key, which it returns. Rejects cycles. */
export function resolveAlias(name: string, overrides?: Record<string, Model | string>): string | undefined {
  const visited = new Set<string>();
  const path: string[] = [];
  let current = name;
  for (;;) {
    if (visited.has(current)) {
      path.push(current);
      throw new Error(`Cannot resolve model alias '${name}': alias cycle detected (${path.join(' -> ')}).`);
    }
    visited.add(current);
    path.push(current);
    const definition = overrides?.[current] ?? config.llms[current];
    if (definition === undefined) return current;
    if (typeof definition !== 'string') return undefined;
    current = definition;
  }
}

/** Whether a reference ends at `default` while no Main AI is set, so nothing can run on it. */
export function lacksMainModel(name: string, overrides?: Record<string, Model | string>): boolean {
  const reference = resolveAlias(name, overrides);
  return reference !== undefined && parseModelReference(reference).fullKey === 'default'
    && config.llms.default === undefined && overrides?.default === undefined;
}

/** Ranks likely catalog IDs without an edit-distance dependency. */
function closestIds(catalogIds: string[], id: string, limit = 3): string[] {
  const target = id.toLowerCase();
  /** Counts the case-insensitive prefix shared with the requested ID. */
  const prefixLength = (candidate: string): number => {
    const normalized = candidate.toLowerCase();
    let length = 0;
    while (length < target.length && length < normalized.length && target[length] === normalized[length]) length++;
    return length;
  };
  return catalogIds
    .map((candidate) => ({
      candidate,
      score: (candidate.toLowerCase().includes(target) || target.includes(candidate.toLowerCase()) ? 10_000 : 0) + prefixLength(candidate),
    }))
    .sort((left, right) => right.score - left.score || left.candidate.localeCompare(right.candidate))
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

/**
 * Verifies missing synthesizable model IDs and registers catalog-backed configurations in memory. A provider whose
 * lookup failed joins `unavailable` and is not asked again, since each try can wait for a download. Calls that belong
 * to one check share the set.
 */
export async function ensureModelsResolved(
  ids: Iterable<string | Model | undefined>,
  overrides?: Record<string, Model | string>,
  unavailable = new Set<string>(),
): Promise<void> {
  // Validate every effective alias chain before limiting provider discovery to requested IDs.
  const effectiveKeys = new Set([...Object.keys(config.llms), ...Object.keys(overrides ?? {})]);
  for (const key of effectiveKeys) resolveAlias(key, overrides);

  // Agents resolve tier aliases lazily (`selectModelReference`), so a session may rely on a
  // tier alias that no requested id names: verify each defined tier alias at both scopes. One that
  // ends at a missing Main AI only matters to an agent that uses it, whose own reference is in `ids`.
  const tierAliases = modelTiers
    .filter((tier) => tier !== 'default')
    .flatMap((tier) => [config.llms[tier], overrides?.[tier]])
    .filter((alias) => typeof alias === 'string' && !lacksMainModel(alias, overrides));
  const references = [...ids, ...tierAliases];

  for (const id of references) {
    if (typeof id !== 'string') continue;
    const resolvedAlias = resolveAlias(id, overrides);
    if (resolvedAlias === undefined) continue;

    const parsed = parseModelReference(resolvedAlias);
    const name = parsed.fullKey;
    if (runtimeModels.has(name) || config.llms[name] !== undefined || overrides?.[name] !== undefined) continue;
    if (name === 'default') throw new Error(noMainModelMessage);
    // A reference that names no known provider cannot be verified or synthesized. Failing here
    // keeps a typo from reaching getModelConfig, which would quietly substitute `default`.
    if (!isSynthesizableModelId(name)) {
      const detail = name.includes('/')
        ? `'${parsed.provider}' is not a supported provider`
        : 'it is not a registered llms alias and names no provider';
      throw new Error(`Cannot resolve model '${name}': ${detail}. Use a 'provider/model' reference or register it under llms in config.json.`);
    }

    if (unavailable.has(parsed.provider)) continue;

    try {
      const catalog = await currentCatalog(parsed.provider);
      // Exact first, then the first case-insensitive hit: catalogs may differ from the
      // configured reference only in casing, and any such hit names the same model.
      const matched = catalog.find((candidate) => candidate.id === name)
        ?? catalog.find((candidate) => candidate.id.toLowerCase() === name.toLowerCase());

      if (matched) {
        runtimeModels.set(name, {
          provider: parsed.provider,
          name: matched.name,
          ...(matched.recommendedOptions === undefined ? {} : { options: matched.recommendedOptions }),
        });
        resolutionLogger.info(`Verified '${name}' against the ${parsed.provider} model catalog; auto-configured it for this run.`);
        continue;
      }

      if (allowsUnlistedModelReferences(parsed.provider)) {
        resolutionLogger.warn(`Model '${name}' is not in the Claude Code model picker; synthesizing its configuration. Claude Code accepts manually configured aliases and full model IDs.`);
        continue;
      }

      const suggestions = closestIds(catalog.map(({ id: catalogId }) => catalogId), name);
      const suggestionText = suggestions.length > 0 ? ` Did you mean: ${suggestions.join(', ')}?` : '';
      throw new Error(`Model '${name}' is not in the ${parsed.provider} provider's model list.${suggestionText} Register it in config.json (llms) to bypass discovery.`);
    } catch (error) {
      if (error instanceof DiscoveryError) {
        unavailable.add(parsed.provider);
        resolutionLogger.warn(`Could not verify '${name}' against the ${parsed.provider} model catalog (${error.message}); synthesizing its configuration.`);
        continue;
      }
      throw error;
    }
  }
}
