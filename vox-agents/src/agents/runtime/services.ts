/** Windows bootstrap only. Direct entries keep their externally supplied transports. */
import { EventEmitter } from 'node:events';
import { createLogger, logsDir } from '../../utils/logger.js';
import type { DebugLaunch, DebugService } from '../../types/api.js';
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { createServer, connect, type AddressInfo, type Server } from 'node:net';
import { resolve } from 'node:path';
import { desktopTarget, type CommandRunner } from '../../game/windows-process.js';
import { spawnWriter } from '../../game/instance.js';
import { voxCivilization } from '../../game/vox-civilization.js';

const claimName = 'vox-deorum-desktop-controller';
const claimPipe = '\\\\.\\pipe\\' + claimName;
const mode = process.env.VD_LAUNCH_MODE;
const host = '127.0.0.1';
/** How long a player gets to answer Civ V's own quit or save question. */
export const closeWaitMs = 30_000;
let portal: string;
let version = 'unknown';
const eventPipe = 'events_' + randomUUID();
let failed: ((reason: string) => void) | undefined;
let reservation: Server | undefined;
let claim: Server | undefined;
let starting: Promise<string | undefined> | undefined;
let stopping = false;
let draining = false;
const logger = createLogger('Services');
export const serviceEvents = new EventEmitter();
let repairing = false;
let active = false;
let exhausted = false;
let generation = 0;
let mcpGeneration = 0;

/** Consumers use the generation to discard asynchronous work from retired transports. */
export function serviceStatus() {
  return { generation, mcpGeneration, repairing, exhausted, bridge: bridge.port, mcp: mcp.port };
}
let schemaOnly = false;
let failedOnPipe = false;
type ServiceName = 'Bridge' | 'MCP';
let launching: ServiceName | undefined;
let startupFailure: ServiceName | 'Game connection' | undefined;
let ownerUrl: string | undefined;

/** This portal does not control the desktop game. Expected when opening a second portal. */
export class DesktopControlledError extends Error {}

/** Only the release, platform and fixed failure category go to GitHub. */
function failureDetails(): NonNullable<DebugLaunch['failure']> {
  const service = bridge.port ? 'MCP' : 'Bridge';
  const reason = exhausted ? `${service} stopped after three automatic restarts in five minutes.`
    : startupFailure ? `${startupFailure} failed to start.` : 'Vox Deorum stopped with an error.';
  const remedy = exhausted ? `Check the ${service} log. Retry or exit.`
    : `Check the ${startupFailure && startupFailure !== 'Game connection' ? startupFailure : 'Agents'} log, correct the reported error and ` +
      (startupFailure && (mode === 'webui' || mode === 'start') ? 'start the game again from Play.' : 'run the command again.');
  // Blank issues are off, so name a template to open the draft without the chooser.
  const params = new URLSearchParams({ template: 'bug_report.md', title: reason, body: `Vox Deorum: ${version}\nPlatform: ${process.platform}` });
  return { reason, remedy, issue: 'https://github.com/CIVITAS-John/vox-deorum/issues/new?' + params };
}

/** Give terminal failures a route to the files even after the portal shuts down. */
export function reportFailure(keepPortal = false) {
  if (ownerUrl) return;
  const { reason, remedy, issue } = failureDetails();
  const source = exhausted ? (bridge.port ? 'mcp-server' : 'bridge-service')
    : startupFailure === 'Bridge' ? 'bridge-service' : startupFailure === 'MCP' ? 'mcp-server' : 'vox-agents';
  const advice = exhausted && !keepPortal ? 'Check the logs below before relaunching.' : remedy;
  logger.error(`${reason} ${advice}\nLogs: ${resolve(logsDir, '../..', source, 'logs')}` +
    (keepPortal ? `\nDiagnostics: ${portal}/debug > Download all` : '') +
    `\nReport on GitHub: ${issue}`);
}

/** Report only initialized ports. Keep a failed start visible after unwinding its siblings. */
export function launchServices(boundDesktop: boolean) {
  const retry: ServiceName | undefined = exhausted ? (bridge.port ? 'MCP' : 'Bridge') : undefined;
  const state = (name: ServiceName, port?: number): DebugService => {
    if (!mode) return 'External';
    if (port) return port;
    if (startupFailure === name) return 'Startup failed';
    if (repairing && (bridge.port ? name === 'MCP' : name === 'Bridge')) return 'Restarting';
    if (exhausted || startupFailure || repairing) return 'Stopped';
    return launching === name ? 'Starting' : 'On demand';
  };
  return {
    portal, ownerUrl, bridge: state('Bridge', bridge.port), mcp: state('MCP', mcp.port), retry,
    failure: exhausted || startupFailure ? failureDetails() : undefined,
    controlsDesktop: !!claim && (boundDesktop || bridge.connected),
    desktopPending: !!claim && (exhausted || repairing),
  };
}

