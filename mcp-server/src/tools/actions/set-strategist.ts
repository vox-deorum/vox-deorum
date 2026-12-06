import * as z from "zod";
import { LuaFunction } from "../../bridge/lua-function.js";
import { MaxMajorCivs } from "../../knowledge/schema/base.js";
import { ToolBase } from "../base.js";

/** Sets or clears the live strategist mark for a player. */
class SetStrategistTool extends ToolBase {
  readonly name = "set-strategist";
  readonly description = "Set or clear a player's live strategist mark";
  readonly inputSchema = z.object({
    PlayerID: z.number().int().min(0).max(MaxMajorCivs - 1).describe("ID of the player whose strategist mark to update"),
    Active: z.boolean().describe("Whether the player has an active strategist")
  });
  readonly outputSchema = z.boolean();
  readonly metadata = { autoComplete: ["PlayerID"] };

  private readonly setMark = new LuaFunction("setStrategist", ["playerID", "active"], `
    local player = Players[playerID]
    if not player then return false end
    player:SetVoxStrategist(active)
    return true
  `);

  /** Send the requested mark to the game and report whether it was applied. */
  async execute({ PlayerID, Active }: z.infer<typeof this.inputSchema>): Promise<boolean> {
    const response = await this.setMark.execute(PlayerID, Active);
    return response.success && response.result === true;
  }
}

/** Create the set-strategist tool. */
export default function createSetStrategistTool() {
  return new SetStrategistTool();
}
