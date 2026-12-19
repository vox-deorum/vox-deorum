/**
 * Tool for unsetting (clearing) custom flavor values for a player in Civilization V
 */

import { ActionTool, sourceTurnField } from "../abstract/action.js";
import * as z from "zod";
import { MaxMajorCivs } from "../../knowledge/schema/base.js";

/**
 * Schema for the result returned by the Lua script
 */
const UnsetFlavorsResultSchema = z.object({
  Success: z.boolean(),
  Message: z.string().optional()
});

type UnsetFlavorsResultType = z.infer<typeof UnsetFlavorsResultSchema>;

/**
 * Tool that unsets (clears) flavor values for a player using a Lua function
 */
class UnsetFlavorsTool extends ActionTool<UnsetFlavorsResultType> {
  /**
   * Unique identifier for the unset-flavors tool
   */
  readonly name = "unset-flavors";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Clear all custom flavor values for a player, reverting to default AI preferences.";

  /**
   * Input schema for the unset-flavors tool
   */
  inputSchema = z.object({
    PlayerID: z.number().min(0).max(MaxMajorCivs - 1).describe("ID of the player")
  }).extend(sourceTurnField);

  /**
   * Result schema - returns success status and optional message
   */
  protected resultSchema = UnsetFlavorsResultSchema;

  /**
   * The Lua function arguments
   */
  protected arguments = ["playerID"];

  /**
   * The Lua script to execute
   */
  protected script = `
    local activePlayer = Players[playerID]
    if not activePlayer then
      return { Success = false, Message = "Invalid player ID" }
    end

    -- Unset custom flavors
    local success = activePlayer:UnsetCustomFlavors()

    if success then
      return { Success = true, Message = "Custom flavors cleared successfully" }
    else
      return { Success = false, Message = "Failed to clear custom flavors" }
    end
  `;

  /**
   * Execute the unset-flavors command
   */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<z.infer<typeof this.resultSchema>> {
    const turn = this.resolveSourceTurn(args);

    // Call the parent execute
    const recordDirective = this.directiveRecorder();
    const result = await super.call(args.PlayerID);

    if (result.Success) {
      // A clear is an instruction too: the next capture shows no custom flavors
      recordDirective(args.PlayerID, { Flavors: { Flavors: {}, Cleared: true, Rationale: "", Turn: turn } });

      // Delete the flavor change record from the knowledge store
      const store = this.getStore();

      // Mark any existing FlavorChanges for this player as not latest
      // (We don't actually delete, just mark as historical)
      await store.runWriteTransaction(transaction => transaction
        .updateTable('FlavorChanges')
        .set({ IsLatest: 0 })
        .where('Key', '=', args.PlayerID)
        .where('IsLatest', '=', 1)
        .execute());

      // Fire action event and replay message
      await this.pushAction(args.PlayerID, "unset-flavors", "Cleared custom flavors, reverting to default AI preferences", "", "", turn);
    }

    return result;
  }
}

/**
 * Creates a new instance of the unset flavors tool
 */
export default function createUnsetFlavorsTool() {
  return new UnsetFlavorsTool();
}