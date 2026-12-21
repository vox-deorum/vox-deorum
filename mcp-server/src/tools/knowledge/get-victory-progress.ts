/**
 * Tool for reading recorded victory progress
 * Shows progress towards all victory types for all players, from the newest turn end at the read
 * bound that recorded both the progress and the player summaries deciding its visibility
 */

import { ToolBase } from "../base.js";
import * as z from "zod";
import {
  PlayerSummary,
  DominationVictoryDataSchema,
  ScienceVictoryDataSchema,
  CulturalVictoryDataSchema,
  DiplomaticVictoryDataSchema
} from "../../knowledge/schema/timed.js";
import { MaxMajorCivs, worldSubject } from "../../knowledge/schema/base.js";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { getPlayerVisibility } from "../../knowledge/helpers/visibility.js";
import { Selectable } from "kysely";
import { PlayerInformation } from "../../knowledge/schema/public.js";
import { sortBySchema } from "../../utils/schema.js";
import { readCheckpointRows, readStoredIdentities, selectSectionPair } from "../../knowledge/history.js";
import { confirmReportBound, noPicture, resolveReportBound, type ReportReadBound } from "../../knowledge/report-bound.js";
import { reportTurnSchema, type WireReport } from "./report-wire.js";

/**
 * Interface for visibility filtering context
 */
interface VisibilityContext {
  playerSummaries: Selectable<PlayerSummary>[];
  playerInfos: Selectable<PlayerInformation>[];
  viewingPlayerID: number;
}

/**
 * Report keys that hold totals or shared status instead of one player's progress
 */
const sharedVictoryKeys = new Set([
  "CapitalsNeeded",
  "PartsNeeded",
  "CivsNeeded",
  "VotesNeeded",
  "Status",
  "ActiveResolutions",
  "Proposals",
]);

/**
 * Input schema for the GetVictoryProgress tool
 */
const GetVictoryProgressInputSchema = z.object({
  PlayerID: z.number().min(0).max(MaxMajorCivs - 1).optional().describe("Optional player ID to filter victory progress based on diplomatic visibility"),
});

/**
 * The victory fields of the report
 */
const VictoryProgressReportSchema = z.object({
  DominationVictory: z.any(),
  ScienceVictory: z.any(),
  CulturalVictory: z.any(),
  DiplomaticVictory: z.any(),
});

/**
 * The clean victory progress report, as consumers read it.
 */
export type VictoryProgressReport = z.infer<typeof VictoryProgressReportSchema>;

/** The victory progress report on the wire, with the turn it describes. */
export type VictoryProgressWireReport = WireReport<VictoryProgressReport>;

/**
 * Output schema for the GetVictoryProgress tool
 */
export const GetVictoryProgressOutputSchema = VictoryProgressReportSchema.extend({ _Turn: reportTurnSchema });

/**
 * Tool for retrieving victory progress information
 */
class GetVictoryProgressTool extends ToolBase {
  /**
   * Unique identifier for the tool
   */
  readonly name = "get-victory-progress";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Retrieves progress towards all victory types for all players as recorded at a turn end, filtered by diplomatic visibility";

  /**
   * Input schema for the tool
   */
  readonly inputSchema = GetVictoryProgressInputSchema;

  /**
   * Output schema for the tool
   */
  readonly outputSchema = GetVictoryProgressOutputSchema;

  /**
   * Optional annotations for the tool
   */
  readonly annotations: ToolAnnotations = {
    readOnlyHint: true
  }

  /**
   * Optional metadata for the tool
   */
  readonly metadata = {
    autoComplete: ["PlayerID"],
    markdownConfig: ["{key}"]
  }

  /**
   * Read victory progress at the request's bound, without asking the game or writing.
   */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<z.infer<typeof this.outputSchema>> {
    const bound = await resolveReportBound();
    try {
      return await this.read(args, bound);
    } finally {
      confirmReportBound(bound);
    }
  }

