import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

/** Own an isolated mock-DLL bridge for this mock-bridge run. */
let bridgeServiceProcess: ChildProcess | undefined;
let bridgeDirectory: string | undefined;
let bridgeClosed: Promise<void> | undefined;
let spawnError: Error | undefined;
const CONNECTION_TIMEOUT = 30000;
const BRIDGE_SERVICE_PATH = path.resolve('../bridge-service');
const BRIDGE_TEST_BOOTSTRAP = path.resolve('tests/fixtures/start-bridge.ts');

/** Read the child's assigned port and wait for its mock DLL connection. */
async function waitForBridgeService(shutdownFile: string): Promise<URL> {
  const deadline = Date.now() + CONNECTION_TIMEOUT;
  while (Date.now() < deadline) {
    if (spawnError) throw spawnError;
    if (bridgeServiceProcess?.exitCode != null || bridgeServiceProcess?.signalCode != null) {
      throw new Error('The isolated mock bridge exited before it was ready');
    }
    try {
      const published = new URL((await readFile(shutdownFile, 'utf8')).trim());
      const response = await fetch(new URL('/health', published), { signal: AbortSignal.timeout(1000) });
      const health = await response.json() as { result?: { dll_connected?: boolean } };
      if (response.ok && health.result?.dll_connected) return published;
    } catch {
      // The child may still be writing the URL or starting its HTTP server.
    }
    await setTimeout(100);
  }
  throw new Error('The isolated mock bridge did not become ready within 30 seconds');
}

/** Stop only the child process owned by this test run. */
async function stopBridgeService(): Promise<void> {
  const child = bridgeServiceProcess;
  if (!child) return;
  bridgeServiceProcess = undefined;

  if (child.exitCode === null && child.signalCode === null && child.pid) {
    if (process.platform === 'win32') {
      await new Promise<void>(resolve => {
        execFile('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true }, () => resolve());
      });
    } else {
      child.kill('SIGTERM');
      await Promise.race([bridgeClosed, setTimeout(3000, undefined, { ref: false })]);
    }
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
  await bridgeClosed;
}

/** Start an isolated mock bridge and publish its URL to test workers. */
export async function setup(): Promise<void> {
  // Inherited real-game bindings must not redirect the mock DLL's bridge, its mutex or the MCP servers under test.
  for (const key of ['gamepipe_TCP_PORT', 'VOX_DEORUM_PAUSE_MUTEX_NAME', 'VD_ISOLATED_RUN_DIR', 'DB_GAME_DATA_PATH']) {
    delete process.env[key];
  }
  bridgeDirectory = await mkdtemp(path.join(tmpdir(), 'vox-mcp-bridge-test-'));
  const shutdownFile = path.join(bridgeDirectory, 'shutdown-url.txt');
  const bridgeId = `vox-deorum-mcp-test-${process.pid}-${randomUUID()}`;
  const eventPipeName = `vox-deorum-events-test-${process.pid}-${randomUUID()}`;
  const mutexName = `vox-deorum-pause-test-${randomUUID()}`;
  try {
    const bridge = spawn(process.execPath, ['--import', 'tsx', BRIDGE_TEST_BOOTSTRAP], {
      cwd: BRIDGE_SERVICE_PATH,
      stdio: ['ignore', 'ignore', 'inherit'],
      windowsHide: true,
      env: {
        ...process.env,
        NODE_ENV: 'test',
        PORT: '0',
        HOST: '127.0.0.1',
        BRIDGE_SHUTDOWN_URL_FILE: shutdownFile,
        TEST_PAUSE_MUTEX_NAME: mutexName,
        EVENTPIPE_ENABLED: 'false',
        EVENTPIPE_NAME: eventPipeName,
        gamepipe_ID: bridgeId,
      },
    });
    bridgeServiceProcess = bridge;
    bridge.on('error', error => { spawnError = error; });
    bridgeClosed = new Promise(resolve => bridge.once('close', () => resolve()));
    const url = await waitForBridgeService(shutdownFile);
    process.env.BRIDGE_SERVICE_URL = url.origin;
    process.env.BRIDGE_SERVICE_HOST = url.hostname;
    process.env.BRIDGE_SERVICE_PORT = url.port;
    process.env.TEST_PAUSE_MUTEX_NAME = mutexName;
    process.env.EVENTPIPE_ENABLED = 'false';
    process.env.EVENTPIPE_NAME = eventPipeName;
  } catch (error) {
    await teardown();
    throw error;
  }
}

/** Stop the bridge process owned by this global setup. */
export async function teardown(): Promise<void> {
  try {
    await stopBridgeService();
  } finally {
    if (bridgeDirectory) await rm(bridgeDirectory, { recursive: true, force: true });
    bridgeDirectory = undefined;
    bridgeClosed = undefined;
    spawnError = undefined;
  }
}
