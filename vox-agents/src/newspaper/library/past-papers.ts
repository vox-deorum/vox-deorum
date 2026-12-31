/** Offer the papers of past games, saved or built, without what an unfinished game still hides. */
import { openTracked } from '../../agents/telemetry/archive-cleanup.js';
import type { NewspaperIssueEntry, NewspaperIssuesResponse, NewspaperPaper, PastGameNewspapersResponse, PastGamesResponse } from '../../types/api.js';
import { gameRunning, issueMissing, LibraryError, paperHidden, paperMissing } from './error.js';
import { PaperBuilds } from './paper-builds.js';
import { PastGames, type Recording } from './past-games.js';
import { liveRun, readIssueJson } from './saved-issues.js';

/** Answer requests about past games. The game being played is not one of them. */
export class PastNewspapers {
  /** Share the catalogue and the builds between requests. */
  constructor(private readonly recordings = new PastGames(), private readonly builds = new PaperBuilds()) {}

  /** List the past games, the last played first. */
  async games(runningGame?: string): Promise<PastGamesResponse> {
    const games = (await this.recordings.list()).map(({ game }) => game);
    return { games: games.filter(({ gameID }) => gameID !== runningGame) };
  }

  /** List a game's papers, the person's own first. */
  async papers(gameID: string, runningGame?: string): Promise<PastGameNewspapersResponse> {
    const recording = await this.find(gameID, runningGame);
    return { game: recording.game, papers: await this.list(recording) };
  }

  /** List one paper's issues. A hidden paper opens only when the person asks to see it anyway. */
  async issues(gameID: string, playerID: number, reveal: boolean, runningGame?: string): Promise<NewspaperIssuesResponse> {
    const recording = await this.find(gameID, runningGame);
    const name = await this.admit(recording, playerID, reveal);
    return { gameID, playerID, name, issues: this.entries(recording, playerID) };
  }

  /** Read one issue as its saved JSON text, under the same rules as the paper's list. */
  async issue(gameID: string, playerID: number, issueId: string, reveal: boolean, runningGame?: string): Promise<string> {
    const recording = await this.find(gameID, runningGame);
    await this.admit(recording, playerID, reveal);
    if (!this.entries(recording, playerID).some(issue => issue.issueId === issueId)) throw issueMissing();
    const json = recording.saved.has(playerID)
      ? this.savedIssue(recording, playerID, issueId) : this.builds.issue(recording, playerID, issueId);
    if (json === undefined) throw issueMissing();
    return json;
  }

  /** Start building a paper that has no issues, and return how it stands. */
  async build(gameID: string, playerID: number, reveal: boolean, runningGame?: string): Promise<NewspaperPaper> {
    const recording = await this.find(gameID, runningGame);
    await this.admit(recording, playerID, reveal);
    /** The paper as the list shows it. */
    const paper = async () => (await this.list(recording)).find(entry => entry.playerID === playerID)!;
    const current = await paper();
    if (!current.build) return current;
    this.builds.start(recording, playerID);
    return paper();
  }

  /** Stop building. */
  close(): Promise<void> { return this.builds.close(); }

  /** Look a game up in the catalogue, refusing the one being played so that its secrets stay with the Play rules. */
  private async find(gameID: string, runningGame?: string): Promise<Recording> {
    if (gameID === runningGame) throw gameRunning();
    const recording = (await this.recordings.list()).find(({ game }) => game.gameID === gameID);
    if (!recording) throw new LibraryError('This game was not found.', 404);
    return recording;
  }

  /** Let the person open a paper they may read or chose to see, and return its name. */
  private async admit(recording: Recording, playerID: number, reveal: boolean): Promise<string> {
    const { listed, readable } = await this.recordings.accessTo(recording);
    const paper = recording.majors.find(major => major.playerID === playerID);
    if (!paper || !listed.has(playerID)) throw paperMissing();
    if (!reveal && !readable.has(playerID)) throw paperHidden();
    return paper.name;
  }

  /** Describe each paper with only what the person may know. */
  private async list(recording: Recording): Promise<NewspaperPaper[]> {
    const { listed, met, readable } = await this.recordings.accessTo(recording);
    const built = this.builds.built(recording);
    const own = recording.game.you?.playerID;
    return recording.majors.filter(({ playerID }) => listed.has(playerID)).map(({ playerID, name }): NewspaperPaper => {
      const issues = recording.saved.get(playerID) ?? built.get(playerID);
      const build = issues ? undefined : this.builds.offer(recording, playerID);
      const canRead = readable.has(playerID);
      return {
        playerID, met: met.has(playerID), readable: canRead,
        ...(met.has(playerID) ? { name } : {}),
        ...(canRead && issues?.length ? { latest: issues[0] } : {}),
        ...(build ? { build } : {}),
      };
    }).sort((a, b) => Number(b.playerID === own) - Number(a.playerID === own) || a.playerID - b.playerID);
  }

  /** A paper's issues, saved during the game or built since. */
  private entries(recording: Recording, playerID: number): NewspaperIssueEntry[] {
    return recording.saved.get(playerID) ?? this.builds.built(recording).get(playerID) ?? [];
  }

  /** Read an issue from the recording itself. */
  private savedIssue(recording: Recording, playerID: number, issueId: string): string | undefined {
    const db = openTracked(recording.path, { readonly: true });
    try { return readIssueJson(db, liveRun, playerID, issueId); }
    finally { db.close(); }
  }
}
