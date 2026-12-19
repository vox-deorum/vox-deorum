import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

const service = basename(process.cwd());
const dir = process.env.VD_ISOLATED_RUN_DIR;
const scenario = process.env.VD_TEST_SCENARIO;
const file = {
  'bridge-service': process.env.BRIDGE_SHUTDOWN_URL_FILE,
  'mcp-server': process.env.MCP_SHUTDOWN_URL_FILE,
  'vox-agents': process.env.VOX_SHUTDOWN_URL_FILE,
}[service];
// The private saves present when this service started, as a load would see them.
const saves = join(process.env.DB_DOCUMENTS_PATH, 'My Games', "Sid Meier's Civilization 5", 'ModdedSaves', 'single');
writeFileSync(join(dir, service + '.env.json'), JSON.stringify({
  pid: process.pid,
  argv: process.argv.slice(2),
  saves: Object.fromEntries(readdirSync(saves, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
    .map(entry => [relative(saves, join(entry.parentPath, entry.name)), readFileSync(join(entry.parentPath, entry.name), 'utf8')])),
  ...Object.fromEntries([
    'PORT', 'HOST', 'MCP_PORT', 'MCP_HOST', 'MCP_TRANSPORT', 'WEBUI_PORT',
    'gamepipe_ID', 'gamepipe_TCP_PORT', 'VOX_DEORUM_PAUSE_MUTEX_NAME', 'EVENTPIPE_NAME',
    'EVENTPIPE_ENABLED', 'DB_DOCUMENTS_PATH', 'VOX_RL_CAPTURE_ROOT', 'TEMP',
    'BRIDGE_SERVICE_URL', 'BRIDGE_SERVICE_PORT', 'MCP_ENDPOINT', 'TELEMETRY_DIR', 'VD_AUTOPLAY_DIR',
  ].map(key => [key, process.env[key]])),
}));

if (service === 'bridge-service') {
  if (scenario === 'exit') process.exit(17);
  if (scenario === 'malformed') {
    writeFileSync(file, 'http://localhost:5000/shutdown');
    setInterval(() => {}, 1000);
  } else if (scenario === 'foreign') {
    writeFileSync(file, 'http://127.0.0.1:5000/shutdown');
    setInterval(() => {}, 1000);
  } else if (scenario === 'missing') {
    setInterval(() => {}, 1000);
  } else start();
} else start();

/** Start the fake listener and publish its actual port using the service contract. */
function start() {
  if (service === 'mcp-server') {
    const bridge = new URL(readFileSync(process.env.BRIDGE_SHUTDOWN_URL_FILE, 'utf8'));
    if (process.env.BRIDGE_SERVICE_URL !== bridge.origin) process.exit(18);
  }
  if (service === 'vox-agents') {
    const mcp = new URL(readFileSync(process.env.MCP_SHUTDOWN_URL_FILE, 'utf8'));
    if (process.env.MCP_ENDPOINT !== mcp.origin + '/mcp') process.exit(19);
    if (scenario === 'grandchild') {
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        detached: true, stdio: 'ignore', windowsHide: true,
      });
      child.unref();
      writeFileSync(join(dir, 'grandchild.pid'), String(child.pid));
    }
  }
  const server = createServer((req, res) => {
    res.end('ok');
    if (req.method === 'POST' && req.url === '/shutdown') {
      writeFileSync(join(dir, service + '.stopped'), '');
      server.close(() => process.exit(0));
    }
  });
  const port = Number({
    'bridge-service': process.env.PORT,
    'mcp-server': process.env.MCP_PORT,
    'vox-agents': process.env.WEBUI_PORT,
  }[service]);
  server.listen(port, '127.0.0.1', () => writeFileSync(file, 'http://127.0.0.1:' + server.address().port + '/shutdown'));
}
