/**
 * @module archivist/pipeline/telepathist-prep
 *
 * Wraps the existing telepathist preparation pipeline for batch archivist use.
 * Ensures turn summaries exist in the telepathist DB before episode extraction.
 * Creates a minimal VoxContext (no MCP connection needed) and delegates to
 * the existing prepareTurnSummaries which handles resume/skip natively.
 */

import { createLogger } from '../../utils/logger.js';
import type { GameIdentifierInfo } from '../../agents/telemetry/identifier-parser.js';
import { VoxContext } from '../../agents/runtime/vox-context.js';
import { prepareTurnSummaries } from '../../telepathist/preparation/turn-preparation.js';
import { summarizerModelReference } from '../../telepathist/summarizer.js';
import { createTelepathistParameters, TelepathistParameters } from '../../telepathist/telepathist-parameters.js';
import { ensureModelsResolved } from '../../agents/models/resolution.js';
import { reloadRootPrompts } from '../../agents/prompts/prompt-files.js';

const logger = createLogger('TelepathistPrep');

/**
 * Prepares telepathist turn summaries for an archived player's telemetry database.
 * Generates missing turn summaries via the Summarizer agent (requires LLM API key).
 * Idempotent: existing summaries are skipped automatically.
 *
 * @param telemetryDbPath - Absolute path to the player's telemetry database
 * @param gameId - Game identifier
 * @param playerId - Player ID within the game
 * @param targetTurns - Optional set of specific turns to summarize (default: all available turns)
 * @returns Set of turn numbers that failed due to context window exceeded
 */
export async function prepareTelepathist(
  telemetryDbPath: string,
  gameId: string,
  playerId: number,
  targetTurns?: number[],
  modelOverride?: string,
  gameDbPath?: string
): Promise<Set<number>> {
  logger.info(`Preparing telepathist for player ${playerId} in game ${gameId}`, {
    targetTurns: targetTurns ? targetTurns.length : 'all',
  });

  // Build identifier directly — archive filenames don't match parseDatabaseIdentifier's format
  const parsedId: GameIdentifierInfo = { gameID: gameId, playerID: playerId };

  let parameters: TelepathistParameters | undefined;
  let context: VoxContext<TelepathistParameters> | undefined;

  // Verify the summarizer's model before the try below: its catch is for per-player prep
  // failures, and a model-configuration error (alias cycle, dangling alias, unknown model)
  // caught there would silently degrade every player's summaries to null text fields.
  const modelOverrides: Record<string, string> = modelOverride ? { summarizer: modelOverride } : {};
  await ensureModelsResolved([summarizerModelReference(modelOverrides)], modelOverrides);
  // Same reasoning for the summarizer's prompt folder (the root setting).
  reloadRootPrompts();

  try {
    // Opens telemetry DB (read-only) + telepathist DB (read-write, created if absent)
    parameters = await createTelepathistParameters(telemetryDbPath, parsedId);
    parameters.gameDbPath = gameDbPath;

    // Filter to specific turns if requested
    if (targetTurns) {
      const targetSet = new Set(targetTurns);
      parameters.availableTurns = parameters.availableTurns.filter(t => targetSet.has(t));
    }

    // Minimal VoxContext — no registerTools() needed.
    // The summarizer agent only needs the agent registry (auto-initialized on import)
    // and model config from env vars. No MCP connection required.
    context = new VoxContext(modelOverrides, `archivist-${gameId}-${playerId}`);
    // Transfer parameter ownership to the context: prepareTurnSummaries fans out per-turn roots
    // via withRun({ overrides: { turn } }) with no own `parameters`, so they compose over this
    // base. shutdown() closes it (see the finally below — we don't also close it explicitly).
    context.setBaseParameters(parameters);

    const contextExceededTurns = await prepareTurnSummaries(parameters, context);

    logger.info(`Telepathist prep complete for player ${playerId} in game ${gameId}`);
    return contextExceededTurns;
  } catch (error) {
    // Log and continue — extraction will proceed with null text fields
    logger.error(`Telepathist prep failed for player ${playerId} in game ${gameId}`, { error });
    return new Set<number>();
  } finally {
    if (context) {
      // shutdown() closes the base parameters we transferred via setBaseParameters(); don't
      // double-close them here.
      try { await context.shutdown(); } catch { /* ignore cleanup errors */ }
    } else if (parameters?.close) {
      // Context was never created (createTelepathistParameters threw later, or context ctor
      // failed) — close the parameters ourselves since no context owns them.
      try { await parameters.close(); } catch { /* ignore cleanup errors */ }
    }
  }
}
