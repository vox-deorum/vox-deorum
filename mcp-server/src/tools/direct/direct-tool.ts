/**
 * Shared base of the direct-control tools.
 *
 * Every tool runs one script from `lua/direct/`, with `helpers.lua` in front. A script returns
 * `{ Text }` on success or `{ Error }` when the request is not legal or not possible. The text goes to
 * the model, and an error is thrown, so the model sees a failed call with the game's reason.
 *
 * All scripts report only what the player could see on screen.
 */

import * as z from "zod";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { LuaFunctionTool } from "../abstract/lua-function.js";
import { MaxMajorCivs } from "../../knowledge/schema/base.js";

/** What a direct-control script returns. */
export interface DirectScriptResult {
  Text?: string;
  Error?: string;
}

/** What a direct-control tool returns to its caller. */
export interface DirectToolResult {
  Success: boolean;
  Result: string;
}

/** The acting player, filled in from the agent's context. */
export const playerIDField = z.number().int().min(0).max(MaxMajorCivs - 1).describe("ID of the player");

/** How a place can be written, for field descriptions. */
export const placeHint = 'A city name (yours or a known foreign city) or coordinates as "X,Y"';

/** The files of a direct-control script: `helpers.lua` and the given scripts from `lua/direct/`. */
export function directScript(...files: string[]): string[] {
  return ["helpers.lua", ...files].map(file => `direct/${file}`);
}

/** Return the script's result, or throw the game's reason. */
export function unpackDirectResult(
  toolName: string,
  response: { Success: boolean; Result?: unknown; Error?: { Code: string; Message: string } }
): DirectScriptResult & Record<string, unknown> {
  if (!response.Success) {
    throw new Error(`${toolName}: the game could not run the request (${response.Error?.Code ?? "UNKNOWN"}: ${response.Error?.Message ?? "no details"}).`);
  }
  const result = (response.Result ?? {}) as DirectScriptResult & Record<string, unknown>;
  if (result.Error) throw new Error(result.Error);
  return result;
}

/** Base class for direct-control tools that only show the game. */
export abstract class DirectTextTool extends LuaFunctionTool<string> {
  readonly annotations: ToolAnnotations = { readOnlyHint: true };
  readonly metadata = { autoComplete: ["PlayerID"] };
  protected resultSchema = z.string();

  /** Run the script and return its text. */
  protected async read(...args: unknown[]): Promise<DirectToolResult> {
    const result = unpackDirectResult(this.name, await this.call(...args));
    return { Success: true, Result: result.Text ?? "" };
  }
}
