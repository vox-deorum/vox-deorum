/**
 * Tool for reading the recorded city list with visibility filtering: the newest successful city
 * section at the read bound, from a player's perspective with optional owner filtering
 */

import { ToolBase } from "../base.js";
import * as z from "zod";
import { MaxMajorCivs, worldSubject } from "../../knowledge/schema/base.js";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { cleanEventData } from "./get-events.js";
import { CityInformation } from "../../knowledge/schema/timed.js";
import { cityDetailFields, projectCityReportFields } from "../../knowledge/helpers/report-projection.js";
import { pickFields } from "../../utils/fields.js";
import { sortBySchema } from "../../utils/schema.js";
import { readCheckpointRows, selectSection } from "../../knowledge/history.js";
import { confirmReportBound, noPicture, resolveReportBound, type ReportReadBound } from "../../knowledge/report-bound.js";
import { reportTurnSchema, type WireReport } from "./report-wire.js";

/**
 * Input schema for the GetCities tool
 */
const GetCitiesInputSchema = z.object({
  PlayerID: z.number().min(0).max(MaxMajorCivs - 1).optional().describe("Player ID from whose perspective to retrieve cities"),
  Owner: z.string().optional().describe("Optional filter to retrieve only cities owned by this leader/civilization name"),
});

/**
 * Schema for city data returned by the tool
 */
const CityDataSchema = z.object({
  // Basic city information (always visible)
  ID: z.number().describe("City ID"),
  X: z.number().describe("X coordinate"),
  Y: z.number().describe("Y coordinate"),
  Population: z.number().describe("City population"),
  // Cleaning drops an empty religion, so a city without one has no field
  MajorityReligion: z.string().nullable().optional().describe("Majority religion"),
  DefenseStrength: z.number().describe("Defense strength"),
  Health: z.string().optional().describe("Remaining hit point %"),
  IsCapital: z.boolean().optional().describe("Is capital city"),
  CapitalLink: z.enum(["Industrial", "Connected", "Disconnected"]).optional().describe("Owner's link to the capital"),
  FullBlockade: z.boolean().optional().describe("Owner's city is fully blockaded"),
  IsPuppet: z.boolean().optional().describe("Is puppet city"),
  IsOccupied: z.boolean().optional().describe("Is occupied"),
  IsCoastal: z.boolean().optional().describe("Is coastal city"),

  // Detailed information (only visible to owner/team/spy)
  FoodStored: z.number().optional().describe("Current food stored"),
  FoodPerTurn: z.number().optional().describe("Food difference per turn"),
  ProductionStored: z.number().optional().describe("Current production stored"),
  ProductionPerTurn: z.number().optional().describe("Production per turn"),
  CurrentProduction: z.string().nullable().optional().describe("What is being produced"),
  ProductionTurnsLeft: z.number().optional().describe("Turns to complete production"),
  GoldPerTurn: z.number().optional().describe("Gold generated per turn"),
  SciencePerTurn: z.number().optional().describe("Science generated per turn"),
  CulturePerTurn: z.number().optional().describe("Culture generated per turn"),
  FaithPerTurn: z.number().optional().describe("Faith generated per turn"),
  TourismPerTurn: z.number().optional().describe("Tourism generated"),
  HappinessDelta: z.number().optional().describe("Happiness contribution"),
  RazingTurns: z.number().optional().describe("Turns until razed (0 if not razing)"),
  ResistanceTurns: z.number().optional().describe("Resistance turns remaining"),
  BuildingCount: z.number().optional().describe("Total number of buildings"),
  ImportantBuildings: z.array(z.string()).optional().describe("List of recent buildings (filtered by prerequisites)"),
  Wonders: z.array(z.string()).optional().describe("List of wonders (localized names)"),
  GreatWorkCount: z.number().optional().describe("Number of great works"),
});

/**
 * Schema for the tool's output.
 */
const CityGroupSchema = z.record(z.string(), CityDataSchema);

/** The clean cities report, cities by name grouped by owner, as consumers iterate it. */
export type CitiesReport = Record<string, z.infer<typeof CityGroupSchema>>;

