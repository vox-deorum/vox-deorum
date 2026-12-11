/**
 * Utility functions for extracting player summary information from the game
 */

import { Selectable } from 'kysely';
import { LuaFunction } from '../../bridge/lua-function.js';
import { PlayerSummary, DiplomaticDealDetails } from '../schema/timed.js';
import { getEraName } from '../../database/helpers/enums.js';
import { knowledgeManager } from '../../server.js';
import { stripTags } from '../../database/helpers/localized.js';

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

/** Section headings printed above the quest entries. */
const questHeadings = /^(Global Quests:|Personal Quests:|Other Information:)\s*/i;

/**
 * Group each city-state quest with the reward lines that follow it.
 *
 * The tooltip starts a quest entry with a bullet or a type icon such as `[ICON_WONDER]`, and
 * keeps a reward's heading and bullets on the lines after it. A quest starts from the raw line,
 * because stripping tags removes that icon and with it the boundary between two quests.
 */
function groupQuests(tooltip: string): string[] {
  const quests: string[] = [];
  let group: string[] = [];
  /** Push the collected lines as one quest entry and start the next. */
  const flush = () => {
    if (group.length)
      quests.push(group.join('\n'));
    group = [];
  };
  for (const line of tooltip.split('[NEWLINE]')) {
    const startsQuest = /^\s*(\*|\[ICON_)/.test(line);
    let text = stripTags(line)?.replace(questHeadings, '').trim();
    if (!text)
      continue;
    if (startsQuest) {
      flush();
      // The reported tooltip and the non-EUI helper prefix entries with a bullet, which is not
      // part of the quest text.
      text = text.replace(/^\*\s*/, '');
      if (!text)
        continue;
    }
    group.push(text);
  }
  flush();
  return quests;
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

  // Process all summaries
  for (const summary of summaries) {
    // Era names
    summary.Era = getEraName(summary.Era);
    // Quests
    if (summary.Quests) {
      for (const key of Object.keys(summary.Quests))
        summary.Quests[key] = groupQuests(summary.Quests[key] as string);
    }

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
