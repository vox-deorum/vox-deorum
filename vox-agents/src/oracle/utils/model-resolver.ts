/**
 * @module oracle/utils/model-resolver
 *
 * Resolves model configurations from strings or Model objects.
 * Parses the model format ({provider}/{name}@{reasoningEffort})
 * and looks up full configurations from config.llms.
 */

import { config } from '../../agents/config/load.js';
import { getModelConfig } from '../../agents/models/models.js';
import { createLogger } from '../../utils/logger.js';
import type { Model } from '../../types/index.js';
import { parseModelReference } from '../../agents/models/model-reference.js';
import { synthesizeModelConfig } from '../../agents/models/rules.js';
import { getRuntimeModel } from '../../agents/models/resolution.js';

const logger = createLogger('OracleModelResolver');

/**
 * Resolve a model input into a full Model configuration.
 * If given a Model object, returns it directly.
 * If given a string, parses it and looks up in config.llms.
 *
 * @param input - Model object or string (e.g. "openai-compatible/Kimi-K2.5@Medium")
 * @returns Resolved Model configuration
 */
export function resolveModel(input: string | Model): Model {
  if (typeof input !== 'string') {
    return input;
  }

  // Preserve an intentionally registered native name before parsing a suffix.
  const literalEntry = config.llms[input];
  if (literalEntry) {
    return typeof literalEntry === 'string' ? getModelConfig(literalEntry) : literalEntry;
  }

  const parsed = parseModelReference(input);
  // Without a Main AI this explains how to choose one.
  if (parsed.fullKey === 'default') return getModelConfig('default', parsed.reasoningEffort);

  // Try direct lookup in config.llms
  const llmEntry = config.llms[parsed.fullKey];
  if (typeof llmEntry === 'string') {
    // It's an alias -- resolve through getModelConfig
    return getModelConfig(llmEntry, parsed.reasoningEffort);
  }

  // Preserve the same provider rules as normal model resolution for replayed models.
  const model = llmEntry ?? getRuntimeModel(parsed.fullKey) ?? synthesizeModelConfig(parsed.fullKey);
  if (model) {
    return parsed.reasoningEffort
      ? { ...model, options: { ...model.options, reasoningEffort: parsed.reasoningEffort } }
      : model;
  }

  // Unknown providers retain telemetry's verbatim provider/name construction.
  logger.warn(`Model "${parsed.fullKey}" not found in config.llms, constructing from telemetry string`);
  return {
    provider: parsed.provider,
    name: parsed.name,
    options: parsed.reasoningEffort ? { reasoningEffort: parsed.reasoningEffort } : undefined,
  };
}
