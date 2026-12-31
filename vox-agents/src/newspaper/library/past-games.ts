/** Find the recorded games on this computer and what the person may know about each. */
import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import type { Kysely } from 'kysely';
import { readCheckpointRows, readSnapshotsAtCutoff, selectSection } from '../../../../mcp-server/dist/knowledge/history.js';
import { MaxMajorCivs, worldSubject, type KnowledgeDatabase } from '../../../../mcp-server/dist/knowledge/schema/base.js';
import { readNewspaperPapers } from '../../../../mcp-server/dist/newspaper/visibility/papers.js';
import { openTracked } from '../../agents/telemetry/archive-cleanup.js';
import { openReadonlyGameDb } from '../../knowledge/database.js';
import { resolveGameSpeedMultiplier } from '../../knowledge/game-speed.js';
import type { NewspaperIssueEntry, PastGame } from '../../types/api.js';
import { createLogger } from '../../utils/logger.js';
import { liveRun, readChecks, readIssueEntries } from './saved-issues.js';

const logger = createLogger('NewspaperLibrary', 'webui');
const mcpDirectory = fileURLToPath(new URL('../../../../mcp-server/', import.meta.url));

/** Where the MCP server keeps the games being played and the finished ones. */
export interface RecordingFolders { data: string; archive: string }

/** One recorded game in its newest file. */
export interface Recording {
  path: string;
  game: PastGame;
  /** The seat the person played, if any. It can lack a civilization when the recording is incomplete. */
  seat?: number;
  /** Every major civilization the game started with. */
  majors: { playerID: number; name: string }[];
  speedMultiplier: number;
  /** Issues saved while the game was played, by paper, newest first. */
  saved: Map<number, NewspaperIssueEntry[]>;
  /** Papers the game itself checked for news, whether or not it had any. */
  checked: Set<number>;
}

/** Whose papers belong in a game's list, and which of them the person has met or may read. */
export interface PaperAccess { listed: Set<number>; met: Set<number>; readable: Set<number> }

/** The folders the MCP server uses, which an isolated run moves its live games out of. */
function defaultFolders(): RecordingFolders {
  const instance = process.env.VD_INSTANCE_DIR;
  return { data: path.join(instance ?? mcpDirectory, 'data'), archive: path.join(mcpDirectory, 'archive') };
}

/** The first turn that issues must come before: an unfinished game hides the turn it stopped in, as during play. */
export function issueLimit({ finished, turn }: PastGame): number {
  return finished ? Infinity : turn;
}

/**
 * The player ID of the civilization the person played, or undefined when they only watched. The session's
 * rule decides: a human strategist's seat, else player 0 unless every civilization plays itself. Games from
 * before `autoPlay` was recorded show it by an AI strategist on player 0, or by no human player at all.
 */
function personSeat(metadata: ReadonlyMap<string, string>, humans: readonly number[]): number | undefined {
  for (const [key, value] of metadata) {
    const seat = value === 'human-strategist' && /^strategist-(\d+)$/.exec(key);
    if (seat) return Number(seat[1]);
  }
  const autoPlay = metadata.get('autoPlay');
  if (autoPlay) return autoPlay === 'true' ? undefined : 0;
  return metadata.has('strategist-0') ? undefined : humans[0];
}

/** Summarize a recording, or return undefined for a file that holds no real game. */
function summarize(db: Database.Database, filename: string, modified: number): Recording | undefined {
  const rows = db.prepare(`SELECT Key, Value FROM GameMetadata WHERE Key IN
    ('gameId', 'turn', 'lastSave', 'gameSpeed', 'autoPlay', 'victoryPlayerID') OR Key LIKE 'strategist-%' ORDER BY Key`)
    .all() as { Key: string; Value: string }[];
  const metadata = new Map(rows.map(({ Key, Value }) => [Key, Value]));
  const turn = Number(metadata.get('turn'));
  const players = db.prepare(`SELECT Key AS playerID, Civilization AS name, IsHuman AS human FROM PlayerInformations
    WHERE IsMajor = 1 AND Key >= 0 AND Key < ? ORDER BY Key`)
    .all(MaxMajorCivs) as { playerID: number; name: string; human: number }[];
  if (!players.length || !Number.isInteger(turn) || turn < 0 || !metadata.get('turn')) return undefined;

  const seat = personSeat(metadata, players.filter(({ human }) => human === 1).map(({ playerID }) => playerID));
  const you = players.find(({ playerID }) => playerID === seat);
  const game: PastGame = {
    gameID: metadata.get('gameId') || path.basename(filename, '.db').replace(/_\d{13}$/, ''),
    turn, playedAt: Number(metadata.get('lastSave')) || Math.round(modified),
    finished: metadata.has('victoryPlayerID'),
    ...(you ? { you: { playerID: you.playerID, name: you.name } } : {}),
  };
  return {
    path: filename, game, ...(seat === undefined ? {} : { seat }), majors: players.map(({ playerID, name }) => ({ playerID, name })),
    speedMultiplier: resolveGameSpeedMultiplier({ GameSpeed: metadata.get('gameSpeed') }) ?? 1,
    saved: readIssueEntries(db, liveRun, issueLimit(game)),
    checked: new Set(readChecks(db).filter(({ runId }) => runId === liveRun).map(({ playerID }) => playerID)),
  };
}

