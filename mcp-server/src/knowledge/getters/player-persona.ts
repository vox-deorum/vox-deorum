/**
 * Getter function to read a player's AI persona values and store them in the knowledge database
 */

import { knowledgeManager } from "../../server.js";
import { LuaFunction } from "../../bridge/lua-function.js";
import { createLogger } from "../../utils/logger.js";
import { PersonaChange } from "../schema/timed.js";
import { composeVisibility } from "../helpers/visibility.js";
import type { CheckpointAttribution } from "../store.js";

const logger = createLogger("ReadPlayerPersona");

// Create a reusable LuaFunction for reading player persona values
let readPlayerPersonaFunctionInstance: LuaFunction | undefined;
/** Lazily constructed so the (file-reading) init runs on first use, not at import. */
const readPlayerPersonaFunction = () => (readPlayerPersonaFunctionInstance ??= LuaFunction.fromFile(
  "get-player-persona.lua",
  "readPlayerPersona",
  ["playerId"]
));

/**
 * Reads the AI persona values of a player and stores them in the knowledge database
 *
 * @param playerId - The ID of the player (0 to MaxMajorCivs - 1)
 * @returns Object containing the persona values or null if failed
 */
export async function getPlayerPersona(playerId: number): Promise<Partial<PersonaChange> | null> {
  // Execute the registered Lua function to get persona values
  const result = await readPlayerPersonaFunction().execute(playerId);
  if (!result?.success) {
    logger.error(`Failed to read persona for player ${playerId}`, { raw: result?.result });
    return null;
  }
  return recordPlayerPersona(playerId, result.result);
}

/**
 * Store a player's raw persona values with the "In-Game AI" rationale. Live reads and turn
 * checkpoints share this step. An unchanged checkpoint keeps the previous rationale, so a
 * strategist's choice the game still follows is not marked as an AI edit.
 */
export async function recordPlayerPersona(
  playerId: number, persona: any, checkpoint?: CheckpointAttribution
): Promise<Partial<PersonaChange> | null> {
  // An empty Lua table can arrive as an array, whose keys would become bogus columns
  if (!persona || typeof persona !== 'object' || Array.isArray(persona) || Object.keys(persona).length === 0) {
    logger.error(`Failed to read persona for player ${playerId}`, { raw: persona });
    return null;
  }

  // Store the persona values in the knowledge database with "In-Game AI" rationale
  const store = knowledgeManager.getStore();
  const lastRationale = (await store.getMutableKnowledge("PersonaChanges", playerId))?.Rationale ?? "Unknown";
  await store.storeMutableKnowledgeBatch('PersonaChanges', [{
    key: playerId,
    data: {
      ...persona,
      // Metadata
      Rationale: lastRationale.startsWith("Tweaked by In-Game AI") ? lastRationale : `Tweaked by In-Game AI (${lastRationale.trim()})`
    },
    visibilityFlags: composeVisibility([playerId]),
    ignoreFields: ["Rationale"], // Only ignore Rationale when checking for changes
    checkpoint,
    carryForward: ["Rationale"],
  }]);

  // Return the persona values as-is (no enum conversion needed)
  return persona;
}
