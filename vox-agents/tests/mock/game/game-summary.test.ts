import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { buildGameSummary, readTurnTimes } from '../../../src/game/game-summary.js';
import { retentionDefaults, type RetainedArchive } from '../../../src/game/retention.js';
import { spansTableSql } from '../../../src/agents/telemetry/schema.js';

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd-summary-'));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Write a SQLite fixture. */
function database(file: string, sql: string, rows: Array<[string, unknown[]]> = []): string {
  const db = new Database(file);
  db.exec(sql);
  for (const [statement, values] of rows) db.prepare(statement).run(...values);
  db.close();
  return file;
}

/** A finished game database: metadata, three majors (one eliminated early) and a city-state. */
function gameDatabase(): string {
  const metadata = {
    gameId: 'G1', mapRandSeed: '11', syncRandSeed: '22', vpVersion: '5.0.1', vpDllVersion: 'vd-x64-abc',
    requestedGameSettings: JSON.stringify({ host: 'headless', majors: 8, speed: 'GAMESPEED_QUICK', tacticalInferencePlayers: [3], apiKey: 'secret' }),
    observedGameSetup: JSON.stringify({ turn: 0, startTurn: 0, climate: 'CLIMATE_TEMPERATE', seaLevel: 'SEALEVEL_MEDIUM', cityStates: 16, civilizations: {} }),
    gameSpeed: 'Quick', experiment: 'self-play', seatingMap: '{}',
  };
  return database(join(root, 'G1_1.db'), `
    CREATE TABLE GameMetadata(Key TEXT, Value TEXT);
    CREATE TABLE PlayerInformations(Key INTEGER, Civilization TEXT, Leader TEXT, IsMajor INTEGER);
    CREATE TABLE PlayerSummaries(Key INTEGER, Turn INTEGER, IsLatest INTEGER, Score INTEGER, Era TEXT, Cities INTEGER, Population INTEGER);
    INSERT INTO PlayerInformations VALUES (0, 'Rome', 'Augustus', 1), (3, 'Egypt', 'Ramesses', 1), (7, 'China', 'Wu', 1), (22, 'Geneva', 'City State', 0);
    INSERT INTO PlayerSummaries VALUES
      (0, 10, 0, 5, 'Ancient Era', 1, 2), (0, 300, 1, 400, 'Modern Era', 9, 80),
      (3, 301, 1, 900, 'Information Era', 14, 150), (7, 120, 1, 60, 'Medieval Era', 0, 0);
  `, Object.entries(metadata).map(([key, value]) => ['INSERT INTO GameMetadata VALUES (?, ?)', [key, value]]));
}

/** A seat telemetry snapshot with model steps, an evaluation and an agent total that must not count twice. */
function seatDatabase(): string {
  const span = (name: string, attributes: Record<string, unknown>) =>
    ['INSERT INTO spans (contextId, traceId, spanId, name, startTime, endTime, durationMs, attributes, statusCode) VALUES (?, ?, ?, ?, 0, 0, 0, ?, 1)',
      ['G1-player-3', 't', name, name, JSON.stringify(attributes)]] as [string, unknown[]];
  return database(join(root, 'G1-player-3.db'), spansTableSql, [
    span('agent.simple-strategist.step.1', { model: 'openai/gpt-5-mini', 'tokens.input': 100, 'tokens.input.cached': 40, 'tokens.reasoning': 5, 'tokens.output': 10 }),
    span('agent.simple-strategist.step.2', { model: 'openai/gpt-5-mini', 'tokens.input': 200, 'tokens.reasoning': 0, 'tokens.output': 20 }),
    span('agent.simple-strategist.evaluate', { model: 'typesafe/jev', 'tokens.input': 30, 'tokens.reasoning': 0, 'tokens.output': 3 }),
    span('agent.simple-strategist', { model: 'openai/gpt-5-mini', 'tokens.input': 300, 'tokens.reasoning': 5, 'tokens.output': 30 }),
  ]);
}

