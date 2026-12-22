/**
 * Configuration Utility
 *
 * @module bridge-service/utils/config
 *
 * @description
 * Configuration loader for the Bridge Service. Loads configuration from:
 * 1. config.json file (if exists)
 * 2. Environment variables (override file settings)
 * 3. Default values (fallback)
 *
 * Configuration precedence: Environment Variables > config.json > Defaults
 *
 * @example
 * ```typescript
 * import { config } from './utils/config.js';
 *
 * console.log('REST port:', config.rest.port);
 * console.log('DLL pipe:', config.gamepipe.id);
 * ```
 */

import fs from 'fs';
import path from 'path';
import { createLogger, setLogLevel } from './logger.js';

/**
 * Service configuration structure
 *
 * @interface ServiceConfig
 *
 * @description
 * Complete configuration structure for the Bridge Service.
 *
 * @property rest - REST API server configuration
 * @property rest.port - HTTP server port
 * @property rest.host - HTTP server bind address
 * @property gamepipe - DLL IPC connection configuration
 * @property gamepipe.id - Named pipe identifier for DLL connection, and the instance name checked when pairing over TCP
 * @property gamepipe.tcpPort - Loopback TCP port of the game; unset keeps the named pipe
 * @property eventpipe - Event broadcasting configuration
 * @property eventpipe.enabled - Whether event pipe is enabled
 * @property eventpipe.name - Named pipe identifier for event broadcasting
 * @property logging - Logging configuration
 * @property logging.level - Log level (error, warn, info, debug)
 */
interface ServiceConfig {
  rest: {
    port: number;
    host: string;
  };
  gamepipe: {
    id: string;
    tcpPort?: number;
    pauseMutex?: string;
  };
  eventpipe: {
    enabled: boolean;
    name: string;
  };
  logging: {
    level: string;
  };
}

const logger = createLogger('Config');

/**
 * Default configuration values
 */
const defaultConfig: ServiceConfig = {
  rest: {
    port: 5000,
    host: '127.0.0.1'
  },
  gamepipe: {
    id: 'vox-deorum-bridge'
  },
  eventpipe: {
    enabled: false,
    name: 'vox-deorum-events'
  },
  logging: {
    level: 'info'
  }
};

/**
 * Parse a numeric environment variable, returning undefined when it is unset or
 * unparseable so callers can fall through with ?? instead of ||. Unlike ||, this keeps
 * an explicitly configured 0, which for a listening port means "any free port".
 *
 * @param value - Raw environment variable value
 * @returns The parsed number, or undefined when there is nothing usable to parse
 */
function parseNumericEnv(value: string | undefined): number | undefined {
  const parsed = parseInt(value ?? '', 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** A port written in text: 1 to 65535 in plain digits with no sign, spaces or leading zero. Matches the game's VOX_DEORUM_TCP_PORT rule. */
const portText = /^[1-9][0-9]{0,4}$/;

/**
 * Resolve the optional game TCP port. An unset or empty environment value and an omitted
 * `tcpPort` key mean the named pipe. Any value that is present but malformed stops startup,
 * so a typo never silently picks a transport. The environment takes the same text as the
 * game's `VOX_DEORUM_TCP_PORT`; config.json takes a JSON integer.
 *
 * @param envValue - Raw `gamepipe_TCP_PORT` environment value
 * @param fileGamepipe - The `gamepipe` object from config.json, if any
 * @returns The port, or undefined for the named pipe
 */
function resolveTcpPort(envValue: string | undefined, fileGamepipe: unknown): number | undefined {
  let filePort: number | undefined;
  if (fileGamepipe !== null && typeof fileGamepipe === 'object' && Object.hasOwn(fileGamepipe, 'tcpPort')) {
    const raw = (fileGamepipe as { tcpPort: unknown }).tcpPort;
    if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1 || raw > 65535) {
      throw new Error(`Invalid gamepipe.tcpPort ${JSON.stringify(raw) ?? String(raw)} in config.json: expected a whole number from 1 to 65535, or leave it out for the named pipe`);
    }
    filePort = raw;
  }

  if (envValue === undefined || envValue === '') return filePort;
  const port = portText.test(envValue) ? Number(envValue) : NaN;
  if (!(port <= 65535)) {
    throw new Error(`Invalid gamepipe_TCP_PORT "${envValue}": expected a whole number from 1 to 65535 without leading zeros or spaces`);
  }
  return port;
}

/** An explicit private pause mutex must be safe and usable with TCP pairing. */
function resolvePauseMutex(tcpPort: number | undefined): string | undefined {
  const name = process.env.VOX_DEORUM_PAUSE_MUTEX_NAME;
  if (name === undefined) return undefined;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(name) || name.toLowerCase() === 'turnbyturn' || tcpPort === undefined) {
    throw new Error('VOX_DEORUM_PAUSE_MUTEX_NAME requires a private name (1 to 128 letters, digits, underscores or hyphens) and a game TCP port');
  }
  return name;
}

