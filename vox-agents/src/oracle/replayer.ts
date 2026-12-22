/**
 * @module oracle/replayer
 *
 * Replay phase: loads RetrievedRows (from memory or disk), applies modifyPrompt,
 * runs each through the LLM via VoxContext, and writes result CSV + trails.
 * Supports multiple models per source row when modelOverride returns an array.
 * Rows that ran with files get a bash tool over a disposable copy of the seat's workspace,
 * pinned to the commit the original run started from.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { VoxContext } from '../agents/runtime/vox-context.js';
import { agentRegistry } from '../agents/runtime/agent-registry.js';
import { processManager } from '../agents/runtime/process-manager.js';
import { OracleAgent } from './oracle-agent.js';
import type { ExecuteTokenOutput } from '../agents/runtime/vox-run.js';
import { VoxSpanExporter } from '../agents/telemetry/vox-exporter.js';
import { mcpClient } from '../agents/mcp/mcp-client.js';
import { spanProcessor } from '../instrumentation.js';
import { config as appConfig } from '../agents/config/load.js';
import { createLogger } from '../utils/logger.js';
import { errorMessage } from '../utils/errors.js';
import { resolveModel } from './utils/model-resolver.js';
import { runOracleTaskChains, type OracleTaskFactory } from './run-control.js';
import { replaceToolsWithSchemaOnly } from './utils/schema-tools.js';
import { getTrailBase, getTrailPaths, readReplayCache, resolvePath, writeCsv, writeTrail } from './utils/output.js';
import { startBatchManager, shutdownBatchManager } from './batch/batch-manager.js';
import { unrecordedRunContext } from './types.js';
import { discoverDbPath } from './utils/db-resolver.js';
import { createBashTool, bashToolName } from '../agents/tools/bash-tool.js';
import { validatePromptsSetting } from '../agents/prompts/prompt-files.js';
import { ReplayWorkspace } from '../agents/workspace/replay-workspace.js';
import type { PromptsSetting, ResolvedFilesConfig } from '../types/config.js';
import type {
  OracleConfig,
  OracleParameters,
  OracleInput,
  ReplayResult,
  RetrievedRow,
  OriginalPromptContext,
  ExtractionContext,
} from './types.js';
import type { Model } from '../types/index.js';

const logger = createLogger('OracleReplayer');

/** Marker on a task that shutdown dropped before it ran, rather than a real replay failure. */
const INTERRUPTED_ERROR = 'Interrupted by shutdown';

/** One replay of a retrieved row with one model. */
interface ReplayTask {
  retrieved: RetrievedRow;
  resolvedModel: Model;
  suffix: string;
  /** 1-based index when the same model replays the row several times */
  repetition?: number;
  /** Mark the end of the prompt for prompt caching */
  cachePrompt?: boolean;
}

/**
 * Whether a model reuses a repeated prompt through Anthropic prompt caching: the direct Anthropic
 * provider, the Claude Code CLI (which caches within its live query), or a Claude model served
 * elsewhere.
 */
function cachesLikeAnthropic(model: Model): boolean {
  return model.provider === 'anthropic' || model.provider === 'claude-code' || model.name.includes('claude');
}

/**
 * Groups one row's tasks into a chain per full resolved model configuration, keeping the order
 * each model first appears. Name-based repetition numbers stay separate from identity: same-name
 * models with different providers or options belong to different chains.
 */
function groupModelChains(rowTasks: readonly ReplayTask[]): ReplayTask[][] {
  const chains: ReplayTask[][] = [];
  for (const task of rowTasks) {
    const chain = chains.find(candidate => isDeepStrictEqual(candidate[0].resolvedModel, task.resolvedModel));
    if (chain) chain.push(task);
    else chains.push([task]);
  }
  return chains;
}

/** Reads a task's existing trail as a cached result, or returns nothing when it is absent or unusable. */
function readCachedResult(task: ReplayTask, experimentDir: string): ReplayResult | undefined {
  const trailBase = getTrailBase(task.retrieved.row, task.suffix);
  const { jsonPath } = getTrailPaths(experimentDir, trailBase);
  if (!fs.existsSync(jsonPath)) return undefined;

  try {
    const result = readReplayCache(jsonPath);
    // The trail reader returns only the replay payload, so restore the task's repetition label.
    if (task.repetition !== undefined) result.repetition = task.repetition;
    logger.info(`Using cached oracle replay: ${jsonPath}`);
    return result;
  } catch (error) {
    logger.warn(`Failed to read cached oracle replay at ${jsonPath}; rerunning task: ${errorMessage(error)}`);
    return undefined;
  }
}

