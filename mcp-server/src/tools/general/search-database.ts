/**
 * Tool for fuzzy searching across all database-related tools
 */

import { ToolBase } from "../base.js";
import * as z from "zod";
import { search } from "fast-fuzzy";
import { getTool } from "../index.js";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { createLogger } from "../../utils/logger.js";

const logger = createLogger('SearchDatabaseTool');

// Field weights for database searches, where higher values count more towards relevance
const fieldWeights: Record<string, number> = {
  Name: 3.0,
  Type: 2.0,
  Help: 1.0,
  Description: 1.0,
  Strategy: 1.0,
  Branch: 1.0,
  Era: 1.0
};

// Minimum weighted score for a search result to be included
const searchThreshold = 0.6;

/**
 * Fuse ranked lists with Reciprocal Rank Fusion and return the keys, best first.
 * Each list adds 1 / (60 + rank) to a key's score, with rank starting at 1.
 */
function reciprocalRankFusion(rankedLists: { key: string }[][]): string[] {
  const scores = new Map<string, number>();
  for (const list of rankedLists) {
    list.forEach((item, index) => {
      scores.set(item.key, (scores.get(item.key) ?? 0) + 1 / (60 + index + 1));
    });
  }
  return Array.from(scores).sort((a, b) => b[1] - a[1]).map(([key]) => key);
}

/**
 * Rank items by a weighted fuzzy score across common summary fields, best first. A complete name
 * or stable type always scores 1, so sparse catalogs can still identify an item.
 */
function weightedFuzzySearch(keyword: string, items: Record<string, unknown>[]): Record<string, unknown>[] {
  const normalizedKeyword = keyword.toLowerCase();
  const totalWeight = Object.values(fieldWeights).reduce((sum, weight) => sum + weight, 0);

  const scoredItems = items.map(item => {
    let weightedScore = 0;

    // Search each field on its own and accumulate its weighted score
    for (const [field, weight] of Object.entries(fieldWeights)) {
      const fieldValue = item[field];
      if (fieldValue) {
        // Search just this field without threshold
        const matches = search(keyword, [fieldValue], {
          threshold: 0,
          returnMatchData: true
        });

        if (matches.length > 0) {
          // fast-fuzzy returns scores where higher is better (0-1 range)
          const fieldScore = matches[0].score;
          weightedScore += fieldScore * weight;
        }
      }
    }

    // A complete name or stable type identifies an item even when secondary fields are sparse.
    const exactIdentity = (typeof item.Name === 'string' && item.Name.toLowerCase() === normalizedKeyword)
      || (typeof item.Type === 'string' && item.Type.toLowerCase() === normalizedKeyword);
    const normalizedScore = exactIdentity ? 1 : weightedScore / totalWeight;

    return {
      item,
      score: normalizedScore
    };
  });

  // Filter by threshold and sort by score descending
  return scoredItems
    .filter(result => result.score >= searchThreshold)
    .sort((a, b) => b.score - a.score)
    .map(result => result.item);
}

// List of database tools to search (excluding strategy tools)
const searchableTools = [
  'getTechnology',
  'getPolicy',
  'getBuilding',
  'getProject',
  'getCivilization',
  'getUnit',
  'getFlavors'
] as const;

// Human-readable tool type names
const toolTypeNames: Record<typeof searchableTools[number], string> = {
  getTechnology: 'Technology',
  getPolicy: 'Policy',
  getBuilding: 'Building',
  getProject: 'Project',
  getCivilization: 'Civilization',
  getUnit: 'Unit',
  getFlavors: 'Flavor'
};

/**
 * Input schema for the search database tool
 */
const SearchDatabaseInputSchema = z.object({
  Keywords: z.array(z.string()).describe("Keywords to search for across all database tools"),
  MaxResults: z.number().optional().default(10).describe("Maximum number of results to return (default: 10)")
});

/**
 * Output schema for the search database tool
 */
const SearchDatabaseOutputSchema = z.record(
  z.string(),
  z.object({
    Relevance: z.number()
  }).passthrough()
);

/**
 * Tool for searching across all database-related tools with fuzzy matching and reranking
 */
class SearchDatabaseTool extends ToolBase {
  /**
   * Unique identifier for the tool
   */
  readonly name = "search-database";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Searches across all database tools (technologies, policies, buildings, projects, civilizations, units, flavors) using fuzzy matching and returns reranked results";

  /**
   * Input schema for the tool
   */
  readonly inputSchema = SearchDatabaseInputSchema;

  /**
   * Output schema for the tool
   */
  readonly outputSchema = SearchDatabaseOutputSchema;

  /**
   * Optional annotations for the tool
   */
  readonly annotations: ToolAnnotations = {
    readOnlyHint: true
  };

  /**
   * Execute the search across all database tools
   */
  async execute(args: z.infer<typeof SearchDatabaseInputSchema>): Promise<z.infer<typeof SearchDatabaseOutputSchema>> {
    try {
      // Collect all ranked lists for RRF and the first copy of each key's data
      const rankedLists: Array<Array<{ key: string; data: any }>> = [];
      const itemDataByKey = new Map<string, Record<string, unknown>>();

      // Search each tool with each keyword
      for (const keyword of args.Keywords) {
        for (const toolName of searchableTools) {
          const tool = getTool(toolName);
          if (!tool) {
            logger.warn(`Tool ${toolName} not found`);
            continue;
          }

          try {
            // Get cached summaries
            const summaries = await (tool as unknown as { getSummaries(): Promise<Record<string, unknown>[]> }).getSummaries();

            // Perform weighted fuzzy search
            const matches = weightedFuzzySearch(keyword, summaries);

            // Convert matches to ranked list with unique keys
            const typeName = toolTypeNames[toolName];
            const rankedList = matches.map(item => {
              const itemName = (item.Name || item.Type || 'Unknown') as string;
              const key = `${typeName}: ${itemName}`;

              // Copy the result without Type, as the summaries are the tool's shared cache
              const { Type: _type, ...data } = item;

              // Keep the first item found for a key, which is the one the search returned
              if (!itemDataByKey.has(key)) itemDataByKey.set(key, data);

              return {
                key,
                data
              };
            });

            if (rankedList.length > 0) {
              rankedLists.push(rankedList);
            }
          } catch (error) {
            logger.error(`Error searching tool ${toolName}:`, error);
          }
        }
      }

      // Use Reciprocal Rank Fusion to combine all ranked lists
      const fusedKeys = reciprocalRankFusion(rankedLists);

      // Build result record with relevance scores
      const results: Record<string, any> = {};
      const maxResults = Math.min(args.MaxResults, fusedKeys.length);

      for (let i = 0; i < maxResults; i++) {
        const key = fusedKeys[i];
        const itemData = itemDataByKey.get(key)!;

        // Calculate relevance as inverse of rank (1.0 for first, decreasing)
        const relevance = 1.0 - (i / fusedKeys.length);

        results[key] = {
          Relevance: relevance,
          ...itemData
        };
      }

      return results;
    } catch (error) {
      logger.error("Search database error:", error);
      return {};
    }
  }
}

/**
 * Creates a new instance of the search database tool
 */
export default function createSearchDatabaseTool() {
  return new SearchDatabaseTool();
}
