/** Play one complete built-in AI Duel with the current checkout's Release pair. */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchOwner, lockDefaultPorts, stopOwner } from './isolated-check-helpers.mjs';

const root = resolve(import.meta.dirname, '../..');
const id = randomUUID();
const name = 'duel-' + id;
const checks = join(root, 'temp', 'checks');
const configDir = join(root, 'vox-agents', 'configs');
const configFile = join(configDir, name + '.json');
const archive = join(root, 'mcp-server', 'archive', name);
const log = join(checks, name + '.log');
const config = {
  name, type: 'strategist', autoPlay: true, repetition: 1, retention: { logs: true },
  llmPlayers: { 1: { strategist: 'none-strategist' } },
  randomSeeds: { map: 12345, sync: 67890 },
  game: {
    difficulty: 'Prince', tacticalInference: 0, dllLogging: true,
    mapSize: 'Duel', mapScript: 'Assets\\Maps\\Continents.lua', cityStates: 0, speed: 'Quick',
  },
};

/** Match the binary fingerprints recorded by the retained game's summary. */
async function fingerprint(file) {
  const bytes = await readFile(join(root, 'temp', 'vp64', 'release', 'bin', file));
  return 'sha256:' + createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

/** Bound play and shut down only this launcher on timeout. */
async function play() {
  const fd = openSync(log, 'wx');
  let child;
  try {
    child = launchOwner(['--config', name + '.json'], fd);
  } finally {
    closeSync(fd);
  }
  const result = await Promise.race([child.exited, delay(60 * 60_000, 'timeout', { ref: false })]);
  if (result === 'timeout') {
    await stopOwner(child);
    throw new Error('Duel exceeded one hour');
  }
  assert.equal(result, 0, 'Launcher failed: ' + result);
}

/** Require a published victory from a single server launch, including no recovery. */
async function check() {
  const server = await fingerprint('VP64Server.exe');
  const gamecore = await fingerprint('CvGameCore_Expansion2.dll');
  await mkdir(checks, { recursive: true });
  await mkdir(configDir, { recursive: true });
  // The Duel launcher uses the default ports whenever they are free.
  const lock = await lockDefaultPorts();
  try {
    await writeFile(configFile, JSON.stringify(config), { flag: 'wx' });
    try {
      await play();
    } finally {
      await rm(configFile, { force: true });
    }
  } finally {
    lock.close();
  }
  const files = (await readdir(archive)).filter(file => file.endsWith('.json'));
  assert.equal(files.length, 1, 'Expected one completed game');
  const summary = JSON.parse(await readFile(join(archive, files[0]), 'utf8'));
  const { gameID, build, seeds, turns, outcome } = summary;
  assert.equal(summary.config, name);
  assert.equal(files[0], gameID + '.json');
  assert.equal(build.server, server);
  assert.equal(build.gamecore, gamecore);
  assert.deepEqual(seeds, config.randomSeeds);
  const { observed, reported } = summary.settings;
  assert.equal(summary.players.length, 2);
  assert.ok(summary.players.every(player => player.model === null && player.tacticalInference === false));
  assert.equal(observed.cityStates, 0);
  assert.equal(reported.mapType, 'Continents');
  assert.equal(reported.mapSize, 'Duel');
  assert.equal(reported.difficulty, 'Prince');
  assert.equal(reported.gameSpeed, 'Quick');
  // Confirm completion at the server.
  assert.ok(turns.played > 0 && [0, 1].includes(outcome.winner), 'Missing victory');
  const logs = join(archive, gameID + '-logs');
  const runs = await readdir(logs);
  assert.equal(runs.length, 1, 'Expected one server launch without crash recovery');
  const serverLog = await readFile(join(logs, runs[0], 'server.log'), 'utf8');
  assert.match(serverLog, /phase shutdown\s+ok\b/);
  assert.ok(serverLog.includes(`result: game_over; turns ${turns.start} -> ${turns.final} (${turns.played} played)`),
    'Server did not finish the reported game');
  process.stdout.write('PASS ' + JSON.stringify({ gameID, server, gamecore, seeds, turns, outcome }) + '\n');
}

process.stdout.write('Launcher log: ' + log + '\nSummary and server logs: ' + archive + '\n');
check().catch(error => {
  process.stderr.write('FAIL: ' + error.message + '\n');
  process.exitCode = 1;
});
