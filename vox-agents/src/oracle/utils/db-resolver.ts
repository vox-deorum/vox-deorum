/**
 * @module oracle/utils/db-resolver
 *
 * Auto-discovers telemetry database files for a given game/player pair.
 * Scans the telemetry directory for databases matching the naming convention
 * {gameId}-player-{playerId}.db, with caching to avoid repeated filesystem scans.
 */

import fs from 'node:fs';
import { importingSeat, telemetryRoots } from '../../agents/telemetry/roots.js';
import path from 'node:path';
import { Kysely } from 'kysely';
import { openSqliteKyselyReadonly } from '../../agents/telemetry/sqlite-helpers.js';
import { createLogger } from '../../utils/logger.js';
import type { TelemetryDatabase } from '../../agents/telemetry/schema.js';

const logger = createLogger('OracleDbResolver');

/** Cache of resolved DB paths keyed by "gameId-playerId" */
const dbPathCache = new Map<string, string>();

/**
 * Discover the telemetry database file for a specific game/player pair.
 * Scans telemetry subdirectories for files matching {gameId}-player-{playerId}.db.
 *
 * @param gameId - Game ID from the CSV row
 * @param playerId - Player ID from the CSV row
 * @param telemetryDir - Root telemetry directory to scan
 * @returns Absolute path to the database file, or null if not found
 */
export function discoverDbPath(gameId: string, playerId: string, telemetryDir: string): string | null {
  const cacheKey = `${telemetryDir}:${gameId}-${playerId}`;

  const cached = dbPathCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const targetFilename = `${gameId}-player-${playerId}.db`;

  // Scan telemetry subdirectories
  try {
    const roots = new Set([telemetryDir]);
    if (path.resolve(telemetryDir) === path.resolve('telemetry') || telemetryDir === process.env.VD_LEGACY_TELEMETRY) {
      for (const dir of telemetryRoots(telemetryDir).values()) roots.add(dir);
    }
    let latest: string | undefined;
    for (const dir of roots) {
      if (!fs.existsSync(dir) || importingSeat(dir, targetFilename)) continue;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const candidate = path.resolve(dir, entry.name, targetFilename);
        if (!fs.existsSync(candidate)) continue;
        if (!process.env.VD_INSTANCE_DIR) {
          dbPathCache.set(cacheKey, candidate);
          return candidate;
        }
        if (!latest || fs.statSync(candidate).mtimeMs > fs.statSync(latest).mtimeMs) latest = candidate;
      }
    }
    if (latest) {
      dbPathCache.set(cacheKey, latest);
      return latest;
    }
  } catch (error) {
    logger.error(`Error scanning telemetry directory: ${telemetryDir}`, { error });
  }

  logger.warn(`No telemetry DB found for game=${gameId}, player=${playerId}`);
  return null;
}

/**
 * Open a telemetry database in read-only mode.
 *
 * @param dbPath - Absolute path to the SQLite database
 * @returns Kysely instance for querying, or null on failure
 */
export function openReadonlyDb(dbPath: string): Kysely<TelemetryDatabase> | null {
  try {
    return openSqliteKyselyReadonly<TelemetryDatabase>(dbPath).db;
  } catch (error) {
    logger.error(`Failed to open database: ${dbPath}`, { error });
    return null;
  }
}
