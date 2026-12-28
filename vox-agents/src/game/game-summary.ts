/**
 * @module game/game-summary
 *
 * The compact per-game summary a retained headless game publishes as `<gameID>.json`. It reads
 * only what the game already recorded: the final game database snapshot (metadata, players and
 * their latest summaries), the final seat telemetry snapshots, the server's turn timings and the
 * session's own clock. It never copies the raw config, environment, provider options or prompts.
 */

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { VersionInfo } from '../types/config.js';
import { portableLayout, serverFiles } from '../portable/layout.js';
import type { ResolvedRetention, RetainedArchive } from './retention.js';

/** Token counts of one model on one seat. No provider records cost today. */
export interface ModelUsage {
  model: string;
  inputTokens: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  outputTokens: number;
}

/** One major civilization's end state and who played it. */
export interface PlayerResult {
  /** The physical player ID in the game. */
  id: number;
  /** The logical config slot assigned to the player, or null for a player without a configured seat. */
  configSlot: number | null;
  civilization: string | null;
  leader: string | null;
  /** The seat's strategist, or null for a player without a seat (the built-in AI). */
  strategist: string | null;
  /** The strategist's default model, or null for the built-in AI. */
  model: string | null;
  /** The configured learned tactical search choice for the player, or null when the game data default applies. */
  tacticalInference: boolean | null;
  /** Effective AI and native search handicap keys recorded at launch. */
  difficulty: string | null;
  searchDifficulty: string | null;
  /** The turn of the player's latest recorded summary; earlier than the final turn once eliminated. */
  lastTurn: number | null;
  score: number | null;
  era: string | null;
  cities: number | null;
  population: number | null;
  /** Token counts per model; empty for the built-in AI. */
  usage: ModelUsage[];
}

/** The published summary of one finished game. */
export interface GameSummary {
  gameID: string;
  config: string;
  retention: ResolvedRetention;
  build: {
    version: string | null;
    commit: string | null;
    /** The Vox Populi release and the gamecore build MCP recorded. */
    vp: string | null;
    vpDll: string | null;
    /** SHA-256 prefixes of the standalone server and the gamecore it loaded. */
    server: string | null;
    gamecore: string | null;
  };
  settings: {
    requested: Record<string, unknown> | null;
    observed: Record<string, unknown> | null;
    /** The settings as the game reported them. */
    reported: Record<string, string>;
  };
  seeds: { map: number | null; sync: number | null };
  outcome: { winner: number; victoryType: number };
  turns: { start: number; final: number; played: number };
  players: PlayerResult[];
  performance: {
    /** Session wall-clock time from launch to victory, including crash recovery. */
    elapsedSeconds: number;
    /** Distinct turns the server timed; a turn replayed after a crash counts once. */
    timedTurns: number;
    secondsPerTurn: number | null;
  };
}

/** A seat as the session assigned it, with its final telemetry snapshot. */
export interface SeatInput {
  strategist: string;
  model: string | null;
  /** The seat's final telemetry snapshot. */
  telemetry: string;
}

/** What the session knows about a finished game besides its files. */
export interface SummaryInput {
  archive: RetainedArchive;
  config: string;
  retention: ResolvedRetention;
  version?: VersionInfo;
  startTurn: number;
  elapsedSeconds: number;
  /** Seats by actual player ID. */
  seats: Record<number, SeatInput>;
  /** The game server's run folders in launch order. */
  runDirs: string[];
}

/** A major civilization in the game database's `PlayerInformations`. */
interface PlayerRow {
  Key: number;
  Civilization: string | null;
  Leader: string | null;
}

/** A player's latest row in the game database's `PlayerSummaries`. */
interface SummaryRow {
  Key: number;
  Turn: number;
  Score: number | null;
  Era: string | null;
  Cities: number | null;
  Population: number | null;
}

/** Requested settings fields the summary keeps. */
const requestedFields = ['host', 'majors', 'mapScript', 'mapSize', 'cityStates', 'difficulty', 'speed', 'era',
  'climate', 'seaLevel', 'victories', 'civilizations', 'tacticalInferencePlayers', 'tacticalDecoder',
  'tacticalCandidates', 'tacticalTemperature', 'tacticalBeamSelection', 'tacticalSearchDifficulty', 'dllLogging'];
