/**
 * @module portable/supervisor
 *
 * Linux launcher behind scripts/vox-deorum.sh. It takes the same arguments as
 * scripts\vox-deorum.cmd, owns the package's Wine prefix while it runs, starts Bridge,
 * MCP and Vox Agents as native Node processes, and stops them in order. It never
 * restarts a game: the standalone host inside Vox Agents decides that.
 */

import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, openSync } from 'node:fs';
import { access, mkdir, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import type winston from 'winston';
import { launcherOwnershipKey, packageMarkerKey, packageRoot, portableLayout, serviceMarkerKey } from './layout.js';
import { stopWinePrefix, wineEnvironment } from './wine.js';

/** Bounds for each shutdown step. Vox Agents closes the game before it exits. */
export const timeouts = { ready: 60_000, agents: 120_000, service: 30_000, kill: 10_000 };

/** A launch request in the Windows launcher's terms. */
export interface LaunchRequest {
  /** npm script in vox-agents, such as strategist:dist. */
  script: string;
  /** Arguments passed through to Vox Agents. */
  args: string[];
}

/** Read `[mode] [args...]` the way scripts\vox-deorum.cmd does; webui is the default mode. */
export function parseLaunchArgs(argv: string[]): LaunchRequest {
  const rest = argv.filter(arg => arg !== '--keep-open');
  const mode = (rest.shift() ?? 'webui').replace(/^-+/, '');
  return { script: mode === 'webui' ? 'start:dist' : `${mode}:dist`, args: rest };
}

/** Turn a workspace's `node ...` script into a command without npm, so signals reach Node directly. */
export async function scriptCommand(workspace: string, script: string): Promise<string[]> {
  const manifest = JSON.parse(await readFile(join(workspace, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  const command = manifest.scripts?.[script];
  if (!command) throw new Error(`Unknown mode: ${workspace} has no ${script} script`);
  const [program, ...args] = command.trim().split(/\s+/);
  if (program !== 'node') throw new Error(`Cannot run ${script} without npm: ${command}`);
  return [process.execPath, ...args];
}

/** Ask the OS for a free loopback port for the game's TCP link. */
export function freeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No port')));
    });
  });
}

/** Environment shared by the three services: one root, one game identity, one Wine prefix. */
export function serviceEnvironment(root: string, port: number, id: string): NodeJS.ProcessEnv {
  const layout = portableLayout(root);
  return {
    ...process.env,
    DB_DOCUMENTS_PATH: layout.documents,
    DB_GAME_DATA_PATH: resolve(layout.runs),
    CONFIGS_DIR: layout.configs,
    VOX_RL_CAPTURE_ROOT: join(layout.userDir, 'VoxDeorumRL'),
    gamepipe_TCP_PORT: String(port),
    gamepipe_ID: id,
    [launcherOwnershipKey]: '1',
    // Every service and its children carry this marker, so a later launch can find them.
    [packageMarkerKey]: resolve(root),
  };
}

/**
 * Linux releases the abstract socket when the launcher dies. Tests use a named pipe
 * on Windows and a socket in the temporary package folder on macOS.
 */
export function lockAddress(root: string, platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return resolve(root, '.launcher.sock');
  const id = createHash('sha256').update(resolve(root)).digest('hex').slice(0, 16);
  return platform === 'win32' ? `\\\\.\\pipe\\vox-deorum-launcher-${id}` : `\0vox-deorum-launcher-${id}`;
}

/** Allow one launcher per folder. Binding the socket is atomic, so two launches cannot both win. */
export async function acquireLock(address: string): Promise<() => Promise<void>> {
  const server = createServer(socket => socket.destroy());
  await new Promise<void>((done, fail) => {
    server.once('error', (error: NodeJS.ErrnoException) => fail(error.code === 'EADDRINUSE'
      ? new Error('Another launcher is using this folder. Stop it first.') : error));
    server.listen(address, () => done());
  });
  server.unref();
  return () => new Promise(done => server.close(() => done()));
}

/** A running process that a launcher of this package started, directly or through a service. */
export interface PackageProcess {
  pid: number;
  /** Workspace of the service that started it, such as vox-agents. */
  service: string;
}

/**
 * Find every process that carries this package's marker, from the live process table.
 * A launcher that died at any point, even right after a spawn, leaves nothing it can hide.
 * Throws when the process table cannot be read, so the caller refuses to launch.
 */
