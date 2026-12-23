/**
 * Run a workspace's real-tier Vitest suite against a private headless game with the Windows service owner.
 * The npm scripts call it as `node ../scripts/tests/real-tier.mjs <workspace> <http|stdio> [Vitest arguments]`.
 */
import { spawn } from 'node:child_process';
import { prepareBuild } from '../../vox-agents/launch-build.mjs';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { access, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const suites = { 'bridge-service': ['http'], 'mcp-server': ['http', 'stdio'] };
/**
 * Inherited settings that could redirect the private stack, load a save, select test fixtures or change
 * capture. The launcher assigns the endpoints, mutex and private paths itself.
 */
const inheritedSettings = /^(VD_(?!GAMEDATA_MODS$)|VOX_|FIXTURE_|TEST_|MCP_|BRIDGE_|DB_|GAMEPIPE_|EVENTPIPE_|HOST$|PORT$|WEBUI_PORT$|NODE_ENV$)/i;

/** Stop before launching anything, with a message saying what to fix. */
function refuse(message) {
  console.error(`[ERROR] ${message}`);
  process.exit(1);
}

/**
 * npm runs the script in the workspace, but a caller may name test files from where it invoked npm, such as
 * mcp-server/tests/real/client.test.ts from the repository root. Make such existing paths absolute for Vitest.
 */
function resolveFiles(args) {
  const from = process.env.INIT_CWD ?? process.cwd();
  return args.map(arg => !arg.startsWith('-') && /[\\/]/.test(arg) && existsSync(resolve(from, arg)) ? resolve(from, arg) : arg);
}

/** Own the services and forward Vitest arguments directly, including paths with spaces. */
async function runSuite([suite, transport, ...args]) {
  const vitestArgs = resolveFiles(args);
  if (process.platform !== 'win32') {
    refuse('Real-tier tests start a private headless game and need Windows with Civilization V and the activated Vox Deorum mods installed.');
  }
  if (!suites[suite]?.includes(transport)) refuse(`Unknown real-tier suite ${suite} over ${transport}`);
  const server = join(root, 'temp', 'vp64', 'release', 'bin', 'VP64Server.exe');
  await access(server).catch(() => refuse(`Missing this checkout's Release server ${server}. ` +
    'Build it first from civ5-dll with .\\build_vd.cmd --release (in Sloth: sloth run vd-build-release).'));

  for (const key of Object.keys(process.env)) {
    if (inheritedSettings.test(key)) delete process.env[key];
  }
  await prepareBuild('strategist/console.js', false, false);
  process.chdir(join(root, 'vox-agents'));
  const { createInstance, finishStoppedInstance, spawnWriter } = await import('../../vox-agents/dist/game/instance.js');
  process.env.VD_TEST_RUN = '1';
  const { root: dir, env } = createInstance(root, true);
  console.log(`[INFO] Real-tier ${suite} over ${transport}; run directory ${dir}`);
  Object.assign(process.env, env, {
    VD_LAUNCH_MODE: 'headless', VD_REAL_TEST_SUITE: suite, VD_REAL_TEST_TRANSPORT: transport,
    USE_MOCK: 'false', TEST_TRANSPORT: transport,
  });
  const services = await import('../../vox-agents/dist/agents/runtime/services.js');
  let child;
  let shutdown;
  /** Fail the run if a service dies, the user cancels or the deadline expires. */
  function cancel(reason) {
    if (shutdown) return;
    console.error('[ERROR]', reason);
    child?.kill();
    shutdown = services.stopServices();
  }
  process.on('SIGINT', () => cancel('Real-tier run interrupted'));
  services.serviceEvents.once('lost', () => cancel('A real-tier service stopped'));
  const stop = setInterval(() => {
    if (existsSync(join(dir, 'stop'))) cancel('Real-tier run cancelled');
  }, 250);
  let deadline;
  try {
    if (transport === 'stdio') await services.startStdioBridge();
    else await services.ensureServices();
    const endpoints = services.launchEndpoints();
    const bridge = new URL(endpoints.bridge);
    Object.assign(process.env, {
      VD_REAL_ENDPOINTS: JSON.stringify(endpoints),
      BRIDGE_SERVICE_URL: bridge.origin, BRIDGE_SERVICE_PORT: bridge.port, BRIDGE_SERVICE_HOST: bridge.hostname,
      EVENTPIPE_ENABLED: 'true', EVENTPIPE_NAME: endpoints.eventPipe,
    });
    if (endpoints.mcp) process.env.MCP_ENDPOINT = endpoints.mcp;
    await services.releaseGamePort();
    if (shutdown) throw new Error('Cancelled before Vitest started');
    child = spawnWriter(() => spawn(process.execPath, [join(root, 'node_modules/vitest/vitest.mjs'), 'run', ...vitestArgs],
      { cwd: join(root, suite), stdio: 'inherit' }));
    deadline = setTimeout(() => cancel('Vitest exceeded 40 minutes'), 40 * 60_000);
    const [code] = await once(child, 'exit');
    process.exitCode = shutdown ? 1 : code ?? 1;
  } finally {
    clearTimeout(deadline);
    clearInterval(stop);
    await (shutdown ??= services.stopServices());
    if (!finishStoppedInstance(dir)) throw new Error('A real-tier writer survived teardown: ' + dir);
  }
  if (process.exitCode === 0) await rm(join(dir, 'data'), { recursive: true, force: true });
  else console.error('[ERROR] Real-tier diagnostics and private store:', dir);
}

await runSuite(process.argv.slice(2));
