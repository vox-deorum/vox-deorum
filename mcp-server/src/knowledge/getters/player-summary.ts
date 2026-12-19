/**
 * Utility functions for extracting player summary information from the game
 */

import { Selectable } from 'kysely';
import { LuaFunction } from '../../bridge/lua-function.js';
import { PlayerSummary, DiplomaticDealDetails } from '../schema/timed.js';
import { getEraName } from '../../database/helpers/enums.js';
import { knowledgeManager } from '../../server.js';
import { normalizeQuestSeats } from '../helpers/city-state-quests.js';
import type { CheckpointAttribution } from '../store.js';

/**
 * Lua function that extracts player summary information from the game
 */
let luaFuncInstance: LuaFunction | undefined;
/** Lazily constructed so the (file-reading) init runs on first use, not at import. */
const luaFunc = () => (luaFuncInstance ??= LuaFunction.fromFile(
  'get-player-summary.lua',
  'getPlayerSummary',
  []
));

/**
 * Get all player summary information from the current game
 * Returns summary data for all active players (major civs, minor civs)
 * @returns Array of PlayerSummary objects for all active players
 */
export async function getPlayerSummaries(saving: boolean = true): Promise<Selectable<PlayerSummary>[]> {
  const response = await luaFunc().execute();
  if (!response.success || !Array.isArray(response.result))
    return [];
  return recordPlayerSummaries(response.result, saving);
}

/**
 * Convert raw player summaries and optionally save them with the visibility Lua computed.
 * Live reads and turn checkpoints share this step; a checkpoint passes its attribution.
 */
export async function recordPlayerSummaries(
  summaries: any[], saving: boolean = true, checkpoint?: CheckpointAttribution
): Promise<Selectable<PlayerSummary>[]> {
  // Process all summaries
  for (const summary of summaries) {
    // Era names
    summary.Era = getEraName(summary.Era);

    // City-state quests: an empty Lua table arrives as {}, so turn empty seats into lists
    normalizeQuestSeats(summary.Quests);

    // Diplomatic deals: permanent deals arrive from Lua with the -1 sentinel (and an
    // already-expired term can compute to 0 or less). Drop TurnsRemaining unless it is a
    // positive countdown so no consumer ever frames a negative or zero term.
    if (summary.DiplomaticDeals) {
      for (const deals of Object.values(summary.DiplomaticDeals) as DiplomaticDealDetails[][]) {
        for (const deal of deals) {
          if (deal.TurnsRemaining !== undefined && deal.TurnsRemaining <= 0)
            delete deal.TurnsRemaining;
        }
      }
    }
  }

  // Store all summaries in batch if saving is enabled
  // Visibility handled by Lua script
  if (saving) {
    await knowledgeManager.getStore().storeMutableKnowledgeBatch(
      'PlayerSummaries',
      summaries.map(summary => ({ key: summary.Key, data: summary, checkpoint }))
    );
  }

  return summaries;
}