/** The key of a replay context: one per distinct recorded files setting and effective prompt folder. */
function filesContextKey(files: ResolvedFilesConfig, prompts: PromptsSetting): string {
  const shared = Object.keys(files.shared).sort().map(name => [name, files.shared[name]]);
  return JSON.stringify([files.game, shared, files.quota, prompts]);
}

/**
 * The prompt folder a replay uses for its workspace guidance: the row's recorded folder when it
 * still loads, otherwise the built-ins with one warning per folder. The replay machine's own
 * prompts setting never applies, so a replay keeps the original run's guidance.
 *
 * @param recorded - The row's recorded prompt folder, or false for built-ins
 * @param checked - Results of earlier checks by folder, filled in by this call
 */
export function replayPrompts(recorded: PromptsSetting, checked: Map<string, PromptsSetting>): PromptsSetting {
  if (recorded === false) return false;
  let prompts = checked.get(recorded);
  if (prompts === undefined) {
    try {
      validatePromptsSetting(recorded, 'recorded prompts');
      prompts = recorded;
    } catch (error) {
      logger.warn(`Recorded prompt folder ${recorded} cannot be used, so replays use the built-in prompts: ${errorMessage(error)}`);
      prompts = false;
    }
    checked.set(recorded, prompts);
  }
  return prompts;
}

/**
 * Open the workspace copy a files row replays against: the seat's store in the row's source
 * telemetry database at the recorded commit, with shared folders from the same telemetry folder.
 *
 * @throws when the row recorded no commit, or its database, store, or commit is missing
 */
async function openReplayWorkspace(retrieved: RetrievedRow, files: ResolvedFilesConfig, telemetryDir: string): Promise<ReplayWorkspace> {
  const { game_id: gameId, player_id: playerId } = retrieved.row;
  if (retrieved.workspace === undefined) {
    throw new Error('The original run had files turned on but recorded no workspace commit');
  }
  const dbPath = discoverDbPath(gameId, playerId, telemetryDir);
  if (!dbPath) throw new Error(`No telemetry database for game ${gameId} player ${playerId} in ${telemetryDir}`);
  return ReplayWorkspace.open({
    dbPath,
    files,
    gameID: gameId,
    playerID: parseInt(playerId, 10),
    commit: retrieved.workspace,
    sharedRoot: path.join(telemetryDir, 'workspaces', 'shared'),
  });
}

/**
 * Load the retrieved rows saved in a retrieve directory. Rows saved before the workspace fields
 * existed default to files off and built-in prompts.
 *
 * @param retrieveDir - The directory holding one JSON file per retrieved row
 */
export function loadRetrievedRows(retrieveDir: string): RetrievedRow[] {
  if (!fs.existsSync(retrieveDir)) {
    throw new Error(`No retrieved rows found at ${retrieveDir}. Run --retrieve first.`);
  }
  const files = fs.readdirSync(retrieveDir).filter(f => f.endsWith('.json'));
  if (files.length === 0) {
    throw new Error(`No retrieved rows found at ${retrieveDir}. Run --retrieve first.`);
  }
  return files.map(f => ({
    ...unrecordedRunContext,
    ...JSON.parse(fs.readFileSync(path.join(retrieveDir, f), 'utf-8')),
  }) as RetrievedRow);
}

/**
 * Replay phase: run retrieved rows through the LLM.
 *
 * @param config - Experiment configuration
 * @param rows - Optional pre-loaded RetrievedRows; if absent, loads from {experimentDir}/retrieved/*.json
 * @param shouldStop - Optional predicate that stops admitting queued tasks
 * @returns Compact, source-ordered array of settled ReplayResults
 */