/** Schema lookup during Oracle replay must never dial a desktop game. */
export async function ensureSchemas() {
  if (!mode || starting) return;
  schemaOnly = true;
  await ensureServices();
}

/** The portal can launch desktop games only on a desktop transport. */
export async function ensureDesktop() {
  if (mode === 'headless' || schemaOnly) throw new Error('Open a separate desktop portal for this game.');
  await ensureServices();
}

/** Hold an OS-owned claim for the lifetime of the desktop connection. */
async function claimDesktop() {
  const server = createServer(socket => socket.on('error', () => {}).end(portal));
  try {
    await new Promise<void>((accept, reject) => {
      server.once('error', reject);
      server.listen(claimPipe, accept);
    });
    claim = server;
  } catch {
    const owner = await new Promise<string>((accept, reject) => {
      const socket = connect(claimPipe);
      socket.setTimeout(2000, () => socket.destroy(new Error('Desktop controller did not answer')));
      socket.once('error', reject);
      socket.once('data', data => { socket.destroy(); accept(data.toString()); });
    });
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(owner)) throw new Error('Invalid desktop portal address.');
    ownerUrl = owner;
    const message = 'Another portal controls Civilization V. Use ' + owner;
    logger.info(message);
    throw new DesktopControlledError(message);
  }
}

/** Match the Bridge config before the child exists, without opening the game pipe. */
function desktopId(): string {
  const file = resolve('../bridge-service/config.json');
  return process.env.gamepipe_ID || (existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).gamepipe?.id)
    || 'vox-deorum-bridge';
}

/** The game's pipe exists only while a game with Vox Deorum's mods is in. */
function hasGamePipe(pipes: string[]): boolean {
  const name = 'tmp-app.' + desktopId().toLowerCase();
  return pipes.some(pipe => pipe.toLowerCase() === name);
}

/**
 * What the player's desktop Civ V is doing: `closed`, `inGame` with Vox Deorum's mods, `launched` by
 * Vox Deorum and outside a game, or `other`, for example opened from Steam without the mods.
 */
export type OpenGameState = 'closed' | 'inGame' | 'launched' | 'other';

/** Look at the open Civ V without claiming the desktop. A launch may already know its own process. */
export async function openGameState(launchedPid?: number): Promise<{ state: OpenGameState; pid?: number }> {
  const game = launchedPid ? { pid: launchedPid, launched: true } : await voxCivilization.findOpenGame();
  if (!game) return { state: 'closed' };
  const inGame = hasGamePipe(await readdir('\\\\.\\pipe\\'));
  return { state: inGame ? 'inGame' : game.launched ? 'launched' : 'other', pid: game.pid };
}

/**
 * The Civ V that this portal may close when it exits, or undefined. One that another portal controls, or that
 * was opened without the mods, is the player's own business. `connection` changes when another game is loaded.
 */
export async function closableGame() {
  if (!claim) return undefined;
  // A connected Bridge already knows a game is loaded. Without a session, desktopCloser finds its PID.
  const bound = voxCivilization.getProcessId();
  if (bridge.connected) return { pid: bound, inGame: true, connection: bridge.connections };
  const { state, pid } = await openGameState(bound && !voxCivilization.isAttached() ? bound : undefined);
  if (pid === undefined || (state !== 'inGame' && state !== 'launched')) return undefined;
  return { pid, inGame: state === 'inGame', connection: bridge.connections };
}