/** Read the last recorded summaries of the living players, as the players report selects them. */
async function lastSummaries(db: Kysely<KnowledgeDatabase>, turn: number) {
  const section = await selectSection(db, 'PlayerSummaries', worldSubject, turn * 1_000_000 + 999_999).catch(() => undefined);
  // Games from before turn checkpoints keep only the newest row of each player, defeated ones too.
  return section ? readCheckpointRows(db, 'PlayerSummaries', section.eventId) : readSnapshotsAtCutoff(db, 'PlayerSummaries', turn);
}

/** Catalogue the recordings, reading each file again only after it changed. */
export class PastGames {
  private readonly summaries = new Map<string, { version: string; recording?: Recording }>();
  private readonly access = new WeakMap<Recording, Promise<PaperAccess>>();

  /** Look in the MCP server's folders unless told otherwise. */
  constructor(private readonly folders: RecordingFolders = defaultFolders()) {}

  /** List every recorded game once, the last played first. */
  async list(): Promise<Recording[]> {
    const files = (await Promise.all([
      this.files(this.folders.data, /\.db$/i, false),
      this.files(this.folders.archive, /_\d{13}\.db$/i, true),
    ])).flat();
    for (const known of this.summaries.keys()) if (!files.includes(known)) this.summaries.delete(known);
    const newest = new Map<string, Recording>();
    for (const file of files) {
      const recording = await this.read(file);
      const other = recording && newest.get(recording.game.gameID);
      if (recording && (!other || recording.game.playedAt >= other.game.playedAt)) newest.set(recording.game.gameID, recording);
    }
    return [...newest.values()].sort((a, b) => b.game.playedAt - a.game.playedAt || a.game.gameID.localeCompare(b.game.gameID));
  }

  /** Decide once per recording which papers an unfinished game still hides. Others are open completely. */
  accessTo(recording: Recording): Promise<PaperAccess> {
    let access = this.access.get(recording);
    if (!access) this.access.set(recording, access = this.readAccess(recording));
    return access;
  }

  /** List a folder's recordings. A missing folder has none. */
  private async files(folder: string, name: RegExp, recursive: boolean): Promise<string[]> {
    try {
      const entries = await readdir(folder, { recursive, withFileTypes: true });
      return entries.filter(entry => entry.isFile() && name.test(entry.name)).map(entry => path.join(entry.parentPath, entry.name)).sort();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return [];
      throw error;
    }
  }

  /** Read one file's summary, or reuse it. A file that cannot be read is left out and tried again next time. */
  private async read(filename: string): Promise<Recording | undefined> {
    try {
      const file = await stat(filename);
      // A game still open elsewhere writes to its log first.
      const log = await stat(`${filename}-wal`).catch(() => undefined);
      const version = [file.mtimeMs, file.size, log?.size ? log.mtimeMs : 0, log?.size ?? 0].join('/');
      const known = this.summaries.get(filename);
      if (known?.version === version) return known.recording;
      const db = openTracked(filename, { readonly: true });
      try {
        const recording = summarize(db, filename, file.mtimeMs);
        this.summaries.set(filename, { version, recording });
        return recording;
      } finally {
        db.close();
      }
    } catch (error) {
      logger.debug(`Left out an unreadable recording: ${filename}`, { error });
      return undefined;
    }
  }

  /** Apply the rules of play to an unfinished game. When its records cannot tell, everything but the person's own paper stays hidden. */
  private async readAccess({ path: filename, game, seat, majors }: Recording): Promise<PaperAccess> {
    const everyone = new Set(majors.map(({ playerID }) => playerID));
    if (game.finished || seat === undefined) return { listed: everyone, met: everyone, readable: everyone };
    // Without the person's civilization, nothing tells whom it had met.
    if (!game.you) return { listed: everyone, met: new Set(), readable: new Set() };
    const db = openReadonlyGameDb(filename);
    try {
      if (!db) throw new Error('The recording could not be opened.');
      const rows = (await lastSummaries(db, game.turn)).filter(row => everyone.has(row.Key));
      const living = new Set(rows.map(row => row.Key));
      const met = new Set(rows.filter(row => Number(row[`Player${seat}` as keyof typeof row] ?? 0) > 0).map(row => row.Key)).add(seat);
      const papers = await readNewspaperPapers(db, game.turn, living, seat, false);
      const readable = new Set(papers.map(({ PlayerID }) => PlayerID).filter(id => met.has(id)));
      return { listed: new Set(living).add(seat), met, readable };
    } catch (error) {
      logger.warn(`Could not read who had met whom in ${filename}`, { error });
      const own = new Set([seat]);
      return { listed: everyone, met: own, readable: own };
    } finally {
      await db?.destroy();
    }
  }
}
