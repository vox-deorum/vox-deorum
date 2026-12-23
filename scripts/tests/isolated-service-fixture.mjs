/** Stand in for an IPC-owned service or the real-tier Vitest process. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const env = process.env;
if (basename(process.argv[1]) === 'vitest.mjs') {
  const endpoints = JSON.parse(env.VD_REAL_ENDPOINTS);
  const bridge = new URL(endpoints.bridge);
  assert.equal(env.BRIDGE_SERVICE_URL, endpoints.bridge);
  assert.equal(env.BRIDGE_SERVICE_HOST, bridge.hostname);
  assert.equal(env.BRIDGE_SERVICE_PORT, bridge.port);
  assert.equal(env.TEST_TRANSPORT, endpoints.mcp ? 'http' : 'stdio');
  assert.equal(env.MCP_ENDPOINT, endpoints.mcp);
  for (const key of ['VD_LOAD_SAVE', 'VD_AUTOPLAY_DIR', 'FIXTURE_REPORT_STORE', 'VOX_RL_CAPTURE_PLAYERS',
    'TEST_PAUSE_MUTEX_NAME', 'BRIDGE_SHUTDOWN_URL_FILE', 'MCP_SHUTDOWN_URL_FILE', 'DB_LANGUAGE',
    'PORT', 'MCP_PORT', 'HOST', 'WEBUI_PORT', 'NODE_ENV']) {
    assert.equal(env[key], undefined, key + ' inherited setting must be cleared');
  }
  assert.notEqual(env.gamepipe_ID, 'inherited-gamepipe', 'inherited gamepipe must be replaced');
  assert.notEqual(env.EVENTPIPE_NAME, 'inherited-eventpipe', 'inherited event pipe must be replaced');
  assert.equal(env.VD_GAMEDATA_MODS, 'VP');
  assert.deepEqual(process.argv.slice(2), ['run', '-t', 'with spaces']);
  process.exitCode = endpoints.mcp ? 0 : 17;
} else {
  const name = basename(process.cwd());
  const bridge = name === 'bridge-service';
  const dir = env.VD_TEST_RUN_DIR || env.VD_INSTANCE_DIR;
  const server = createServer((req, res) => req.url === '/exit' ? process.exit(17) : res.end(String(process.pid)));
  process.on('disconnect', () => process.exit(0));
  server.once('error', error => {
    if (error.code !== 'EADDRINUSE') throw error;
    server.listen(0, '127.0.0.1');
  });
  server.once('listening', () => {
    const ready = server.address().port;
    writeFileSync(join(dir, name + '.port'), String(ready));
    writeFileSync(join(dir, name + '.env.json'), JSON.stringify({ pid: process.pid, BRIDGE_SERVICE_URL: env.BRIDGE_SERVICE_URL }));
    process.send({ ready, connected: true });
  });
  server.listen(Number(bridge ? env.PORT || 5000 : env.MCP_PORT || 4000), '127.0.0.1');
}
