/** Repeatable Windows ownership and discovery check, using no actual game or installed inputs. */
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = resolve(import.meta.dirname, '../..');
// The fake checkout sits in the system temp folder, since the launcher limits run directory paths.
// The launcher expands 8.3 short names such as JOHNCH~1, so compare against the long path.
const fixture = await realpath(await mkdtemp(join(tmpdir(), 'vd-launcher-')));
await mkdir(join(fixture, 'scripts'));
for (const name of ['vox-deorum.cmd', 'isolated-run.ps1', 'isolated-job.cs', 'tests/isolated-service-fixture.mjs']) {
  await cp(join(root, 'scripts', name), join(fixture, 'scripts', name.split('/').at(-1)));
}
const services = ['bridge-service', 'mcp-server', 'vox-agents'];
for (const name of services) {
  await mkdir(join(fixture, name, 'src'), { recursive: true });
  await writeFile(join(fixture, name, 'src', 'index.ts'), '');
  await writeFile(join(fixture, name, 'package.json'), JSON.stringify({
    scripts: { start: 'node ../scripts/isolated-service-fixture.mjs', strategist: 'node ../scripts/isolated-service-fixture.mjs' },
  }));
}

/** Get the owner PIDs of listeners on a port without connecting to them. */
function owners(port) {
  return execFileSync('netstat.exe', ['-ano', '-p', 'tcp'], { encoding: 'utf8' }).split(/\r?\n/)
    .map(line => line.match(new RegExp('^\\s*TCP\\s+\\S+:' + port + '\\s+\\S+\\s+LISTENING\\s+(\\d+)\\s*$')))
    .filter(Boolean).map(match => Number(match[1])).sort();
}

let requests = 0;
let passed = false;
const listeners = [];
const runs = [];
/** Occupy a default only when no existing listener holds it. */
async function occupy(port) {
  if (owners(port).length) return;
  const server = createServer((req, res) => {
    requests++;
    res.end('fixture');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  listeners.push(server);
}

/** Wait for a specific file in a fresh launch, failing if its wrapper exits. */
async function waitFile(run, name, ms = 60_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    assert.equal(run.child.exitCode, null, run.output);
    try { return await readFile(join(run.dir, name), 'utf8'); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + name + ': ' + run.output);
}

/** Invoke the actual cmd launcher in the fake checkout with deliberately conflicting inherited settings. */
function launch(name, scenario, args = ['strategist', '--headless'], save) {
  const dir = name && join(fixture, 'temp', 'checks', name);
  const env = {
    ...process.env,
    PORT: '5000', HOST: 'localhost', MCP_PORT: '4000', MCP_HOST: 'localhost',
    MCP_ENDPOINT: 'http://localhost:4000/mcp', MCP_TRANSPORT: 'stdio', WEBUI_PORT: '5000',
    BRIDGE_SERVICE_URL: 'http://localhost:5000', EVENTPIPE_NAME: 'shared',
    gamepipe_ID: 'shared', gamepipe_TCP_PORT: '4000', VOX_DEORUM_PAUSE_MUTEX_NAME: 'TurnByTurn',
    VD_AUTOPLAY_DIR: 'shared', VD_TEST_SCENARIO: scenario || '',
  };
  if (dir) env.VD_ISOLATED_RUN_DIR = dir;
  else delete env.VD_ISOLATED_RUN_DIR;
  if (save) env.VD_ISOLATED_LOAD_SAVE = save;
  else delete env.VD_ISOLATED_LOAD_SAVE;
  const child = spawn(process.env.ComSpec, ['/d', '/c', 'scripts\\vox-deorum.cmd', ...args], {
    cwd: fixture, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  const run = { dir, child, output: '', exited: new Promise(resolve => child.once('close', resolve)) };
  runs.push(run);
  child.stdout.on('data', data => { run.output += data; });
  child.stderr.on('data', data => { run.output += data; });
  return run;
}

/** Terminate only the helper identified by this fresh run and its creation time. */
async function terminateOwner(run) {
  execFileSync('powershell.exe', ['-NoProfile', '-Command',
    '$o = Get-Content -LiteralPath $env:VD_TEST_OWNER -Raw | ConvertFrom-Json; ' +
    '$p = Get-Process -Id $o.pid -ErrorAction Stop; ' +
    'if ($p.StartTime.ToUniversalTime().ToString(\'o\') -ne $o.startTime) { throw \'Owner PID was reused\' }; ' +
    'Stop-Process -InputObject $p -Force'],
  { env: { ...process.env, VD_TEST_OWNER: join(run.dir, 'owner.json') }, encoding: 'utf8' });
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
  await occupy(4000);
  await occupy(5000);
  const original = [owners(4000), owners(5000)];
  await finish(launch(null), 1);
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
  const a = await normal('first', 'grandchild');
  const b = await normal('second');
  assert.notEqual(a.gamepipe, b.gamepipe);
  assert.notEqual(a.pauseMutex, b.pauseMutex);
  assert.notEqual(a.eventPipe, b.eventPipe);
  await finish(launch('first'), 1);
  for (const scenario of ['malformed', 'foreign', 'exit']) {
    const run = launch(scenario, scenario);
    const env = JSON.parse(await waitFile(run, 'bridge-service.env.json'));
    await finish(run, 1);
    await gone([env.pid]);
    await assert.rejects(access(join(run.dir, 'mcp-server.env.json')));
  }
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
  await terminateOwner(abrupt);
  const code = await Promise.race([abrupt.exited, delay(15_000, null, { ref: false })]);
  assert.notEqual(code, null, 'abrupt launcher did not exit');
  assert.notEqual(code, 0);
  await gone(pids);
  // After the owner is killed, only the check can remove its transient discovery.
  for (const name of ['endpoints.json', 'endpoints.tmp', 'bridge-service.url', 'mcp-server.url', 'vox-agents.url', 'stop', 'owner.json']) {
    await rm(join(abrupt.dir, name), { force: true });
  }
  assert.deepEqual([owners(4000), owners(5000)], original);
  assert.equal(requests, 0);
  passed = true;
  console.log('PASS: private discovery, staged --load save, startup failure, stop and job kill; default listeners unchanged.');
} finally {
  // A failing assertion must still stop this test's runs.
  for (const run of runs) {
    if (run.child.exitCode !== null) continue;
    if (run.dir) {
      await writeFile(join(run.dir, 'stop'), '').catch(() => {});
      await Promise.race([run.exited, delay(210_000, null, { ref: false })]);
      if (run.child.exitCode === null) {
        await terminateOwner(run);
        await Promise.race([run.exited, delay(15_000, null, { ref: false })]);
      }
    }
    if (run.child.exitCode === null) {
      throw new Error('Fixture launcher did not exit: ' + run.dir);
    }
  }
  for (const listener of listeners) listener.close();
  // Keep a failed run's fake checkout for diagnosis; a passing run leaves nothing in the temp folder.
  if (passed) await rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  else console.log('Fixture diagnostics retained in ' + fixture);
}