export async function runReplay(
  config: OracleConfig,
  rows?: RetrievedRow[],
  shouldStop?: () => boolean
): Promise<ReplayResult[]> {
  const outputDir = resolvePath(config.outputDir || '../temp/oracle');
  const experimentDir = path.join(outputDir, config.experimentName);
  const retrieveBaseName = config.retrievalName ?? config.experimentName;
  const retrieveDir = path.join(outputDir, retrieveBaseName, 'retrieved');

  // Load retrieved rows from disk if not provided
  if (!rows) {
    rows = loadRetrievedRows(retrieveDir);
    logger.info(`Loaded ${rows.length} retrieved rows from ${retrieveDir}`);
  }

  // Apply filter if provided
  if (config.filter) {
    const before = rows.length;
    rows = rows.filter((r, i) => config.filter!(r.row, i));
    logger.info(`Filtered to ${rows.length} of ${before} rows`);
  }

  // Ensure output directory exists for trails
  fs.mkdirSync(experimentDir, { recursive: true });

  // Expand each row into (retrieved, resolvedModel, suffix, repetition) tasks for multi-model support
  const rowTasks = rows.map((retrieved): ReplayTask[] => {
    if (retrieved.error) {
      logger.warn(`Skipping row with error: game=${retrieved.row.game_id}, player=${retrieved.row.player_id}, turn=${retrieved.row.turn}: ${retrieved.error}`);
      return [];
    }

    const override = config.modelOverride?.(retrieved.originalModel, retrieved.row, {
      framing: retrieved.framing,
    });
    const modelInputs: (string | Model)[] = override === undefined
      ? [retrieved.originalModel]
      : Array.isArray(override) ? override : [override];

    if (modelInputs.length <= 1) {
      return [{ retrieved, resolvedModel: resolveModel(modelInputs[0]), suffix: '' }];
    }

    // Resolve all models and count occurrences for duplicate detection
    const resolved = modelInputs.map(m => resolveModel(m));
    const nameCounts = new Map<string, number>();
    for (const r of resolved) {
      nameCounts.set(r.name, (nameCounts.get(r.name) ?? 0) + 1);
    }
    const nameIndexes = new Map<string, number>();

    return resolved.map((resolvedModel): ReplayTask => {
      const baseSuffix = resolvedModel.name.split('/').pop()!.replace(/[^a-zA-Z0-9._-]/g, '-');
      if (nameCounts.get(resolvedModel.name)! <= 1) {
        return { retrieved, resolvedModel, suffix: `-${baseSuffix}` };
      }

      const index = (nameIndexes.get(resolvedModel.name) ?? 0) + 1;
      nameIndexes.set(resolvedModel.name, index);
      const task: ReplayTask = { retrieved, resolvedModel, suffix: `-${baseSuffix}-${index}`, repetition: index };

      // Mark the full prompt for repeated Claude replays; scheduling is shared by every provider.
      if (cachesLikeAnthropic(resolvedModel) && !config.batch) {
        task.cachePrompt = true;
      }
      return task;
    });
  });

  // A task's position in this repetition-major list is its stable result index for the CSV.
  // Node sorts stably, so ties keep the row and model order.
  const tasks = rowTasks.flat().sort((a, b) => (a.repetition ?? 1) - (b.repetition ?? 1));
  const taskIndexes = new Map(tasks.map((task, index) => [task, index]));
  // Each row's samples of one model form a chain of task indexes, in source order.
  const chainIndexes = rowTasks.flatMap(groupModelChains).map(chain => chain.map(task => taskIndexes.get(task)!));

  logger.info(`Replaying ${tasks.length} tasks (${rows.length} rows × models)`);

  // Initialize VoxContext with MCP for schema-only tools
  const voxContext = new VoxContext<OracleParameters>({}, config.experimentName);
  const filesContexts = new Map<string, VoxContext<OracleParameters>>();
  const taskContexts = new Map<RetrievedRow, VoxContext<OracleParameters>>();
  // The seat stores live in the source telemetry databases the retrieve phase read.
  const sourceTelemetryDir = resolvePath(config.telemetryDir || 'telemetry');
  let connectedToMcp = false;

  try {
    if (voxContext.loadToolCache({ requireSchemas: true })) {
      logger.info('Using cached MCP tool schemas for replay');
    } else {
      logger.info('Connecting to MCP server for tool schemas...');
      if (process.env.VD_LAUNCH_MODE) {
        const { ensureSchemas } = await import('../agents/runtime/services.js');
        await ensureSchemas();
      }
      await mcpClient.connect();
      connectedToMcp = true;
      await voxContext.registerTools();
    }
    replaceToolsWithSchemaOnly(voxContext, config.rewriteToolSchemas);
    logger.info(`Registered ${Object.keys(voxContext.tools).length} schema-only tools`);

    // Apply this experiment's tool policy before any task runs: VoxContext reads both settings as
    // plain fields off the registered agent, and one replay process runs one experiment.
    const oracleAgent = agentRegistry.get<OracleParameters>('oracle') as OracleAgent | undefined;
    if (!oracleAgent) throw new Error('Oracle agent is not registered');
    oracleAgent.configure(config);
    logger.info(`Tool policy: choice=${oracleAgent.toolChoice}, completion tools=${oracleAgent.completionTools.join(', ')}`);

    await VoxSpanExporter.getInstance().createContext(config.experimentName, 'oracle');

    // Rows that ran with files replay on a context per recorded setting, whose bash tool works on
    // each task's own workspace copy. Every context exists before any task starts.
    const checkedPrompts = new Map<string, PromptsSetting>();
    for (const { retrieved } of tasks) {
      if (!retrieved.files || taskContexts.has(retrieved)) continue;
      const prompts = replayPrompts(retrieved.prompts, checkedPrompts);
      const key = filesContextKey(retrieved.files, prompts);
      let context = filesContexts.get(key);
      if (!context) {
        const id = `${config.experimentName}-files-${filesContexts.size + 1}`;
        context = new VoxContext<OracleParameters>({}, id);
        filesContexts.set(key, context);
        await VoxSpanExporter.getInstance().createContext(id, 'oracle');
        context.files = retrieved.files;
        context.prompts = prompts;
        context.mcpToolMap = voxContext.mcpToolMap;
        context.tools = { ...voxContext.tools };
        context.tools[bashToolName] = createBashTool(context);
        logger.info(`Replay context ${id}: files=${JSON.stringify(retrieved.files)}, prompts=${prompts || 'built-in'}`);
      }
      taskContexts.set(retrieved, context);
    }

    // Start batch manager if batch mode is enabled.
    // The batch manager is transparent infrastructure. streamTextWithConcurrency
    // checks for it and routes requests automatically.
    if (config.batch) {
      const batchOpts = typeof config.batch === 'object' ? config.batch : {};
      await startBatchManager({
        stateDir: path.join(experimentDir, 'batch'),
        flushInterval: batchOpts.flushInterval,
        pollInterval: batchOpts.pollInterval,
      });
      logger.info('Batch mode enabled');
    }

    // Read every task's trail once before admission. Cache hits become settled results and never
    // enter a queue, so a restarted or stopped run resumes with only the remaining samples.
    const cachedResults = new Map<number, ReplayResult>();
    if (config.readCache !== false) {
      tasks.forEach((task, index) => {
        const cached = readCachedResult(task, experimentDir);
        if (cached) cachedResults.set(index, cached);
      });
    }

    /** Replays one task, mapping failures to error results and shutdown to an interruption marker. */
    const replayTask = (index: number): OracleTaskFactory<ReplayResult> => async () => {
      const { retrieved, resolvedModel, suffix, repetition, cachePrompt } = tasks[index];
      const failed = (error: string): ReplayResult => ({
        row: retrieved.row,
        model: `${resolvedModel.provider}/${resolvedModel.name}`,
        decisions: [],
        tokens: { inputTokens: 0, reasoningTokens: 0, outputTokens: 0 },
        messages: [],
        error,
        ...(repetition !== undefined ? { repetition } : {}),
      });

      // Ctrl+C: drop tasks still queued rather than starting work against telemetry and
      // MCP state the shutdown hooks are concurrently tearing down.
      if (processManager.isShuttingDown) return failed(INTERRUPTED_ERROR);

      const { game_id: gameId, player_id: playerId, turn } = retrieved.row;
      logger.info(`Replaying task ${index + 1}/${tasks.length}: game=${gameId}, player=${playerId}, turn=${turn}${suffix}`);
      try {
        const runContext = taskContexts.get(retrieved) ?? voxContext;
        const result = await replaySingleRow(retrieved, resolvedModel, config, runContext, sourceTelemetryDir, experimentDir, suffix, cachePrompt);
        if (repetition !== undefined) result.repetition = repetition;
        return result;
      } catch (error) {
        const errorMsg = errorMessage(error);
        logger.error(`Error replaying task ${index + 1}: ${errorMsg}`);
        return failed(errorMsg);
      }
    };

    // Misses stay in their row and model chains, including holes left by cache hits. Each chain's
    // first actual miss starts in the episode queue; its later misses take replay priority.
    const chains = chainIndexes
      .map(chain => chain
        .filter(index => !cachedResults.has(index))
        .map(index => ({ index, run: replayTask(index) })))
      .filter(chain => chain.length > 0);

    const { results: settled, stopped } = await runOracleTaskChains(
      chains,
      config.concurrency ?? 5,
      shouldStop
    );

    // Cached and fresh results merge by their stable indexes and compact into a gap-free list,
    // so a partial run may be nonprefix but is still ordered by the original task indexes.
    const results = [
      ...[...cachedResults].map(([index, result]) => ({ index, result })),
      ...settled,
    ]
      .sort((a, b) => a.index - b.index)
      .map(entry => entry.result);

    // Tasks Ctrl+C dropped carry the interrupted marker rather than a real failure, and a
    // graceful stop leaves its withheld tasks out of the results entirely.
    const interrupted = results.filter(r => r.error === INTERRUPTED_ERROR).length;
    const errors = results.filter(r => r.error && r.error !== INTERRUPTED_ERROR).length;
    const succeeded = results.length - errors - interrupted;

    // An interrupted run must not publish its results: each trail is written as its task
    // completes, so completed work survives on disk and is reused as cache next time, but
    // overwriting a full results CSV with a mostly-interrupted one would lose real data.
    // A graceful stop that still admitted every task is a complete run and publishes normally.
    if (processManager.isShuttingDown || stopped) {
      logger.warn([
        `Replay stopped: ${succeeded} succeeded, ${errors} failed, ${interrupted + tasks.length - results.length} never ran`,
        `  ${config.experimentName}-results.csv left untouched; completed trails are kept and reused as cache`,
        `  Trails: ${experimentDir}`,
      ].join('\n'));
      return results;
    }

    // Write output CSV
    const outputCsvPath = path.join(outputDir, `${config.experimentName}-results.csv`);
    writeCsv(outputCsvPath, results);

    logger.info([
      `Replay complete: ${succeeded} succeeded, ${errors} failed`,
      `  Results: ${outputCsvPath}`,
      `  Trails: ${experimentDir}`,
    ].join('\n'));

    return results;
  } finally {
    // Flush replay spans before tearing down the context, including interrupted and failed runs.
    // A flush failure must not replace the error that actually ended the run.
    try {
      await spanProcessor.forceFlush();
      // The oracle span DB lives under the exporter's telemetry root (see instrumentation.ts),
      // which is the app-level directory; OracleConfig.telemetryDir is the retrieve phase's input.
      const telemetryRoot = appConfig.telemetryDir || 'telemetry';
      for (const id of [config.experimentName, ...[...filesContexts.values()].map(context => context.id)]) {
        logger.info(`Telemetry flushed to: ${resolvePath(path.join(telemetryRoot, 'oracle', `${id}.db`))}`);
      }
    } catch (flushError) {
      logger.error('Failed to flush replay telemetry:', flushError);
    } finally {
      // Shut down batch manager first. It flushes remaining requests and waits for polls.
      if (config.batch) {
        await shutdownBatchManager();
      }
      await voxContext.shutdown();
      for (const context of filesContexts.values()) {
        await context.shutdown();
      }
      if (connectedToMcp) {
        await mcpClient.disconnect();
      }
    }
  }
}