export async function findPackageProcesses(root: string, proc = '/proc'): Promise<PackageProcess[]> {
  const marker = `${packageMarkerKey}=${resolve(root)}`;
  const found: PackageProcess[] = [];
  for (const name of await readdir(proc)) {
    if (!/^\d+$/.test(name) || Number(name) === process.pid) continue;
    let entries: string[];
    try {
      entries = (await readFile(join(proc, name, 'environ'), 'utf8')).split('\0');
    } catch {
      continue; // Ended, or another user's process.
    }
    if (!entries.includes(marker)) continue;
    const service = entries.find(entry => entry.startsWith(`${serviceMarkerKey}=`));
    found.push({ pid: Number(name), service: service?.slice(serviceMarkerKey.length + 1) ?? 'unknown' });
  }
  return found;
}

/** Signal a service's process group, or the process itself if the group is gone. */
function signalPid(pid: number, signal: NodeJS.Signals): void {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, signal);
      return;
    } catch {
      // Try the process itself, or it already ended.
    }
  }
}

/** Report whether a process ID is running. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Resolve when a child exits, or after a bound. Returns whether it exited. */
async function waitExit(child: ChildProcess, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  const exited = new Promise<boolean>(resolve => child.once('exit', () => resolve(true)));
  return Promise.race([exited, delay(ms, false, { ref: false })]);
}

/** Send a signal to a child's whole process group, ignoring groups that already ended. */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group already ended; signal the child itself below.
    }
  }
  child.kill(signal);
}

/** One running service. */
interface Service {
  name: string;
  cwd: string;
  child: ChildProcess;
  exited: Promise<number | null>;
  output: string;
}

/** Things the supervisor does to the outside world, replaceable in tests. */
export interface SupervisorDeps {
  spawn: (command: string, args: string[], options: SpawnOptions) => ChildProcess;
  stopPrefix: () => Promise<void>;
  logger: winston.Logger;
  stdin?: NodeJS.ReadStream;
  /** Processes of this package still running. Defaults to the /proc scan. */
  processes?: () => Promise<PackageProcess[]>;
  /** Signal a leftover process. Defaults to its process group. */
  signal?: (pid: number, signal: NodeJS.Signals) => void;
}

/** Start, watch and stop the services for one launch. */
export class Supervisor {
  private readonly layout;
  private readonly services: Service[] = [];
  private stopRequested!: () => void;
  private readonly stopping = new Promise<'stop'>(resolve => { this.stopRequested = () => resolve('stop'); });
  private interrupts = 0;

  constructor(private readonly request: LaunchRequest, private readonly deps: SupervisorDeps, root = packageRoot) {
    this.layout = portableLayout(root);
  }

  /** Ask for an ordered shutdown; a second request force-stops Vox Agents. */
  interrupt(): void {
    this.interrupts++;
    if (this.interrupts === 1) {
      this.deps.logger.info('Stopping. Press Ctrl+C again to force-stop Vox Agents.');
      this.stopRequested();
    } else if (this.agents) {
      this.deps.logger.warn('Force-stopping Vox Agents.');
      signalGroup(this.agents.child, 'SIGKILL');
    }
  }

  /** Vox Agents once spawned, found from the services list so no later step can lose it. */
  private get agents(): Service | undefined {
    return this.services.find(service => service.name === 'Vox Agents');
  }

  /** Run one launch to completion and return the process exit code. */
  async run(): Promise<number> {
    const { logger } = this.deps;
    const root = this.layout.root;
    for (const required of ['node_modules', '.wine']) {
      if (!await access(join(root, required)).then(() => true, () => false)) {
        logger.error(`Setup has not finished in ${root}. Run: bash ${join(root, 'setup.sh')}`);
        return 1;
      }
    }
    let release: () => Promise<void>;
    try {
      release = await acquireLock(lockAddress(root));
    } catch (error) {
      logger.error(String(error instanceof Error ? error.message : error));
      return 1;
    }
    const runDir = join(root, 'temp', `launcher-${process.pid}`);
    try {
      // A launcher that died can leave its services running; they must not recover the old game.
      if (!await this.disposeLeftovers()) return 1;
      // The prefix belongs to this folder and its lock is held, so anything left in it is stale.
      await this.deps.stopPrefix();
      await mkdir(runDir, { recursive: true });
      await mkdir(this.layout.logs, { recursive: true });
      // The export omits empty folders, so create the Civ V user tree the server and MCP write to.
      for (const folder of [
        this.layout.userDir,
        join(this.layout.userDir, 'ModdedSaves', 'single', 'auto'),
        join(this.layout.userDir, 'VoxDeorumRL'),
      ]) await mkdir(folder, { recursive: true });
      const port = await freeLoopbackPort();
      const id = `vd-${randomBytes(4).toString('hex')}`;
      const env = serviceEnvironment(root, port, id);
      logger.info(`Game link: loopback TCP port ${port}, instance ${id}`);
      return await this.supervise(env, runDir);
    } catch (error) {
      logger.error(String(error instanceof Error ? error.message : error));
      await this.shutdown();
      return 1;
    } finally {
      await rm(runDir, { recursive: true, force: true });
      await release();
    }
  }

