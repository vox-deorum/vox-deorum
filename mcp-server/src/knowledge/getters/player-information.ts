/**
 * Utility functions for extracting player information from the game
 */

import { Selectable } from 'kysely';
import { LuaFunction } from '../../bridge/lua-function.js';
import { PlayerInformation } from '../schema/public.js';
import { knowledgeManager } from '../../server.js';
import { createLogger } from '../../utils/logger.js';

const logger = createLogger('PlayerInformation');

/**
 * Lua function that extracts player information from the game
 */
let luaFuncInstance: LuaFunction | undefined;
/** Lazily constructed so the (file-reading) init runs on first use, not at import. */
const luaFunc = () => (luaFuncInstance ??= LuaFunction.fromFile(
  'get-player-information.lua',
  'getPlayerInformation',
  []
));

/**
 * Get all player information from the current game and store it
 * Filters out players not actually in the game (empty slots)
 * @param saving - Whether to store the information in the database (default: true)
 * @returns Array of PlayerInformation objects for all active players
 */
export async function getPlayerInformations(saving: boolean = true): Promise<Selectable<PlayerInformation>[]> {
  const response = await luaFunc().execute();
  if (!response.success) {
    return [];
  }

  // An empty Lua table serializes to a JSON object ({}), not an array, so
  // guard against a non-array result before iterating.
  const players = (Array.isArray(response.result) ? response.result : []) as Selectable<PlayerInformation>[];

  // Store each player's information in the PlayerInformation table
  if (saving && players.length > 0) {
    const store = knowledgeManager.getStore();
    await store.runWriteTransaction(async trx => {
      const hasHistory = !!(await trx.selectFrom('TurnCheckpoints').select('EventID').limit(1).executeTakeFirst());
      for (const { Key, TeamID, Civilization, Leader, IsHuman, IsMajor } of players) {
        const identity = { Key, TeamID, Civilization, Leader, IsHuman, IsMajor };
        // A newly discovered identity on a resumed game belongs to a later picture. Intake
        // publishes it when a summary first names the player, rather than changing old reports.
        // Live refreshes of existing identities leave their report provenance alone.
        await trx.insertInto('PlayerInformations')
          .values({ ...identity, Data: '{}', ReportFromEventID: hasHistory ? null : -1 })
          .onConflict(oc => oc.column('Key').doUpdateSet(identity)).execute();
      }
    });
    logger.info(`Stored player information for ${players.length} players`);
  }

  return players;
}
