/**
 * Verify the real-tier test commands end to end with private headless games, beside occupied default ports.
 * Runs the three suites and one selected file for each, and a
 * deliberately failing run. Requires Windows, the activated mods and this checkout's Release server.
 * Run from the repository root: node scripts/tests/real-tier-check.mjs
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { access, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultOwners, occupyDefaults, processesGone, processTree } from './isolated-check-helpers.mjs';

const root = resolve(import.meta.dirname, '../..');
// Vitest's JSON reports, kept in the checkout beside the run directories.
const reports = join(root, 'temp', 'checks', 'rtcheck-' + randomBytes(3).toString('hex'));
let defaults;
let passed = false;

/** Every real-tier test file of a workspace, as a path from the workspace. */
async function realFiles(workspace) {
  const files = await readdir(join(root, workspace, 'tests', 'real'), { recursive: true });
  return files.filter(name => name.endsWith('.test.ts')).map(name => 'tests/real/' + name.replaceAll('\\', '/')).sort();
}

/** The knowledge store file of a run's test game, from the game ID its setup recorded. */
async function storeFile(result) {
  const { gameId } = JSON.parse(await readFile(join(result.dir, 'real-game.json'), 'utf8'));
  assert.match(gameId, /^[A-Za-z0-9-]+$/);
  return join(result.dir, 'data', `${gameId}.db`);
}

/** The workspace-relative test files a Vitest JSON report lists, sorted. */
function reportFiles(workspace, result) {
  return result.report.testResults.map(file => relative(join(root, workspace), file.name).replaceAll('\\', '/')).sort();
}

/** Check that a finished run kept its logs, private saves, native run folder and game metadata. */
async function assertKept(result, label) {
  const entries = await readdir(result.dir);
  for (const name of ['bridge-service', 'mcp-server', 'vox-agents', 'd', 'tmp', 'telemetry', 'rl', 'real-game.json']) {
    assert.ok(entries.includes(name), `${label} did not keep ${name}`);
  }
  await access(join(result.dir, 'bridge-service', 'logs', 'combined.log'));
  await access(join(result.dir, 'vox-agents', 'logs', 'combined.log'));
  await access(join(result.dir, 'd', 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves'));
}

/**
 * Run one real-tier npm command from the repository root as a developer would, adding Vitest's JSON report.
 * Record every process it starts until it exits, then require them all gone.
 */
async function run(label, workspace, script, args = []) {
  const report = join(reports, label + '.json');
  console.log(`\n=== ${label}: npm.cmd run ${script} -w ${workspace} -- ${args.join(' ')}`);
  const child = spawn(process.env.ComSpec, ['/d', '/c', 'npm.cmd', 'run', script, '-w', workspace, '--', ...args,
    '--reporter=default', '--reporter=json', '--outputFile.json=' + report], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const result = { label, child, output: '', observed: new Map(), started: Date.now() };
  const exited = new Promise(resolve => child.once('close', resolve));
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', chunk => {
      result.output += chunk;
      process.stdout.write(chunk);
      result.dir ??= result.output.match(/; run directory (.*\S)\s*$/m)?.[1];
    });
  }
  // Sample the command's process tree while it runs, cancelling the wait when the command exits.
  const stopWatching = new AbortController();
  const watcher = (async () => {
    while (!stopWatching.signal.aborted) {
      for (const p of processTree(child.pid)) result.observed.set(`${p.ProcessId}:${p.created}`, p);
      try {
        await delay(2000, undefined, { signal: stopWatching.signal });
      } catch (error) {
        if (error.name !== 'AbortError') throw error;
      }
    }
  })();
  try {
    result.code = await exited;
  } finally {
    stopWatching.abort();
    await watcher;
  }
  result.seconds = Math.round((Date.now() - result.started) / 1000);
  assert.ok(result.dir, `${label} did not print its run directory`);
  const reportText = await readFile(report, 'utf8').catch(() => undefined);
  assert.ok(reportText, `${label} wrote no Vitest JSON report; see ${result.dir}`);
  result.report = JSON.parse(reportText);
  const observed = [...result.observed.values()];
  await processesGone(observed);
  result.game = observed.some(p => /^VP64/i.test(p.Name));
  console.log(`=== ${label}: exit ${result.code} after ${result.seconds} s; ${observed.length} processes observed, all exited; ` +
    `game ${result.game ? 'started and exited' : 'not started'}`);
  return result;
}