/** Only the main portal waits for a game. Other publishers connect immediately. */
export async function publisherAwake() {
  if (!mode || mode === 'strategist' || starting) return true;
  if (mode !== 'webui' && mode !== 'start') return false;
  const pipes = await readdir('\\\\.\\pipe\\');
  const present = hasGamePipe(pipes);
  // A failed start needs a fresh game signal or an explicit action. A contender
  // can take over as soon as the first portal releases its claim.
  if (!present) failedOnPipe = false;
  if (!pipes.includes(claimName)) ownerUrl = undefined;
  return present && !ownerUrl && !failedOnPipe;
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
  /** How often a game has connected. */
  connections = 0;
  port?: number;
  attempts: number[] = [];
  private env!: NodeJS.ProcessEnv;
  private preferred?: number;

  /** Tell the running MCP child where to connect, or suspend it during replacement. */
  rebind(bridgePort: number | null) {
    if (this.child?.connected) this.child.send({ bridgePort }, error => {
      if (error) logger.warn('Could not update MCP Bridge address', error);
    });
  }

  /** Prefer the previous listener, preserving this launch's private game and event pipes. */
  restart() {
    const env = { ...this.env };
    if (this === bridge) env.PORT = String(this.preferred);
    else {
      env.MCP_PORT = String(this.preferred);
      env.BRIDGE_SERVICE_PORT = String(bridge.port);
      env.BRIDGE_SERVICE_URL = 'http://' + host + ':' + bridge.port;
    }
    return this.start(env);
  }
  constructor(private readonly name: string) {}

  /** Wait for initialization on this child's private IPC channel. */
  start(env: NodeJS.ProcessEnv): Promise<number> {
    if (stopping) throw new Error('Launcher is stopping');
    this.env = env;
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
        if (initialized && this.child === child && !stopping) {
          this.port = undefined;
          this.connected = false;
          if (!draining) {
            if (this === bridge) mcp.rebind(null);
            else mcpGeneration++;
            generation++;
            serviceEvents.emit('lost');
            logger.warn(this.name + ' exited unexpectedly: ' + code);
            if (active) void repair();
          }
        }
        reject(new Error(this.name + ' exited during startup: ' + code));
      });
      child.on('message', message => {
        if (this.child !== child) return;
        const { ready, connected } = message as { ready: number; connected?: boolean };
        if (connected && !this.connected) this.connections++;
        if (connected !== undefined) this.connected = connected;
        if (initialized) return;
        if (!Number.isInteger(ready) || ready < 1 || ready > 65535) return;
        clearTimeout(timer);
        initialized = true;
        this.port = this.preferred = ready;
        accept(ready);
      });
    });
  }

  /** Ask the child to drain, then terminate only our handle if it stalls. */
  async stop() {
    const child = this.child;
    this.port = undefined;
    this.child = undefined;
    this.connected = false;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise<void>(done => {
      const timer = setTimeout(() => {
        child.kill();
        setTimeout(done, 2000).unref();
      }, 5000);
      child.once('exit', () => { clearTimeout(timer); done(); });
      if (child.connected) child.disconnect();
    });
  }
}

const bridge = new Service('bridge-service');
const mcp = new Service('mcp-server');

/** Serialize replacements so a simultaneous MCP loss uses the new Bridge address. */
async function repair() {
  if (repairing || exhausted || draining) return;
  repairing = true;
  try {
    while (!draining && (!bridge.port || !mcp.port)) {
      const service = bridge.port ? mcp : bridge;
      service.attempts = service.attempts.filter(time => time > Date.now() - 300_000);
      if (service.attempts.length >= 3) {
        exhausted = true;
        const reason = 'Could not restore ' + (service === bridge ? 'Bridge' : 'MCP');
        if (process.stdin.isTTY && !process.env.CI &&
            ['webui', 'start', 'strategist', 'headless'].includes(mode!)) {
          reportFailure(true);
          logger.error('R: retry. Q: exit.');
        } else if (failed) failed(reason);
        else {
          logger.error(reason);
          process.exitCode = 1;
          const { processManager } = await import('./process-manager.js');
          await processManager.shutdown('service-exit');
        }
        return;
      }
      service.attempts.push(Date.now());
      logger.warn(`Restarting ${service === bridge ? 'Bridge' : 'MCP'} (${service.attempts.length}/3). AI decisions are on hold.`);
      try {
        const port = await service.restart();
        if (service === bridge) mcp.rebind(port);
        logger.info('Restored ' + (service === bridge ? 'Bridge' : 'MCP') + ' on port ' + port);
      } catch (error) {
        logger.warn('Service restart failed', error);
        await service.stop();
      }
    }
  } finally {
    repairing = false;
  }
  if (!draining) serviceEvents.emit('ready');
}

/** A user retry grants the failed service a fresh budget. */
export function retryService() {
  if (!exhausted || draining) return;
  (bridge.port ? mcp : bridge).attempts = [];
  exhausted = false;
  void repair();
}

/** Freeze replacement before session cleanup starts. */
export function cancelRestarts() {
  draining = true;
}

/** Release the claim last so contenders cannot connect while Bridge is draining. */
async function unwind() {
  await mcp.stop();
  await bridge.stop();
  await releaseGamePort();
  claim?.close();
  claim = undefined;
}