/**
 * Replay a single RetrievedRow for one resolved model.
 * Applies modifyPrompt, executes through VoxContext, writes trails. A row that ran with files
 * gets its own workspace copy for this execution, closed when it ends.
 */
async function replaySingleRow(
  retrieved: RetrievedRow,
  resolvedModel: Model,
  config: OracleConfig,
  voxContext: VoxContext<OracleParameters>,
  telemetryDir: string,
  experimentDir: string,
  trailSuffix: string,
  cachePrompt?: boolean
): Promise<ReplayResult> {
  const { game_id: gameId, player_id: playerId, turn: turnStr } = retrieved.row;
  const turn = parseInt(turnStr, 10);
  const trailBase = getTrailBase(retrieved.row, trailSuffix);

  // Build callback context from raw retrieved data. framing is the original turn's recorded
  // fact, exposed for experiments; it does NOT drive replay framing.
  const promptContext: OriginalPromptContext = {
    row: retrieved.row,
    system: retrieved.system,
    messages: retrieved.messages,
    activeTools: retrieved.activeTools,
    originalModel: retrieved.originalModel,
    agentName: retrieved.agentName,
    framing: retrieved.framing,
  };

  // Apply modifyPrompt
  const modifications = await config.modifyPrompt(promptContext);

  // Merge modifications with originals
  const finalSystem = modifications.system ?? retrieved.system;
  const finalMessages = modifications.messages ?? retrieved.messages;
  const finalActiveTools = modifications.activeTools ?? retrieved.activeTools;

  // Replay framing derives solely from the replay model (via resolveToolFraming): prompt
  // mode defaults to "tools", and Claude Code calls tools natively instead of replaying
  // in prompt mode. Experiments that want an 'action' view opt in explicitly (e.g.
  // modelOverride returning a model with options.framing, or applying reframeToolWording
  // to ctx.system). The source turn's framing never silently overrides the replay model.

  // Build parameters and input
  const parameters: OracleParameters = {
    playerID: parseInt(playerId, 10),
    gameID: gameId,
    turn,
    activeTools: finalActiveTools,
    toolsOverridden: modifications.activeTools !== undefined,
    stepTools: retrieved.stepTools ?? [],
    resolvedModel,
    agentType: retrieved.agentType,
    cachePrompt,
    capturedSteps: [],
  };

  const input: OracleInput = {
    system: finalSystem,
    messages: finalMessages,
    row: retrieved.row,
    metadata: modifications.metadata,
  };

  // Hide messages/system from JSON.stringify to keep agent.input span small
  Object.defineProperty(input, 'messages', { enumerable: false, value: input.messages });
  Object.defineProperty(input, 'system', { enumerable: false, value: input.system });

  // Execute through VoxContext. Each replay task gets its own root (and token sink) on the
  // shared Oracle context, so concurrent tasks never share cancellation or token accounting.
  // OracleParameters carry their own turn, so no overrides are needed.
  const tokenOutput: ExecuteTokenOutput = { inputTokens: 0, reasoningTokens: 0, outputTokens: 0 };
  const workspace = retrieved.files ? await openReplayWorkspace(retrieved, retrieved.files, telemetryDir) : undefined;
  let result: ReplayResult | undefined;
  try {
    result = await voxContext.withRun({ parameters, workspace }, () =>
      voxContext.execute('oracle', input, undefined, tokenOutput)
    ) as ReplayResult | undefined;
  } finally {
    workspace?.close();
  }

  if (!result) {
    throw new Error('Oracle agent returned no result');
  }

  result.tokens = tokenOutput;

  // Call extractColumns if provided
  if (config.extractColumns) {
    const extractionCtx: ExtractionContext = {
      originalPrompts: retrieved.system,
      originalMessages: retrieved.messages,
      replayPrompts: finalSystem,
      decisions: result.decisions,
      model: result.model,
      row: retrieved.row,
      agentName: retrieved.agentName,
    };
    result.extractedColumns = config.extractColumns(extractionCtx);
  }

  // Write trail
  writeTrail(experimentDir, trailBase, {
    row: retrieved.row,
    originalModel: retrieved.originalModel,
    model: result.model,
    modifications: {
      systemModified: modifications.system !== undefined,
      messagesModified: modifications.messages !== undefined,
      activeToolsModified: modifications.activeTools !== undefined,
      metadata: modifications.metadata,
    },
    ...(result.extractedColumns ? { extractedColumns: result.extractedColumns } : {}),
    original: {
      system: retrieved.system,
      messages: retrieved.messages,
    },
    replay: {
      system: finalSystem,
      decisions: result.decisions,
      tokens: result.tokens,
      messages: result.messages,
    },
  });

  return result;
}
