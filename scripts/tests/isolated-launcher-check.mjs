/** Repeatable Windows ownership and discovery check, using no actual game or installed inputs. */
import ts from 'typescript';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultOwners, occupyDefaults, terminateOwner } from './isolated-check-helpers.mjs';

const root = resolve(import.meta.dirname, '../..');
const services = ['bridge-service', 'mcp-server', 'vox-agents'];

/**
 * Create a fake checkout with the actual launchers and real-tier runner, fake services, and the service fixture in
 * Vitest's place. It sits in the system temp folder, since the launcher limits run directory paths.
 */
async function makeCheckout() {
  // The launcher expands 8.3 short names such as JOHNCH~1, so compare against the long path.
  const checkout = await realpath(await mkdtemp(join(tmpdir(), 'vd-launcher-')));
  await mkdir(join(checkout, 'scripts', 'tests'), { recursive: true });
  for (const name of ['vox-deorum.cmd', 'record-service-exit.cmd', 'isolated-run.ps1', 'isolated-job.cs', 'tests/isolated-service-fixture.mjs']) {
    await cp(join(root, 'scripts', name), join(checkout, 'scripts', name.split('/').at(-1)));
  }
  await cp(join(root, 'scripts', 'tests', 'real-tier.mjs'), join(checkout, 'scripts', 'tests', 'real-tier.mjs'));
  await mkdir(join(checkout, 'node_modules', 'vitest'), { recursive: true });
  await cp(join(root, 'scripts', 'tests', 'isolated-service-fixture.mjs'), join(checkout, 'node_modules', 'vitest', 'vitest.mjs'));
  for (const name of services) {
    await mkdir(join(checkout, name, 'src'), { recursive: true });
    await writeFile(join(checkout, name, 'src', 'index.ts'), '');
    const service = 'node ../scripts/isolated-service-fixture.mjs';
    await writeFile(join(checkout, name, 'package.json'), JSON.stringify({
      scripts: { start: service, 'start:dist': service, 'strategist:dist': service },
    }));
  }
  // Use the real child manager with a short dashboard stand-in and fake children.
  for (const name of ['agents/runtime/services', 'game/instance', 'game/windows-process']) {
    const source = await readFile(join(root, 'vox-agents/src', name + '.ts'), 'utf8');
    const output = join(checkout, 'vox-agents/dist', name + '.js');
    await mkdir(resolve(output, '..'), { recursive: true });
    await writeFile(output, ts.transpile(source.replace('vox-deorum-desktop-controller', 'fixture-claim-' + process.pid), { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext }));
  }
  for (const name of ['bridge-service', 'mcp-server']) {
    await mkdir(join(checkout, name, 'dist'));
    await cp(join(checkout, 'scripts/isolated-service-fixture.mjs'), join(checkout, name, 'dist/index.js'));
  }
  await cp(join(root, 'scripts/tests/dashboard-fixture.mjs'), join(checkout, 'vox-agents/bootstrap.mjs'));
  return checkout;
}

/** Give a fake checkout the Release server file the real-tier runner requires. */
async function addServer(checkout) {
  await mkdir(join(checkout, 'temp', 'vp64', 'release', 'bin'), { recursive: true });
  await writeFile(join(checkout, 'temp', 'vp64', 'release', 'bin', 'VP64Server.exe'), '');
}

const fixture = await makeCheckout();
// A second checkout, which may launch while the first holds its lock.
const other = await makeCheckout();
await addServer(other);

let passed = false;
let defaults;
const runs = [];

/** Wait until a launcher's output contains a readiness marker. */
async function waitOutput(run, text, ms = 60_000) {
  const deadline = Date.now() + ms;
  while (!run.output.includes(text)) {
    assert.ok(Date.now() < deadline && run.child.exitCode === null, 'Timed out waiting for output: ' + run.output);
    await delay(100);
  }
}

/** Wait for a specific file in a fresh launch, failing if its wrapper exits without it. */
async function waitFile(run, name, ms = 60_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try { return await readFile(join(run.dir, name), 'utf8'); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    assert.equal(run.child.exitCode, null, run.output);
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + name + ': ' + run.output);
}

