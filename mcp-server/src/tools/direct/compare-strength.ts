/** The compare-strength tool: every met civilization against the player. */

import * as z from "zod";
import { DirectTextTool, directScript, playerIDField } from "./direct-tool.js";

/** Compares met civilizations with the player. */
class CompareStrengthTool extends DirectTextTool {
  readonly name = "compare-strength";
  readonly description = "Every civilization you have met compared with you: war or peace, the game's own military and economic strength estimate, military size as a percent of yours, number of cities, score and score change over the last 10 and 30 turns. Use it to find the weak neighbor to attack and the leader to stop.";
  readonly inputSchema = z.object({
    PlayerID: playerIDField,
  });
  protected readonly arguments = ["playerID"];
  protected readonly scriptFile = directScript("compare-strength.lua");

  /** Run the script for the player. */
  async execute(args: z.infer<typeof this.inputSchema>) {
    return this.read(args.PlayerID);
  }
}

/** Create the compare-strength tool. */
export default function createCompareStrengthTool() {
  return new CompareStrengthTool();
}
