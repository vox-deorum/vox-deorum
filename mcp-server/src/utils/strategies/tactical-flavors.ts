/**
 * Detects whether the game enables the five tactical combat flavors, and filters
 * those flavors out of option lists when it does not.
 */

import { LuaFunction } from "../../bridge/lua-function.js";
import { knowledgeManager } from "../../server.js";
import { logger } from "../logger.js";

/** PascalCase names of the tactical combat flavors. */
export const tacticalFlavorNames = ["Risk", "Occupation", "Attrition", "HoldCity", "HoldGround"] as const;

/** Fast membership check for the tactical flavor names. */
export const tacticalFlavorNameSet: ReadonlySet<string> = new Set(tacticalFlavorNames);

let tacticalFlavorsFunctionInstance: LuaFunction | undefined;

/** Lazily construct the Lua function so its registration happens on first use. */
const tacticalFlavorsFunction = () => (tacticalFlavorsFunctionInstance ??= new LuaFunction(
  "getTacticalFlavorsEnabled",
  [],
  `
    local function isOn(read)
      local ok, value = pcall(read)
      return ok and value == true
    end

    return isOn(function()
      return Game.IsCustomModOption("VOX_TACTICAL_FLAVORS")
    end) or isOn(function()
      return Game.IsOption("GAMEOPTION_VOX_TACTICAL_SEARCH")
    end)
  `
));

/** Successful reads, kept per game so a game switch triggers a fresh read. */
let cachedTacticalFlavors: { gameId: string; enabled: boolean } | undefined;

/**
 * Read whether tactical flavors are enabled for the current game. A failed read
 * counts as off and is not cached, so the next call tries again.
 */
export async function isTacticalFlavorsEnabled(): Promise<boolean> {
  const gameId = knowledgeManager.getGameId();
  if (cachedTacticalFlavors?.gameId === gameId) return cachedTacticalFlavors.enabled;

  try {
    const response = await tacticalFlavorsFunction().execute();
    if (!response.success) {
      logger.debug(`Could not read the tactical flavor switch: ${response.error?.message ?? "unknown error"}`);
      return false;
    }

    const enabled = response.result === true || response.result === 1;
    cachedTacticalFlavors = { gameId, enabled };
    return enabled;
  } catch (error) {
    logger.warn(`Could not read the tactical flavor switch: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Drop the tactical flavor entries from a name-keyed map when the switch is off. */
export function filterTacticalFlavors<T>(entries: Record<string, T>, enabled: boolean): Record<string, T> {
  if (enabled) return entries;
  return Object.fromEntries(
    Object.entries(entries).filter(([name]) => !tacticalFlavorNameSet.has(name))
  );
}
