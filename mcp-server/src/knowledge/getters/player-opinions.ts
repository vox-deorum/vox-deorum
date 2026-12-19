/**
 * Lua-based player opinion analyzer
 * Retrieves diplomatic opinions between players and saves them to the database
 */

import { Selectable } from 'kysely';
import { LuaFunction } from '../../bridge/lua-function.js';
import { PlayerOpinions } from '../schema/timed.js';
import { knowledgeManager } from '../../server.js';
import { stripTags } from '../../database/helpers/localized.js';
import { composeVisibility } from '../helpers/visibility.js';
import type { CheckpointAttribution } from '../store.js';

/**
 * Lua function that retrieves player opinions to all major civs
 */
let getPlayerOpinionsFuncInstance: LuaFunction | undefined;
/** Lazily constructed so the (file-reading) init runs on first use, not at import. */
const getPlayerOpinionsFunc = () => (getPlayerOpinionsFuncInstance ??= LuaFunction.fromFile(
  'get-player-opinions.lua',
  'getAllPlayerOpinions',
  ['firstPlayer']
));


/** Join one opinion list into plain text. An empty list, which can arrive as {}, has no text. */
function joinOpinions(list: unknown): string | undefined {
  return Array.isArray(list) && list.length > 0 ? stripTags(list.join('\n')) : undefined;
}

/**
 * Get diplomatic opinions from one player to and from all other major civilizations and optionally save
 * @param firstPlayer The ID of the player whose opinions to retrieve
 * @param saving Whether to save the opinions to the database (default: true)
 * @returns PlayerOpinions object with opinions populated, or undefined on error
 */
export async function getPlayerOpinions(firstPlayer?: number, saving: boolean = true): Promise<Partial<Selectable<PlayerOpinions>> | undefined> {
  if (firstPlayer === undefined) return undefined;
  const response = await getPlayerOpinionsFunc().execute(firstPlayer);
  if (!response.success || response.result === null || typeof response.result !== 'object') {
    return undefined;
  }
  return recordPlayerOpinions(firstPlayer, response.result, saving);
}

/**
 * Convert one player's raw opinion lists, keyed by the other player's ID, and optionally save them.
 * Live reads and turn checkpoints share this step; a checkpoint passes its attribution.
 */
export async function recordPlayerOpinions(
  firstPlayer: number, raw: Record<string, unknown>, saving: boolean = true, checkpoint?: CheckpointAttribution
): Promise<Partial<Selectable<PlayerOpinions>>> {
  // Build PlayerOpinions object
  const playerOpinion: Partial<Selectable<PlayerOpinions>> = {
    Key: firstPlayer
  };
  
  // Process opinions and populate fields
  for (const [targetId, opinionList] of Object.entries(raw)) {
    if (Array.isArray(opinionList)) {
      (playerOpinion as any)[`OpinionFrom${targetId}`] = joinOpinions(opinionList[0]);
      (playerOpinion as any)[`OpinionTo${targetId}`] = joinOpinions(opinionList[1]);
    }
  }
  
  // Save to database if enabled
  if (saving) {
    await knowledgeManager.getStore().storeMutableKnowledgeBatch('PlayerOpinions', [{
      key: firstPlayer,
      data: playerOpinion,
      visibilityFlags: composeVisibility([firstPlayer]),
      checkpoint,
    }]);
  }
  
  return playerOpinion;
}