/** Two server runs: the game crashed after turn 3 and the relaunch replayed it. */
async function runs(): Promise<string[]> {
  const first = join(root, 'vd-1');
  const second = join(root, 'vd-2');
  await mkdir(first);
  await mkdir(second);
  await writeFile(join(first, 'turn-times.tsv'), 'turn\tseconds\tupdates\n1\t1.000\t25\n2\t2.000\t25\n3\t9.000\t25\n');
  await writeFile(join(second, 'turn-times.tsv'), 'turn\tseconds\tupdates\r\n3\t3.000\t25\r\n4\t4.000\t25\r\n4\t50.000\t0\t(idle)\r\n');
  return [first, second];
}

it('reads timed turns once each, from the latest run, without the idle row', async () => {
  expect(await readTurnTimes(await runs())).toEqual({ timedTurns: 4, secondsPerTurn: 2.5 });
  expect(await readTurnTimes([join(root, 'missing')])).toEqual({ timedTurns: 0, secondsPerTurn: null });
});

it('summarizes the outcome, players, seats, usage and timings from the final snapshots', async () => {
  const archive: RetainedArchive = {
    gameID: 'G1', winner: 3, turn: 301, victoryType: 2, folder: root, database: gameDatabase(), attemptId: 'a1', telemetry: [],
  };
  const summary = await buildGameSummary({
    archive, config: 'self-play', retention: retentionDefaults, version: { version: '0.15.0 (abc1234)', major: 0, minor: 15, revision: 0, commit: 'abc1234' },
    startTurn: 0, elapsedSeconds: 3600.4, runDirs: await runs(),
    seats: {
      3: { strategist: 'simple-strategist', model: 'openai/gpt-5-mini', telemetry: seatDatabase() },
      7: { strategist: 'none-strategist', model: null, telemetry: database(join(root, 'G1-player-7.db'), spansTableSql) },
    },
  });

  expect(summary).toMatchObject({
    gameID: 'G1', config: 'self-play', retention: retentionDefaults,
    build: { version: '0.15.0', commit: 'abc1234', vp: '5.0.1', vpDll: 'vd-x64-abc' },
    seeds: { map: 11, sync: 22 },
    outcome: { winner: 3, victoryType: 2 },
    turns: { start: 0, final: 301, played: 301 },
    performance: { elapsedSeconds: 3600, timedTurns: 4, secondsPerTurn: 2.5 },
    settings: { reported: { gameSpeed: 'Quick' } },
  });
  expect(summary.settings.requested).toEqual({ host: 'headless', majors: 8, speed: 'GAMESPEED_QUICK', tacticalInferencePlayers: [3] });
  expect(summary.settings.observed).toMatchObject({ startTurn: 0, cityStates: 16 });
  expect(summary.players).toEqual([
    { id: 0, civilization: 'Rome', leader: 'Augustus', strategist: null, model: null, lastTurn: 300, score: 400,
      era: 'Modern Era', cities: 9, population: 80, usage: [] },
    { id: 3, civilization: 'Egypt', leader: 'Ramesses', strategist: 'simple-strategist', model: 'openai/gpt-5-mini', lastTurn: 301,
      score: 900, era: 'Information Era', cities: 14, population: 150, usage: [
        { model: 'openai/gpt-5-mini', inputTokens: 300, cachedInputTokens: 40, reasoningTokens: 5, outputTokens: 30 },
        { model: 'typesafe/jev', inputTokens: 30, cachedInputTokens: 0, reasoningTokens: 0, outputTokens: 3 },
      ] },
    { id: 7, civilization: 'China', leader: 'Wu', strategist: 'none-strategist', model: null, lastTurn: 120, score: 60,
      era: 'Medieval Era', cities: 0, population: 0, usage: [] },
  ]);
  expect(JSON.stringify(summary)).not.toMatch(/secret|seatingMap|experiment/);
});