  /** Read the report within an already resolved internal limit. */
  async read(args: z.infer<typeof this.inputSchema>, bound: ReportReadBound): Promise<z.infer<typeof this.outputSchema>> {
    const db = bound.store.getDatabase();
    // Progress counts only with the summaries of the same turn end, which decide its visibility
    const victoryAt = await selectSectionPair(
      db, ["VictoryProgress", worldSubject], ["PlayerSummaries", worldSubject], bound.asOf
    );
    if (!victoryAt) throw noPicture(`No victory progress with player summaries is recorded at or before event ${bound.asOf}`);
    const [victoryRows, playerSummaries, playerInfos] = await Promise.all([
      readCheckpointRows(db, "VictoryProgress", victoryAt.eventId, { column: "Key", value: 0 }),
      args.PlayerID !== undefined ? readCheckpointRows(db, "PlayerSummaries", victoryAt.eventId) : Promise.resolve([]),
      args.PlayerID !== undefined ? readStoredIdentities(db, victoryAt.eventId) : Promise.resolve([])
    ]);
    const victoryProgress = victoryRows[0];
    if (!victoryProgress) throw noPicture(`The victory progress of event ${victoryAt.eventId} has no recorded row`);

    // Parse and filter victory fields based on visibility, even when snapshots are incomplete
    const filterContext: VisibilityContext | undefined = args.PlayerID !== undefined
      ? { playerSummaries, playerInfos, viewingPlayerID: args.PlayerID }
      : undefined;

    const report: VictoryProgressWireReport = {
      DominationVictory: parseVictoryField(victoryProgress.DominationVictory, DominationVictoryDataSchema, filterContext),
      ScienceVictory: parseVictoryField(victoryProgress.ScienceVictory, ScienceVictoryDataSchema, filterContext),
      CulturalVictory: parseVictoryField(victoryProgress.CulturalVictory, CulturalVictoryDataSchema, filterContext),
      DiplomaticVictory: parseVictoryField(victoryProgress.DiplomaticVictory, DiplomaticVictoryDataSchema, filterContext),
      _Turn: victoryAt.turn,
    };
    return report;
  }
}

/**
 * Parse victory field and apply visibility filtering and sorting
 * Parses JSON strings, filters out unmet players if visibility data is provided, and sorts by schema
 */
function parseVictoryField(
  field: string | object | undefined,
  schema: z.ZodObject<any, any>,
  filterContext?: VisibilityContext
): string | object | undefined {
  // Parse JSON if it's a string
  let parsed: string | object | undefined = field;
  if (typeof field === "string") {
    try {
      parsed = JSON.parse(field);
    } catch {
      // Not JSON, return as a simple string array (status string like "Not available")
      return [field];
    }
  }

  // Apply visibility filtering and sorting if it's an object
  if (typeof parsed === "object") {
    let result = parsed;

    // Apply visibility filtering if context provided
    if (filterContext) {
      result = filterVictoryData(result, filterContext);
    }

    // Apply sorting based on schema
    return sortBySchema(result, schema);
  }

  return parsed;
}

/**
 * Helper to check if a civilization is visible to the viewing player
 * The viewing player's own progress stays without a summary; a rival needs its own
 * summary to record positive visibility, and an unmapped civilization stays hidden
 */
function isPlayerVisible(
  civName: string,
  context: VisibilityContext
): boolean {
  const playerInfo = context.playerInfos.find(info => info.Civilization === civName);
  if (!playerInfo) return false;
  if (playerInfo.Key === context.viewingPlayerID) return true;

  const targetSummary = context.playerSummaries.find(summary => summary.Key === playerInfo.Key);
  if (!targetSummary) return false;

  return getPlayerVisibility(
    context.playerSummaries,
    context.viewingPlayerID,
    playerInfo.Key
  ) > 0;
}

/**
 * Filter influence details to only show visible civilizations
 */
function filterInfluenceDetails(
  influenceDetails: Record<string, string>,
  context: VisibilityContext
): Record<string, string> {
  const filtered = { ...influenceDetails };

  for (const civName in filtered) {
    // Delete invisible civilizations
    if (!isPlayerVisible(civName, context)) {
      delete filtered[civName];
    }
  }

  return filtered;
}

/**
 * Filter player-keyed victory data based on visibility
 * Keeps shared totals and status, removes invisible rows and an unestablished
 * contender, and filters nested influence information
 */
function filterVictoryData<T extends Record<string, any>>(
  data: T,
  context: VisibilityContext
): T {
  const filtered: Record<string, any> = { ...data };

  for (const key in filtered) {
    // Keep shared totals and status
    if (sharedVictoryKeys.has(key)) {
      continue;
    }

    // Omit a contender whose visibility cannot be established; pick no replacement
    if (key === "Contender") {
      const contender = filtered[key];
      if (typeof contender === "string" && !isPlayerVisible(contender, context)) {
        delete filtered[key];
      }
      continue;
    }

    // Delete invisible players
    if (!isPlayerVisible(key, context)) {
      delete filtered[key];
      continue;
    }

    // Filter nested Influences for visible players without changing the stored row
    const playerData = filtered[key] as { Influences?: Record<string, string> };
    if (playerData?.Influences && typeof playerData.Influences === 'object') {
      filtered[key] = {
        ...playerData,
        Influences: filterInfluenceDetails(playerData.Influences, context)
      };
    }
  }

  return filtered as T;
}

/**
 * Creates a new instance of the get victory progress tool
 */
export default function createGetVictoryProgressTool() {
  return new GetVictoryProgressTool();
}
