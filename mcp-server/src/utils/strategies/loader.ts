/**
 * Shared utility for loading and caching strategy JSON files
 */

import * as fs from "fs/promises";
import * as path from "path";
import { logger } from "../logger.js";

/**
 * Type definition for Military Strategy
 */
export interface MilitaryStrategy {
  Type: string;
  Production: Record<string, number>;
  Overall: Record<string, number>;
  Description?: string;
}

/**
 * Type definition for Economic Strategy
 */
export interface EconomicStrategy {
  Type: string;
  Production: Record<string, number>;
  Overall: Record<string, number>;
  Description?: string;
}

// Cache for loaded strategy files
const strategyCache = new Map<string, { data: unknown; timestamp: number }>();

// Cache duration in milliseconds (5 minutes)
const CACHE_DURATION = 5 * 60 * 1000;

/**
 * Load and cache a strategy JSON file
 * @param filename The name of the JSON file (without path)
 * @returns The parsed JSON content or empty object if file doesn't exist
 */
async function loadStrategyFile<T = unknown>(filename: string, duration = CACHE_DURATION, archived = false): Promise<T> {
  const cacheKey = archived ? 'archive:' + filename : filename;
  const now = Date.now();

  // Check if we have a valid cached version
  const cached = strategyCache.get(cacheKey);
  if (cached && (now - cached.timestamp) < duration) {
    return cached.data as T;
  }

  // Load from file
  try {
    const root = archived ? path.resolve(import.meta.dirname, '../../..') : process.cwd();
    const jsonPath = path.join(root, 'docs', 'strategies', filename);
    const content = await fs.readFile(jsonPath, 'utf-8');
    const data = JSON.parse(content);

    // Update cache
    strategyCache.set(cacheKey, { data, timestamp: now });

    return data as T;
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && (error as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`Warning reading ${filename}: ${error.message}`);
    }
    // Return empty object if file doesn't exist or can't be read
    const emptyData = {} as T;
    strategyCache.set(cacheKey, { data: emptyData, timestamp: now });
    return emptyData;
  }
}

type Label = string | [name: string, description: string];
/** A hidden flavor is fixed at 50 or copies one visible canonical flavor. */
export type FlavorRule = { hidden: true } | { deriveFrom: string };
export type FlavorEntry = Label | { default: Label; whenPresent: Record<string, Label> } | FlavorRule;
export type FlavorConfig = Record<string, Record<string, FlavorEntry>>;

/** Keep advertised names stable until the server restarts. */
export function loadFlavorDescriptions(archived = false): Promise<FlavorConfig> {
  return loadStrategyFile<FlavorConfig>('flavors.json', Infinity, archived);
}

/**
 * Load grand strategy descriptions from JSON file
 */
export async function loadGrandStrategyDescriptions(mode: string, archived = false): Promise<Record<string, string>> {
  return loadStrategyFile<Record<string, string>>(`grand-${mode.toLowerCase()}.json`, CACHE_DURATION, archived);
}

/**
 * Load military strategy descriptions from JSON file
 * @returns Array of military strategies or empty array if file doesn't exist
 */
export async function loadMilitaryStrategies(archived = false): Promise<MilitaryStrategy[]> {
  const data = await loadStrategyFile<MilitaryStrategy[]>('military.json', CACHE_DURATION, archived);
  return Array.isArray(data) ? data : [];
}

/**
 * Load economic strategy descriptions from JSON file
 * @returns Array of economic strategies or empty array if file doesn't exist
 */
export async function loadEconomicStrategies(archived = false): Promise<EconomicStrategy[]> {
  const data = await loadStrategyFile<EconomicStrategy[]>('economic.json', CACHE_DURATION, archived);
  return Array.isArray(data) ? data : [];
}

