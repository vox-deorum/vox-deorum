/**
 * @module utils/mcp
 * @description MCP (Model Context Protocol) utility functions for formatting responses
 *
 * Provides helper functions to convert various data types into the standardized
 * MCP CallToolResult format, which requires a content array with typed content items.
 *
 * @example
 * ```typescript
 * import { wrapResults } from './utils/mcp.js';
 *
 * // String result
 * const result1 = wrapResults("Hello");
 * // { content: [{ type: "text", text: "Hello" }] }
 *
 * // Object result
 * const result2 = wrapResults({ key: "value" });
 * // { content: [{ type: "text", text: "{\n  \"key\": \"value\"\n}" }], structuredContent: {...} }
 * ```
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { ToolBase } from "../tools/base.js";
import * as z from "zod";
import { createLogger } from "./logger.js";
import { knowledgeManager } from "../server.js";

const logger = createLogger('MCP');

/**
 * Wraps tool execution results into the proper MCP CallToolResult format
 *
 * Converts various data types (string, number, boolean, array, object) into the
 * standardized MCP CallToolResult format. The function intelligently handles:
 * - Already formatted CallToolResult objects (pass-through)
 * - Primitive types (string, number, boolean)
 * - Arrays (recursively wraps each element)
 * - Objects (serializes to JSON with structured content)
 * - Null/undefined values (returns success message)
 *
 * @param result - The raw result from tool execution (can be any type)
 * @returns A properly formatted CallToolResult with content array
 *
 * @example
 * ```typescript
 * // String result
 * wrapResults("Success");
 * // Returns: { content: [{ type: "text", text: "Success" }] }
 *
 * // Object result with structured content
 * wrapResults({ players: 8, turn: 150 });
 * // Returns: {
 * //   content: [{ type: "text", text: "{\n  \"players\": 8,\n  \"turn\": 150\n}" }],
 * //   structuredContent: { players: 8, turn: 150 }
 * // }
 *
 * // Array result
 * wrapResults([1, 2, 3]);
 * // Recursively wraps each element
 * ```
 */
export function wrapResults(result: unknown): CallToolResult {
  // If result is already in CallToolResult format, return as-is
  if (result && typeof result === 'object' && 'content' in result && Array.isArray(result.content)) {
    return result as CallToolResult;
  }

  // Handle null/undefined results
  if (result === null || result === undefined) {
    return {
      content: [
        {
          type: "text",
          text: "Tool execution completed successfully with no output"
        }
      ]
    };
  }

  // Handle string results
  if (typeof result === 'string') {
    return {
      content: [
        {
          type: "text",
          text: result
        }
      ]
    };
  }

  // Handle primitive types (number, boolean)
  if (typeof result === 'number' || typeof result === 'boolean') {
    return {
      content: [
        {
          type: "text",
          text: String(result)
        }
      ]
    };
  }

  // Handle arrays - call recursively on each element. The MCP spec requires
  // `structuredContent` to be a record, so a root-level array is omitted from it
  // (a non-conforming array there fails client-side validation and, for the
  // strategist, kills the game process). Tools that need structured output should
  // wrap their list in an object, e.g. `{ messages: [...] }`.
  if (Array.isArray(result)) {
    return {
      content: result.flatMap(item => wrapResults(item).content)
    };
  } else if (typeof result === 'object') {
    // Handle objects - serialize to JSON. Structured content drops undefined values the same way
    // the JSON text does, so the SDK validates what clients receive.
    return {
      content: [{
        type: "text",
        text: JSON.stringify(result, null, 2)
      }],
      structuredContent: dropUndefined(result) as Record<string, unknown>
    };
  }

  // Fallback for any other type
  return {
    content: [
      {
        type: "text",
        text: String(result)
      }
    ]
  };
}

/**
 * Copy plain objects and arrays without their undefined properties, as JSON serialization would.
 * Other values, such as dates, are returned unchanged.
 */
export function dropUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropUndefined);
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return value;
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item !== undefined) result[key] = dropUndefined(item);
  }
  return result;
}
/**
 * Register a tool on one McpServer with its input and output schemas, so the SDK
 * validates arguments and structured results exactly as clients will see them.
 * An object output schema is passed whole, so its catchall keys and extensions are kept. Other
 * output schemas, such as a record, a union or a boolean, are not given to the SDK, which can
 * neither list nor validate them.
 * Execution errors become MCP error results instead of protocol failures.
 */
export function registerToolOnServer(server: McpServer, tool: ToolBase): void {
  const output = tool.getOutputSchema();
  server.registerTool(
    tool.name,
    {
      title: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema.shape,
      outputSchema: output instanceof z.ZodObject ? output : undefined,
      annotations: tool.annotations,
      _meta: tool.metadata
    },
    (async (args: z.infer<typeof tool.inputSchema>) => {
      logger.debug(`Handling tool request ${tool.name}`, args);
      try {
        // Bind the call to the current game's store, so a game switch waits for it to finish
        const results = await knowledgeManager.runAdmitted(() => tool.execute(args));
        logger.debug(`Finishing tool request ${tool.name}`);
        return wrapResults(results);
      } catch (error: unknown) {
        const message = `Error executing tool ${tool.name}: ${error instanceof Error ? error.message : "unknown"}`;
        logger.error(message, error);
        return {
          isError: true,
          content: [{ type: "text", text: message }]
        };
      }
    }) as any
  );
}
