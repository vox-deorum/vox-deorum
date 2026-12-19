/**
 * Utility functions for extracting player strategic options from the game
 * Includes available technologies, policies, and strategies
 */

import { Selectable } from 'kysely';
import { LuaFunction } from '../../bridge/lua-function.js';
import { PlayerOptions } from '../schema/timed.js';
import { knowledgeManager } from '../../server.js';
import { retrieveEnumName } from '../helpers/enum.js';
import { composeVisibility } from '../helpers/visibility.js';
import type { CheckpointAttribution } from '../store.js';

/** Choices the game can defer for a marked player. */
export const waitingChoiceKinds = ["Research", "Policy", "Ideology"] as const;

/** Live options include the strategist state and first-tenet window alongside fields that can be saved. */
type LivePlayerOptions = Partial<Selectable<PlayerOptions>> & {
  IsStrategist?: boolean;
  Waiting?: (typeof waitingChoiceKinds)[number][];
  FirstTenetWindowOpen?: boolean;
};

/**
 * Lua function that extracts player options information from the game
 */
let luaFuncInstance: LuaFunction | undefined;
/** Lazily constructed so the (file-reading) init runs on first use, not at import. */
const luaFunc = () => (luaFuncInstance ??= LuaFunction.fromFile(
  'get-player-options.lua',
  'getPlayerOptions',
  ['requestedPlayerID']
));

/**
 * Convert array of IDs to localized names using the appropriate enum
 */
function convertToNames(ids: number[] | undefined, enumType: string, alternateEnumType?: string): string[] {
  if (!Array.isArray(ids)) return [];
  return ids
    .map(id => {
      const name = retrieveEnumName(enumType, id);
      return name || (alternateEnumType ? retrieveEnumName(alternateEnumType, id) : undefined);
    })
    .filter(name => name !== undefined) as string[];
}

/**
 * Convert a single ID to localized name
 */
function convertToName(id: number | null | undefined, enumType: string): string | null {
  if (id === null || id === undefined) return null;
  return retrieveEnumName(enumType, id) || null;
}

/**
 * Read ranked choices for one player, or record eligible choices for every living major.
 */
export async function getPlayerOptions(saving = true, playerID?: number): Promise<LivePlayerOptions[]> {
  const response = playerID === undefined ? await luaFunc().execute() : await luaFunc().execute(playerID);
  if (!response.success)
    return [];
  // An empty Lua table serializes to a JSON object ({}), not an array, so
  // guard against a non-array result before iterating.
  return recordPlayerOptions(Array.isArray(response.result) ? response.result : [], saving);
}

/**
 * Convert raw option lists to names and optionally save them without the live-only flags.
 * Live reads and turn checkpoints share this step; a checkpoint passes its attribution.
 */
export async function recordPlayerOptions(
  rawOptions: any[], saving = true, checkpoint?: CheckpointAttribution
): Promise<LivePlayerOptions[]> {
  // Process and convert numeric IDs to names for all options
  // Note: Strategy blacklisting is now handled in CvLuaPlayer.cpp
  const processedResults = (rawOptions as any[]).map((options: any) => {
    const waiting = Array.isArray(options.Waiting)
      ? waitingChoiceKinds.filter(kind => options.Waiting.includes(kind))
      : [];
    return {
      PlayerID: options.PlayerID,
      IsStrategist: typeof options.IsStrategist === "boolean" ? options.IsStrategist : undefined,
      Waiting: waiting.length > 0 ? waiting : undefined,
      EconomicStrategies: convertToNames(options.EconomicStrategies, "EconomicStrategy", "MilitaryStrategy"),
      MilitaryStrategies: convertToNames(options.MilitaryStrategies, "MilitaryStrategy", "EconomicStrategy"),
      Technologies: convertToNames(options.Technologies, "TechID"),
      NextResearch: convertToName(options.NextResearch, "TechID"),
      Policies: convertToNames(options.Policies, "PolicyID"),
      PolicyBranches: convertToNames(options.PolicyBranches, "BranchType"),
      NextPolicy: convertToName(options.NextPolicy, "PolicyID"),
      NextBranch: convertToName(options.NextBranch, "BranchType"),
      FirstTenetWindowOpen: options.FirstTenetWindowOpen === true,
      FirstTenets: convertToNames(options.FirstTenets, "PolicyID"),
      FirstTenet: options.FirstTenet === -1 ? null : convertToName(options.FirstTenet, "PolicyID"),
      Ideology: options.Ideology === -1 ? null : convertToName(options.Ideology, "BranchType")
    };
  });

  // Save each player's choices and selections without the live flags.
  if (saving) await knowledgeManager.getStore().storeTimedKnowledgeBatch(
    'PlayerOptions',
    processedResults.map(({ IsStrategist: _mark, Waiting: _waiting, FirstTenetWindowOpen: _window, ...data }) => ({
      data,
      visibilityFlags: composeVisibility([data.PlayerID]),
      checkpoint
    }))
  );

  return processedResults;
}
