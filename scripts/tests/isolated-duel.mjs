/** Play one complete built-in AI Duel with the current checkout's Release pair. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { terminateOwner } from './isolated-check-helpers.mjs';

const root = resolve(import.meta.dirname, '../..');
const id = randomUUID();
const name = 'duel-' + id;
const checks = join(root, 'temp', 'checks');
const dir = join(checks, 'd' + id.slice(0, 7));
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
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (/^(VD_|VOX_|FIXTURE_|BRIDGE_SERVICE_|MCP_|TEST_)/i.test(key)) delete env[key];
  }
  env.VD_ISOLATED_RUN_DIR = dir;
  const fd = openSync(log, 'wx');
  let child;
  try {
    child = spawn(process.env.ComSpec, ['/d', '/c', 'scripts\\vox-deorum.cmd', 'strategist',
      '--config', name + '.json', '--headless'], { cwd: root, env, windowsHide: true, stdio: ['ignore', fd, fd] });
  } finally {
    closeSync(fd);
  }
  const exit = once(child, 'close');
  const result = await Promise.race([exit, delay(60 * 60_000, null, { ref: false })]);
  if (!result) {
    await writeFile(join(dir, 'stop'), '');
    if (!await Promise.race([exit, delay(210_000, null, { ref: false })])) {
      terminateOwner(dir);
      await exit;
    }
    throw new Error('Duel exceeded one hour');
  }
  assert.equal(result[0], 0, 'Launcher failed: ' + result);
}

/** Require a published victory from a single server launch, including no recovery. */
async function check() {
  const server = await fingerprint('VP64Server.exe');
  const gamecore = await fingerprint('CvGameCore_Expansion2.dll');
  await mkdir(checks, { recursive: true });
  await mkdir(configDir, { recursive: true });
  await assert.rejects(readdir(archive), { code: 'ENOENT' });
  await writeFile(configFile, JSON.stringify(config), { flag: 'wx' });
  try {
    await play();
  } finally {
    await rm(configFile, { force: true });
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
  // PlayerVictory can publish a winner with a null victoryType. Confirm completion at the server.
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

process.stdout.write('Launcher log: ' + log + '\nService logs: ' + dir + '\nSummary and server logs: ' + archive + '\n');
check().catch(error => {
  process.stderr.write('FAIL: ' + error.message + '\n');
  process.exitCode = 1;
});