  /**
   * Stop processes left by a launcher of this package that died without stopping them:
   * Vox Agents first, so it cannot restart the game, then everything else. Returns false,
   * leaving the prefix alone, when they cannot be checked or are still running afterwards.
   */
  private async disposeLeftovers(): Promise<boolean> {
    const { logger } = this.deps;
    const find = this.deps.processes ?? (() => findPackageProcesses(this.layout.root));
    const signal = this.deps.signal ?? signalPid;
    const remaining = async (agentsOnly: boolean) =>
      (await find()).filter(entry => !agentsOnly || entry.service === 'vox-agents');
    /** Poll until no matching process remains, within a bound. */
    const gone = async (agentsOnly: boolean, ms: number) => {
      const deadline = Date.now() + ms;
      while ((await remaining(agentsOnly)).length) {
        if (Date.now() >= deadline) return false;
        await delay(100);
      }
      return true;
    };
    try {
      const left = await find();
      if (!left.length) return true;
      logger.warn(`Stopping processes left by a launcher that did not shut down: ${left.map(entry => `${entry.service} (PID ${entry.pid})`).join(', ')}`);
      for (const entry of left) if (entry.service === 'vox-agents') signal(entry.pid, 'SIGKILL');
      if (await gone(true, timeouts.kill)) {
        for (const entry of await remaining(false)) signal(entry.pid, 'SIGTERM');
        if (!await gone(false, timeouts.service)) {
          for (const entry of await remaining(false)) signal(entry.pid, 'SIGKILL');
        }
      }
      if (await gone(false, timeouts.kill)) return true;
      const pids = (await remaining(false)).map(entry => entry.pid).join(' ');
      logger.error(`Processes from an earlier launch are still running. Stop them with: kill -9 ${pids}`);
    } catch (error) {
      logger.error(`Cannot check for processes left by an earlier launch: ${error instanceof Error ? error.message : String(error)}`);
    }
    return false;
  }

  /** Start the services in order and wait for the launch to end. */
  private async supervise(env: NodeJS.ProcessEnv, runDir: string): Promise<number> {
    const { logger } = this.deps;
    const root = this.layout.root;
    for (const [name, workspace, urlKey] of [
      ['Bridge Service', 'bridge-service', 'BRIDGE_SHUTDOWN_URL_FILE'],
      ['MCP Server', 'mcp-server', 'MCP_SHUTDOWN_URL_FILE'],
    ] as const) {
      const urlFile = join(runDir, `${workspace}.url`);
      const service = await this.start(name, join(root, workspace), 'start:dist', [], { ...env, [urlKey]: urlFile }, false);
      const address = await this.ready(service, urlFile);
      if (!address) {
        await this.shutdown();
        return 1;
      }
      // A container may share host networking. Pass each OS-assigned port to its client.
      if (workspace === 'bridge-service' && env.PORT === '0') env.BRIDGE_SERVICE_PORT = address.port;
      if (workspace === 'mcp-server' && env.MCP_PORT === '0') env.MCP_ENDPOINT = new URL('/mcp', address).href;
    }
    const agents = await this.start('Vox Agents', join(root, 'vox-agents'), this.request.script, this.request.args,
      { ...env, VOX_SHUTDOWN_URL_FILE: join(runDir, 'vox-agents.url') }, true);
    this.forwardKeys(agents.child);
    logger.info('All services started. Press Ctrl+C to stop.');

    const ended = await Promise.race([
      this.stopping,
      ...this.services.map(service => service.exited.then(() => service)),
    ]);
    let failed = false;
    if (ended !== 'stop' && ended !== agents) {
      failed = true;
      logger.error(`${ended.name} exited unexpectedly. Output: ${ended.output}`);
    }
    const agentsCode = await this.shutdown();
    if (failed || agentsCode === undefined) return 1;
    return agentsCode;
  }

  /** Spawn one service in its own process group, so the terminal's signals reach only the launcher. */
  private async start(name: string, cwd: string, script: string, args: string[],
    env: NodeJS.ProcessEnv, interactive: boolean): Promise<Service> {
    const [command, ...base] = await scriptCommand(cwd, script);
    const output = join(this.layout.logs, `${cwd.split(/[\\/]/).pop()}.out.log`);
    const fd = interactive ? undefined : openSync(output, 'a');
    const child = this.deps.spawn(command, [...base, ...args], {
      cwd, env: { ...env, [serviceMarkerKey]: cwd.split(/[\\/]/).pop() }, detached: true,
      stdio: fd === undefined ? ['pipe', 'inherit', 'inherit'] : ['ignore', fd, fd],
    });
    if (fd !== undefined) closeSync(fd);
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
    child.once('error', error => this.deps.logger.error(`${name} failed to start: ${error.message}`));
    const service = { name, cwd, child, exited, output: interactive ? 'console above' : output };
    this.services.push(service);
    this.deps.logger.info(`Started ${name} (PID ${child.pid ?? 'none'})`);
    return service;
  }

