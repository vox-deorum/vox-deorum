/** The measure-distance tool: tile distances computed by the game. */

import * as z from "zod";
import { DirectTextTool, directScript, placeHint, playerIDField } from "./direct-tool.js";

/** Measures distances between places. */
class MeasureDistanceTool extends DirectTextTool {
  readonly name = "measure-distance";
  readonly description = "Distance in tiles between two places, computed by the game, and whether explored land joins them. Leave From empty to get the distance from each of your cities to the target, nearest first.";
  readonly inputSchema = z.object({
    PlayerID: playerIDField,
    To: z.string().describe(placeHint),
    From: z.string().optional().describe(`${placeHint}. Empty means from each of your cities`),
  });
  protected readonly arguments = ["playerID", "from", "to"];
  protected readonly scriptFile = directScript("measure-distance.lua");

  /** Run the script for the player. */
  async execute(args: z.infer<typeof this.inputSchema>) {
    return this.read(args.PlayerID, args.From ?? "", args.To);
  }
}

/** Create the measure-distance tool. */
export default function createMeasureDistanceTool() {
  return new MeasureDistanceTool();
}
