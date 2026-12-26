/**
 * @module strategist/direct/failed-calls
 *
 * The tool calls that the game or a tool refused. They appear at the start of the next turn with the
 * reason, because the final step of a turn has no later step in which the model could read them.
 */

import type { StepResult, Tool } from "ai";
import type { VoxContext } from "../../agents/runtime/vox-context.js";
import { isFailedToolResult } from "../../agents/tools/mcp-tools.js";
import { errorMessage } from "../../utils/errors.js";
import { extractErrorText, type StrategistParameters } from "../strategy-parameters.js";
import type { ModuleReport } from "./module.js";
import { seatState, type FailedCall } from "./seat-state.js";

/** Most failed calls shown. */
const maxFailures = 8;

/**
 * Remember the failed calls of a step, whether the tool threw or returned an error. A call to a tool
 * that the budget had closed is left out, because the next turn has nothing to correct.
 */
export function recordFailedCalls(context: VoxContext<StrategistParameters>, step: StepResult<Record<string, Tool>>, turn: number): void {
  const { closedTools, failures } = seatState(context);
  failures.push(...step.content.flatMap((part): FailedCall[] => {
    if ("toolName" in part && closedTools.includes(part.toolName)) return [];
    if (part.type === "tool-error") return [{ turn, tool: part.toolName, input: part.input, reason: errorMessage(part.error) }];
    if (part.type === "tool-result" && isFailedToolResult(part.output)) {
      return [{ turn, tool: part.toolName, input: part.input, reason: extractErrorText(part.output) }];
    }
    return [];
  }));
}

/** Cut a text to one line of at most `length` characters. */
function short(text: string, length: number): string {
  return text.replace(/\s+/g, " ").trim().slice(0, length);
}

/** Report the failed calls since the last decision, with the reasons the game gave. */
export function failedCallsReport(context: VoxContext<StrategistParameters>, turn: number): ModuleReport | undefined {
  const seat = seatState(context);
  // A failure from a later turn belongs to a timeline that a reload has replaced.
  seat.failures = seat.failures.filter((failure) => failure.turn <= turn);
  const count = seat.failures.length;
  if (count === 0) return undefined;
  const lines = seat.failures.slice(-maxFailures).map((failure) =>
    `- Turn ${failure.turn}, \`${failure.tool}\` ${short(JSON.stringify(failure.input), 300)}: ${short(failure.reason, 500)}`);
  return {
    text: ["# Your failed tool calls since your last decision", ...lines,
      "Do not repeat a failed call without fixing its cause. Ignore a failure you fixed later in the same turn."].join("\n"),
    kind: "eventful",
    settle: () => { seat.failures = seat.failures.slice(count); },
  };
}
