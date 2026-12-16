import { gameDatabase } from "../../server.js";
import { DatabaseQueryTool } from "../abstract/database-query.js";
import type { Kysely } from "kysely";
import type { DB } from "../../database/database.js";
import * as z from "zod";
import * as changeCase from "change-case";

/**
 * Schema for civilization summary information
 */
export const CivilizationSummarySchema = z.object({
  Type: z.string().optional(),
  Name: z.string(),
  Uniques: z.array(z.string()).optional(),
  Leader: z.string()
});

/**
 * Schema for full civilization information including relations
 */
const CivilizationReportSchema = CivilizationSummarySchema.extend({
  Abilities: z.array(z.object({
    Type: z.string(),
    Name: z.string(),
    Help: z.string(),
    Replacing: z.string().optional(),
    PrereqTech: z.string().optional()
  })),
  PreferredVictory: z.string()
});

type CivilizationSummary = z.infer<typeof CivilizationSummarySchema>;
type CivilizationReport = z.infer<typeof CivilizationReportSchema>;

/**
 * Tool for querying civilization information from the game database
 */
class GetCivilizationTool extends DatabaseQueryTool<CivilizationSummary, CivilizationReport> {
  /**
   * Unique identifier for the get civilization tool
   */
  readonly name = "get-civilization";

  /**
   * Human-readable description of the get civilization tool
   */
  readonly description = "Retrieves civilization and leader information from the Civilization V game database with listing and fuzzy search capabilities";

  /**
   * Schema for civilization summary
   */
  protected readonly summarySchema = CivilizationSummarySchema;

  /**
   * Schema for full civilization information
   */
  protected readonly fullSchema = CivilizationReportSchema;

  /**
   * Fetch civilization summaries from database
   */
  protected async fetchSummaries(): Promise<CivilizationSummary[]> {
    const db = gameDatabase.getDatabase();
    
    // Get all civilizations with their leaders and traits (each leader has exactly one trait)
    const civilizations = await db
      .selectFrom("Civilizations")
      .innerJoin("Civilization_Leaders as cl", "Civilizations.Type", "cl.CivilizationType")
      .innerJoin("Leaders", "cl.LeaderheadType", "Leaders.Type")
      .leftJoin("Leader_Traits as lt", "Leaders.Type", "lt.LeaderType")
      .leftJoin("Traits", "lt.TraitType", "Traits.Type")
      .select([
        'Civilizations.Type', 
        'Civilizations.ShortDescription as Name',
        'Leaders.Description as Leader',
        'Traits.Description as TraitDescription'
      ])
      .where('Civilizations.Playable', '=', 1)
      .execute();

    // Get abilities for each civilization
    const summaries: CivilizationSummary[] = [];
    
    for (const civ of civilizations) {
      const abilities: string[] = [];
      
      // Get unique units
      const uniqueUnits = await uniqueUnitRows(db, civ.Type)
        .select([
          'Units.Description as UniqueName',
          'DefaultUnit.Description as ReplacesName',
          't.Description as PrereqTechName'
        ])
        .execute();

      for (const unit of uniqueUnits) {
        if (unit.UniqueName && unit.ReplacesName) {
          abilities.push(`Unique Unit: ${unit.UniqueName}, Replacing ${unit.ReplacesName} (Requires technology: ${unit.PrereqTechName || 'None'})`);
        }
      }
      
      // Get unique buildings
      const uniqueBuildings = await uniqueBuildingRows(db, civ.Type)
        .select([
          'Buildings.Description as UniqueName',
          'DefaultBuilding.Description as ReplacesName',
          't.Description as PrereqTechName'
        ])
        .execute();

      for (const building of uniqueBuildings) {
        if (building.UniqueName && building.ReplacesName) {
          abilities.push(`Unique Building: ${building.UniqueName}, Replacing ${building.ReplacesName} (Requires technology: ${building.PrereqTechName || 'None'})`);
        }
      }

      // Get unique improvements
      const uniqueImprovements = await uniqueImprovementRows(db, civ.Type)
        .select([
          'Improvements.Description as UniqueName',
          'Improvements.Help as UniqueHelp',
          't.Description as PrereqTechName'
        ])
        .execute();

      for (const improvement of uniqueImprovements) {
        if (improvement.UniqueName) {
          abilities.push(`Unique Improvement: ${improvement.UniqueName} (${improvement.UniqueHelp}); Requires technology: ${improvement.PrereqTechName || 'None'}`);
        }
      }
      
      // Add leader trait as ability (already fetched in the main query)
      if (civ.TraitDescription) {
        abilities.push(`Civilization Ability: ${civ.TraitDescription}`);
      }
      
      summaries.push({
        Type: civ.Type,
        Name: civ.Name!,
        Uniques: abilities,
        Leader: civ.Leader!
      });
    }
    
    return summaries;
  }
  
  protected fetchFullInfo = getCivilization;
}

/**
 * Creates a new instance of the get civilization tool
 */
export default function createGetCivilizationTool() {
  return new GetCivilizationTool();
}

/**
 * Query a civilization's unique units with their replaced unit and prerequisite technology
 */
function uniqueUnitRows(db: Kysely<DB>, civType: string) {
  return db
    .selectFrom("Civilization_UnitClassOverrides")
    .innerJoin("Units", "Civilization_UnitClassOverrides.UnitType", "Units.Type")
    .innerJoin("UnitClasses", "Civilization_UnitClassOverrides.UnitClassType", "UnitClasses.Type")
    .innerJoin("Units as DefaultUnit", "UnitClasses.DefaultUnit", "DefaultUnit.Type")
    .leftJoin("Technologies as t", "Units.PrereqTech", "t.Type")
    .where('Civilization_UnitClassOverrides.CivilizationType', '=', civType);
}