/** Settings that would point a launch at the shared defaults, which the launcher must replace. */
function conflicting(scenario) {
  return {
    ...process.env,
    PORT: '5000', HOST: 'localhost', MCP_PORT: '4000', MCP_HOST: 'localhost',
    MCP_ENDPOINT: 'http://localhost:4000/mcp', MCP_TRANSPORT: 'stdio', WEBUI_PORT: '5000',
    BRIDGE_SERVICE_URL: 'http://localhost:5000', EVENTPIPE_NAME: 'shared',
    gamepipe_ID: 'shared', gamepipe_TCP_PORT: '4000', VOX_DEORUM_PAUSE_MUTEX_NAME: 'TurnByTurn',
    VD_AUTOPLAY_DIR: 'shared', VD_TEST_SCENARIO: scenario || '',
  };
}

/** Collect a started launcher's output and exit, so the check can wait on it and stop it on failure. */
function track(child, dir, regular = false) {
  const run = { dir, child, regular, output: '', exited: new Promise(resolve => child.once('close', resolve)) };
  runs.push(run);
  child.stdout.on('data', data => { run.output += data; });
  child.stderr.on('data', data => { run.output += data; });
  return run;
}

/** Invoke the actual cmd launcher in the fake checkout with deliberately conflicting inherited settings. */
function launch(name, scenario, args = ['strategist', '--headless'], save) {
  const dir = name && join(fixture, 'temp', 'checks', name);
  const env = conflicting(scenario);
  if (dir) env.VD_ISOLATED_RUN_DIR = dir;
  else delete env.VD_ISOLATED_RUN_DIR;
  if (save) env.VD_ISOLATED_LOAD_SAVE = save;
  else delete env.VD_ISOLATED_LOAD_SAVE;
  const child = spawn(process.env.ComSpec, ['/d', '/c', 'scripts\\vox-deorum.cmd', ...args], {
    cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  return track(child, dir);
}

/** Invoke the regular cmd launcher against fake services on the default ports. */
async function launchRegular(name, scenario, args = ['strategist']) {
  const dir = join(fixture, 'temp', 'regular', name);
  await mkdir(join(dir, 'tmp'), { recursive: true });
  await mkdir(join(dir, 'Documents', 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single'), { recursive: true });
  const env = {
    ...conflicting(scenario),
    VD_TEST_RUN_DIR: dir,
    gamepipe_ID: 'fixture_' + process.pid,
    DB_DOCUMENTS_PATH: join(dir, 'Documents'),
    TEMP: join(dir, 'tmp'),
    TMP: join(dir, 'tmp'),
    PORT: '5000', HOST: '127.0.0.1', MCP_PORT: '4000', MCP_HOST: '127.0.0.1', MCP_TRANSPORT: 'http',
    WEBUI_PORT: '0',
    BRIDGE_SERVICE_URL: 'http://127.0.0.1:5000',
    MCP_ENDPOINT: 'http://127.0.0.1:4000/mcp',
  };
  delete env.VD_ISOLATED_RUN_DIR;
  delete env.VD_ISOLATED_LOAD_SAVE;
  const child = spawn(process.env.ComSpec, ['/d', '/c', 'scripts\\vox-deorum.cmd', ...args], {
    cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  return track(child, dir, true);
}

/**
 * Invoke the actual real-tier runner the way a workspace's npm script does, with conflicting inherited
 * settings, an inherited run directory, a save to load and fixture or capture switches it must all drop.
 * The runner chooses the run directory, so the run learns it from the runner's output.
 */
function realTier(checkout, scenario, gameId, [suite, transport, ...args]) {
  const env = {
    ...conflicting(scenario),
    VD_ISOLATED_RUN_DIR: join(checkout, 'temp', 'checks', 'inherited'), VD_ISOLATED_LOAD_SAVE: join(checkout, 'shared.Civ5Save'),
    NODE_ENV: 'production', TEST_TIER: 'mock', USE_MOCK: 'true', TEST_TRANSPORT: 'shared', TEST_PAUSE_MUTEX_NAME: 'shared',
    FIXTURE_REPORT_STORE: 'shared', VOX_RL_CAPTURE: '1', MCP_SHUTDOWN_URL_FILE: join(checkout, 'shared.url'),
    VD_TEST_GAME_ID: gameId, INIT_CWD: checkout,
  };
  const child = spawn(process.execPath, [join(checkout, 'scripts', 'tests', 'real-tier.mjs'), suite, transport, ...args], {
    cwd: join(checkout, suite), env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const run = track(child, undefined);
  child.stdout.on('data', () => {
    run.dir ??= run.output.match(/; run directory (.*\S)\s*$/m)?.[1];
  });
  return run;
}

/** Wait until the real-tier runner has named its run directory. */
async function named(run) {
  const deadline = Date.now() + 30_000;
  while (!run.dir) {
    assert.ok(Date.now() < deadline && run.child.exitCode === null, 'No run directory: ' + run.output);
    await delay(100);
  }
  return run.dir;
}

/** The fixture's knowledge store files for one test game, as the runner sees them. */
function store(checkout, gameId) {
  return [gameId + '.db', gameId + '.db-wal'].map(name => join(checkout, 'mcp-server', 'data', name));
}

/**
 * Check what the launcher handed the stand-in Vitest run: the selected arguments, the workspace, the private
 * endpoints and only the MCP Server its transport needs, with every inherited setting replaced or dropped.
 */
async function checkTestRun(run, suite, transport, args) {
  const vitest = JSON.parse(await waitFile(run, 'vitest.env.json'));
  const { endpoints } = vitest;
  assert.equal(vitest.cwd, suite);
  assert.deepEqual(vitest.args, ['run', ...args]);
  assert.equal(vitest.BRIDGE_SERVICE_URL, endpoints.bridge);
  assert.notEqual(new URL(endpoints.bridge).port, '5000');
  assert.equal(vitest.gamepipe_ID, endpoints.gamepipe);
  assert.equal(Number(vitest.gamepipe_TCP_PORT), endpoints.gameTcpPort);
  assert.equal(vitest.VOX_DEORUM_PAUSE_MUTEX_NAME, endpoints.pauseMutex);
  assert.equal(vitest.EVENTPIPE_NAME, endpoints.eventPipe);
  assert.equal(vitest.DB_DOCUMENTS_PATH, join(run.dir, 'Documents'));
  assert.equal(vitest.USE_MOCK, 'false');
  assert.equal(vitest.TEST_TRANSPORT, transport);
  for (const key of ['VD_AUTOPLAY_DIR', 'VD_ISOLATED_LOAD_SAVE', 'TEST_TIER', 'NODE_ENV', 'TEST_PAUSE_MUTEX_NAME', 'FIXTURE_REPORT_STORE', 'VOX_RL_CAPTURE']) {
    assert.equal(vitest[key], undefined, key);
  }
  assert.equal(vitest.MCP_SHUTDOWN_URL_FILE, join(run.dir, 'mcp-server.url'));
  if (transport === 'http') {
    assert.equal(vitest.MCP_ENDPOINT, endpoints.mcp);
    assert.notEqual(new URL(endpoints.mcp).port, '4000');
  } else {
    assert.equal(endpoints.mcp, undefined);
    assert.equal(vitest.MCP_ENDPOINT, undefined);
  }
  const pids = [vitest.pid, JSON.parse(await waitFile(run, 'bridge-service.env.json')).pid];
  if (transport === 'http') pids.push(JSON.parse(await waitFile(run, 'mcp-server.env.json')).pid);
  return pids;
}

/** Wait for the launcher to exit within the bounded cleanup window. */
async function finish(run, expected) {
  const code = await Promise.race([run.exited, delay(210_000, null, { ref: false })]);
  console.log(run.output);
  assert.equal(code, expected, 'launcher exit code');
  if (run.dir) await assert.rejects(access(join(run.dir, 'endpoints.json')));
}

/** Wait for recorded fixture process IDs to be gone. */
async function gone(pids) {
  for (const pid of pids) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try { process.kill(pid, 0); } catch (error) {
        assert.equal(error.code, 'ESRCH');
        break;
      }
      assert.ok(Date.now() < deadline, 'fixture process remains: ' + pid);
      await delay(100);
    }
  }
}

/** Refuse a launch before it creates its run directory. */
async function refused(run, message) {
  await finish(run, 1);
  assert.match(run.output, message);
  await assert.rejects(access(run.dir));
}

/**
 * Exercise normal sequential startup, private environment and graceful stop. Every service must
 * see exactly `saves` in the private saves folder when it starts.
 */
async function normal(name, scenario, { args = ['strategist', '--headless'], save, saves = {} } = {}) {
  const run = launch(name, scenario, args, save);
  const endpoints = JSON.parse(await waitFile(run, 'endpoints.json'));
  console.log(endpoints);
  const pids = [];
  for (const service of services) {
    const env = JSON.parse(await waitFile(run, service + '.env.json'));
    pids.push(env.pid);
    assert.deepEqual(env.saves, saves, service + ' private saves at startup');
    if (service === 'vox-agents') assert.deepEqual(env.argv, args.slice(1));
    assert.equal(env.gamepipe_ID, endpoints.gamepipe);
    assert.equal(Number(env.gamepipe_TCP_PORT), endpoints.gameTcpPort);
    assert.equal(env.VOX_DEORUM_PAUSE_MUTEX_NAME, endpoints.pauseMutex);
    assert.equal(env.EVENTPIPE_NAME, endpoints.eventPipe);
    assert.equal(env.EVENTPIPE_ENABLED, 'true');
    assert.equal(env.DB_DOCUMENTS_PATH, join(run.dir, 'Documents'));
    assert.ok(env.VOX_RL_CAPTURE_ROOT.startsWith(env.DB_DOCUMENTS_PATH));
    assert.ok(env.TEMP.startsWith(run.dir));
    assert.equal(env.VD_AUTOPLAY_DIR, undefined);
    assert.equal(env.PORT, '0');
    assert.equal(env.MCP_PORT, '0');
    assert.equal(env.WEBUI_PORT, '0');
    if (service !== 'bridge-service') assert.equal(env.BRIDGE_SERVICE_URL, endpoints.bridge);
    if (service === 'vox-agents') assert.equal(env.MCP_ENDPOINT, endpoints.mcp);
  }
  assert.notEqual(new URL(endpoints.bridge).port, '5000');
  assert.notEqual(new URL(endpoints.mcp).port, '4000');
  if (scenario === 'grandchild') pids.push(Number(await waitFile(run, 'grandchild.pid')));
  await writeFile(join(run.dir, 'stop'), '');
  await finish(run, 0);
  for (const name of services) await access(join(run.dir, name + '.stopped'));
  await gone(pids);
  return endpoints;
}

try {
  defaults = await occupyDefaults();
  const idle = await launchRegular('idle', 'idle', ['webui']);
  await waitOutput(idle, 'idle dashboard');
  await assert.rejects(access(join(idle.dir, 'bridge-service.env.json')));
  const pipe = createServer(socket => { socket.destroy(); assert.fail('dashboard opened the DLL pipe'); });
  await new Promise(resolve => pipe.listen('\\\\.\\pipe\\tmp-app.fixture_' + process.pid, resolve));
  try {
    await waitOutput(idle, 'ready dashboard');
    const contender = await launchRegular('contender', 'vox-complete');
    await finish(contender, 1);
    assert.match(contender.output, /127\.0\.0\.1:5555/);
    await writeFile(join(idle.dir, 'vox-finish'), '');
    await finish(idle, 0);
  } finally { pipe.close(); }
  for (const scenario of ['vox-complete', 'vox-fail', 'clean-exit']) {
    const run = await launchRegular(scenario, scenario);
    if (scenario === 'clean-exit') {
      await finish(run, 1);
      continue;
    }
    await waitOutput(run, 'ready dashboard');
    await writeFile(join(run.dir, 'vox-finish'), '');
    await finish(run, scenario === 'vox-complete' ? 0 : 21);
    for (const name of ['bridge-service', 'mcp-server']) await access(join(run.dir, name + '.stopped'));
  }
  await finish(launch('desktop', '', ['strategist']), 1);
  await finish(launch('wait', '', ['strategist', '--headless', '-w']), 1);
  await finish(launch('keep-open', '', ['strategist', '--headless', '--keep-open']), 1);
  await finish(launch('wrong-mode', '', ['webui', '--headless']), 1);
  // One character over the launcher's 108-character run directory limit.
  const fixtureChecks = join(fixture, 'temp', 'checks');
  assert.ok(fixtureChecks.length < 98, 'The system temp folder path is too long for this check: ' + fixtureChecks);
  const long = launch('x'.repeat(108 - fixtureChecks.length));
  assert.equal(long.dir.length, 109);
  await finish(long, 1);
  assert.match(long.output, /use at most 108/);
  await assert.rejects(access(long.dir));
  // An isolated --load gets exactly one named save, copied into the fresh run before any service starts.
  const seeds = join(fixture, 'seeds');
  await mkdir(seeds);
  const seed = join(seeds, 'VD-seed-3.Civ5Save');
  await writeFile(seed, 'seed save');
  await writeFile(join(seeds, 'VD-seed-Victory.Civ5Save'), 'victory');
  await writeFile(join(seeds, 'empty.Civ5Save'), '');
  // A name whose private copy would be 260 characters, one over the game's limit.
  const longCopy = join(fixture, 'temp', 'checks', 'load-long', 'Documents', 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single');
  const longSave = join(seeds, 'L'.repeat(260 - longCopy.length - 1 - '.Civ5Save'.length) + '.Civ5Save');
  await writeFile(longSave, 'long name');
  const load = ['strategist', '--headless', '--load'];
  await refused(launch('load-none', '', load), /needs VD_ISOLATED_LOAD_SAVE/);
  await refused(launch('load-flag', '', undefined, seed), /only used with --load/);
  await refused(launch('load-relative', '', load, 'seeds\\VD-seed-3.Civ5Save'), /must be an absolute/);
  for (const bad of ['missing.Civ5Save', 'VD-seed-Victory.Civ5Save', 'empty.Civ5Save']) {
    await refused(launch('load-bad', '', load, join(seeds, bad)), /must name a nonempty \.Civ5Save/);
  }
  await refused(launch('load-long', '', load, longSave), /over the game's 259/);
  await normal('load', '', { args: ['strategist', '--headless', '-l'], save: seed, saves: { 'VD-seed-3.Civ5Save': 'seed save' } });
  assert.equal(await readFile(seed, 'utf8'), 'seed save');
  // A service that still holds its shutdown URL file open delays discovery until it finishes writing.
  await normal('share', 'share');
  const a = await normal('first', 'grandchild');
  const b = await normal('second');
  assert.notEqual(a.gamepipe, b.gamepipe);
  assert.notEqual(a.pauseMutex, b.pauseMutex);
  assert.notEqual(a.eventPipe, b.eventPipe);
  await finish(launch('first'), 1);
  for (const scenario of ['malformed', 'foreign', 'exit', 'clean-exit']) {
    const run = launch(scenario, scenario);
    const env = JSON.parse(await waitFile(run, 'bridge-service.env.json'));
    await finish(run, 1);
    await gone([env.pid]);
    await assert.rejects(access(join(run.dir, 'mcp-server.env.json')));
  }
  // A clean Vox Agents exit after its batch completes stops the remaining services and exits 0.
  const completed = launch('vox-complete', 'vox-complete');
  await waitFile(completed, 'endpoints.json');
  const completedPids = await Promise.all(services.map(async name => JSON.parse(await waitFile(completed, name + '.env.json')).pid));
  await finish(completed, 0);
  for (const name of ['bridge-service', 'mcp-server']) await access(join(completed.dir, name + '.stopped'));
  await gone(completedPids);
  // A clean Vox Agents exit during startup stops the services already started and exits 0.
  const early = launch('vox-early', 'vox-early');
  const earlyPids = await Promise.all(['bridge-service', 'mcp-server'].map(async name => JSON.parse(await waitFile(early, name + '.env.json')).pid));
  await finish(early, 0);
  for (const name of ['bridge-service', 'mcp-server']) await access(join(early.dir, name + '.stopped'));
  await gone(earlyPids);
  // A failing Vox Agents exit still fails the run with its code and stops the remaining services.
  const failed = launch('vox-fail', 'vox-fail');
  await waitFile(failed, 'endpoints.json');
  const failedPids = await Promise.all(services.map(async name => JSON.parse(await waitFile(failed, name + '.env.json')).pid));
  await finish(failed, 1);
  assert.match(failed.output, /vox-agents exited unexpectedly \(code 21\)/);
  for (const name of ['bridge-service', 'mcp-server']) await access(join(failed.dir, name + '.stopped'));
  await gone(failedPids);
  const cancel = launch('cancel', 'missing');
  const env = JSON.parse(await waitFile(cancel, 'bridge-service.env.json'));
  await writeFile(join(cancel.dir, 'stop'), '');
  await finish(cancel, 0);
  await gone([env.pid]);
  await assert.rejects(access(join(cancel.dir, 'mcp-server.env.json')));
  const abrupt = launch('abrupt', 'grandchild');
  await waitFile(abrupt, 'endpoints.json');
  const pids = await Promise.all(services.map(async name => JSON.parse(await waitFile(abrupt, name + '.env.json')).pid));
  pids.push(Number(await waitFile(abrupt, 'grandchild.pid')));
  terminateOwner(abrupt.dir);
  const code = await Promise.race([abrupt.exited, delay(15_000, null, { ref: false })]);
  assert.notEqual(code, null, 'abrupt launcher did not exit');
  assert.notEqual(code, 0);
  await gone(pids);
  // After the owner is killed, only the check can remove its transient discovery.
  for (const name of ['endpoints.json', 'endpoints.tmp', 'bridge-service.url', 'mcp-server.url', 'vox-agents.url', 'stop', 'owner.json']) {
    await rm(join(abrupt.dir, name), { force: true });
  }

  // Real-tier test mode, through the runner the workspaces' npm scripts call.
  const missing = realTier(fixture, '', 'check-missing', ['mcp-server', 'http']);
  await finish(missing, 1);
  assert.match(missing.output, /Missing this checkout's Release server/);
  await addServer(fixture);
  // A passing stdio run passes the selected file to Vitest, starts only the Bridge and removes its test game's store.
  // A file named from the repository root, where npm was invoked, reaches Vitest as an absolute path.
  const selected = join(fixture, 'mcp-server', 'tests', 'real', 'client.test.ts');
  await mkdir(join(fixture, 'mcp-server', 'tests', 'real'), { recursive: true });
  await writeFile(selected, '');
  let test = realTier(fixture, '', 'check-pass', ['mcp-server', 'stdio', 'mcp-server/tests/real/client.test.ts', '--reporter=dot', 'tests/real']);
  await finish(test, 0);
  await gone(await checkTestRun(test, 'mcp-server', 'stdio', [selected, '--reporter=dot', 'tests/real']));
  await access(join(test.dir, 'bridge-service.stopped'));
  await assert.rejects(access(join(test.dir, 'mcp-server.env.json')));
  for (const file of store(fixture, 'check-pass')) await assert.rejects(access(file));
  assert.match(test.output, /Removed the test game's knowledge store/);
  // Vitest's failure code reaches the caller, and the failing game's store stays for diagnosis.
  test = realTier(fixture, 'test-fail', 'check-fail', ['bridge-service', 'http']);
  await finish(test, 3);
  await gone(await checkTestRun(test, 'bridge-service', 'http', []));
  for (const name of ['bridge-service', 'mcp-server']) {
    assert.equal(await readFile(join(test.dir, name + '.stopped'), 'utf8'), 'true', 'discovery removed before shutdown');
  }
  for (const file of store(fixture, 'check-fail')) await access(file);
  assert.match(test.output, /Kept the test game's knowledge store for diagnosis/);
  // A store that existed before the run is never removed.
  const earlier = store(fixture, 'check-earlier')[0];
  await writeFile(earlier, 'earlier');
  test = realTier(fixture, '', 'check-earlier', ['mcp-server', 'http']);
  await finish(test, 0);
  await gone(await checkTestRun(test, 'mcp-server', 'http', []));
  assert.equal(await readFile(earlier, 'utf8'), 'earlier');
  assert.match(test.output, /its files existed before this run/);
  // Processes left after Vitest passes fail the run, and the job stops them.
  test = realTier(fixture, 'test-leak', 'check-leak', ['mcp-server', 'http']);
  await finish(test, 1);
  assert.match(test.output, /still running after the tests finished/);
  await gone([...await checkTestRun(test, 'mcp-server', 'http', []), Number(await readFile(join(test.dir, 'grandchild.pid'), 'utf8'))]);
  // A private service that exits during the tests fails the run.
  test = realTier(fixture, 'test-service-exit', 'check-exit', ['mcp-server', 'http']);
  await finish(test, 1);
  assert.match(test.output, /bridge-service exited unexpectedly/);
  await gone(await checkTestRun(test, 'mcp-server', 'http', []));
  // While one run holds this checkout, a second launch of either kind is refused before it creates a run directory,
  // but a separate checkout runs alongside.
  const held = realTier(fixture, 'test-hang', 'check-hang', ['mcp-server', 'stdio']);
  await named(held);
  const heldPids = await checkTestRun(held, 'mcp-server', 'stdio', []);
  const busy = /Another isolated launch is running in this checkout/;
  await refused(realTier(fixture, '', 'check-busy', ['bridge-service', 'http']), busy);
  await refused(launch('busy'), busy);
  const beside = realTier(other, '', 'check-beside', ['bridge-service', 'http']);
  await finish(beside, 0);
  await gone(await checkTestRun(beside, 'bridge-service', 'http', []));
  for (const file of store(other, 'check-beside')) await assert.rejects(access(file));
  assert.equal(held.child.exitCode, null, 'the held run ended early: ' + held.output);
  // Cancelling a run stops its tests and services and fails it.
  await writeFile(join(held.dir, 'stop'), '');
  await finish(held, 1);
  assert.match(held.output, /The real-tier run was cancelled/);
  await gone(heldPids);
  // The lock is released with the run, so the checkout accepts the next launch.
  test = realTier(fixture, '', 'check-after', ['bridge-service', 'http']);
  await finish(test, 0);
  await gone(await checkTestRun(test, 'bridge-service', 'http', []));

  assert.deepEqual(defaultOwners(), defaults.original);
  assert.equal(defaults.requests, 0);
  passed = true;
  console.log('PASS: private discovery, staged --load save, startup failure, Vox Agents completion, stop and job kill, '
    + 'real-tier test mode, store cleanup and checkout lock; default listeners unchanged.');
} finally {
  // A failing assertion must still stop this test's runs.
  for (const run of runs) {
    if (run.child.exitCode !== null) continue;
    if (run.regular) {
      // Regular service wrappers are separate trees, so stop each recorded service before the launcher.
      const pids = [run.child.pid, ...Array.from(run.output.matchAll(/Started with PID:\s*(\d+)/g), match => Number(match[1]))];
      for (const pid of pids) {
        try {
          execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
        } catch {}
      }
      await Promise.race([run.exited, delay(15_000, null, { ref: false })]);
    } else if (run.dir) {
      await writeFile(join(run.dir, 'stop'), '').catch(() => {});
      await Promise.race([run.exited, delay(210_000, null, { ref: false })]);
      if (run.child.exitCode === null) {
        terminateOwner(run.dir);
        await Promise.race([run.exited, delay(15_000, null, { ref: false })]);
      }
    }
    if (run.child.exitCode === null) {
      throw new Error('Fixture launcher did not exit: ' + run.dir);
    }
  }
  defaults?.close();
  // Keep a failed run's fake checkouts for diagnosis; a passing run leaves nothing in the temp folder.
  for (const checkout of [fixture, other]) {
    if (passed) await rm(checkout, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    else console.log('Fixture diagnostics retained in ' + checkout);
  }
}
