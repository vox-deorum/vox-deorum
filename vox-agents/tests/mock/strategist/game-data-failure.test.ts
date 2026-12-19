/**
 * A game data failure in a named headless worker (src/strategist/session/loop.ts with the real
 * StrategistSession): the session shows the failure's own message once, without a second
 * "Session failed" report, and the worker stops instead of trying the remaining places. The host
 * stands in for StandaloneHost; tests of the store and host cover how the failure arises.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { installMockMcpClient, structuredResult } from '../../helpers/mock-mcp-client.js';

const shared = vi.hoisted(() => ({ errors: [] as string[] }));

const standalone = vi.hoisted(() => ({
  prefix: 'VD-1',
  startGame: vi.fn(async (): Promise<boolean> => true),
  hasCheckpoint: vi.fn(async () => false),
  onGameExit: vi.fn(),
  killGame: vi.fn(async () => true),
  close: vi.fn(async () => {}),
  destroy: vi.fn(),
  retainedRuns: vi.fn(async () => []),
  discardGameFiles: vi.fn(async () => {}),
}));

vi.mock('../../../src/utils/logger.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/utils/logger.js')>();
  return {
    ...actual,
    createLogger: (context: string, source?: string) => {
      const logger = actual.createLogger(context, source);
      const error = logger.error.bind(logger);
      logger.error = ((message: unknown, ...rest: unknown[]) => {
        shared.errors.push(String(message));
        return (error as (...args: unknown[]) => unknown)(message, ...rest);
      }) as typeof logger.error;
      return logger;
    },
  };
});

vi.mock('../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

vi.mock('../../../src/game/vox-civilization.js', () => ({
  voxCivilization: { onGameExit: vi.fn(), onGameBound: vi.fn(), destroy: vi.fn(), killGame: vi.fn(async () => true) },
}));

vi.mock('../../../src/game/standalone-host.js', () => ({
  StandaloneHost: class {
    /** Share the host's spies across the test. */
    constructor() { Object.assign(this, standalone); }
  },
}));

vi.mock('../../../src/agents/models/resolution.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/agents/models/resolution.js')>(),
  ensureModelsResolved: vi.fn(async () => {}),
}));

import { runStrategistLoop } from '../../../src/strategist/session/loop.js';
import { GameDataError } from '../../../src/gamedata/store.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd-gamedata-failure-'));
  shared.errors.length = 0;
  installMockMcpClient().respondWith('set-production-mode', structuredResult(true));
  vi.clearAllMocks();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('shows a game data failure once and stops a named worker instead of trying the remaining places', async () => {
  const message = 'Game data: Missing Vox Deorum data in F:\\vd\\temp\\gamedata\\build-1\\Civ5DebugDatabase.db. ' +
    'Check that Vox Deorum\'s database files in MODS still add it (file errors, if any, are in F:\\vd\\temp\\gamedata\\build-1\\build.log), then launch again.';
  standalone.startGame.mockRejectedValue(new GameDataError(message));

  await expect(runStrategistLoop({
    config: {
      name: 'self-play', type: 'strategist', production: 'none', autoPlay: true, gameMode: 'start', repetition: 3,
      randomSeeds: [{ sync: 12 }, { map: 34 }, { sync: 56 }], randomizeSeating: 0,
      llmPlayers: { 1: { strategist: 'none-strategist' } },
    } as any,
    headless: true, maxRepetitions: 3, experimentDir: root,
  })).rejects.toBeInstanceOf(GameDataError);

  // One launch, one report of the failure in its own words, and no other place is claimed.
  expect(standalone.startGame).toHaveBeenCalledOnce();
  expect(shared.errors.filter(line => line.includes('Missing Vox Deorum data'))).toEqual([message]);
  expect(shared.errors.filter(line => /Session failed/.test(line))).toEqual([]);
  const state = JSON.parse(await readFile(join(root, 'seating.json'), 'utf8'));
  expect(state.places).toEqual({ 0: expect.objectContaining({ status: 'pending', failureCount: 1 }) });
});
