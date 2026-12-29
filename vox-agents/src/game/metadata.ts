/**
 * @module game/metadata
 *
 * Thin wrappers around the MCP `set-metadata` / `get-metadata` tool calls used
 * throughout the strategist pipeline to record per-game audit data
 * (configured seeds, seating cycle coordinates, experiment names, etc.).
 *
 * These wrappers exist to keep the strategist (and any future) call sites
 * focused on *what* they're recording rather than the MCP plumbing. They do
 * **not** flow through `VoxContext.callTool` — that path is reserved for
 * per-player telemetry capture. Use these helpers for session-level metadata
 * that should be written once per game regardless of which player is active.
 */

import { mcpClient } from '../agents/mcp/mcp-client.js';

/** MCP answered, but refused to read or write a game's record. */
export class MetadataError extends Error {}

/** MCP refused a write because it already serves another game than the one the value belongs to. */
export class OtherGameError extends MetadataError {}

/** Call a metadata tool and return its text, or throw what it answered when it refused. */
async function callMetadata(tool: 'get-metadata' | 'set-metadata', args: { Key: string } & Record<string, unknown>): Promise<string> {
  const result = await mcpClient.callTool(tool, args) as { isError?: boolean; content?: Array<{ text?: string }> } | undefined;
  const text = result?.content?.[0]?.text;
  if (result?.isError) {
    // assertExpectedGame and set-metadata in mcp-server word this refusal the same way.
    const Refusal = args.ExpectedGameID && text?.includes(`expected game ${args.ExpectedGameID}`) ? OtherGameError : MetadataError;
    throw new Refusal(`Could not use the game's ${args.Key} record: ${text ?? `${tool} failed`}`);
  }
  return text ?? '';
}

/**
 * Read a metadata value previously written by Civ V (via the DLL) or by an
 * earlier `setMetadata` call. Returns an empty string when the key is absent
 * or the response shape is unexpected — callers that need to distinguish
 * missing from empty must check the length themselves.
 *
 * @throws {MetadataError} when MCP refuses, so its error text is never taken for a value
 */
export async function getMetadata(key: string): Promise<string> {
  return callMetadata('get-metadata', { Key: key });
}

/**
 * Write a metadata value. Numbers are stringified — MCP stores all metadata
 * as text and the strategist's set-metadata sites all wrap numeric values in
 * `String(...)` today.
 *
 * @param gameID - The game the value belongs to. MCP then refuses the write once it serves another game.
 * @throws {OtherGameError} when MCP serves another game, or {@link MetadataError} for any other refusal
 */
export async function setMetadata(key: string, value: string | number, gameID?: string): Promise<void> {
  await callMetadata('set-metadata', { Key: key, Value: String(value), ...(gameID === undefined ? {} : { ExpectedGameID: gameID }) });
}
