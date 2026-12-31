/** The get-front tool: the known cities of one civilization, nearest first. */

import * as z from "zod";
import { DirectTextTool, directScript, playerIDField } from "./direct-tool.js";

/** Lists the known cities of one civilization. */
class GetFrontTool extends DirectTextTool {
  readonly name = "get-front";
  readonly description = "All known cities of one civilization or city-state, nearest to you first: population, defense, health, distance to your nearest city, whether explored land joins them, visible enemy military around each city, the game's military and economic comparison with you, and the warmonger penalty preview for capturing the nearest cities. Use it to choose a war target and the first city to take.";
  readonly inputSchema = z.object({
    PlayerID: playerIDField,
    Civilization: z.string().describe("Civilization name, leader name or city-state name"),
  });
  protected readonly arguments = ["playerID", "enemy"];
  protected readonly scriptFile = directScript("get-front.lua");

  /** Run the script for the player. */
  async execute(args: z.infer<typeof this.inputSchema>) {
    return this.read(args.PlayerID, args.Civilization);
  }
}

/** Create the get-front tool. */
export default function createGetFrontTool() {
  return new GetFrontTool();
}
