/**
 * Getter function to read a player's current strategy and store it with "In-Game AI" rationale
 */

import { knowledgeManager } from "../../server.js";
import { convertStrategyToNames } from "../helpers/enum.js";
import { LuaFunction } from "../../bridge/lua-function.js";
import { createLogger } from "../../utils/logger.js";
import { composeVisibility } from "../helpers/visibility.js";
import type { CheckpointAttribution } from "../store.js";

const logger = createLogger("ReadPlayerStrategies");

// Create a reusable LuaFunction for reading player strategies
let readPlayerStrategiesFunctionInstance: LuaFunction | undefined;
/** Lazily constructed so the (file-reading) init runs on first use, not at import. */
const readPlayerStrategiesFunction = () => (readPlayerStrategiesFunctionInstance ??= LuaFunction.fromFile(
  "get-player-strategy.lua",
  "readPlayerStrategies",
  ["playerId"]
));

/** A player's strategies with their IDs converted to names. */
type ReadableStrategies = {
  GrandStrategy: string | undefined;
  EconomicStrategies: string[];
  MilitaryStrategies: string[];
};

/**
 * Reads the current strategy of a player and stores it in the knowledge database
 * with the rationale set as "In-Game AI"
 *
 * @param playerId - The ID of the player (0 to MaxMajorCivs - 1)
 * @returns Object containing the current strategies or null if failed
 */
export async function getPlayerStrategy(playerId: number): Promise<ReadableStrategies | null> {
  // Execute the registered Lua function to get current strategies
  const result = await readPlayerStrategiesFunction().execute(playerId);

  if (!result || !result.success || !result.result) {
    logger.error(`Failed to read strategies for player ${playerId}`);
    return null;
  }

  return recordPlayerStrategy(playerId, result.result);
}

/**
 * Convert a player's raw strategy IDs to names and store them with the "In-Game AI" rationale.
 * Live reads and turn checkpoints share this step. An unchanged checkpoint keeps the previous
 * rationale, so a strategist's choice the game still follows is not marked as an AI edit.
 */
export async function recordPlayerStrategy(
  playerId: number, strategies: any, checkpoint?: CheckpointAttribution
): Promise<ReadableStrategies> {
  // Handle empty table conversion (Lua returns empty tables as objects)
  if (Object.keys(strategies.EconomicStrategies).length === 0) {
    strategies.EconomicStrategies = [];
  }
  if (Object.keys(strategies.MilitaryStrategies).length === 0) {
    strategies.MilitaryStrategies = [];
  }

  // Convert numeric IDs to string names for return value
  const readableStrategies = convertStrategyToNames(strategies);

  // Store the strategy in the knowledge database with "In-Game AI" rationale
  const store = knowledgeManager.getStore();
  const lastRationale = (await store.getMutableKnowledge("StrategyChanges", playerId))?.Rationale ?? "Unknown";
  await store.storeMutableKnowledgeBatch('StrategyChanges', [{
    key: playerId,
    data: {
      GrandStrategy: readableStrategies.GrandStrategy,
      EconomicStrategies: readableStrategies.EconomicStrategies,
      MilitaryStrategies: readableStrategies.MilitaryStrategies,
      Rationale: lastRationale.startsWith("Tweaked by In-Game AI") ? lastRationale : `Tweaked by In-Game AI(${lastRationale.trim()})`
    },
    visibilityFlags: composeVisibility([playerId]),
    ignoreFields: ["Rationale"], // Only ignore Rationale when checking for changes
    checkpoint,
    carryForward: ["Rationale"],
  }]);
  
  return readableStrategies as any;
}