/** Run a command that must pass, execute exactly the expected files, start and close a game and remove its store. */
async function passes(label, workspace, script, args, expected) {
  const result = await run(label, workspace, script, args);
  assert.equal(result.code, 0, `${label} failed; see ${result.dir}`);
  const ran = reportFiles(workspace, result);
  assert.deepEqual(ran, expected, label + ' ran other files');
  assert.ok(result.report.testResults.every(file => file.status === 'passed'));
  assert.ok(result.report.numPassedTests > 0 && result.report.numFailedTests === 0);
  assert.ok(result.game, label + ' did not start a game');
  await assertKept(result, label);
  await assert.rejects(access(join(result.dir, 'data')), label + ' left its data folder');
  console.log(`=== ${label}: ${result.report.numPassedTests} tests passed in ${ran.length} files; data folder removed, artifacts kept`);
  return result;
}

/** Plain Vitest in the real tier must fail without the Windows service owner's context. */
function refusesOutsideLauncher(workspace) {
  const env = { ...process.env, USE_MOCK: 'false' };
  delete env.VD_REAL_ENDPOINTS;
  delete env.VD_REAL_TEST_TRANSPORT;
  const result = spawnSync(process.execPath, [join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run'], {
    cwd: join(root, workspace), env, encoding: 'utf8', timeout: 60_000, windowsHide: true,
  });
  const output = result.stdout + result.stderr;
  assert.ifError(result.error);
  assert.equal(result.status, 1, output);
  assert.match(output, /Real-tier tests run only through their npm scripts/);
  console.log(`=== ${workspace}: plain Vitest refused to connect without a real-tier launch`);
}

try {
  await mkdir(reports, { recursive: true });
  defaults = await occupyDefaults();
  console.log('Default listener identities:', defaults.original);
  refusesOutsideLauncher('bridge-service');
  refusesOutsideLauncher('mcp-server');
  const timings = [];
  // Each suite, then one selected file for each, named from the repository root or from the workspace.
  timings.push(await passes('bridge-suite', 'bridge-service', 'test:real', [], await realFiles('bridge-service')));
  timings.push(await passes('bridge-file', 'bridge-service', 'test:real', ['bridge-service/tests/real/bridge.test.ts'], ['tests/real/bridge.test.ts']));
  timings.push(await passes('mcp-http-suite', 'mcp-server', 'test:real', [], await realFiles('mcp-server')));
  timings.push(await passes('mcp-http-file', 'mcp-server', 'test:real', ['mcp-server/tests/real/tools/general/lua-executor.test.ts'],
    ['tests/real/tools/general/lua-executor.test.ts']));
  timings.push(await passes('mcp-stdio-suite', 'mcp-server', 'test:stdio', [], await realFiles('mcp-server')));
  timings.push(await passes('mcp-stdio-file', 'mcp-server', 'test:stdio', ['tests/real/client.test.ts'], ['tests/real/client.test.ts']));

  // A failing test fails the command, the game still closes and its store stays for diagnosis.
  const failing = await run('mcp-stdio-failing', 'mcp-server', 'test:stdio', ['tests/real/client.test.ts', '--testTimeout=1']);
  assert.notEqual(failing.code, 0);
  assert.deepEqual(reportFiles('mcp-server', failing), ['tests/real/client.test.ts'], 'the failing run did not run the selected file');
  assert.ok(failing.report.testResults.some(file => file.status === 'failed'), 'the failing run reported no failed file');
  assert.ok(failing.report.numFailedTests > 0);
  assert.ok(failing.game, 'the failing run did not start a game');
  const errorPath = failing.output.split(/\r?\n/).some(line => line.startsWith('[ERROR] ') && line.trimEnd().endsWith(failing.dir));
  assert.ok(errorPath, 'the failing run did not print an [ERROR] line with its instance path');
  await access(await storeFile(failing));
  await assertKept(failing, 'mcp-stdio-failing');
  console.log('Failed game kept in', failing.dir);
  timings.push(failing);

  assert.deepEqual(defaultOwners(), defaults.original);
  assert.equal(defaults.requests, 0);
  passed = true;
  console.log('\nTimings:', Object.fromEntries(timings.map(result => [result.label, result.seconds + ' s'])));
  console.log('PASS: all real-tier suites and selected files, and a failing run; '
    + 'no surviving processes, passing stores removed, failing store and artifacts kept, default listeners unchanged.');
} finally {
  defaults?.close();
  if (passed) await rm(reports, { recursive: true, force: true });
  else console.log('Vitest reports retained in ' + reports);
}
