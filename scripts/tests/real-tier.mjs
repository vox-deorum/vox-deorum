/**
 * Run a workspace's real-tier Vitest suite against a private headless game in an isolated Windows job.
 * The npm scripts call it as `node ../scripts/tests/real-tier.mjs <workspace> <http|stdio> [Vitest arguments]`.
 * Inside the job, scripts/isolated-run.ps1 starts it again with `--vitest` to run Vitest in the workspace.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { access, readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const suites = { 'bridge-service': ['http'], 'mcp-server': ['http', 'stdio'] };
/**
 * Inherited settings that could redirect the private stack, load a save, select test fixtures or change
 * capture. The launcher assigns the endpoints, mutex and private paths itself.
 */
const inheritedSettings = [
  'HOST', 'PORT', 'MCP_HOST', 'MCP_PORT', 'MCP_TRANSPORT', 'MCP_ENDPOINT', 'WEBUI_PORT',
  'BRIDGE_SERVICE_URL', 'BRIDGE_SERVICE_HOST', 'BRIDGE_SERVICE_PORT',
  'gamepipe_ID', 'gamepipe_TCP_PORT', 'VOX_DEORUM_PIPE_NAME', 'VOX_DEORUM_TCP_PORT', 'EVENTPIPE_NAME', 'EVENTPIPE_ENABLED',
  'VOX_DEORUM_PAUSE_MUTEX_NAME', 'TEST_PAUSE_MUTEX_NAME',
  'BRIDGE_SHUTDOWN_URL_FILE', 'MCP_SHUTDOWN_URL_FILE', 'VOX_SHUTDOWN_URL_FILE',
  'VD_ISOLATED_RUN_DIR', 'VD_ISOLATED_JOB', 'VD_ISOLATED_LOAD_SAVE', 'VD_AUTOPLAY_DIR',
  'DB_DOCUMENTS_PATH', 'DB_GAME_DATA_PATH', 'DB_LANGUAGE',
  'NODE_ENV', 'TEST_TIER', 'FIXTURE_LANGUAGE', 'FIXTURE_REPORT_STORE',
  'VOX_RL_CAPTURE', 'VOX_RL_CAPTURE_PLAYERS', 'VOX_RL_CAPTURE_TIMINGS', 'VOX_RL_DANGER_TRACE', 'VOX_RL_CAPTURE_ROOT',
].map(key => key.toLowerCase());

/** The knowledge store files MCP creates for one game: the database and its SQLite sidecars. */
function storeFiles(gameId) {
  return ['', '-wal', '-shm', '-journal'].map(suffix => `${gameId}.db${suffix}`);
}

/** Inside the job: run Vitest in this workspace with the arguments the runner passed as data. */
async function runVitest() {
  const args = JSON.parse(process.env.VD_REAL_TEST_ARGS ?? 'null');
  if (!Array.isArray(args) || args.some(arg => typeof arg !== 'string')) {
    throw new Error('VD_REAL_TEST_ARGS must be a JSON array of strings');
  }
  const child = spawn(process.execPath, [join(root, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...args], { stdio: 'inherit' });
  const [code] = await once(child, 'exit');
  process.exitCode = code ?? 1;
}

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

/** Start the isolated launcher in test mode, wait for it, then remove the passing test game's knowledge store. */
async function runSuite([suite, transport, ...args]) {
  const vitestArgs = resolveFiles(args);
  if (process.platform !== 'win32') {
    refuse('Real-tier tests start a private headless game and need Windows with Civilization V and the activated Vox Deorum mods installed.');
  }
  if (!suites[suite]?.includes(transport)) refuse(`Unknown real-tier suite ${suite} over ${transport}`);
  const server = join(root, 'temp', 'vp64', 'release', 'bin', 'VP64Server.exe');
  await access(server).catch(() => refuse(`Missing this checkout's Release server ${server}. ` +
    'Build it first from civ5-dll with .\\build_vd.cmd --release (in Sloth: sloth run vd-build-release).'));

  const data = join(root, 'mcp-server', 'data');
  const existing = new Set(await readdir(data).catch(error => error.code === 'ENOENT' ? [] : Promise.reject(error)));
  // Short, because the launcher limits the run directory path to 108 characters for the game's paths.
  const dir = join(root, 'temp', 'checks', 'rt' + randomBytes(3).toString('hex'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !inheritedSettings.includes(key.toLowerCase())));
  Object.assign(env, {
    VD_ISOLATED_RUN_DIR: dir, VD_REAL_TEST_SUITE: suite, VD_REAL_TEST_TRANSPORT: transport,
    VD_REAL_TEST_ARGS: JSON.stringify(vitestArgs), USE_MOCK: 'false', TEST_TRANSPORT: transport,
  });
  console.log(`[INFO] Real-tier ${suite} over ${transport}; run directory ${dir}`);
  const launcher = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'scripts', 'isolated-run.ps1'), '-Test'], {
    cwd: root, env, stdio: 'inherit',
  });
  // Ctrl+C reaches the launcher through the console; wait for its teardown and report its result.
  process.on('SIGINT', () => {});
  const [exitCode] = await once(launcher, 'exit');
  let code = exitCode ?? 1;

  let gameId;
  try {
    gameId = JSON.parse(await readFile(join(dir, 'real-game.json'), 'utf8')).gameId;
  } catch (error) {
    if (error.code !== 'ENOENT') console.error(`[WARN] Cannot read ${join(dir, 'real-game.json')}: ${error.message}`);
  }
  if (gameId !== undefined && (typeof gameId !== 'string' || !/^[A-Za-z0-9-]+$/.test(gameId))) {
    console.error(`[WARN] Ignoring an invalid test game ID: ${JSON.stringify(gameId)}`);
    gameId = undefined;
  }
  if (gameId) {
    const files = storeFiles(gameId);
    const store = join(data, files[0]);
    if (files.some(name => existing.has(name))) {
      console.log(`[INFO] Leaving ${store}: its files existed before this run.`);
    } else if (code !== 0) {
      console.log(`[INFO] Kept the test game's knowledge store for diagnosis: ${store}`);
    } else {
      try {
        for (const name of files) await rm(join(data, name), { force: true });
        console.log(`[INFO] Removed the test game's knowledge store ${store}`);
      } catch (error) {
        console.error(`[ERROR] Cannot remove the test game's knowledge store ${store}: ${error.message}`);
        code = 1;
      }
    }
  }
  console.log(code === 0 ? '[INFO] Real-tier run passed.' : `[ERROR] Real-tier run failed (code ${code}). Logs and diagnostics: ${dir}`);
  process.exitCode = code;
}

if (process.argv[2] === '--vitest') await runVitest();
else await runSuite(process.argv.slice(2));