/** Start dependencies in order and pass only the newly bound address downstream. */
async function launch(bridgeOnly = false) {
  startupFailure = undefined;
  ownerUrl = undefined;
  try {
    const desktop = mode !== 'headless' && !schemaOnly;
    if (desktop) {
      await claimDesktop();
    } else await privateTransport();
    const env: NodeJS.ProcessEnv = {
      ...process.env, VD_OWNED_SERVICE: '1', HOST: host, MCP_HOST: host, MCP_TRANSPORT: 'http',
      EVENTPIPE_ENABLED: 'true', EVENTPIPE_NAME: eventPipe,
      BRIDGE_SHUTDOWN_URL_FILE: '', MCP_SHUTDOWN_URL_FILE: '',
    };
    if (desktop) {
      env.gamepipe_ID = desktopId();
      delete env.gamepipe_TCP_PORT;
      delete env.VOX_DEORUM_PAUSE_MUTEX_NAME;
    }
    launching = 'Bridge';
    logger.info('Starting Bridge...');
    const port = await bridge.start(env);
    if (bridgeOnly) return;
    launching = 'MCP';
    logger.info(`Bridge ready on port ${port}. Starting MCP...`);
    const mcpPort = await mcp.start({
      ...env, BRIDGE_SERVICE_HOST: host, BRIDGE_SERVICE_PORT: String(port),
      BRIDGE_SERVICE_URL: 'http://' + host + ':' + port,
    });
    logger.info(`MCP ready on port ${mcpPort}.`);
    active = true;
    if (!bridge.port) void repair();
    return 'http://' + host + ':' + mcpPort + '/mcp';
  } catch (error) {
    if (!draining && !ownerUrl) {
      startupFailure = launching ?? 'Game connection';
      if (mode === 'webui' || mode === 'start') reportFailure(true);
    }
    failedOnPipe = !!claim;
    await unwind();
    starting = undefined;
    throw error;
  } finally {
    launching = undefined;
  }
}

/** Return only endpoints initialized by this owner, including after a replacement. */
export function launchEndpoints() {
  return {
    portal, eventPipe,
    bridge: bridge.port && 'http://' + host + ':' + bridge.port,
    mcp: mcp.port && 'http://' + host + ':' + mcp.port + '/mcp',
    gamepipe: process.env.gamepipe_ID,
    gameTcpPort: Number(process.env.gamepipe_TCP_PORT),
    pauseMutex: process.env.VOX_DEORUM_PAUSE_MUTEX_NAME,
  };
}

/** A stdio client supplies its own MCP process. Start only its private Bridge. */
export async function startStdioBridge() {
  if (mode !== 'headless' || starting) throw new Error('Expected a fresh headless launch');
  await (starting = launch(true));
}

/** Share both the pending launch and the initialized endpoint. */
export async function ensureServices() {
  if (!mode) return;
  if (draining) throw new Error('Launcher is stopping');
  await (starting ??= launch());
  if (!bridge.port || !mcp.port) throw new Error('Game services unavailable');
  return 'http://' + host + ':' + mcp.port + '/mcp';
}

/** Publish the bound portal before a command or publisher can claim desktop control. */
export function portalBound(url: string, onFailure: (reason: string) => void, release?: string) {
  failed = onFailure;
  portal = url;
  version = release?.match(/^\d+\.\d+\.\d+\b/)?.[0] ?? 'unknown';
  if (mode === 'webui' || mode === 'start') logger.info('Bridge and MCP will start when needed.');
}

/** Capture the target before the session forgets its binding. Keep the claim through termination. */
export async function desktopCloser(bound: number | null, run?: CommandRunner, force = false) {
  if (!claim) throw new DesktopControlledError('This portal does not control Civilization V. Close the game yourself.');
  return desktopTarget(bound, bridge.connected, run, force);
}

/**
 * Ask the Civ V the player agreed to close, `agreed`, to do so, never forcing it. Returns whether no
 * Civ V is open afterwards. Starting services takes a while, so `cancelled` is asked right before.
 * Call it only without an active session, which would relaunch the closed game.
 * Throws DesktopControlledError, closing nothing, when this portal does not control the desktop.
 */
export async function closeOpenGame(agreed: number, cancelled: () => boolean, run?: CommandRunner): Promise<boolean> {
  await ensureDesktop();
  const game = await voxCivilization.findOpenGame();
  if (!game) return true;
  if (game.pid !== agreed) return false;
  try {
    const close = await desktopCloser(game.pid, run);
    await close?.(closeWaitMs, cancelled);
  } catch (error) {
    if (error instanceof DesktopControlledError) throw error;
    logger.warn('Could not close Civilization V', error);
  }
  return await voxCivilization.findOpenGame() === null;
}

/** Finish session work before draining MCP and then Bridge. */
export async function stopServices() {
  cancelRestarts();
  stopping = true;
  await mcp.stop();
  await bridge.stop();
  await starting?.catch(() => {});
  await unwind();
}
