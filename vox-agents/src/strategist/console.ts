/**
 * @module strategist/console
 *
 * Entry point for the Strategist workflow.
 * Manages command-line argument parsing, session configuration,
 * and graceful shutdown with keyboard input handling (Ctrl+A, Ctrl+C).
 * Supports both interactive and automated game sessions with configurable strategists.
 */

import { sqliteExporter } from "../instrumentation.js";
import { createLogger } from "../utils/logger.js";
import { errorMessage } from "../utils/errors.js";
import { loadConfigFromFile, getConfigsDir } from "../agents/config/load.js";
import { StrategistSession } from "./session/strategist-session.js";
import { runStrategistLoop } from "./session/loop.js";
import { resolveMaxRepetitions } from "./session/repetition.js";
import { isHumanControl, isVisualMode, type StrategistSessionConfig } from "../types/config.js";
import { setTimeout } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import * as readline from 'node:readline';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { startWebServer } from "../web/server.js";
import { processManager } from "../agents/runtime/process-manager.js";
import { mergeRandomSeeds, parseSeedArgument, validateRandomSeeds, validateRandomSeedsList } from "../game/random-seeds.js";
import type { RandomSeedsConfig } from "../types/config.js";
import { retentionProblem } from "../game/retention.js";
import { tacticalInferenceProblem } from "../game/game-settings.js";
import { GameDataError } from "../gamedata/store.js";

const logger = createLogger('Strategists');

// Parse command line arguments using parseArgs
const args = process.argv.slice(2);
if (process.env.VD_INSTANCE_DIR && args.includes('--headless')) {
  const index = args.findIndex(arg => arg === '--load' || arg === '-l' || arg.startsWith('--load='));
  if (index >= 0) {
    const next = args[index + 1];
    if (args[index].startsWith('--load=')) {
      process.env.VD_LOAD_SAVE = args[index].slice(7);
      args[index] = '--load';
    } else if (next && !next.startsWith('-')) {
      process.env.VD_LOAD_SAVE = args.splice(index + 1, 1)[0];
    }
  }
}
const { values } = parseArgs({
  args,
  options: {
    config: {
      type: 'string',
      short: 'c',
      default: 'play-simple.json'
    },
    headless: {
      type: 'boolean',
      default: false
    },
    load: {
      type: 'boolean',
      short: 'l',
      default: false
    },
    wait: {
      type: 'boolean',
      short: 'w',
      default: false
    },
    players: {
      type: 'string',
      short: 'p',
      multiple: true
    },
    strategist: {
      type: 'string',
      short: 's'
    },
    autoPlay: {
      type: 'boolean',
      short: 'a'
    },
    repetition: {
      type: 'string',
      short: 'r'
    },
    seed: {
      type: 'string'
    }
  },
  strict: false,
  allowPositionals: true
});

const configFile = values.config as string;
const isLoadMode = values.load as boolean;
const isWaitMode = values.wait as boolean;
const headless = values.headless === true;

if (process.env.VD_ISOLATED_RUN_DIR && (!headless || isWaitMode)) {
  logger.error('VD_ISOLATED_RUN_DIR requires --headless with a new game or --load.');
  process.exit(1);
}

// Default configuration (interactive mode)
const defaultConfig: StrategistSessionConfig = {
  name: 'default',
  type: 'strategist',
  llmPlayers: {
    1: { strategist: "simple-strategist" }
  },
  autoPlay: false,
  repetition: 1
};

// Build command line overrides
const cmdOverrides: Partial<StrategistSessionConfig> = {};
let seedOverride: RandomSeedsConfig | undefined;

const gameMode = isLoadMode ? 'load' : isWaitMode ? 'wait' : 'start';

if (values.players || values.strategist) {
  const strategist = (values.strategist as string) || "simple-strategist";

  if (values.players) {
    const playerList = Array.isArray(values.players) ? values.players : [values.players];
    const playerIDs = playerList.flatMap(p =>
      (p as string).split(',').map(id => parseInt(id.trim()))
    ).filter(id => !isNaN(id));

    // Build llmPlayers as a Record
    cmdOverrides.llmPlayers = {};
    for (const playerID of playerIDs) {
      cmdOverrides.llmPlayers[playerID] = { strategist };
    }
  } else if (values.strategist) {
    // If only strategist is specified, update the default player
    cmdOverrides.llmPlayers = {
      1: { strategist }
    };
  }
}

if (values.autoPlay !== undefined) {
  cmdOverrides.autoPlay = values.autoPlay as boolean;
}

if (values.repetition !== undefined) {
  const raw = String(values.repetition).trim();
  if (raw === 'auto') {
    cmdOverrides.repetition = 'auto';
  } else {
    const rep = parseInt(raw);
    if (!isNaN(rep)) {
      cmdOverrides.repetition = rep;
    }
  }
}

if (values.seed !== undefined) {
  try {
    // CLI seed values are parsed separately so each side can override the file
    // config independently: `--seed 1:` changes only sync, `--seed :2` only map.
    seedOverride = parseSeedArgument(values.seed as string);
  } catch (error) {
    logger.error(`Invalid --seed argument: ${errorMessage(error)}`);
    process.exit(1);
  }
}

/** Reports whether a saved configuration still carries the removed launch-time field. */
function hasLegacyGameMode(configPath: string): boolean {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      && Object.hasOwn(parsed, 'gameMode');
  } catch {
    return false;
  }
}

