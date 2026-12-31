/**
 * Configuration utilities for parsing and building LLM configurations
 */

import type { AgentMapping, DiscoveredModel, LLMConfig } from '../utils/types';
import { isSynthesizableModelId } from '../utils/types';

/**
 * Parse LLM configuration from config.llms into mappings and definitions
 *
 * @param llms - The llms configuration object from config.json
 * @returns Parsed agent mappings and model definitions
 */
export function parseLLMConfig(llms: Record<string, LLMConfig | string>): {
  mappings: AgentMapping[];
  definitions: LLMConfig[];
  embedder: string | null;
} {
  const mappings: AgentMapping[] = [];
  const definitions: Record<string, LLMConfig> = {};
  let embedder: string | null = null;

  // Collect model definitions and mappings in configuration order.
  for (const [key, value] of Object.entries(llms)) {
    if (typeof value === 'object' && value.provider && value.name) {
      definitions[key] = { id: key, ...value };
    } else if (typeof value === 'string') {
      if (key === 'embedder') {
        embedder = value;
      } else {
        mappings.push({
          agent: key,
          model: value
        });
      }
    }
  }

  return { mappings, definitions: Object.values(definitions), embedder };
}

/**
 * Build LLM configuration object from mappings and definitions
 *
 * @param mappings - Agent-to-model mappings
 * @param definitions - Model definitions
 * @returns Configuration object suitable for config.llms
 */
export function buildLLMConfig(
  mappings: AgentMapping[],
  definitions: LLMConfig[],
  embedder?: string | null
): Record<string, string | LLMConfig> {
  const llms: Record<string, string | LLMConfig> = {};

  for (const def of definitions) {
    const modelConfig: LLMConfig = {
      id: def.id,
      provider: def.provider,
      name: def.name
    };
    // Only add options if they contain meaningful values
    if (def.options) {
      const cleaned = Object.fromEntries(
        Object.entries(def.options).filter(([_, v]) => v !== null && v !== undefined && v !== '')
      );
      if (Object.keys(cleaned).length > 0) {
        modelConfig.options = cleaned as LLMConfig['options'];
      }
    }
    llms[def.id!] = modelConfig;
  }

  // Add all mappings (these will overwrite if the key already exists)
  for (const mapping of mappings) {
    if (mapping.agent && mapping.model) {
      llms[mapping.agent] = mapping.model;
    }
  }

  if (embedder) {
    llms['embedder'] = embedder;
  }

  return llms;
}

/** The definition config.json gets for a model from a list. */
export function modelDefinition({ provider, name, recommendedOptions }: DiscoveredModel): LLMConfig {
  return { provider, name, ...(recommendedOptions && Object.keys(recommendedOptions).length > 0 ? { options: { ...recommendedOptions } } : {}) };
}

/**
 * Update model ID based on provider and name
 *
 * @param model - Model definition to update
 */
export function updateModelId(model: LLMConfig): void {
  if (model.provider && model.name) {
    model.id = `${model.provider}/${model.name}`;
  } else {
    model.id = '';
  }
}

/**
 * Check which agents are using a specific model
 *
 * @param modelId - Model ID to check
 * @param mappings - Current agent mappings
 * @returns List of agent names using the model
 */
export function getAgentsUsingModel(
  modelId: string,
  mappings: AgentMapping[]
): string[] {
  return mappings
    .filter(m => m.model === modelId)
    .map(m => m.agent);
}

/**
 * Validate that all mappings reference existing models
 *
 * @param mappings - Agent mappings to validate
 * @param definitions - Available model definitions
 * @returns Validation errors, if any
 */
export function validateMappings(
  mappings: AgentMapping[],
  definitions: LLMConfig[]
): string[] {
  const errors: string[] = [];
  const availableModels = new Set(definitions.map(d => d.id));

  for (const mapping of mappings) {
    if (!mapping.agent) {
      errors.push('Agent name is required for all mappings');
    }
    if (!mapping.model) {
      errors.push(`Model is required for agent "${mapping.agent}"`);
    } else if (!availableModels.has(mapping.model) && !isSynthesizableModelId(mapping.model)) {
      errors.push(`Model "${mapping.model}" used by agent "${mapping.agent}" does not exist`);
    }
  }

  return errors;
}
