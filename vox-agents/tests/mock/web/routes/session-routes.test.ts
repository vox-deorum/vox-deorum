/** Supertest coverage for the dashboard session router. */
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs/promises';

// Never spawn a real strategist loop when POST /api/session/start runs.
vi.mock('../../../../src/strategist/session/loop.js', () => ({
  runStrategistLoop: vi.fn(async () => {}),
}));

// Redirect saved configs without replacing the real global model definitions.
vi.mock('../../../../src/agents/config/load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/agents/config/load.js')>();
  return { ...actual, getConfigsDir: () => '/fake/configs' };
});

// Replace the MCP client singleton with the shared mock (used by players-summary).
vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

const gameOptions = vi.hoisted(() => ({ getState: vi.fn() }));
vi.mock('../../../../src/game/game-options.js', () => ({ getGameOptionsState: gameOptions.getState }));

// Never look for a real Civ V on this computer, or start its services.
const services = vi.hoisted(() => ({ openGameState: vi.fn(), closeOpenGame: vi.fn(), ensureDesktop: vi.fn() }));
vi.mock('../../../../src/agents/runtime/services.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/agents/runtime/services.js')>(), ...services,
}));

import sessionRoutes from '../../../../src/web/routes/session.js';
import { config } from '../../../../src/agents/config/load.js';
import { DesktopControlledError } from '../../../../src/agents/runtime/services.js';
import { runStrategistLoop } from '../../../../src/strategist/session/loop.js';
import { sessionRegistry } from '../../../../src/agents/runtime/session-registry.js';
import { installMockMcpClient, structuredResult, errorResult } from '../../../helpers/mock-mcp-client.js';
import type { PlayerAssignment } from '../../../../src/types/api.js';

const app = express();
app.use(express.json());
app.use('/api/session', sessionRoutes);

const originalLlms = structuredClone(config.llms);
let mcp: ReturnType<typeof installMockMcpClient>;

beforeEach(() => {
  mcp = installMockMcpClient();
  services.openGameState.mockReset().mockResolvedValue({ state: 'closed' });
  services.closeOpenGame.mockReset().mockResolvedValue(true);
  services.ensureDesktop.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  config.llms = structuredClone(originalLlms);
});

/** A Civ V in the given state, as process 100 unless it is closed. */
const civ = (state: string, pid = 100) => state === 'closed' ? { state } : { state, pid };

