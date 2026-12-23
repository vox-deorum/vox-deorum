/** Stand in for an IPC-owned service or the real-tier Vitest process. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';

const env = process.env;
if (basename(process.argv[1]) === 'vitest.mjs') {
  const endpoints = JSON.parse(env.VD_REAL_ENDPOINTS);
  assert.equal(endpoints.bridge, env.BRIDGE_SERVICE_URL);
  assert.equal(Boolean(endpoints.mcp), env.TEST_TRANSPORT === 'http');
  assert.equal(env.MCP_ENDPOINT, endpoints.mcp);
  assert.equal(env.VD_AUTOPLAY_DIR, undefined);
  assert.equal(env.FIXTURE_REPORT_STORE, undefined);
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
