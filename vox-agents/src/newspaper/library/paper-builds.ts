/** Build the papers of a past game that has none, by replaying its recording into a separate file. */
import { existsSync } from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { newspaperReplaySchemaVersion } from '../../../../mcp-server/dist/newspaper/archive/replay-store.js';
import { openTracked } from '../../agents/telemetry/archive-cleanup.js';
import type { NewspaperIssueEntry, NewspaperPaper } from '../../types/api.js';
import { errorMessage } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { ReplaySession } from '../replay/session.js';
import { LibraryError } from './error.js';
import type { Recording } from './past-games.js';
import { readChecks, readIssueEntries, readIssueJson } from './saved-issues.js';

const logger = createLogger('NewspaperLibrary', 'webui');

/** The stock interval between issues. A game shorter than this has no newspaper to build. */
const firstIssueStandardTurns = 5;

export interface PaperBuildOptions {
  /** The file that keeps the built papers. */
  outputPath?: string;
  /** Changes to the editorial catalogue, for tests. */
  editorialConfigDirectory?: string;
  createSession?: () => Pick<ReplaySession, 'configure' | 'advance' | 'close'>;
}

/** One saved run of a recording's paper, and whether it reached the last turn. */
interface Run { runId: string; complete: boolean }

/** The last completed turn of a recording. The turn in which a game ended has its last news. */
function lastTurn({ game }: Recording): number {
  return game.finished ? game.turn : game.turn - 1;
}

/** Name a recording's runs by its game, last turn and last save, so a game that went on or back is built again. */
function runPrefix({ game }: Recording): string {
  return `${game.gameID}:${game.turn}:${game.playedAt}`;
}

/** Own the built papers and the queue that makes them, one at a time. */
export class PaperBuilds {
  private readonly outputPath: string;
  private readonly jobs = new Map<string, NonNullable<NewspaperPaper['build']>>();
  private tail: Promise<void> = Promise.resolve();
  private stopping = false;

  /** Keep the output beside the replay reader's own file. */
  constructor(private readonly options: PaperBuildOptions = {}) {
    this.outputPath = path.resolve(options.outputPath
      ?? path.join('temp', 'newspaper', `past-games-v${newspaperReplaySchemaVersion}.sqlite`));
  }

  /** List a recording's built papers that are complete. One that had no news is there without issues. */
  built(recording: Recording): Map<number, NewspaperIssueEntry[]> {
    return this.withOutput(db => {
      const papers = new Map<number, NewspaperIssueEntry[]>();
      const entries = new Map<string, Map<number, NewspaperIssueEntry[]>>();
      for (const [playerID, runs] of this.runs(db, recording)) {
        const run = runs.find(({ complete }) => complete);
        if (!run) continue;
        if (!entries.has(run.runId)) entries.set(run.runId, readIssueEntries(db, run.runId));
        papers.set(playerID, entries.get(run.runId)!.get(playerID) ?? []);
      }
      return papers;
    }) ?? new Map();
  }

  /** Read one issue of a complete built paper as its saved JSON text. */
  issue(recording: Recording, playerID: number, issueId: string): string | undefined {
    return this.withOutput(db => {
      const run = this.runs(db, recording).get(playerID)?.find(({ complete }) => complete);
      return run && readIssueJson(db, run.runId, playerID, issueId);
    });
  }

  /** Describe the build of a paper that has no issues, or return undefined when there is nothing to build. */
  offer(recording: Recording, playerID: number): NewspaperPaper['build'] {
    if (recording.checked.has(playerID)) return undefined;
    if (lastTurn(recording) + 1 < Math.round(firstIssueStandardTurns * recording.speedMultiplier)) return undefined;
    return { ...this.jobs.get(this.key(recording, playerID)) };
  }

  /** Queue a paper unless it already waits or runs. A failed one starts again. */
  start(recording: Recording, playerID: number): void {
    const key = this.key(recording, playerID);
    if (this.stopping) throw new LibraryError('Vox Deorum is shutting down.', 503);
    if (this.jobs.get(key)?.progress !== undefined) return;
    this.jobs.set(key, { progress: 0 });
    this.tail = this.tail.then(async () => {
      try {
        if (await this.build(recording, playerID, progress => this.jobs.set(key, { progress }))) this.jobs.delete(key);
      } catch (error) {
        logger.error(`Could not build the paper of player ${playerID} in ${recording.game.gameID}`, { error });
        // The cause can name what a hidden paper is about, so it stays in the log.
        this.jobs.set(key, { error: 'This newspaper could not be built. The log on the Debug page says why.' });
      }
    });
  }

  /** Stop after the check in progress. A stopped build goes on from there when it is asked for again. */
  close(): Promise<void> {
    this.stopping = true;
    return this.tail;
  }

  /** Name one paper of one state of a recording. */
  private key(recording: Recording, playerID: number): string {
    return `${runPrefix(recording)}/${playerID}`;
  }

  /** Read the output file if there is one, without creating it. */
  private withOutput<T>(read: (db: Database.Database) => T): T | undefined {
    if (!existsSync(this.outputPath)) return undefined;
    const db = openTracked(this.outputPath, { readonly: true });
    try { return read(db); }
    finally { db.close(); }
  }

  /** Find the saved runs of this state of a recording, by paper. */
  private runs(db: Database.Database, recording: Recording): Map<number, Run[]> {
    const prefix = runPrefix(recording);
    const papers = new Map<number, Run[]>();
    for (const { runId, playerID, cutoffTurn } of readChecks(db)) {
      if (runId !== prefix && !runId.startsWith(`${prefix}:`)) continue;
      const run = { runId, complete: cutoffTurn !== null && cutoffTurn >= lastTurn(recording) };
      papers.set(playerID, [...papers.get(playerID) ?? [], run]);
    }
    return papers;
  }

  /** Replay the recording for one civilization, and return false if the server stopped before the end. */
  private async build(recording: Recording, playerID: number, report: (progress: number) => void): Promise<boolean> {
    if (this.stopping) return false;
    const toTurn = lastTurn(recording);
    const session = this.options.createSession?.() ?? new ReplaySession();
    /** Open a run on the recording. */
    const open = (runId: string, mode: 'new' | 'resume') => session.configure({
      databasePath: recording.path, outputPath: this.outputPath, runId, mode,
      receiverPlayerID: playerID, fromTurn: 0, toTurn,
      publicationInterval: firstIssueStandardTurns, durationUnit: 'standardTurns', llmEnabled: false,
      editorialConfigDirectory: this.options.editorialConfigDirectory,
    });
    try {
      const runs = this.withOutput(db => this.runs(db, recording).get(playerID)) ?? [];
      if (runs.some(({ complete }) => complete)) return true;
      const prefix = runPrefix(recording);
      const started = runs.at(-1);
      let state = started && await open(started.runId, 'resume').catch(error => {
        // The file can be rewritten without a new save, or the run can come from an older version.
        logger.info(`Starting a paper again instead of resuming it: ${errorMessage(error)}`);
        return undefined;
      });
      state ??= await open(runs.length ? `${prefix}:${runs.length}` : prefix, 'new');
      while (!state.cursor.finished) {
        report(((state.cursor.cutoffTurn ?? -1) + 1) / (toTurn + 1));
        // Let waiting requests through between two checks.
        await new Promise(resolve => setImmediate(resolve));
        if (this.stopping) return false;
        ({ session: state } = await session.advance());
      }
      return true;
    } finally {
      await session.close();
    }
  }
}
