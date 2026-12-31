/** The Newspaper page's past games, read over HTTP from recordings on disk. */
import Database from 'better-sqlite3';
import { copyFile, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveNewspaperStore } from '../../../../../mcp-server/dist/newspaper/archive/live-store.js';
import { sessionRegistry } from '../../../../src/agents/runtime/session-registry.js';
import { startNewspaperHost } from '../../../../src/newspaper/export/http.js';
import { mountLibraryRoutes } from '../../../../src/newspaper/library/http.js';
import { PaperBuilds, type PaperBuildOptions } from '../../../../src/newspaper/library/paper-builds.js';
import { PastGames } from '../../../../src/newspaper/library/past-games.js';
import { PastNewspapers } from '../../../../src/newspaper/library/past-papers.js';
import { ReplaySession } from '../../../../src/newspaper/replay/session.js';
import type { NewspaperPaper, PastGameNewspapersResponse } from '../../../../src/types/api.js';
import { deferred } from '../../../helpers/deferred.js';
import { createReplayRecording, writeReplayPublicationCatalogue } from '../../../helpers/newspaper-replay.js';

const archivedAt = 1_700_000_000_000;

describe('past newspapers', () => {
  let recording: Awaited<ReturnType<typeof createReplayRecording>>;
  let root: string;
  let host: Awaited<ReturnType<typeof startNewspaperHost>>;
  let past: PastNewspapers;

  /** Serve the recordings below the test folder, as after a restart. */
  function serve(options: PaperBuildOptions = {}): void {
    past = new PastNewspapers(
      new PastGames({ data: path.join(root, 'data'), archive: path.join(root, 'archive') }),
      new PaperBuilds({ outputPath: path.join(root, 'papers.sqlite'), ...options }),
    );
  }

  /** Record a game in which player 0 has met player 1 and not player 2, and return its file. */
  async function record(gameID: string, metadata: Record<string, string | undefined> = {}, folder = 'data', edit?: (db: Database.Database) => void) {
    const filename = path.join(root, folder, folder === 'data' ? `${gameID}.db` : `${gameID}_${archivedAt}.db`);
    await mkdir(path.dirname(filename), { recursive: true });
    await copyFile(recording.filename, filename);
    const db = new Database(filename);
    db.exec(`
      INSERT INTO PlayerInformations (Key, TeamID, IsMajor, Civilization, Leader, IsHuman)
        VALUES (2, 2, 1, 'Secretia', 'Hidden Leader', 0), (22, 22, 0, 'Zurich', 'City State', 0);
      INSERT INTO PlayerSummaries (ID, Key, Turn, CreatedAt, Player0, Player2, Payload, Gold, CulturePerTurn, Cities, Population, GoldPerTurn, Technologies)
        VALUES (50, 2, 20, 1020, 0, 2, '{}', 0, 0, 1, 1, 0, 0);
    `);
    const values = { gameId: gameID, turn: '20', lastSave: '1000', autoPlay: 'false', ...metadata };
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined) db.prepare('INSERT OR REPLACE INTO GameMetadata VALUES (?, ?)').run(key, value);
    }
    edit?.(db);
    db.close();
    return filename;
  }

  /** Save issues of each paper during play, two per paper. */
  function publish(db: Database.Database, turns = [7, 15]): void {
    const store = LiveNewspaperStore.forGame(db);
    for (const receiver of [0, 1, 2]) for (const cutoffTurn of turns) {
      store.saveCheck('live', receiver, { cutoffTurn, checkpoint: {}, issue: {
        issueId: `game/live/receiver/${receiver}/issue/${cutoffTurn}`, title: `Paper ${receiver}`, itemCount: 1,
        leadHeadline: `Headline ${receiver} on ${cutoffTurn}`, document: { text: `Story ${receiver} on ${cutoffTurn}` },
      } });
    }
  }

  const get = (url: string) => request(host.app).get(`/api/newspaper/past${url}`);
  const build = (url: string) => request(host.app).post(`/api/newspaper/past${url}`);
  /** Read a game's papers by player ID. */
  async function papers(gameID: string): Promise<Record<number, NewspaperPaper>> {
    const { papers: list } = (await get(`/${gameID}`).expect(200)).body as PastGameNewspapersResponse;
    return Object.fromEntries(list.map(paper => [paper.playerID, paper]));
  }
  /** Wait until a paper no longer waits or runs. */
  async function settled(gameID: string, playerID: number): Promise<NewspaperPaper> {
    return vi.waitFor(async () => {
      const paper = (await papers(gameID))[playerID];
      expect(paper.build?.progress).toBeUndefined();
      return paper;
    }, { timeout: 20_000 });
  }
  /** Play a game now. */
  const playing = (gameID: string) => vi.spyOn(sessionRegistry, 'getActive')
    .mockReturnValue({ getStatus: () => ({ gameID, turn: 20 }), getPersonSeat: () => 0 } as never);

  beforeEach(async () => {
    recording = await createReplayRecording('Standard', [6]);
    root = path.join(path.dirname(recording.filename), 'mcp');
    await mkdir(root);
    serve();
    host = await startNewspaperHost({ mountApplicationRoutes: app => mountLibraryRoutes(app, () => past) });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await past.close();
    await host.close();
    await recording.cleanup();
  });

  describe('the catalogue', () => {
    it('lists real games once, the last played first, and leaves out the one being played', async () => {
      await record('older', { lastSave: '1000' });
      await record('newer', { lastSave: '3000' }, 'archive/Friday');
      await record('older', { lastSave: '2000', victoryPlayerID: '1' }, 'archive/Friday');
      await record('running', { lastSave: '9000' });
      playing('running');

      const { games } = (await get('').expect(200)).body;
      expect(games).toEqual([
        { gameID: 'newer', turn: 20, playedAt: 3000, finished: false, you: { playerID: 0, name: 'Civ0' } },
        { gameID: 'older', turn: 20, playedAt: 2000, finished: true, you: { playerID: 0, name: 'Civ0' } },
      ]);
    });

    it('leaves out files that hold no game without failing on them', async () => {
      await record('good');
      await record('no-players', {}, 'data', db => { db.exec('DELETE FROM PlayerInformations'); });
      await record('no-turn', { turn: undefined });
      await writeFile(path.join(root, 'data', 'broken.db'), 'not a database');
      // The archive also keeps what the AI players did.
      await record('good-player-1', {}, 'archive/Friday');
      await copyFile(path.join(root, 'data', 'good.db'), path.join(root, 'archive', 'Friday', 'other-player-1.db'));
      const { games } = (await get('').expect(200)).body;
      expect(games.map((game: { gameID: string }) => game.gameID).sort()).toEqual(['good', 'good-player-1']);
    });

    it('has no games when nothing was recorded', async () => {
      expect((await get('').expect(200)).body).toEqual({ games: [] });
    });

    it('notices that a game went on', async () => {
      const filename = await record('growing');
      expect((await get('')).body.games[0].turn).toBe(20);
      const db = new Database(filename);
      db.prepare("UPDATE GameMetadata SET Value = '21' WHERE Key = 'turn'").run();
      db.close();
      await utimes(filename, new Date(), new Date(Date.now() + 5000));
      expect((await get('')).body.games[0].turn).toBe(21);
    });

    it.each([
      ['a person who plays', { autoPlay: 'false' }, 0, 0],
      ['a game that only plays itself', { autoPlay: 'true' }, 0, undefined],
      ['a person who directs another civilization', { autoPlay: 'true', 'strategist-1': 'human-strategist' }, 0, 1],
      ['an older game with a human player', { autoPlay: undefined, 'strategist-1': 'simple-strategist' }, 0, 0],
      ['an older game where the AI has every civilization', { autoPlay: undefined, 'strategist-0': 'simple-strategist' }, 0, undefined],
      ['an older game without a human player', { autoPlay: undefined }, undefined, undefined],
    ])('tells whom %s was', async (_case, metadata, human, seat) => {
      await record('game', metadata, 'data', db => {
        if (human !== undefined) db.prepare('UPDATE PlayerInformations SET IsHuman = 1 WHERE Key = ?').run(human);
      });
      expect((await get('')).body.games[0].you?.playerID).toBe(seat);
    });
  });

  describe('access', () => {
    it('keeps the secrets of an unfinished game out of the page', async () => {
      await record('secret', {}, 'data', publish);
      const list = await get('/secret').expect(200);
      expect(list.body.papers).toEqual([
        { playerID: 0, met: true, readable: true, name: 'Civ0', latest: { issueId: 'game/live/receiver/0/issue/15', turn: 15, title: 'Paper 0', headline: 'Headline 0 on 15' } },
        { playerID: 1, met: true, readable: false, name: 'Civ1' },
        { playerID: 2, met: false, readable: false },
      ]);
      expect(list.text).not.toMatch(/Secretia|Hidden|Headline [12]|Paper [12]/);

      for (const playerID of [1, 2]) {
        const refused = await get(`/secret/papers/${playerID}`).expect(403);
        expect(refused.text).not.toMatch(/Secretia|Civ1/);
        const issue = encodeURIComponent(`game/live/receiver/${playerID}/issue/15`);
        expect((await get(`/secret/papers/${playerID}/issues/${issue}`).expect(403)).text).not.toContain('Story');
      }
    });

    it('hides everything when the civilization the person played is missing', async () => {
      await record('damaged', {}, 'data', db => { publish(db); db.exec('DELETE FROM PlayerInformations WHERE Key = 0; UPDATE PlayerSummaries SET Player0 = 1'); });
      const list = await get('/damaged').expect(200);
      expect(list.body.papers.map((paper: NewspaperPaper) => paper.readable)).toEqual([false, false]);
      expect(list.text).not.toMatch(/Secretia|Civ1|Headline/);
    });

    it('withholds a game that is loaded in Civ V while it is read', async () => {
      await record('secret', {}, 'data', publish);
      const papersOf = past.papers.bind(past);
      vi.spyOn(past, 'papers').mockImplementation(async (...args) => {
        const answer = await papersOf(...args);
        playing('secret');
        return answer;
      });
      expect((await get('/secret').expect(409)).text).not.toContain('Headline');
    });

    it('opens a hidden paper when the person asks to see it anyway', async () => {
      await record('secret', {}, 'data', publish);
      const issues = await get('/secret/papers/2?reveal=true').expect(200);
      expect(issues.body).toMatchObject({ gameID: 'secret', playerID: 2, name: 'Secretia' });
      expect(issues.body.issues.map((issue: { turn: number }) => issue.turn)).toEqual([15, 7]);
      // Issue IDs contain slashes.
      const issue = await get(`/secret/papers/2/issues/${encodeURIComponent(issues.body.issues[1].issueId)}?reveal=true`).expect(200);
      expect(issue.body).toEqual({ text: 'Story 2 on 7' });
    });

    it('opens the paper of a vassal without asking', async () => {
      await record('secret', {}, 'data', db => {
        publish(db);
        db.prepare(`UPDATE PlayerSummaries SET Relationships = '{"Civ1":["Our Vassal (Voluntary)"]}' WHERE Key = 0`).run();
      });
      expect((await papers('secret'))[1]).toMatchObject({ readable: true, latest: { headline: 'Headline 1 on 15' } });
    });

    it('keeps issues of the turn a game stopped in back until it goes on', async () => {
      await record('secret', {}, 'data', db => publish(db, [15, 20]));
      const { issues } = (await get('/secret/papers/0').expect(200)).body;
      expect(issues.map((issue: { turn: number }) => issue.turn)).toEqual([15]);
      await get(`/secret/papers/0/issues/${encodeURIComponent('game/live/receiver/0/issue/20')}`).expect(404);
    });

    it.each([
      ['finished', { victoryPlayerID: '1' }],
      ['only watched', { autoPlay: 'true' }],
    ])('hides nothing in a game that was %s', async (_case, metadata) => {
      await record('open', metadata, 'archive/Friday', publish);
      const list = await papers('open');
      expect(list[2]).toEqual({
        playerID: 2, met: true, readable: true, name: 'Secretia',
        latest: { issueId: 'game/live/receiver/2/issue/15', turn: 15, title: 'Paper 2', headline: 'Headline 2 on 15' },
      });
      await get('/open/papers/2').expect(200);
    });

    it('does not open the game being played, whatever the page asks', async () => {
      await record('running', {}, 'data', publish);
      playing('running');
      await get('/running').expect(409);
      await get('/running/papers/2?reveal=true').expect(409);
      await build('/running/papers/2/build?reveal=true').expect(409);
    });

    it('answers unknown games and papers without looking for files', async () => {
      const filename = await record('known');
      await get('/unknown').expect(404);
      await get(`/${encodeURIComponent(filename)}`).expect(404);
      await get(`/${encodeURIComponent('../data/known')}`).expect(404);
      await get('/known/papers/9').expect(404);
      await get('/known/papers/22').expect(400);
      await get('/known/papers/zero').expect(400);
      await get('/known/papers/0/issues/none').expect(404);
    });
  });

  describe('building', () => {
    it('builds a missing paper from the recording and keeps it after a restart', async () => {
      const filename = await record('old', { victoryPlayerID: '1' }, 'archive/Friday');
      const before = await readFile(filename);
      serve({ editorialConfigDirectory: await writeReplayPublicationCatalogue(recording.filename) });
      expect((await papers('old'))[0].build).toEqual({});

      const queued = await build('/old/papers/0/build').expect(202);
      expect(queued.body).toMatchObject({ playerID: 0, build: { progress: 0 } });
      const paper = await settled('old', 0);
      expect(paper.build).toBeUndefined();
      expect(paper.latest?.headline).toEqual(expect.any(String));

      const { issues } = (await get('/old/papers/0').expect(200)).body;
      const issue = await get(`/old/papers/0/issues/${encodeURIComponent(issues[0].issueId)}`).expect(200);
      expect(issue.body).toMatchObject({ issueId: issues[0].issueId, receiver: { playerId: 0 } });
      expect(await readFile(filename)).toEqual(before);

      await past.close();
      serve();
      expect((await papers('old'))[0]).toEqual(paper);
      expect((await build('/old/papers/0/build').expect(202)).body).toEqual(paper);
    });

    it('does not offer the build of a paper that turned out to have no news', async () => {
      // A recording without any events has nothing to print.
      await record('quiet', { victoryPlayerID: '1' }, 'data', db => {
        db.exec('DELETE FROM GameEvents; DELETE FROM CityInformations; DELETE FROM PlayerSummaries WHERE Key <> 2');
      });
      await build('/quiet/papers/1/build').expect(202);
      const paper = await settled('quiet', 1);
      expect(paper).toEqual({ playerID: 1, met: true, readable: true, name: 'Civ1' });
      expect((await get('/quiet/papers/1').expect(200)).body.issues).toEqual([]);
    });

    it('offers no build where the game had nothing to print yet', async () => {
      await record('short', { turn: '3' });
      await record('checked', {}, 'data', db => {
        LiveNewspaperStore.forGame(db).saveCheck('live', 0, { cutoffTurn: 7, checkpoint: {} });
      });
      expect((await papers('short'))[0].build).toBeUndefined();
      expect((await papers('checked'))[0].build).toBeUndefined();
    });

    it('asks before it builds a hidden paper, and still hides what it finds', async () => {
      await record('secret');
      await build('/secret/papers/2/build').expect(403);
      serve({ createSession: () => ({
        configure: vi.fn(async () => { throw new Error('The recording is damaged.'); }), advance: vi.fn(), close: vi.fn(async () => undefined),
      }) });
      const queued = await build('/secret/papers/2/build?reveal=true').expect(202);
      expect(queued.text).not.toContain('Secretia');
      const failed = await settled('secret', 2);
      expect(failed.build).toEqual({ error: expect.not.stringContaining('damaged') });
      // Trying again is allowed.
      expect((await build('/secret/papers/2/build?reveal=true').expect(202)).body.build).toEqual({ progress: 0 });
    });

    it('builds one paper at a time, once each, and goes on after a restart where it stopped', async () => {
      await record('old', { victoryPlayerID: '1' });
      const entered = deferred();
      const release = deferred();
      let open = 0;
      let most = 0;
      let advances = 0;
      /** A real session that waits during its second check. */
      const createSession = () => {
        const session = new ReplaySession();
        most = Math.max(most, ++open);
        return {
          configure: session.configure.bind(session),
          advance: async () => {
            if (++advances === 2) { entered.resolve(); await release.promise; }
            return session.advance();
          },
          close: () => { open--; return session.close(); },
        };
      };
      serve({ createSession });
      await build('/old/papers/0/build').expect(202);
      await build('/old/papers/1/build').expect(202);
      await entered.promise;
      const again = await build('/old/papers/0/build').expect(202);
      expect(again.body.build.progress).toBeGreaterThan(0);
      expect((await papers('old'))[1].build).toEqual({ progress: 0 });

      const closing = past.close();
      release.resolve();
      await closing;
      expect(most).toBe(1);
      expect(advances).toBe(2);

      const configure = vi.fn();
      serve({ createSession: () => {
        const session = new ReplaySession();
        return {
          configure: input => { configure(input); return session.configure(input); },
          advance: session.advance.bind(session), close: session.close.bind(session),
        };
      } });
      expect((await papers('old'))[0].build).toEqual({});
      await build('/old/papers/0/build').expect(202);
      expect((await settled('old', 0)).build).toBeUndefined();
      expect(configure.mock.calls.map(([settings]) => settings.mode)).toEqual(['resume']);
    });

    it('offers a new build once the game went on', async () => {
      const filename = await record('old');
      await build('/old/papers/0/build').expect(202);
      expect((await settled('old', 0)).build).toBeUndefined();
      await rm(filename);
      await record('old', { turn: '25', lastSave: '2000' });
      expect((await papers('old'))[0].build).toEqual({});
      await build('/old/papers/0/build').expect(202);
      expect((await settled('old', 0)).build).toBeUndefined();
    });

    it('creates no output file until something is built', async () => {
      await record('old');
      await papers('old');
      expect(existsSync(path.join(root, 'papers.sqlite'))).toBe(false);
    });
  });
});