/**
 * Load configuration from file and environment variables
 *
 * @function loadConfig
 *
 * @description
 * Loads and merges configuration from multiple sources with proper precedence.
 * The configuration is loaded once at startup and cached.
 *
 * @param configPath - The config file to read, config.json in the working folder by default
 * @returns Complete service configuration object
 *
 * @example
 * ```typescript
 * const config = loadConfig();
 * // Use config.rest.port, config.gamepipe.id, etc.
 * ```
 */
export function loadConfig(configPath: string = path.join(process.cwd(), 'config.json')): ServiceConfig {
  let fileConfig: Partial<ServiceConfig> = {};
  const eventPipeEnabledOverride = process.env.EVENTPIPE_ENABLED === undefined
    ? undefined
    : process.env.EVENTPIPE_ENABLED === 'true';

  // The real-tier launcher supplies private settings; do not read a developer's local config.
  const realTest = process.env.VD_REAL_TEST_SUITE && process.env.VD_ISOLATED_JOB && process.env.VD_ISOLATED_RUN_DIR;
  if (!realTest && fs.existsSync(configPath)) {
    try {
      const configContent = fs.readFileSync(configPath, 'utf-8');
      fileConfig = JSON.parse(configContent);
      logger.info('Configuration loaded from config.json');
    } catch (error) {
      logger.error('Failed to load config.json:', error);
    }
  }

  // Build final configuration with environment variable overrides
  const tcpPort = process.env.VD_OWNED_SERVICE && !process.env.gamepipe_TCP_PORT
    ? undefined : resolveTcpPort(process.env.gamepipe_TCP_PORT, fileConfig.gamepipe);
  const pauseMutex = resolvePauseMutex(tcpPort);
  const config: ServiceConfig = {
    rest: {
      port: parseNumericEnv(process.env.PORT) ?? fileConfig.rest?.port ?? defaultConfig.rest.port,
      host: process.env.HOST || fileConfig.rest?.host || defaultConfig.rest.host
    },
    gamepipe: {
      id: process.env.gamepipe_ID || fileConfig.gamepipe?.id || defaultConfig.gamepipe.id,
      tcpPort,
      ...(pauseMutex === undefined ? {} : { pauseMutex })
    },
    eventpipe: {
      enabled: eventPipeEnabledOverride ?? fileConfig.eventpipe?.enabled ?? defaultConfig.eventpipe.enabled,
      name: process.env.EVENTPIPE_NAME || fileConfig.eventpipe?.name || defaultConfig.eventpipe.name
    },
    logging: {
      level: process.env.LOG_LEVEL || fileConfig.logging?.level || defaultConfig.logging.level
    }
  };

  // Apply the resolved level to the shared logger, which every context logger writes through
  setLogLevel(config.logging.level);

  logger.info('Configuration loaded:', config);

  return config;
}

/**
 * Singleton configuration instance
 */
export const config = loadConfig();

export default config;
