/**
 * Fake Vox Deorum service for scripts/tests/isolated-launcher-check.mjs. The fake checkout also installs it
 * as node_modules/vitest/vitest.mjs, where it stands in for a real-tier Vitest run.
 */
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

const service = basename(process.cwd());
const dir = process.env.VD_ISOLATED_RUN_DIR || process.env.VD_TEST_RUN_DIR;
const scenario = process.env.VD_TEST_SCENARIO;
const file = {
  'bridge-service': process.env.BRIDGE_SHUTDOWN_URL_FILE,
  'mcp-server': process.env.MCP_SHUTDOWN_URL_FILE,
  'vox-agents': process.env.VOX_SHUTDOWN_URL_FILE,
}[service];
// The settings each fake process records for the check.
const recorded = [
  'PORT', 'HOST', 'MCP_PORT', 'MCP_HOST', 'MCP_TRANSPORT', 'WEBUI_PORT',
  'gamepipe_ID', 'gamepipe_TCP_PORT', 'VOX_DEORUM_PAUSE_MUTEX_NAME', 'EVENTPIPE_NAME',
  'EVENTPIPE_ENABLED', 'DB_DOCUMENTS_PATH', 'VOX_RL_CAPTURE_ROOT', 'TEMP',
  'BRIDGE_SERVICE_URL', 'BRIDGE_SERVICE_PORT', 'MCP_ENDPOINT', 'TELEMETRY_DIR', 'VD_AUTOPLAY_DIR',
  'VD_ISOLATED_LOAD_SAVE', 'USE_MOCK', 'TEST_TRANSPORT', 'TEST_TIER', 'NODE_ENV', 'TEST_PAUSE_MUTEX_NAME',
  'FIXTURE_REPORT_STORE', 'VOX_RL_CAPTURE', 'MCP_SHUTDOWN_URL_FILE',
];

if (basename(process.argv[1]) === 'vitest.mjs') vitest();
else serviceMain();

/** Record the private environment, then act out the service's scenario. */
function serviceMain() {
  // The private saves present when this service started, as a load would see them.
  const saves = join(process.env.DB_DOCUMENTS_PATH, 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single');
  writeFileSync(join(dir, service + '.env.json'), JSON.stringify({
    pid: process.pid,
    argv: process.argv.slice(2),
    saves: Object.fromEntries(readdirSync(saves, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
      .map(entry => [relative(saves, join(entry.parentPath, entry.name)), readFileSync(join(entry.parentPath, entry.name), 'utf8')])),
    ...Object.fromEntries(recorded.map(key => [key, process.env[key]])),
  }));

  if (service === 'bridge-service') {
    if (scenario === 'exit') process.exit(17);
    if (scenario === 'clean-exit') process.exit(0);
    if (scenario === 'malformed') {
      writeFileSync(file, 'http://localhost:5000/shutdown');
      setInterval(() => {}, 1000);
    } else if (scenario === 'foreign') {
      writeFileSync(file, 'http://127.0.0.1:5000/shutdown');
      setInterval(() => {}, 1000);
    } else if (scenario === 'missing') {
      setInterval(() => {}, 1000);
    } else start();
  } else if (service === 'vox-agents' && scenario === 'vox-early') {
    process.exit(0);
  } else start();
}

/** Start a detached grandchild that only the launcher's job can stop, and record its PID. */
function leaveGrandchild() {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    detached: true, stdio: 'ignore', windowsHide: true,
  });
  child.unref();
  writeFileSync(join(dir, 'grandchild.pid'), String(child.pid));
}

/**
 * Stand in for Vitest in the launcher's test mode: record what the launcher gave it, report a test game whose
 * knowledge store the runner owns, then act out the scenario. Exit codes and lingering processes show what the
 * launcher reports.
 */
