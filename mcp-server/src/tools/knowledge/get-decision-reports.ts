/**
 * Read the latest completed own turn end for an active seat, with one internal limit.
 */
import type { ReportReadBound } from "../../knowledge/report-bound.js";
import type { Kysely } from "kysely";
import type { KnowledgeDatabase } from "../../knowledge/schema/base.js";
import * as z from "zod";
import { ToolBase } from "../base.js";
import { getTools } from "../index.js";
import { confirmReportBound, noPicture, resolveReportBound } from "../../knowledge/report-bound.js";
import { GetPlayersOutputSchema } from "./get-players.js";
import { GetCitiesOutputSchema } from "./get-cities.js";
import { GetOptionsInputSchema, GetOptionsOutputSchema } from "./get-options.js";
import { GetMilitaryReportOutputSchema } from "./get-military-report.js";
import { GetVictoryProgressOutputSchema } from "./get-victory-progress.js";
import { GetEventsOutputSchema } from "./get-events.js";

export const decisionReportsInputSchema = GetOptionsInputSchema.extend({
  After: z.number().int().describe("Only include events after this ID"),
});

export const decisionReportsSchema = z.object({
  GameID: z.string().describe("Verified game the reports describe"),
  Timeline: z.string().describe("Verified game connection the reports describe"),
  CheckpointID: z.number().int().describe("Event ID of the selected completed own turn end"),
  Reports: z.object({
    "get-players": GetPlayersOutputSchema,
    "get-cities": GetCitiesOutputSchema,
    "get-options": GetOptionsOutputSchema,
    "get-military-report": GetMilitaryReportOutputSchema,
    "get-victory-progress": GetVictoryProgressOutputSchema,
    "get-events": GetEventsOutputSchema,
  }).describe("The five state reports and consolidated events keyed by tool name"),
});

export type DecisionReports = z.infer<typeof decisionReportsSchema>;

class GetDecisionReportsTool extends ToolBase {
  readonly name = "get-decision-reports";
  readonly description = "Read decision reports and events through the player's latest completed own turn end";
  readonly inputSchema = decisionReportsInputSchema;
  readonly outputSchema = decisionReportsSchema;
  readonly annotations = { readOnlyHint: true };

  /** Select the completion (even if unsteered or failed), then read its usable sections. */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<DecisionReports> {
    const latest = await resolveReportBound();
    try {
      const completion = await latest.store.getDatabase().selectFrom("TurnCheckpoints").selectAll()
        .where("PlayerID", "=", args.PlayerID)
        .where("EventID", "<=", latest.checkpointId)
        .orderBy("EventID", "desc").limit(1).executeTakeFirst();
      if (!completion) throw noPicture(`No completed turn end for player ${args.PlayerID}`);
      const bound = { ...latest, asOf: completion.EventID, decision: true, completion };
      return await readBundle(args, bound, latest.gameId, latest.timeline);
    } finally {
      confirmReportBound(latest);
    }
  }
}

/** Create the read-only decision refresh tool. */
export default function createGetDecisionReportsTool() {
  return new GetDecisionReportsTool();
}

/** Read all six reports with one viewer and inclusive completion limit. */
async function readBundle(
  args: z.infer<typeof decisionReportsInputSchema>, bound: ReportReadBound, gameId: string, timeline: string
): Promise<DecisionReports> {
  const tools = getTools();
  const viewer = { PlayerID: args.PlayerID };
  const [players, cities, options, military, victory, events] = await Promise.all([
    tools.getPlayers.read(viewer, bound),
    tools.getCities.read(viewer, bound),
    tools.getOptions.read({ ...viewer, Mode: args.Mode }, bound),
    tools.getMilitaryReport.read(viewer, bound),
    tools.getVictoryProgress.read(viewer, bound),
    tools.getEvents.read({ ...viewer, After: args.After }, bound),
  ]);
  return {
    GameID: gameId,
    Timeline: timeline,
    CheckpointID: bound.asOf,
    Reports: {
      "get-players": players, "get-cities": cities, "get-options": options,
      "get-military-report": military, "get-victory-progress": victory, "get-events": events,
    },
  };
}

/** Resolve only the recorded completion. Connection tokens are opaque and aren't stored in the archive. */
export async function readArchivedDecisionReports(
  db: Kysely<KnowledgeDatabase>, turn: number, input: unknown, output: unknown
): Promise<DecisionReports> {
  const args = decisionReportsInputSchema.parse(input);
  const { GameID, Timeline, CheckpointID } = decisionReportsSchema.omit({ Reports: true }).parse(output);
  const game = await db.selectFrom("GameMetadata").select("Value").where("Key", "=", "gameId").executeTakeFirst();
  if (!Timeline || game?.Value !== GameID) throw noPicture("Missing or mismatched game identity");
  const completion = await db.selectFrom("TurnCheckpoints").selectAll()
    .where("PlayerID", "=", args.PlayerID).where("Turn", "=", turn)
    .where("EventID", "=", CheckpointID).executeTakeFirst();
  if (!completion) throw noPicture("Recorded turn end unavailable");
  return readBundle(args, {
    store: { getDatabase: () => db }, asOf: CheckpointID, decision: true, completion,
    ceiling: Infinity, archived: true, tacticalFlavors: false,
  }, GameID, Timeline);
}