/** Observed setup fields the summary keeps. */
const observedFields = ['turn', 'startTurn', 'climate', 'seaLevel', 'cityStates', 'civilizations'];
/** Settings the game reports through `get-game-settings`. */
const reportedFields = ['gameSpeed', 'mapType', 'mapSize', 'difficulty', 'startEra', 'maxTurns', 'victoryTypes'];

/** Parse a JSON metadata value as an object, or null when it is missing, unreadable or not an object. */
function metadataObject(json: string | undefined): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const value: unknown = JSON.parse(json);
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** Keep only the listed fields of a metadata object, or null when it is missing. */
function pick(value: Record<string, unknown> | null, fields: string[]): Record<string, unknown> | null {
  if (!value) return null;
  return Object.fromEntries(fields.filter(field => value[field] !== undefined).map(field => [field, value[field]]));
}

/** Map each actual player ID to its logical config slot from the recorded seating map. */
function configSlotsByPlayer(json: string | undefined): Map<number, number> {
  const slots = new Map<number, number>();
  const seating = metadataObject(json);
  if (!seating) return slots;
  for (const [slot, playerID] of Object.entries(seating)) {
    if (!/^(0|[1-9]\d*)$/.test(slot) || typeof playerID !== 'number' || !Number.isInteger(playerID)) continue;
    slots.set(playerID, Number(slot));
  }
  return slots;
}

/** The configured learned tactical search choice for a player, or null when the game data default applies. */
function tacticalInferenceFor(playerID: number, requested: Record<string, unknown> | null): boolean | null {
  if (!requested) return null;
  const selected = requested.tacticalInferencePlayers;
  if (Array.isArray(selected)) return selected.includes(playerID);
  const mode = requested.tacticalInference;
  if (mode === 0 || mode === 1 || mode === 2) return mode > 0;
  return null;
}

/** A finite number from a metadata text, or null. */
function numberOf(text: string | undefined): number | null {
  const value = text === undefined || text === '' ? NaN : Number(text);
  return Number.isFinite(value) ? value : null;
}

/** File fingerprints by path, size and time, so a batch hashes each binary once. */
const fingerprints = new Map<string, string>();

/** A short SHA-256 of a file, or null when it cannot be read. */
async function fingerprint(file: string): Promise<string | null> {
  try {
    const { size, mtimeMs } = await stat(file);
    const key = `${file}:${size}:${mtimeMs}`;
    let digest = fingerprints.get(key);
    if (!digest) {
      digest = 'sha256:' + createHash('sha256').update(await readFile(file)).digest('hex').slice(0, 16);
      fingerprints.set(key, digest);
    }
    return digest;
  } catch {
    return null;
  }
}

/**
 * Read the server's `turn-times.tsv` from each run folder. The idle row is left out, and a turn
 * replayed after a crash keeps its measurement from the latest run.
 */
export async function readTurnTimes(runDirs: string[]): Promise<{ timedTurns: number; secondsPerTurn: number | null }> {
  const seconds = new Map<number, number>();
  for (const dir of runDirs) {
    let text: string;
    try {
      text = await readFile(join(dir, 'turn-times.tsv'), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split(/\r?\n/).slice(1)) {
      const [turn, value, , flag] = line.split('\t');
      const number = Number(turn);
      const time = Number(value);
      if (flag || !Number.isInteger(number) || !Number.isFinite(time)) continue;
      seconds.set(number, time);
    }
  }
  const total = [...seconds.values()].reduce((sum, time) => sum + time, 0);
  return {
    timedTurns: seconds.size,
    secondsPerTurn: seconds.size ? Math.round(total / seconds.size * 1000) / 1000 : null,
  };
}

/** Sum a seat's model-step and evaluation tokens per model from its telemetry snapshot. */
export function readModelUsage(file: string): ModelUsage[] {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return db.prepare(`
      SELECT json_extract(attributes, '$.model') AS model,
        SUM(COALESCE(json_extract(attributes, '$."tokens.input"'), 0)) AS inputTokens,
        SUM(COALESCE(json_extract(attributes, '$."tokens.input.cached"'), 0)) AS cachedInputTokens,
        SUM(COALESCE(json_extract(attributes, '$."tokens.reasoning"'), 0)) AS reasoningTokens,
        SUM(COALESCE(json_extract(attributes, '$."tokens.output"'), 0)) AS outputTokens
      FROM spans
      WHERE (name LIKE 'agent.%.step.%' OR name = 'evaluate' OR name LIKE 'agent.%.evaluate')
        AND json_extract(attributes, '$.model') IS NOT NULL
      GROUP BY model ORDER BY model
    `).all() as ModelUsage[];
  } finally {
    db.close();
  }
}