/** The cities report on the wire: the same owner groups plus the turn it describes. */
export type CitiesWireReport = WireReport<CitiesReport>;

/** Wire schema: the reserved turn label and every owner's city group, validated together. */
export const GetCitiesOutputSchema = z.object({ _Turn: reportTurnSchema }).catchall(CityGroupSchema);

/**
 * Tool for retrieving city information with visibility controls
 */
class GetCitiesTool extends ToolBase {
  /**
   * Unique identifier for the tool
   */
  readonly name = "get-cities";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Retrieves city information from a player's perspective with optional owner filtering";

  /**
   * Input schema for the tool
   */
  readonly inputSchema = GetCitiesInputSchema;

  /**
   * Output schema for the tool
   */
  readonly outputSchema = GetCitiesOutputSchema;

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
    autoComplete: ["PlayerID", "Owner"],
    markdownConfig: ["Player: {key}", "{key}"]
  }

  /**
   * Read the city report at the request's bound, without asking the game or writing.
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
    const { PlayerID, Owner } = args;
    const db = bound.store.getDatabase();
    // The newest successful city list, even when that turn end lacks other sections
    const citiesAt = await selectSection(db, "CityInformations", worldSubject, bound.asOf);
    if (!citiesAt) throw noPicture(`No city list is recorded at or before event ${bound.asOf}`);
    const cities = await readCheckpointRows(db, "CityInformations", citiesAt.eventId);

    // Group cities by owner
    const citiesByOwner: Record<string, Record<string, z.infer<typeof CityDataSchema>>> = {};

    for (const rawCity of cities) {
      // Apply owner filter if specified
      if (Owner !== undefined && rawCity.Owner !== Owner) {
        continue;
      }

      // Check visibility level based on ownership and team. A slot that was never alive has no
      // recorded field, which counts as hidden.
      const visibility =
        args.PlayerID !== undefined ? rawCity[`Player${PlayerID}` as keyof CityInformation] : 2;
      if (visibility !== 1 && visibility !== 2) continue;

      const city = projectCityReportFields(rawCity, visibility) as typeof rawCity;

      // Build city data object
      let cityData: any = {
        ID: city.Key,
        X: city.X,
        Y: city.Y,
        Population: city.Population,
        MajorityReligion: city.MajorityReligion,
        DefenseStrength: city.DefenseStrength,
        Health: city.HitPoints === city.MaxHitPoints ? undefined : 
          Math.round(city.HitPoints / city.MaxHitPoints * 100) + "%",
        IsPuppet: city.IsPuppet === 1,
        IsOccupied: city.IsOccupied === 1,
        IsCoastal: city.IsCoastal === 1,
        Wonders: city.Wonders,
        RazingTurns: city.RazingTurns === 0 ? -1 : city.RazingTurns,
        ResistanceTurns: city.ResistanceTurns === 0 ? -1 : city.ResistanceTurns,
      };
      if (visibility === 2) {
        // Full visibility - include all fields
        cityData = {
          ...cityData,
          ...pickFields(city, cityDetailFields),
        };
      }

      // Clean and validate the data
      const cleanedData = cleanEventData(cityData, false);
      if (PlayerID !== undefined && PlayerID === rawCity.MajorOwnerID) {
        if (!rawCity.IsCapital && rawCity.CapitalLink) cleanedData.CapitalLink = rawCity.CapitalLink;
        if (rawCity.FullBlockade != null) cleanedData.FullBlockade = rawCity.FullBlockade === 1;
      }
      // Initialize owner object if needed
      if (!citiesByOwner[city.Owner])
        citiesByOwner[city.Owner] = {};
      citiesByOwner[city.Owner][city.Name] = sortBySchema(cleanedData as z.infer<typeof CityDataSchema>, CityDataSchema);
    }

    // An index-signature type cannot exempt _Turn from its entries, so the label is asserted on
    const report = { ...citiesByOwner, _Turn: citiesAt.turn } as CitiesWireReport;
    return report;
  }
}

/**
 * Creates a new instance of the get cities tool
 */
export default function createGetCitiesTool() {
  return new GetCitiesTool();
}
