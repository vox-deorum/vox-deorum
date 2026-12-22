/** Windows bootstrap only. Direct entries keep their externally supplied transports. */
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createServer, connect, type AddressInfo, type Server } from 'node:net';
import { resolve } from 'node:path';
import { desktopTarget, type CommandRunner } from '../../game/windows-process.js';
import { spawnWriter } from '../../game/instance.js';

const claimName = 'vox-deorum-desktop-controller';
const claimPipe = '\\\\.\\pipe\\' + claimName;
const mode = process.env.VD_LAUNCH_MODE;
const host = '127.0.0.1';
let dashboard: string;
let failed: ((reason: string) => void) | undefined;
let reservation: Server | undefined;
let claim: Server | undefined;
let starting: Promise<string> | undefined;
let stopping = false;
let schemaOnly = false;
let waitingForOwner = false;
let failedOnPipe = false;

/** Schema lookup during Oracle replay must never dial a desktop game. */
export async function ensureSchemas() {
  if (!mode || starting) return;
  schemaOnly = true;
  await ensureServices();
}

/** The dashboard can launch desktop games only on a desktop transport. */
export async function ensureDesktop() {
  if (mode === 'headless' || schemaOnly) throw new Error('Open a separate desktop dashboard for this game.');
  await ensureServices();
}

/** Hold an OS-owned claim for the lifetime of the desktop connection. */
async function claimDesktop() {
  const server = createServer(socket => socket.on('error', () => {}).end(dashboard));
  try {
    await new Promise<void>((accept, reject) => {
      server.once('error', reject);
      server.listen(claimPipe, accept);
    });
    claim = server;
  } catch {
    waitingForOwner = true;
    const owner = await new Promise<string>((accept, reject) => {
      const socket = connect(claimPipe);
      socket.setTimeout(2000, () => socket.destroy(new Error('Desktop controller did not answer')));
      socket.once('error', reject);
      socket.once('data', data => { socket.destroy(); accept(data.toString()); });
    });
    throw new Error('Civilization V already has a controller. Use ' + owner);
  }
}

/** Match the Bridge config before the child exists, without opening the game pipe. */
function desktopId(): string {
  const file = resolve('../bridge-service/config.json');
  return process.env.gamepipe_ID || (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).gamepipe?.id)
    || 'vox-deorum-bridge';
}

/** Only the main dashboard waits for a game. Other publishers connect immediately. */
export async function publisherAwake() {
  if (!mode || mode === 'strategist' || starting) return true;
  if (mode !== 'webui' && mode !== 'start') return false;
  const name = 'tmp-app.' + desktopId().toLowerCase();
  const pipes = await readdir('\\\\.\\pipe\\');
  const present = pipes.some(pipe => pipe.toLowerCase() === name);
  // A failed start needs a fresh game signal or an explicit action. A contender
  // can take over as soon as the first dashboard releases its claim.
  if (!present) failedOnPipe = false;
  if (waitingForOwner && !pipes.includes(claimName)) waitingForOwner = false;
  return present && !waitingForOwner && !failedOnPipe;
}

/** Allocate an ephemeral VP64 port. Bridge validates the random identity and mutex on every dial. */
async function privateTransport() {
  const probe = createServer(socket => socket.destroy());
  const port = await new Promise<number>((accept, reject) => {
    probe.once('error', reject);
    probe.listen(0, host, () => accept((probe.address() as AddressInfo).port));
  });
  reservation = probe;
  const id = 'vd_' + randomUUID().replaceAll('-', '');
  Object.assign(process.env, {
    gamepipe_ID: id, gamepipe_TCP_PORT: String(port), VOX_DEORUM_PAUSE_MUTEX_NAME: 'pause_' + id,
  });
}

/** Hold the game port until VP64 is about to spawn. Fail closed on a later bind race. */
export async function releaseGamePort() {
  const probe = reservation;
  reservation = undefined;
  if (probe) await new Promise<void>(done => probe.close(() => done()));
}

/** One fork, one initialized HTTP listener. Never discover a child by port or file. */
class Service {
  private child?: ChildProcess;
  connected = false;
  constructor(private readonly name: string) {}