/** Build a finished game's summary from its final snapshots, timings and seats. */
export async function buildGameSummary(input: SummaryInput): Promise<GameSummary> {
  const { archive } = input;
  const db = new Database(archive.database, { readonly: true, fileMustExist: true });
  let metadata: Record<string, string>;
  let informations: PlayerRow[];
  let summaries: Map<number, SummaryRow>;
  try {
    metadata = Object.fromEntries((db.prepare('SELECT Key, Value FROM GameMetadata').all() as Array<{ Key: string; Value: string }>)
      .map(row => [row.Key, row.Value]));
    informations = db.prepare('SELECT Key, Civilization, Leader FROM PlayerInformations WHERE IsMajor = 1 ORDER BY Key').all() as PlayerRow[];
    const rows = db.prepare('SELECT Key, Turn, Score, Era, Cities, Population FROM PlayerSummaries WHERE IsLatest = 1').all() as SummaryRow[];
    summaries = new Map(rows.map(row => [row.Key, row]));
  } finally {
    db.close();
  }

  const requested = metadataObject(metadata.requestedGameSettings);
  const configSlots = configSlotsByPlayer(metadata.seatingMap);
  const players: PlayerResult[] = informations.map(({ Key: id, Civilization, Leader }) => {
    const seat = input.seats[id];
    const latest = summaries.get(id);
    const row = Array.isArray(requested?.seatDifficulties) ? requested.seatDifficulties[id] : null;
    return {
      id, configSlot: configSlots.get(id) ?? null, civilization: Civilization, leader: Leader,
      strategist: seat?.strategist ?? null, model: seat?.model ?? null,
      tacticalInference: tacticalInferenceFor(id, requested),
      difficulty: typeof row?.difficulty === 'string' ? row.difficulty : null,
      searchDifficulty: typeof row?.searchDifficulty === 'string' ? row.searchDifficulty : null,
      lastTurn: latest?.Turn ?? null, score: latest?.Score ?? null, era: latest?.Era ?? null,
      cities: latest?.Cities ?? null, population: latest?.Population ?? null,
      usage: seat ? readModelUsage(seat.telemetry) : [],
    };
  });

  const bin = portableLayout().bin;
  const timings = await readTurnTimes(input.runDirs);
  return {
    gameID: archive.gameID,
    config: input.config,
    retention: input.retention,
    build: {
      version: input.version ? `${input.version.major}.${input.version.minor}.${input.version.revision}` : null,
      commit: input.version?.commit ?? null,
      vp: metadata.vpVersion ?? null,
      vpDll: metadata.vpDllVersion ?? null,
      server: await fingerprint(join(bin, serverFiles.executable)),
      gamecore: await fingerprint(join(bin, serverFiles.dll)),
    },
    settings: {
      requested: pick(requested, requestedFields),
      observed: pick(metadataObject(metadata.observedGameSetup), observedFields),
      reported: Object.fromEntries(reportedFields.filter(key => metadata[key] !== undefined).map(key => [key, metadata[key]!])),
    },
    seeds: { map: numberOf(metadata.mapRandSeed), sync: numberOf(metadata.syncRandSeed) },
    outcome: { winner: archive.winner, victoryType: archive.victoryType },
    turns: { start: input.startTurn, final: archive.turn, played: archive.turn - input.startTurn },
    players,
    performance: { elapsedSeconds: Math.round(input.elapsedSeconds), ...timings },
  };
}
