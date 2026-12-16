/**
 * Utility functions for extracting player summary information from the game
 */

import { Selectable } from 'kysely';
import { LuaFunction } from '../../bridge/lua-function.js';
import { PlayerSummary, DiplomaticDealDetails } from '../schema/timed.js';
import { getEraName } from '../../database/helpers/enums.js';
import { knowledgeManager } from '../../server.js';
import { normalizeQuestSeats } from '../helpers/city-state-quests.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('PlayerSummary');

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

/** Lua function that reads one city-state's quest records for every living major. */
let questFuncInstance: LuaFunction | undefined;
const questFunc = () => (questFuncInstance ??= LuaFunction.fromFile(
  'get-city-state-quests.lua',
  'getCityStateQuests',
  ['minorID']
));

/** Quest capability gaps already logged, so each one is reported once per server run. */
const reportedQuestProblems = new Set<string>();

/**
 * Read one city-state's stored quest map: `{ Version: 1, Player<N>: records }`.
 *
 * Each city-state is its own Lua call so a large late game stays within the DLL's JSON
 * response buffer. Returns undefined when the read fails; seats the game could not establish
 * are already absent. Capability gaps the script reports are logged once each.
 */
async function readCityStateQuests(minorID: number): Promise<unknown> {
  const response = await questFunc().execute(minorID);
  const result = response.success ? response.result : undefined;
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return undefined;
  const { Quests, Problems } = result as { Quests?: unknown; Problems?: unknown };
  // An empty Lua list arrives as {}, so read the problems from either shape.
  if (typeof Problems === 'object' && Problems !== null) {
    for (const problem of Object.values(Problems)) {
      const message = String(problem);
      if (reportedQuestProblems.has(message)) continue;
      reportedQuestProblems.add(message);
      logger.warn(`City-state quests unavailable on this build: ${message}`);
    }
  }
  if (typeof Quests !== 'object' || Quests === null || Array.isArray(Quests)) return undefined;
  normalizeQuestSeats(Quests);
  return Quests;
}

/**
 * Get all player summary information from the current game
 * Returns summary data for all active players (major civs, minor civs)
 * @returns Array of PlayerSummary objects for all active players
 */
export async function getPlayerSummaries(saving: boolean = true): Promise<Selectable<PlayerSummary>[]> {
  const response = await luaFunc().execute();
  if (!response.success || !Array.isArray(response.result))
    return [];
  const summaries = response.result;

  // City-state quests: one call per player, sent to the game together by the bridge. The
  // script answers nothing for major civilizations, so only city-states gain a Quests map.
  const quests = await Promise.all(summaries.map(summary => readCityStateQuests(summary.Key)));
  summaries.forEach((summary, index) => {
    if (quests[index] !== undefined) summary.Quests = quests[index];
  });

  // Process all summaries
  for (const summary of summaries) {
    // Era names
    summary.Era = getEraName(summary.Era);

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
      summaries.map(summary => ({ key: summary.Key, data: summary }))
    );
  }

  return summaries;
}