  /** Wait for a service to publish its shutdown URL, which it does once it listens. */
  private async ready(service: Service, urlFile: string): Promise<URL | undefined> {
    const deadline = Date.now() + timeouts.ready;
    let exited = false;
    void service.exited.then(() => { exited = true; });
    while (Date.now() < deadline) {
      if (exited || this.interrupts) break;
      const address = (await readFile(urlFile, 'utf8').catch(() => '')).trim();
      if (address) return new URL(address);
      await delay(250);
    }
    if (!this.interrupts) {
      this.deps.logger.error(`${service.name} ${exited ? 'exited' : 'did not start'} during startup. Output: ${service.output}`);
    }
    return undefined;
  }

  /** Pass Ctrl+A and Ctrl+P to Vox Agents and turn Ctrl+C into an ordered stop. */
  private forwardKeys(child: ChildProcess): void {
    const stdin = this.deps.stdin;
    if (!stdin?.isTTY || !child.stdin) return;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', (data: Buffer) => {
      for (const byte of data) {
        if (byte === 3) this.interrupt();
        else if (child.stdin?.writable) child.stdin.write(Buffer.from([byte]));
      }
    });
  }

  /**
   * Stop Vox Agents, confirm the Wine prefix is empty, then stop MCP and Bridge.
   * Returns Vox Agents' exit code, or undefined if a step failed.
   */
  private async shutdown(): Promise<number | undefined> {
    const { logger } = this.deps;
    let ok = true;
    const agents = this.agents;
    let code: number | null = null;
    if (agents) {
      // SIGTERM runs Vox Agents' shutdown hooks, which close the game first.
      if (!await waitExit(agents.child, 0)) {
        logger.info('Stopping Vox Agents...');
        agents.child.kill('SIGTERM');
      }
      if (!await waitExit(agents.child, timeouts.agents)) {
        logger.warn('Vox Agents did not stop in time. Killing it.');
        signalGroup(agents.child, 'SIGKILL');
        if (!await waitExit(agents.child, timeouts.kill)) ok = false;
      }
      if (ok) code = await agents.exited;
    }
    if (!ok) {
      // A live Vox Agents could restart the game, so leave the prefix to the next launch.
      logger.error(`Vox Agents (PID ${agents?.child.pid ?? 'unknown'}) could not be stopped; the next launch will stop it and its game.`);
    } else {
      try {
        await this.deps.stopPrefix();
      } catch (error) {
        ok = false;
        logger.error(`Cannot confirm that the game stopped: ${String(error)}`);
      }
    }
    for (const service of this.services.filter(entry => entry !== agents).reverse()) {
      if (await waitExit(service.child, 0)) continue;
      logger.info(`Stopping ${service.name}...`);
      service.child.kill('SIGTERM');
      if (!await waitExit(service.child, timeouts.service)) {
        logger.warn(`${service.name} did not stop in time. Killing it.`);
        signalGroup(service.child, 'SIGKILL');
        if (!await waitExit(service.child, timeouts.kill)) ok = false;
      }
    }
    if (this.deps.stdin?.isTTY) this.deps.stdin.setRawMode(false);
    this.deps.stdin?.pause();
    logger.info(ok ? 'All services stopped.' : 'Some services could not be confirmed stopped.');
    return ok && code !== null ? code : undefined;
  }
}

/** CLI entry point used by scripts/vox-deorum.sh. */
async function main(): Promise<void> {
  const { createConsoleLogger } = await import('./console-logger.js');
  const layout = portableLayout();
  await mkdir(layout.logs, { recursive: true });
  const logger = createConsoleLogger(join(layout.logs, 'launcher.log'));
  let request: LaunchRequest;
  try {
    request = parseLaunchArgs(process.argv.slice(2));
  } catch (error) {
    logger.error(String(error));
    process.exit(1);
  }
  const env = wineEnvironment();
  const supervisor = new Supervisor(request, {
    spawn, logger, stdin: process.stdin, stopPrefix: () => stopWinePrefix(env),
  });
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(signal, () => supervisor.interrupt());
  const code = await supervisor.run();
  // Let the file transport flush before exiting, within a bound.
  logger.on('finish', () => process.exit(code));
  setTimeout(() => process.exit(code), 2000);
  logger.end();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