describe('session routes', () => {
  describe('GET /api/session/status', () => {
    it('reports inactive when no session is registered', async () => {
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue(undefined);
      const res = await request(app).get('/api/session/status');
      expect(res.status).toBe(200);
      expect(res.body.active).toBe(false);
    });

    it('reports active and includes session status', async () => {
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({
        getStatus: () => ({ id: 's1', state: 'running' }),
      } as never);
      const res = await request(app).get('/api/session/status');
      expect(res.status).toBe(200);
      expect(res.body.active).toBe(true);
      expect(res.body.session).toEqual({ id: 's1', state: 'running' });
    });
  });

  describe('GET /api/session/configs', () => {
    it('returns [] when the configs directory does not exist', async () => {
      vi.spyOn(fs, 'access').mockRejectedValue(new Error('ENOENT'));
      const res = await request(app).get('/api/session/configs');
      expect(res.status).toBe(200);
      expect(res.body.configs).toEqual([]);
    });

    it('lists parseable configs newest first with file metadata and sanitized global models', async () => {
      config.llms = {
        default: 'openai/gpt-main',
        'openai/gpt-main': { provider: 'openai', name: 'gpt-main', options: { apiKey: 'secret' } as never },
      };
      vi.spyOn(fs, 'access').mockResolvedValue(undefined as never);
      vi.spyOn(fs, 'readdir').mockResolvedValue([
        'older.json',
        'newer.json',
        'narrator.json',
        'game.seating.json',
        'broken.json',
        'notes.txt',
      ] as never);
      vi.spyOn(fs, 'readFile').mockImplementation(async (p: never) => {
        if (String(p).includes('older.json')) return JSON.stringify({ type: 'strategist', llmPlayers: {} });
        if (String(p).includes('newer.json')) return JSON.stringify({ type: 'strategist', llmPlayers: {} });
        if (String(p).includes('narrator.json')) return JSON.stringify({ type: 'narrator', llmPlayers: {} });
        return '{ not valid json';
      });
      vi.spyOn(fs, 'stat').mockImplementation(async (p: never) => ({
        mtime: new Date(String(p).includes('newer.json') ? '2026-02-02T00:00:00.000Z' : '2026-02-01T00:00:00.000Z'),
      }) as never);

      const res = await request(app).get('/api/session/configs');

      expect(res.status).toBe(200);
      expect(res.body.configs).toMatchObject([
        { name: 'newer', filename: 'newer.json', updatedAt: '2026-02-02T00:00:00.000Z' },
        { name: 'older', filename: 'older.json', updatedAt: '2026-02-01T00:00:00.000Z' },
      ]);
      expect(res.body.globalLlms).toEqual({
        default: 'openai/gpt-main',
        'openai/gpt-main': { provider: 'openai', name: 'gpt-main' },
      });
    });
  });

  describe('GET /api/session/options', () => {
    it.each([
      { state: 'building' },
      { state: 'unavailable', reason: 'No game data' },
      { state: 'ready', options: { maps: [{ key: 'Assets\\Maps\\Lakes.lua', name: 'Lakes' }] } },
    ])('reports where the options stand: $state', async state => {
      gameOptions.getState.mockResolvedValue(state);
      const res = await request(app).get('/api/session/options');
      expect(res.status).toBe(200);
      expect(res.body).toEqual(state);
    });

    it('reports a failure to look for the game', async () => {
      gameOptions.getState.mockRejectedValue(new Error('no user folder'));
      const res = await request(app).get('/api/session/options');
      expect(res.status).toBe(500);
      expect(res.body.error).toContain('no user folder');
    });
  });

  describe('POST /api/session/start', () => {
    it('rejects a request without a config', async () => {
      const res = await request(app).post('/api/session/start').send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/config/i);
    });

    it('rejects when a session is already active', async () => {
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(true);
      const res = await request(app)
        .post('/api/session/start')
        .send({ config: { llmPlayers: {} } });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/already active/i);
    });

    it('rejects a config without llmPlayers', async () => {
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
      const res = await request(app)
        .post('/api/session/start')
        .send({ config: { type: 'strategist' } });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/llmPlayers/i);
    });

    it('rejects an invalid launch mode before starting the strategist loop', async () => {
      (runStrategistLoop as Mock).mockClear();
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);

      const res = await request(app)
        .post('/api/session/start')
        .send({ config: { llmPlayers: { 0: {} } }, gameMode: 'resume' });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/gameMode/i);
      expect(runStrategistLoop).not.toHaveBeenCalled();
    });

    it('refuses a retention section, which only headless runs support, before starting the loop', async () => {
      (runStrategistLoop as Mock).mockClear();
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
      const res = await request(app)
        .post('/api/session/start')
        .send({ config: { llmPlayers: { 0: {} }, autoPlay: true, retention: {} } });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/--headless/);
      expect(runStrategistLoop).not.toHaveBeenCalled();
    });

    it.each([0, 2])('accepts tactical inference mode %i before starting desktop Civ V', async tacticalInference => {
      (runStrategistLoop as Mock).mockClear();
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
      const res = await request(app)
        .post('/api/session/start')
        .send({ config: { llmPlayers: { 0: {} }, autoPlay: true, game: { tacticalInference } } });
      expect(res.status).toBe(200);
      expect(runStrategistLoop).toHaveBeenCalledOnce();
    });

    describe('when Civ V is already open', () => {
      beforeEach(() => { (runStrategistLoop as Mock).mockClear(); });

      /** Ask for a start, answering about the game with process 100, and read how it was answered. */
      async function start(gameMode: string, openGame?: string, config: object = { llmPlayers: { 1: {} } }) {
        const { status, body } = await request(app).post('/api/session/start')
          .send({ config, gameMode, ...(openGame && { openGame, openGamePid: 100 }) });
        return { status, body, played: (runStrategistLoop as Mock).mock.calls.length, closed: services.closeOpenGame.mock.calls.length };
      }

      it.each([
        ['start', 'inGame', 'open'],
        ['start', 'launched', 'open'],
        ['start', 'other', 'open'],
        ['load', 'other', 'openWithoutMods'],
        ['wait', 'other', 'openWithoutMods'],
      ])('asks the player before a %s with Civ V %s', async (gameMode, state, reason) => {
        services.openGameState.mockResolvedValue(civ(state));
        expect(await start(gameMode)).toMatchObject({ status: 409, body: { reason, pid: 100, error: expect.any(String) }, played: 0, closed: 0 });
      });

      it.each([
        ['load', 'inGame', undefined, true],
        ['wait', 'inGame', undefined, true],
        ['wait', 'launched', undefined, true],
        ['wait', 'other', 'join', true],
        // The player closed the game before answering.
        ['wait', 'closed', 'join', false],
        ['wait', 'closed', undefined, false],
      ])('goes on with a %s and Civ V %s when the answer is %s', async (gameMode, state, openGame, joined) => {
        services.openGameState.mockResolvedValue(civ(state));
        expect(await start(gameMode, openGame)).toMatchObject({ status: 200, body: { joined }, played: 1, closed: 0 });
      });

      it.each([
        ['start', 'inGame', 1],
        ['wait', 'other', 1],
        ['start', 'closed', 0],
      ])('closes it for a %s with Civ V %s, then starts', async (gameMode, state, closed) => {
        services.openGameState.mockResolvedValue(civ(state));
        expect(await start(gameMode, 'close')).toMatchObject({ status: 200, body: { joined: false }, played: 1, closed });
      });

      it('starts nothing when it does not close, and does not ask the same question again', async () => {
        services.openGameState.mockResolvedValue(civ('inGame'));
        services.closeOpenGame.mockResolvedValueOnce(false);
        const refused = await start('start', 'close');
        expect(refused).toMatchObject({ status: 409, played: 0 });
        expect(refused.body).not.toHaveProperty('reason');
        expect((await start('start', 'close')).status).toBe(200);
      });

      it('asks again when another Civ V opened since the question', async () => {
        services.openGameState.mockResolvedValue(civ('other', 200));
        expect(await start('start', 'close')).toMatchObject({ status: 409, body: { reason: 'open', pid: 200 }, played: 0, closed: 0 });
        expect(await start('wait', 'close')).toMatchObject({ status: 409, body: { reason: 'openWithoutMods', pid: 200 }, played: 0, closed: 0 });
        services.openGameState.mockResolvedValue(civ('inGame', 200));
        expect(await start('wait', 'close')).toMatchObject({ status: 200, body: { joined: true }, closed: 0 });
      });

      it.each([
        ['an empty seed list', { randomSeeds: [] }],
        ['no repetitions', { repetition: 0 }],
        ['repetitions that are not a number', { repetition: '3' }],
        ['an unknown difficulty', { game: { difficulty: 'Impossible' } }],
        ['another kind of session', { type: 'narrator-script' }],
      ])('closes nothing for a setup that could not start, with %s', async (_case, extra) => {
        services.openGameState.mockResolvedValue(civ('inGame'));
        expect(await start('start', 'close', { llmPlayers: { 1: {} }, ...extra })).toMatchObject({ status: 400, played: 0, closed: 0 });
      });

      it('gives up on closing once another session is active', async () => {
        const active = vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
        services.openGameState.mockResolvedValue(civ('inGame'));
        services.closeOpenGame.mockImplementationOnce(async (_pid: number, cancelled: () => boolean) => {
          expect(cancelled()).toBe(false);
          active.mockReturnValue(true);
          return !cancelled();
        });
        expect(await start('start', 'close')).toMatchObject({ status: 400, played: 0 });
      });

      it('names the dashboard that controls the game, whether it has to close or not', async () => {
        vi.stubEnv('VD_LAUNCH_MODE', 'webui');
        const owner = 'Another dashboard controls Civilization V. Use http://127.0.0.1:5555';
        services.openGameState.mockResolvedValue(civ('inGame'));
        services.closeOpenGame.mockRejectedValue(new DesktopControlledError(owner));
        services.ensureDesktop.mockRejectedValue(new DesktopControlledError(owner));
        expect(await start('start', 'close')).toMatchObject({ status: 409, body: { error: owner }, played: 0 });
        expect(await start('wait')).toMatchObject({ status: 409, body: { error: owner }, played: 0 });
      });

      it.each([['start', 'join'], ['wait', 'quit']])('rejects a %s that answers %s before it looks at the game', async (gameMode, openGame) => {
        expect(await start(gameMode, openGame)).toMatchObject({ status: 400, played: 0 });
        expect(services.openGameState).not.toHaveBeenCalled();
      });

      it('does not close the game of a session that registered meanwhile', async () => {
        const active = vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
        services.openGameState.mockImplementation(async () => { active.mockReturnValue(true); return civ('inGame'); });
        expect(await start('start', 'close')).toMatchObject({ status: 400, played: 0, closed: 0 });
      });
    });

    it('keeps the name of a setup while its games are played, also between two of them', async () => {
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
      let finish!: () => void;
      (runStrategistLoop as Mock).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
      const config = { name: 'Friday', llmPlayers: { 1: {} } };
      await request(app).post('/api/session/start').send({ config, gameMode: 'wait' });
      const remove = () => request(app).delete('/api/session/config/Friday.json');
      const rename = () => request(app).post('/api/session/save').send({ filename: 'Saturday', previousName: 'Friday', config });
      expect([(await remove()).status, (await rename()).status]).toEqual([409, 409]);
      finish();
      await new Promise(resolve => setImmediate(resolve));
      expect((await remove()).status).toBe(404);

      // A followed game's setup is in use too.
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({ getStatus: () => ({ config }) } as never);
      expect((await remove()).status).toBe(409);
    });

    it('starts one game when two tabs start at the same time', async () => {
      (runStrategistLoop as Mock).mockClear();
      let answer!: (found: object) => void;
      services.openGameState.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
      const start = () => request(app).post('/api/session/start').send({ config: { llmPlayers: { 1: {} } } });
      const first = start().then(res => res.status);
      await vi.waitFor(() => expect(services.openGameState).toHaveBeenCalled());
      const second = await start();
      answer(civ('closed'));
      expect([await first, second.status]).toEqual([200, 400]);
      expect(runStrategistLoop).toHaveBeenCalledOnce();
    });

    it('gives way to a session that registers while the start is being checked', async () => {
      (runStrategistLoop as Mock).mockClear();
      const active = vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
      services.openGameState.mockImplementationOnce(async () => {
        active.mockReturnValue(true);
        return civ('closed');
      });
      const start = async () => (await request(app).post('/api/session/start').send({ config: { llmPlayers: { 1: {} } } })).status;
      expect(await start()).toBe(400);
      expect(runStrategistLoop).not.toHaveBeenCalled();
      active.mockReturnValue(false);
      expect(await start()).toBe(200);
    });

    it('refuses another start until the started games end, also before their session registers', async () => {
      let finish!: () => void;
      (runStrategistLoop as Mock).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
      const start = async () => (await request(app).post('/api/session/start').send({ config: { llmPlayers: { 1: {} } } })).status;
      expect(await start()).toBe(200);
      expect(sessionRegistry.hasActiveSession()).toBe(false);
      expect(await start()).toBe(400);
      finish();
      await new Promise(resolve => setImmediate(resolve));
      expect(await start()).toBe(200);
    });

    it('can start again after a start that was refused or failed', async () => {
      const start = async (config: object) => (await request(app).post('/api/session/start').send({ config })).status;
      const config = { llmPlayers: { 1: {} } };
      expect(await start({})).toBe(400);
      expect(await start({ ...config, retention: {} })).toBe(400);
      services.openGameState.mockResolvedValueOnce(civ('inGame'));
      expect(await start(config)).toBe(409);
      services.openGameState.mockRejectedValueOnce(new Error('no process list'));
      expect(await start(config)).toBe(500);
      expect(await start(config)).toBe(200);
    });

    it('reports why a game failed until the next start', async () => {
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
      const start = () => request(app).post('/api/session/start').send({ config: { llmPlayers: { 1: {} } }, gameMode: 'wait' });
      const failure = async () => (await request(app).get('/api/session/status')).body.failure;
      (runStrategistLoop as Mock).mockRejectedValueOnce(new Error('no such model'));
      await start();
      expect(await failure()).toBe('no such model');
      await start();
      expect(await failure()).toBeUndefined();
    });

    it('starts the strategist loop with the request game mode, not a stored mode', async () => {
      (runStrategistLoop as Mock).mockClear();
      vi.spyOn(sessionRegistry, 'hasActiveSession').mockReturnValue(false);
      const res = await request(app)
        .post('/api/session/start')
        .send({
          config: {
            llmPlayers: { 0: {} },
            gameMode: 'wait',
            filename: 'listed.json',
            updatedAt: '2026-08-01T12:00:00.000Z',
          },
          gameMode: 'load',
        });
      expect(res.status).toBe(200);
      expect(runStrategistLoop).toHaveBeenCalledTimes(1);
      expect(runStrategistLoop).toHaveBeenCalledWith(expect.objectContaining({
        config: expect.objectContaining({ gameMode: 'load' }),
      }));
      const runtimeConfig = (runStrategistLoop as Mock).mock.calls[0]![0].config;
      expect(runtimeConfig).not.toHaveProperty('filename');
      expect(runtimeConfig).not.toHaveProperty('updatedAt');
    });
  });

  describe('POST /api/session/save', () => {
    beforeEach(() => {
      vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
    });

    it.each([
      { missing: 'filename', body: { config: {} }, reason: /filename/i },
      { missing: 'config', body: { filename: 'x' }, reason: /config/i },
      {
        missing: 'llmPlayers in a strategist config',
        body: { filename: 'x', config: { type: 'strategist' } },
        reason: /strategist config must include llmPlayers/i,
      },
    ])('should reject a save without $missing and write nothing', async ({ body, reason }) => {
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
      const res = await request(app).post('/api/session/save').send(body);

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(reason);
      expect(writeFile).not.toHaveBeenCalled();
    });

    it('saves a sanitized .json file without launch or list metadata', async () => {
      vi.spyOn(fs, 'access').mockResolvedValue(undefined as never);
      vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
      vi.spyOn(fs, 'readdir').mockResolvedValue([]);
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined as never);
      vi.spyOn(fs, 'rename').mockResolvedValue(undefined);

      const res = await request(app)
        .post('/api/session/save')
        .send({
          filename: 'my/cfg',
          config: {
            type: 'strategist',
            gameMode: 'wait',
            filename: 'old.json',
            updatedAt: '2026-08-01T12:00:00.000Z',
            llmPlayers: { 0: {} },
          },
        });

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.filename).toBe('my_cfg.json');
      expect(writeFile).toHaveBeenCalledWith(
        expect.any(String),
        expect.not.stringContaining('"gameMode"'),
        'utf-8',
      );
      const savedConfig = JSON.parse(String(writeFile.mock.calls[0]![1]));
      expect(savedConfig).not.toHaveProperty('filename');
      expect(savedConfig).not.toHaveProperty('updatedAt');
    });
  });

  describe('DELETE /api/session/config/:filename', () => {
    it('returns 404 when the config file does not exist', async () => {
      vi.spyOn(fs, 'access').mockRejectedValue(new Error('ENOENT'));
      const res = await request(app).delete('/api/session/config/missing.json');
      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it('deletes an existing config file', async () => {
      vi.spyOn(fs, 'access').mockResolvedValue(undefined as never);
      const unlink = vi.spyOn(fs, 'unlink').mockResolvedValue(undefined as never);
      const res = await request(app).delete('/api/session/config/keep.json');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(unlink).toHaveBeenCalled();
    });
  });

  describe('session actions and players summary without an active session', () => {
    it.each([
      ['post', 'stop'],
      ['post', 'pause'],
      ['post', 'resume'],
      ['get', 'players-summary'],
    ] as const)('should return 404 for %s /api/session/%s', async (method, path) => {
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue(undefined);
      const res = await request(app)[method](`/api/session/${path}`);

      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/no active/i);
    });
  });

  describe('POST /api/session/stop', () => {
    it('stops the active session', async () => {
      const stop = vi.fn(async () => {});
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({ id: 's1', stop } as never);
      const res = await request(app).post('/api/session/stop');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(stop).toHaveBeenCalled();
    });

    describe('for games started here', () => {
      const start = () => request(app).post('/api/session/start').send({ config: { llmPlayers: { 1: {} } } });
      const stop = async () => (await request(app).post('/api/session/stop')).status;
      /** Whether the loop of the latest start may go on to another game. */
      const stopped = () => (runStrategistLoop as Mock).mock.lastCall![0].shouldStop();
      /** Start games that go on until the returned function ends them. */
      async function play() {
        let finish!: (failure?: Error) => void;
        (runStrategistLoop as Mock).mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
          finish = failure => failure ? reject(failure) : resolve();
        }));
        expect((await start()).status).toBe(200);
        return async (failure?: Error) => { finish(failure); await new Promise(resolve => setImmediate(resolve)); };
      }

      it('ends the current game and the ones that would follow, but not a later start', async () => {
        const finish = await play();
        const session = { id: 's1', stop: vi.fn(async () => {}) };
        const active = vi.spyOn(sessionRegistry, 'getActive').mockReturnValue(session as never);
        expect(stopped()).toBe(false);
        expect(await stop()).toBe(200);
        expect(session.stop).toHaveBeenCalled();
        expect(stopped()).toBe(true);
        await finish();
        active.mockReturnValue(undefined);
        const finishNext = await play();
        expect(stopped()).toBe(false);
        await finishNext();
      });

      it('succeeds between two games, and leaves no failure to report', async () => {
        const finish = await play();
        expect((await request(app).get('/api/session/status')).body).toMatchObject({ active: false, starting: true });
        expect(await stop()).toBe(200);
        expect(stopped()).toBe(true);
        await finish(new Error('interrupted'));
        expect((await request(app).get('/api/session/status')).body).toEqual({ active: false });
        expect(await stop()).toBe(404);
      });

      it.each([
        ['Civ V is looked for', services.openGameState, { state: 'closed' }],
        ['Civ V closes', services.closeOpenGame, true],
        ['Civ V stays open', services.closeOpenGame, false],
      ])('prevents the launch when it arrives while %s', async (_when, step, result) => {
        (runStrategistLoop as Mock).mockClear();
        services.openGameState.mockResolvedValue(civ('inGame'));
        let goOn!: () => void;
        step.mockReturnValueOnce(new Promise(resolve => { goOn = () => resolve(result); }));
        const starting = request(app).post('/api/session/start')
          .send({ config: { llmPlayers: { 1: {} } }, openGame: 'close', openGamePid: 100 }).then(res => res.status);
        await vi.waitFor(() => expect(step).toHaveBeenCalled());
        expect(await stop()).toBe(200);
        goOn();
        expect(await starting).toBe(409);
        expect(runStrategistLoop).not.toHaveBeenCalled();
        expect((await start()).status).toBe(409);
        services.openGameState.mockResolvedValue(civ('closed'));
        expect((await start()).status).toBe(200);
      });
    });
  });

  describe('POST /api/session/pause and /api/session/resume', () => {
    it.each([
      ['pause', true],
      ['resume', false],
    ] as const)('should %s the active session and echo the paused state', async (action, paused) => {
      const control = vi.fn();
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({
        id: 's1', [action]: control, isPaused: () => paused,
      } as never);

      const res = await request(app).post(`/api/session/${action}`);

      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.paused).toBe(paused);
      expect(control).toHaveBeenCalled();
    });
  });

  describe('GET /api/session/players-summary', () => {
    it('returns 409 without calling MCP before a game is loaded', async () => {
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({ id: 's1', getTurn: () => undefined } as never);

      const res = await request(app).get('/api/session/players-summary');

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/game not loaded/i);
      expect(mcp.calls('get-players')).toHaveLength(0);
    });

    it('should return only major players along with their AI assignments', async () => {
      const assignment: PlayerAssignment = { strategist: 'strategist', model: 'gpt-test', configSlot: 2 };
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({
        id: 's1', getTurn: () => 1, getPlayerAssignments: () => ({ 0: assignment }),
      } as never);
      mcp.respondWith(
        'get-players',
        structuredResult({
          _Turn: 1,
          '0': { IsMajor: true, Civilization: 'Rome' },
          '1': { IsMajor: false, Civilization: 'Barbarians' },
          '2': 'string-entry',
        }),
      );

      const res = await request(app).get('/api/session/players-summary');

      expect(res.status).toBe(200);
      expect(Object.keys(res.body.players)).toEqual(['0']);
      expect(res.body.players['0'].Civilization).toBe('Rome');
      expect(res.body.assignments).toEqual({ 0: { strategist: 'strategist', model: 'gpt-test', configSlot: 2 } });
    });

    it('returns 500 when the MCP call fails', async () => {
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({ id: 's1', getTurn: () => 1 } as never);
      mcp.failWith('get-players', new Error('mcp down'));

      const res = await request(app).get('/api/session/players-summary');
      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
    });

    it('returns the existing not-ready response until summaries have been recorded', async () => {
      vi.spyOn(sessionRegistry, 'getActive').mockReturnValue({
        id: 's1', getTurn: () => 1, getPlayerAssignments: () => ({})
      } as never);
      mcp.respondWith('get-players', errorResult('NO_PICTURE'));
      expect((await request(app).get('/api/session/players-summary')).status).toBe(409);
      mcp.respondWith('get-players', structuredResult({ _Turn: 1, 0: { IsMajor: true, Civilization: 'Rome' } }));
      const res = await request(app).get('/api/session/players-summary');
      expect(res.status).toBe(200);
      expect(Object.keys(res.body.players)).toEqual(['0']);
    });
  });
});