  /** Wait for initialization on this child's private IPC channel. */
  start(env: NodeJS.ProcessEnv): Promise<number> {
    if (stopping) throw new Error('Launcher is stopping');
    const cwd = resolve('..', this.name);
    const child = this.child = spawnWriter(() => fork(resolve(cwd, 'dist/index.js'), [], {
      cwd, env, execArgv: [], stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    }));
    let initialized = false;
    return new Promise((accept, reject) => {
      const timer = setTimeout(() => reject(new Error(this.name + ' startup timed out')), 90_000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => {
        clearTimeout(timer);
        if (initialized && this.child === child && !stopping) failed?.(this.name + ' exited unexpectedly: ' + code);
        reject(new Error(this.name + ' exited during startup: ' + code));
      });
      child.on('message', message => {
        if (this.child !== child) return;
        const { ready, connected } = message as { ready: number; connected?: boolean };
        if (connected !== undefined) this.connected = connected;
        if (initialized) return;
        if (!Number.isInteger(ready) || ready < 1 || ready > 65535) return;
        clearTimeout(timer);
        initialized = true;
        accept(ready);
      });
    });
  }

  /** Ask the child to drain, then terminate only our handle if it stalls. */
  async stop() {
    const child = this.child;
    this.child = undefined;
    this.connected = false;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(done => {
      const timer = setTimeout(() => child.kill(), 5000);
      child.once('exit', () => { clearTimeout(timer); done(); });
      if (child.connected) child.disconnect();
    });
  }
}

const bridge = new Service('bridge-service');
const mcp = new Service('mcp-server');

/** Release the claim last so contenders cannot connect while Bridge is draining. */
async function unwind() {
  await mcp.stop();
  await bridge.stop();
  await releaseGamePort();
  claim?.close();
  claim = undefined;
}

/** Start dependencies in order and pass only the newly bound address downstream. */
async function launch() {
  try {
    const desktop = mode !== 'headless' && !schemaOnly;
    if (desktop) {
      waitingForOwner = false;
      await claimDesktop();
    } else await privateTransport();
    const env: NodeJS.ProcessEnv = {
      ...process.env, VD_OWNED_SERVICE: '1', HOST: host, MCP_HOST: host, MCP_TRANSPORT: 'http',
      EVENTPIPE_ENABLED: 'true', EVENTPIPE_NAME: 'events_' + randomUUID(),
      BRIDGE_SHUTDOWN_URL_FILE: '', MCP_SHUTDOWN_URL_FILE: '',
    };
    if (desktop) {
      env.gamepipe_ID = desktopId();
      delete env.gamepipe_TCP_PORT;
      delete env.VOX_DEORUM_PAUSE_MUTEX_NAME;
    }
    const port = await bridge.start(env);
    const mcpPort = await mcp.start({
      ...env, BRIDGE_SERVICE_HOST: host, BRIDGE_SERVICE_PORT: String(port),
      BRIDGE_SERVICE_URL: 'http://' + host + ':' + port,
    });
    return 'http://' + host + ':' + mcpPort + '/mcp';
  } catch (error) {
    failedOnPipe = !!claim;
    await unwind();
    starting = undefined;
    throw error;
  }
}

/** Share both the pending launch and the initialized endpoint. */
export async function ensureServices() {
  if (!mode) return;
  if (stopping) throw new Error('Launcher is stopping');
  return starting ??= launch();
}

/** Publish the bound dashboard before a command or publisher can claim desktop control. */
export function dashboardBound(url: string, onFailure: (reason: string) => void) {
  failed = onFailure;
  dashboard = url;
}

/** Capture K's target before the session forgets its binding. Keep the claim through termination. */
export async function desktopCloser(bound: number | null, run?: CommandRunner) {
  if (!claim) throw new Error('This dashboard does not control Civilization V.');
  return desktopTarget(bound, bridge.connected, run);
}

/** Finish session work before draining MCP and then Bridge. */
export async function stopServices() {
  stopping = true;
  await mcp.stop();
  await bridge.stop();
  await starting?.catch(() => {});
  await unwind();
}