const configPath = path.join(getConfigsDir(), configFile);
if (hasLegacyGameMode(configPath)) {
  logger.warn(`Ignoring legacy gameMode in ${configFile}; use --load or --wait to choose the launch mode.`);
}

// Load configuration from file with command line overrides, then set the CLI-only launch mode.
const sessionConfig: StrategistSessionConfig = {
  ...loadConfigFromFile(
    configPath,
  defaultConfig,
  cmdOverrides
  ),
  gameMode,
};

if (headless && (isWaitMode || !sessionConfig.autoPlay || isHumanControl(sessionConfig) || isVisualMode(sessionConfig.production))) {
  logger.error('--headless requires autoplay with AI seats and no visual production. Use a new game or --load instead of --wait.');
  process.exit(1);
}

const hostError = retentionProblem(sessionConfig, headless) ?? tacticalInferenceProblem(sessionConfig);
if (hostError) {
  logger.error(hostError);
  process.exit(1);
}

try {
  // Validate config-file seeds before applying CLI overrides. This catches bad
  // saved configs even when the CLI only overrides one of the two fields.
  // Array-form `randomSeeds` is preserved as-is unless the CLI passes --seed,
  // in which case the override collapses the array to a single seed set
  // (the cycle's seed dimension is effectively disabled for that run).
  const fileSeeds = sessionConfig.randomSeeds;
  if (Array.isArray(fileSeeds)) {
    if (seedOverride !== undefined) {
      logger.warn(
        `--seed override collapses configured randomSeeds array (${fileSeeds.length} entries) to a single set`
      );
      sessionConfig.randomSeeds = mergeRandomSeeds(undefined, seedOverride);
    } else {
      // Validate each entry early so bad seeds fail before launching Civ.
      validateRandomSeedsList(fileSeeds);
    }
  } else {
    sessionConfig.randomSeeds = mergeRandomSeeds(validateRandomSeeds(fileSeeds), seedOverride);
  }
} catch (error) {
  logger.error(`Invalid random seed configuration: ${errorMessage(error)}`);
  process.exit(1);
}

// Ensure the config has a name (use filename without extension if not set)
if (!sessionConfig.name) {
  sessionConfig.name = configFile.replace('.json', '');
}

// Session instance
let session: StrategistSession | null = null;
let rl: readline.Interface | null = null;

let shuttingdownAfter = false;

// Register shutdown hooks with processManager
processManager.register('terminal', async () => {
  if (process.stdin.isTTY && process.stdin.setRawMode) {
    process.stdin.setRawMode(false);
  }
  if (rl) rl.close();
});
processManager.register('session', async () => {
  if (session) await session.shutdown();
});
processManager.register('telemetry', async () => {
  await sqliteExporter.forceFlush();
  await setTimeout(1000);
});

// Standalone games have no in-game newspaper reader.
await startWebServer({ publishNewspapers: !headless });

// Setup readline interface for keyboard input
rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: true
});

// Enable raw mode to capture Ctrl key combinations
if (process.stdin.isTTY) {
  process.stdin.setRawMode(true);
}

// Listen for keypress events
process.stdin.on('data', (key) => {
  // Ctrl+A is ASCII code 1
  if (key[0] === 1) {
    if (!shuttingdownAfter) {
      shuttingdownAfter = true;
      logger.info('Ctrl+A pressed: Will stop after current session completes');
    } else {
      shuttingdownAfter = false;
      logger.info('Ctrl+A pressed again: Cancelled shutdown after current session');
    }
  }
  // Ctrl+P is ASCII code 16 - toggle pause/resume on the active session
  else if (key[0] === 16) {
    if (session) {
      if (session.isPaused()) {
        logger.info('Ctrl+P pressed: Resuming session');
        session.resume();
      } else {
        logger.info('Ctrl+P pressed: Pausing session (no new agent runs; game stalls in place)');
        session.pause();
      }
    } else {
      logger.info('Ctrl+P pressed: No active session to pause');
    }
  }
  // Ctrl+C is ASCII code 3 - immediate shutdown via processManager
  else if (key[0] === 3) {
    processManager.shutdown('SIGINT');
  }
});

/**
 * Main entry point.
 * Runs configured number of game sessions with the selected strategist.
 */
async function main() {
  logger.info(`Starting in ${sessionConfig.gameMode} mode${headless ? ' (headless)' : ''}`);

  // "auto" repetition runs until the seating × seed cycle completes; the loop itself terminates
  // on `claimNextCell() === null` (cycle finished), so here we only set the cap.
  const { maxRepetitions, cycleEnabled, isAutoRepetition } = resolveMaxRepetitions(sessionConfig);

  try {
    if (process.env.VD_LAUNCH_MODE) {
      const { ensureServices } = await import('../agents/runtime/services.js');
      await ensureServices();
    }
    await runStrategistLoop({
      config: sessionConfig,
      headless,
      maxRepetitions,
      experimentDir: headless && gameMode === 'start' && !process.env.VD_ISOLATED_RUN_DIR ? process.env.VD_AUTOPLAY_DIR : undefined,
      stopAfterCurrentCycle: isAutoRepetition && cycleEnabled,
      onSession: (s) => { session = s; },
      shouldStop: () => shuttingdownAfter,
    });
  } catch (error) {
    // The session has already shown a game data failure with its fix.
    if (!(error instanceof GameDataError)) logger.error('Session failed:', error);
    process.exitCode = 1;
  } finally {
    if (!processManager.isShuttingDown) await processManager.shutdown('main-complete');
  }
}

// Run the main function
main();
