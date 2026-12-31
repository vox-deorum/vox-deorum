/** The get-map-area tool: a text map around a place. */

import * as z from "zod";
import { DirectTextTool, directScript, placeHint, playerIDField } from "./direct-tool.js";

/** Draws the explored tiles around a place. */
class GetMapAreaTool extends DirectTextTool {
  readonly name = "get-map-area";
  readonly description = "Text map of the tiles around a city or coordinates: terrain, features, rivers, owners, cities, and every unit you can see there with its health and strength. Only explored tiles and currently visible units are shown. Use it to judge a front, a city's surroundings or a landing site.";
  readonly inputSchema = z.object({
    PlayerID: playerIDField,
    Center: z.string().describe(`${placeHint}, the center of the map`),
    Radius: z.number().int().min(1).max(8).default(5).describe("Radius in tiles"),
  });
  protected readonly arguments = ["playerID", "center", "radius"];
  protected readonly scriptFile = directScript("catalog.lua", "technologies.lua", "resources.lua", "get-map-area.lua");

  /** Run the script for the player. */
  async execute(args: z.infer<typeof this.inputSchema>) {
    return this.read(args.PlayerID, args.Center, args.Radius);
  }
}

/** Create the get-map-area tool. */
export default function createGetMapAreaTool() {
  return new GetMapAreaTool();
}