function vitest() {
  writeFileSync(join(dir, 'vitest.env.json'), JSON.stringify({
    pid: process.pid,
    cwd: service,
    args: process.argv.slice(2),
    endpoints: JSON.parse(readFileSync(join(dir, 'endpoints.json'), 'utf8')),
    ...Object.fromEntries(recorded.map(key => [key, process.env[key]])),
  }));
  const gameId = process.env.VD_TEST_GAME_ID;
  const data = join('..', 'mcp-server', 'data');
  mkdirSync(data, { recursive: true });
  for (const name of [gameId + '.db', gameId + '.db-wal']) {
    try { writeFileSync(join(data, name), 'store', { flag: 'wx' }); } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  writeFileSync(join(dir, 'real-game.json'), JSON.stringify({ gameId, prefix: 'VD-check' }));
  if (scenario === 'test-fail') process.exit(3);
  if (scenario === 'test-leak') {
    leaveGrandchild();
    return;
  }
  if (scenario === 'test-service-exit') {
    fetch(readFileSync(process.env.BRIDGE_SHUTDOWN_URL_FILE, 'utf8').trim(), { method: 'POST' });
  }
  if (scenario === 'test-service-exit' || scenario === 'test-hang') {
    setInterval(() => {}, 1000);
    return;
  }
  process.exit(0);
}

/** Start the fake listener and publish its actual port using the service contract. */
function start() {
  if (service === 'mcp-server' && process.env.BRIDGE_SHUTDOWN_URL_FILE) {
    const bridge = new URL(readFileSync(process.env.BRIDGE_SHUTDOWN_URL_FILE, 'utf8'));
    if (process.env.BRIDGE_SERVICE_URL !== bridge.origin) process.exit(18);
  }
  if (service === 'vox-agents') {
    if (process.env.MCP_SHUTDOWN_URL_FILE) {
      const mcp = new URL(readFileSync(process.env.MCP_SHUTDOWN_URL_FILE, 'utf8'));
      if (process.env.MCP_ENDPOINT !== mcp.origin + '/mcp') process.exit(19);
    }
    if (scenario === 'grandchild') leaveGrandchild();
  }
  const server = createServer((req, res) => {
    res.end('ok');
    if (req.method === 'POST' && req.url === '/shutdown') {
      writeFileSync(join(dir, service + '.stopped'), String(existsSync(join(dir, 'endpoints.json'))));
      server.close(() => process.exit(0));
    }
  });
  const port = Number({
    'bridge-service': process.env.PORT,
    'mcp-server': process.env.MCP_PORT,
    'vox-agents': process.env.WEBUI_PORT,
  }[service]);
  if (process.send) {
    server.once('error', error => {
      if (error.code !== 'EADDRINUSE') throw error;
      server.listen(0, '127.0.0.1');
    });
    process.once('disconnect', () => {
      writeFileSync(join(dir, service + '.stopped'), '');
      server.close();
    });
  }
  server.listen(port, '127.0.0.1', () => {
    const url = 'http://127.0.0.1:' + server.address().port + '/shutdown';
    if (process.send) {
      writeFileSync(join(dir, service + '.port'), String(server.address().port));
      process.send({ ready: server.address().port, connected: scenario === 'idle' });
      return;
    }
    if (scenario === 'share') {
      // Hold the URL file open for writing so the launcher must retry the sharing violation.
      const fd = openSync(file, 'w');
      setTimeout(() => {
        writeSync(fd, url);
        closeSync(fd);
      }, 1000);
    } else writeFileSync(file, url);
    if (service === 'vox-agents' && (scenario === 'vox-complete' || scenario === 'vox-fail')) {
      // Finish after the launcher reports the services ready, as a completed headless batch does.
      const timer = setInterval(() => {
        if (!existsSync(join(dir, 'endpoints.json')) && !existsSync(join(dir, 'vox-finish'))) return;
        clearInterval(timer);
        process.exit(scenario === 'vox-complete' ? 0 : 21);
      }, 50);
    }
  });
}
