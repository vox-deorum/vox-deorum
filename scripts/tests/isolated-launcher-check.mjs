/** Repeatable Windows ownership and discovery check, using no actual game or installed inputs. */
import ts from 'typescript';
import { createServer } from 'node:net';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { defaultOwners, occupyDefaults, processTree, processesGone } from './isolated-check-helpers.mjs';

const root = resolve(import.meta.dirname, '../..');
const services = ['bridge-service', 'mcp-server', 'vox-agents'];

/**
 * Create a fake checkout with the actual launchers and real-tier runner, fake services, and the service fixture in
 * Vitest's place. It sits in the system temp folder, since the launcher limits run directory paths.
 */
async function makeCheckout() {
  // The launcher expands 8.3 short names such as JOHNCH~1, so compare against the long path.
  const checkout = await realpath(await mkdtemp(join(tmpdir(), 'vd-launcher-')));
  console.log('Launcher fixture (retained on failure):', checkout);
  await mkdir(join(checkout, 'scripts', 'tests'), { recursive: true });
  await cp(join(root, 'scripts', 'vox-deorum.cmd'), join(checkout, 'scripts', 'vox-deorum.cmd'));
  await cp(join(root, 'scripts', 'tests', 'real-tier.mjs'), join(checkout, 'scripts', 'tests', 'real-tier.mjs'));
  await mkdir(join(checkout, 'node_modules', 'vitest'), { recursive: true });
  await cp(join(root, 'scripts', 'tests', 'isolated-service-fixture.mjs'), join(checkout, 'node_modules', 'vitest', 'vitest.mjs'));
  for (const name of services) {
    await mkdir(join(checkout, name, 'src'), { recursive: true });
    await writeFile(join(checkout, name, 'src', 'index.ts'), '');
    await writeFile(join(checkout, name, 'package.json'), JSON.stringify({ type: 'module' }));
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
    await cp(join(root, 'scripts', 'tests', 'isolated-service-fixture.mjs'), join(checkout, name, 'dist/index.js'));
  }
  const agents = join(checkout, 'vox-agents');
  await mkdir(join(agents, 'dist/utils'));
  await writeFile(join(agents, 'dist/utils/logger.js'), [
    'import { join } from "node:path";',
    'export const createLogger = () => console;',
    'export const logsDir = join(process.cwd(), "logs");',
  ].join('\n'));
  await mkdir(join(agents, 'dist/agents/workspace'));
  await cp(join(root, 'scripts/tests/dashboard-fixture.mjs'), join(agents, 'dist/agents/workspace/console.js'));
  await cp(join(root, 'vox-agents/bootstrap.mjs'), join(agents, 'bootstrap.mjs'));
  await writeFile(join(agents, 'launch-build.mjs'), 'export async function prepareBuild() {}');
  return checkout;
}

/** Give a fake checkout the Release server file the real-tier runner requires. */
async function addServer(checkout) {
  await mkdir(join(checkout, 'temp', 'vp64', 'release', 'bin'), { recursive: true });
  await writeFile(join(checkout, 'temp', 'vp64', 'release', 'bin', 'VP64Server.exe'), '');
}

const fixture = await makeCheckout();
const defaults = await occupyDefaults();
const pipe = createServer(socket => socket.destroy());
const id = 'fixture_' + process.pid;

/** Bound every fixture launch and collect both output streams for failures. */
function run(command, args, extra = {}) {
  const child = spawn(command, args, {
    cwd: fixture, env: { ...process.env, ...extra, CI: '1' }, windowsHide: true, timeout: 60_000,
  });
  let output = '';
  child.stdout.on('data', data => { output += data; });
  child.stderr.on('data', data => { output += data; });
  const exit = new Promise(resolve => child.once('close', resolve));
  return {
    child,
    async wait(text) {
      while (!output.includes(text)) {
        assert.ok(child.exitCode === null && !child.killed, output);
        await delay(100);
      }
    },
    async finish(expected) {
      assert.equal(await exit, expected, output);
      return output;
    },
  };
}

try {
  await addServer(fixture);
  const cmd = ['/d', '/c', 'scripts\\vox-deorum.cmd'];
  const failure = await run(process.env.ComSpec, [...cmd, '--no-build', '--rebuild']).finish(1);
  assert.match(failure, /--no-build.*--rebuild/);
  // The workspace entry stands in for the dashboard, avoiding browser and instrumentation imports.
  const dashboard = run(process.env.ComSpec, [...cmd, 'workspace'], {
    VD_TEST_RUN_DIR: fixture, gamepipe_ID: id, PORT: '5000', MCP_PORT: '4000',
  });
  try {
    await dashboard.wait('idle dashboard');
    pipe.listen('\\\\.\\pipe\\tmp-app.' + id);
    await dashboard.wait('ready dashboard');
    const observed = processTree(dashboard.child.pid);
    await writeFile(join(fixture, 'vox-finish'), '');
    await dashboard.finish(0);
    await processesGone(observed);
  } finally {
    await writeFile(join(fixture, 'vox-finish'), '');
  }
  // Inherited settings from every category the real-tier runner clears, plus its preserved game-data selector.
  // The game and event pipes are reassigned by the headless launcher, so they are checked for replacement.
  const inherited = {
    VD_LOAD_SAVE: 'inherited-save', VD_AUTOPLAY_DIR: 'shared', FIXTURE_REPORT_STORE: 'shared',
    VOX_RL_CAPTURE_PLAYERS: '0', TEST_PAUSE_MUTEX_NAME: 'inherited-mutex',
    BRIDGE_SHUTDOWN_URL_FILE: 'inherited-bridge-url', MCP_SHUTDOWN_URL_FILE: 'inherited-mcp-url',
    DB_LANGUAGE: 'inherited-language', gamepipe_ID: 'inherited-gamepipe', EVENTPIPE_NAME: 'inherited-eventpipe',
    PORT: '5011', MCP_PORT: '4011', HOST: '192.0.2.1', WEBUI_PORT: '5998', NODE_ENV: 'production',
    VD_GAMEDATA_MODS: 'VP',
  };
  for (const transport of ['http', 'stdio']) {
    await run(process.execPath, ['scripts/tests/real-tier.mjs', 'mcp-server', transport, '-t', 'with spaces'], inherited)
      .finish(transport === 'http' ? 0 : 17);
  }
  assert.deepEqual(defaultOwners(), defaults.original);
  assert.equal(defaults.requests, 0);
  console.log('PASS: startup remedy, idle dashboard, busy ports, Bridge replacement, shutdown and real-tier forwarding.');
  await rm(fixture, { recursive: true, force: true });
} finally {
  pipe.close();
  defaults.close();
}
