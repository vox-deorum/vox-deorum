/**
 * Tool for reading a player's recorded military report
 * Gets units organized by AI type and tactical zones with unit assignments, from the newest turn
 * end at the read bound whose unit map and zones were both recorded
 */

import { ToolBase } from "../base.js";
import * as z from "zod";
import { MaxMajorCivs } from "../../knowledge/schema/base.js";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { readCheckpointRows, selectSection } from "../../knowledge/history.js";
import { confirmReportBound, noPicture, resolveReportBound, type ReportReadBound } from "../../knowledge/report-bound.js";
import { reportTurnSchema, type WireReport } from "./report-wire.js";

/**
 * Input schema for the GetMilitaryReport tool
 */
const GetMilitaryReportInputSchema = z.object({
  PlayerID: z.number().min(0).max(MaxMajorCivs - 1).describe("Player ID whose military report to retrieve"),
});

/**
 * The clean military report: unit stats and zones by label, as consumers iterate it.
 */
export type MilitaryReport = Record<string, any>;

/** The military report on the wire, with the turn it describes. */
export type MilitaryWireReport = WireReport<MilitaryReport>;

/** Wire schema: the reserved turn label and every report entry, validated together. */
export const GetMilitaryReportOutputSchema = z.object({ _Turn: reportTurnSchema }).catchall(z.any());

/**
 * Tool for retrieving military report
 */
class GetMilitaryReportTool extends ToolBase {
  /**
   * Unique identifier for the tool
   */
  readonly name = "get-military-report";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Retrieves military report for a player including units organized by AI type and tactical zones with unit assignments, as recorded at its turn end";

  /**
   * Input schema for the tool
   */
  readonly inputSchema = GetMilitaryReportInputSchema;

  /**
   * Output schema for the tool
   */
  readonly outputSchema = GetMilitaryReportOutputSchema;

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
   * Read the player's military report at the request's bound, without asking the game or writing.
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
    const { PlayerID } = args;
    const db = bound.store.getDatabase();
    // The section succeeds only when both the unit map and the zones were written
    const militaryAt = await selectSection(db, "MilitaryReport", PlayerID, bound.asOf);
    if (!militaryAt) throw noPicture(`No military report of player ${PlayerID} is recorded at or before event ${bound.asOf}`);
    const [unitRows, zoneRows] = await Promise.all([
      readCheckpointRows(db, "MilitaryUnits", militaryAt.eventId, { column: "PlayerID", value: PlayerID }),
      readCheckpointRows(db, "TacticalZones", militaryAt.eventId, { column: "PlayerID", value: PlayerID }),
    ]);
    const units = unitRows.at(-1)?.Units ?? {};
    const zones: Record<string, any> = Object.fromEntries(zoneRows.map(zone => [String(zone.ZoneID), zone]));

    // Construct the report for LLM consumption
    const results: Record<string, unknown> = {
      "Unit Stats": units
    };
    for (const zoneID in zones) {
      // Postprocessing zones
      const zone = zones[zoneID];
      const neighbors = zone.Neighbors && Array.isArray(zone.Neighbors) ?
        (zone.Neighbors as number[]).filter((n: number) => Object.prototype.hasOwnProperty.call(zones, String(n))) : [];
      const postprocessed = {
        ZoneValue: zone.Value,
        Dominance: zone.Dominance === "No Units" ? undefined : zone.Dominance,
        Posture:
          zone.FriendlyStrength > 0 &&
          zone.EnemyStrength > 0 ? zone.Posture : undefined,
        EnemyStrength: zone.EnemyStrength > 0 ? Math.round(zone.EnemyStrength / 100) : undefined,
        NeutralStrength: zone.NeutralStrength > 0 ? Math.round(zone.NeutralStrength / 100) : undefined,
        FriendlyStrength: zone.FriendlyStrength > 0 ? Math.round(zone.FriendlyStrength / 100) : undefined,
        City: zone.City ?? undefined,
        AreaID: zone.AreaID,
        Plots: zone.Plots,
        CenterX: zone.CenterX,
        CenterY: zone.CenterY,
        Units: zone.Units,
        Neighbors: neighbors.length > 0 ? neighbors : undefined,
      }
      if (zoneID === "0")
        results["Zone Unassigned"] = {
          Units: postprocessed.Units
        };
      else
        results[`${zone.Territory} ${zone.Domain} Zone ${zoneID}`] = postprocessed;
    }

    const report: MilitaryWireReport = { ...results, _Turn: militaryAt.turn };
    return report;
  }
}

/**
 * Creates a new instance of the get military report tool
 */
export default function createGetMilitaryReportTool() {
  return new GetMilitaryReportTool();
}