/**
 * Query a civilization's unique buildings with their replaced building and prerequisite technology
 */
function uniqueBuildingRows(db: Kysely<DB>, civType: string) {
  return db
    .selectFrom("Civilization_BuildingClassOverrides")
    .innerJoin("Buildings", "Civilization_BuildingClassOverrides.BuildingType", "Buildings.Type")
    .innerJoin("BuildingClasses", "Civilization_BuildingClassOverrides.BuildingClassType", "BuildingClasses.Type")
    .innerJoin("Buildings as DefaultBuilding", "BuildingClasses.DefaultBuilding", "DefaultBuilding.Type")
    .leftJoin("Technologies as t", "Buildings.PrereqTech", "t.Type")
    .where('Civilization_BuildingClassOverrides.CivilizationType', '=', civType);
}

/**
 * Query a civilization's unique improvements with their build and prerequisite technology
 */
function uniqueImprovementRows(db: Kysely<DB>, civType: string) {
  return db
    .selectFrom("Improvements")
    .leftJoin("Builds", "Improvements.Type", "Builds.ImprovementType")
    .leftJoin("Technologies as t", "Builds.PrereqTech", "t.Type")
    .where('Improvements.CivilizationType', '=', civType)
    .where('Improvements.SpecificCivRequired', '=', 1);
}

/**
 * Fetch full civilization information for a specific civilization
 */
async function getCivilization(civType: string) {
  const db = gameDatabase.getDatabase();
  
  // Fetch base civilization info with leader and trait (each leader has exactly one trait)
  const civ = await db
    .selectFrom('Civilizations')
    .innerJoin('Civilization_Leaders as cl', 'Civilizations.Type', 'cl.CivilizationType')
    .innerJoin('Leaders', 'cl.LeaderheadType', 'Leaders.Type')
    .leftJoin('Leader_Traits as lt', 'Leaders.Type', 'lt.LeaderType')
    .leftJoin('Traits', 'lt.TraitType', 'Traits.Type')
    .select([
      'Civilizations.Type',
      'Civilizations.ShortDescription',
      'Leaders.Description as LeaderName',
      'Leaders.PrimaryVictoryPursuit',
      'Traits.ShortDescription as TraitShortDescription',
      'Traits.Description as TraitDescription'
    ])
    .where('Civilizations.Type', '=', civType)
    .executeTakeFirst();
  
  if (!civ) {
    throw new Error(`Civilization ${civType} not found`);
  }
  
  // Build detailed abilities list
  const abilities: Array<{Type: string, Name: string, Help: string, Replacing?: string, PrereqTech?: string}> = [];

  // Get unique units with details
  const uniqueUnits = await uniqueUnitRows(db, civType)
    .select([
      'Units.Description as UniqueName',
      'Units.Help as UniqueHelp',
      'Units.Strategy as UniqueStrategy',
      'DefaultUnit.Description as ReplacesName',
      't.Description as PrereqTechName'
    ])
    .execute();

  for (const unit of uniqueUnits) {
    if (unit.UniqueName) {
      abilities.push({
        Type: 'Unit',
        Name: unit.UniqueName,
        Help: unit.UniqueStrategy || unit.UniqueHelp || 'Unique unit',
        Replacing: unit.ReplacesName || undefined,
        PrereqTech: unit.PrereqTechName || undefined
      });
    }
  }
  
  // Get unique buildings with details
  const uniqueBuildings = await uniqueBuildingRows(db, civType)
    .select([
      'Buildings.Description as UniqueName',
      'Buildings.Help as UniqueHelp',
      'Buildings.Strategy as UniqueStrategy',
      'DefaultBuilding.Description as ReplacesName',
      't.Description as PrereqTechName'
    ])
    .execute();

  for (const building of uniqueBuildings) {
    if (building.UniqueName) {
      abilities.push({
        Type: 'Building',
        Name: building.UniqueName,
        Help: building.UniqueStrategy || building.UniqueHelp || 'Unique building',
        Replacing: building.ReplacesName || undefined,
        PrereqTech: building.PrereqTechName || undefined
      });
    }
  }

  // Get unique improvements with details
  const uniqueImprovements = await uniqueImprovementRows(db, civType)
    .select([
      'Improvements.Description as UniqueName',
      'Improvements.Help as UniqueHelp',
      't.Description as PrereqTechName'
    ])
    .execute();

  for (const improvement of uniqueImprovements) {
    if (improvement.UniqueName) {
      abilities.push({
        Type: 'Improvement',
        Name: improvement.UniqueName,
        Help: improvement.UniqueHelp || 'Unique improvement',
        PrereqTech: improvement.PrereqTechName || undefined
      });
    }
  }
  
  // Add leader trait as ability (already fetched in the main query)
  if (civ.TraitShortDescription) {
    abilities.push({
      Type: 'Ability',
      Name: civ.TraitShortDescription,
      Help: civ.TraitDescription || 'Unique leader ability'
    });
  }

  // Construct the full civilization object
  return {
    Type: civ.Type,
    Name: civ.ShortDescription!,
    Abilities: abilities,
    Leader: civ.LeaderName!,
    PreferredVictory: changeCase.pascalCase(civ.PrimaryVictoryPursuit!).substring(14)
  };
}