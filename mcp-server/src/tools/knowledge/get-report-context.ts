/**
 * Tool for reading the current recorded report context: the verified game, its timeline and the
 * newest safe checkpoint and event, so a run can bind every report it reads to one moment
 */

import { ToolBase } from "../base.js";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import * as z from "zod";
import { confirmReportBound, resolveReportBound } from "../../knowledge/report-bound.js";

/**
 * Output schema for the get-report-context tool
 */
const ReportContextSchema = z.object({
  GameID: z.string().describe("The verified game the reports describe"),
  Timeline: z.string().describe("Opaque name of the current verified game connection; pass it back with AsOf"),
  CheckpointID: z.number().int().describe("Event ID of the newest fully processed turn end of any player, or -1 for none"),
  EventID: z.number().int().describe("Event ID of the newest fully processed and stored ordinary game event, or -1 for none"),
});

/** The report context a run binds its reads to. */
export type ReportContext = z.infer<typeof ReportContextSchema>;

/**
 * Tool that reads the report context from the store, without asking the game for anything
 */
class GetReportContextTool extends ToolBase {
  /**
   * Unique identifier for the tool
   */
  readonly name = "get-report-context";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Get the current game, timeline, newest recorded turn end and newest recorded event that reports can be bound to";

  /**
   * Input schema for the tool
   */
  readonly inputSchema = z.object({});

  /**
   * Output schema for the tool
   */
  readonly outputSchema = ReportContextSchema;

  /**
   * Optional annotations for the tool
   */
  readonly annotations: ToolAnnotations = {
    readOnlyHint: true,
    destructiveHint: false
  };

  /**
   * Read both heads together at entry, on the current verified timeline.
   * @throws ReportError NO_PICTURE when no verified game is connected
   */
  async execute(): Promise<ReportContext> {
    const bound = await resolveReportBound({});
    confirmReportBound(bound);
    return {
      GameID: bound.gameId,
      Timeline: bound.timeline,
      CheckpointID: bound.checkpointId,
      EventID: bound.eventId,
    };
  }
}

/**
 * Creates a new instance of the get report context tool
 */
export default function createGetReportContextTool() {
  return new GetReportContextTool();
}
