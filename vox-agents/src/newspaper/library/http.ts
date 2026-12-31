/** HTTP routes of the portal's Newspaper page: the running game's papers and those of past games. */
import express, { type Express, type Request, type RequestHandler } from 'express';
import { MaxMajorCivs } from '../../../../mcp-server/dist/knowledge/schema/base.js';
import { sessionRegistry } from '../../agents/runtime/session-registry.js';
import { errorMessage } from '../../utils/errors.js';
import { createLogger } from '../../utils/logger.js';
import { sendError } from '../../web/http-utils.js';
import { leftGame, requireLoadedGame, sendPlayersError } from '../../web/loaded-game.js';
import { gameRunning, LibraryError } from './error.js';
import { readLiveIssue, readLiveIssues, readLivePapers, type LiveGameView } from './live-papers.js';
import type { PastNewspapers } from './past-papers.js';

const logger = createLogger('NewspaperLibrary', 'webui');

/** Read a paper's player ID from the address. */
function paperID(req: Request): number {
  const id = String(req.params.playerID);
  if (!/^\d{1,2}$/.test(id) || Number(id) >= MaxMajorCivs) throw new LibraryError('Expected the player ID of a major civilization.', 400);
  return Number(id);
}

/** Whether the person chose to see a paper that the game keeps from them. */
const reveal = (req: Request): boolean => req.query.reveal === 'true';

/** Answer from the running game, unless it is no longer the one the page asked about. */
function fromGame(read: (game: LiveGameView, req: Request) => Promise<unknown>): RequestHandler {
  return async (req, res) => {
    const loaded = requireLoadedGame(res);
    if (!loaded) return;
    const { session, gameID, turn } = loaded;
    if (req.query.gameID !== undefined && req.query.gameID !== gameID) {
      sendError(res, 409, 'Another game is being played now.');
      return;
    }
    try {
      const result = await read({ gameID, turn, seat: session.getPersonSeat() }, req);
      if (leftGame(session, gameID)) sendError(res, 409, 'Game not loaded yet');
      else res.json(result);
    } catch (error) {
      const left = leftGame(session, gameID);
      if (error instanceof LibraryError && !left) sendError(res, error.status, error.message);
      else sendPlayersError(res, error, 'read the newspapers', left);
    }
  };
}

/** The game being played now, if any. */
const runningGame = (): string | undefined => sessionRegistry.getActive()?.getStatus().gameID;

/** Answer from the past games, unless the one asked for was loaded in Civ V meanwhile. */
function fromPast(read: (req: Request, runningGame: string | undefined) => Promise<unknown>, status = 200): RequestHandler {
  return async (req, res) => {
    try {
      const result = await read(req, runningGame());
      const { gameID } = req.params;
      if (gameID !== undefined && gameID === runningGame()) throw gameRunning();
      // An issue comes as its saved JSON text.
      res.status(status).type('json').send(typeof result === 'string' ? result : JSON.stringify(result));
    } catch (error) {
      if (error instanceof LibraryError) {
        sendError(res, error.status, error.message);
        return;
      }
      logger.error('Failed to read a past game', { error });
      sendError(res, 500, `Failed to read the past game: ${errorMessage(error)}`);
    }
  };
}

/** Mount the page's routes before the newspaper API fallback. */
export function mountLibraryRoutes(app: Express, past: () => PastNewspapers): void {
  const router = express.Router();
  router.get('/game', fromGame(game => readLivePapers(game)));
  router.get('/game/papers/:playerID', fromGame(async (game, req) => readLiveIssues(game, paperID(req), reveal(req))));
  router.get('/game/papers/:playerID/issues/:issueId', fromGame(async (game, req) =>
    readLiveIssue(game, paperID(req), String(req.params.issueId), reveal(req))));

  router.get('/past', fromPast((_req, running) => past().games(running)));
  router.get('/past/:gameID', fromPast((req, running) => past().papers(String(req.params.gameID), running)));
  router.get('/past/:gameID/papers/:playerID', fromPast(async (req, running) =>
    past().issues(String(req.params.gameID), paperID(req), reveal(req), running)));
  router.get('/past/:gameID/papers/:playerID/issues/:issueId', fromPast(async (req, running) =>
    past().issue(String(req.params.gameID), paperID(req), String(req.params.issueId), reveal(req), running)));
  router.post('/past/:gameID/papers/:playerID/build', fromPast(async (req, running) =>
    past().build(String(req.params.gameID), paperID(req), reveal(req), running), 202));
  app.use('/api/newspaper', router);
}
