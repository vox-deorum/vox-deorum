import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import winston from 'winston';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  acquireLock, findPackageProcesses, lockAddress, parseLaunchArgs, scriptCommand, serviceEnvironment, Supervisor, timeouts,
  type PackageProcess, type SupervisorDeps,
} from '../../../src/portable/supervisor.js';

/** How a fake service reacts to its launch and to signals. */
interface Behavior {
  /** Publish the shutdown URL once started. */
  ready?: boolean;
  /** Exit when sent this signal. */
  exitOn?: NodeJS.Signals[];
}

let root: string;
let events: string[];
let children: Map<string, ChildProcess & EventEmitter>;
let behaviors: Record<string, Behavior>;
let stopPrefix: ReturnType<typeof vi.fn>;
const original = { ...timeouts };

/** End a fake service with an exit code. */
function exit(name: string, code: number | null): void {
  const child = children.get(name)!;
  Object.assign(child, { exitCode: code });
  child.emit('exit', code);
}

/** Spawn a fake service that records its launch and signals. */
function fakeSpawn(command: string, args: string[], options: SpawnOptions): ChildProcess {
  const name = basename(options.cwd as string);
  events.push(`start ${name}`);
  const behavior = behaviors[name] ?? {};
  const child = Object.assign(new EventEmitter(), {
    pid: undefined, exitCode: null, signalCode: null, stdin: null, command, args, options,
    kill: vi.fn((signal: NodeJS.Signals) => {
      events.push(`${signal} ${name}`);
      if ((behavior.exitOn ?? ['SIGTERM', 'SIGKILL']).includes(signal)) queueMicrotask(() => exit(name, 0));
      return true;
    }),
  }) as unknown as ChildProcess & EventEmitter;
  children.set(name, child);
  const env = options.env!;
  const urlFile = env.BRIDGE_SHUTDOWN_URL_FILE ?? env.MCP_SHUTDOWN_URL_FILE;
  if (name !== 'vox-agents' && urlFile && behavior.ready !== false) {
    const port = name === 'bridge-service' ? 32101 : 32102;
    void writeFile(urlFile, `http://127.0.0.1:${port}/shutdown\n`);
  }
  return child;
}

/** Make a launcher for the fixture folder. */
function supervisor(argv = ['strategist', '--config', 'self-play.json', '--headless'], deps: Partial<SupervisorDeps> = clean): Supervisor {
  const logger = winston.createLogger({ silent: true });
  return new Supervisor(parseLaunchArgs(argv), { spawn: fakeSpawn, stopPrefix, logger, ...deps }, root);
}

/** Make a launcher whose view of leftover processes is empty. */
const clean: Partial<SupervisorDeps> = { processes: async () => [] };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd root '));
  events = [];
  children = new Map();
  behaviors = {};
  stopPrefix = vi.fn(async () => { events.push('stop prefix'); });
  for (const folder of ['node_modules', '.wine']) await mkdir(join(root, folder));
  for (const [workspace, scripts] of Object.entries({
    'bridge-service': { 'start:dist': 'node dist/index.js' },
    'mcp-server': { 'start:dist': 'node --inspect=0 dist/index.js' },
    'vox-agents': { 'strategist:dist': 'node --import ./dist/instrumentation.js dist/strategist/console.js', 'start:dist': 'npm run x' },
  })) {
    await mkdir(join(root, workspace));
    await writeFile(join(root, workspace, 'package.json'), JSON.stringify({ scripts }));
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  Object.assign(timeouts, original);
  await rm(root, { recursive: true, force: true });
});

describe('launcher arguments', () => {
  it('reads the mode and passes the rest through, as the Windows launcher does', () => {
    expect(parseLaunchArgs(['strategist', '--config', 'self-play.json', '--headless', '--repetition', '2']))
      .toEqual({ script: 'strategist:dist', args: ['--config', 'self-play.json', '--headless', '--repetition', '2'] });
    expect(parseLaunchArgs([])).toEqual({ script: 'start:dist', args: [] });
    expect(parseLaunchArgs(['--keep-open', '--strategist', '-v'])).toEqual({ script: 'strategist:dist', args: ['-v'] });
  });

  it('runs workspace scripts with this Node and no npm in between', async () => {
    expect(await scriptCommand(join(root, 'vox-agents'), 'strategist:dist'))
      .toEqual([process.execPath, '--import', './dist/instrumentation.js', 'dist/strategist/console.js']);
    await expect(scriptCommand(join(root, 'vox-agents'), 'start:dist')).rejects.toThrow(/without npm/);
    await expect(scriptCommand(join(root, 'vox-agents'), 'oracle:dist')).rejects.toThrow(/Unknown mode/);
  });

  it('points every service at one folder and one game identity', () => {
    const env = serviceEnvironment(root, 4112, 'vd-abc');
    const user = join(root, 'Documents', 'My Games', "Sid Meier's Civilization 5");
    expect(env).toMatchObject({
      DB_DOCUMENTS_PATH: join(root, 'Documents'), DB_GAME_DATA_PATH: resolve(join(root, 'temp', 'runs')),
      CONFIGS_DIR: join(root, 'vox-agents', 'configs'),
      VOX_RL_CAPTURE_ROOT: join(user, 'VoxDeorumRL'), gamepipe_TCP_PORT: '4112', gamepipe_ID: 'vd-abc',
      VOX_DEORUM_LAUNCHER: '1', VOX_DEORUM_PACKAGE: resolve(root),
    });
  });
});

it('routes each client to its own service when a batch requests dynamic ports', async () => {
  vi.stubEnv('PORT', '0');
  vi.stubEnv('MCP_PORT', '0');
  const running = supervisor().run();
  await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
  exit('vox-agents', 0);
  expect(await running).toBe(0);
  expect(children.get('mcp-server')).toMatchObject({ options: { env: { BRIDGE_SERVICE_PORT: '32101' } } });
  expect(children.get('vox-agents')).toMatchObject({ options: { env: { MCP_ENDPOINT: 'http://127.0.0.1:32102/mcp' } } });
});

describe('launcher lock', () => {
  it('lets exactly one of two simultaneous launches own a folder, and frees it on release', async () => {
    const address = lockAddress(root);
    expect(lockAddress(join(root, '.'))).toBe(address);
    expect(lockAddress(join(root, 'other'))).not.toBe(address);
    expect(lockAddress(root, 'linux')).toMatch(/^\0vox-deorum-launcher-[0-9a-f]{16}$/);
    const results = await Promise.allSettled([acquireLock(address), acquireLock(address)]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { message: expect.stringMatching(/Another launcher/) } });
    await (results.find(result => result.status === 'fulfilled') as PromiseFulfilledResult<() => Promise<void>>).value();
    const again = await acquireLock(address);
    await again();
  });

  it('refuses a second launcher before it touches the prefix or starts anything', async () => {
    const first = supervisor();
    const running = first.run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    const before = events.length;
    expect(await supervisor().run()).toBe(1);
    expect(events.length).toBe(before);
    exit('vox-agents', 0);
    expect(await running).toBe(0);
  });
});

describe('processes left by a launcher that died', () => {
  /** The live process table: a signal a process obeys removes it. */
  let table: PackageProcess[];
  let signals: string[];
  const processes = async () => [...table];
  /** Record a signal; obedient processes exit on it. */
  const signal = (obeys: boolean) => (pid: number, sig: NodeJS.Signals) => {
    signals.push(`${sig} ${table.find(entry => entry.pid === pid)?.service}`);
    if (obeys) table = table.filter(entry => entry.pid !== pid);
  };

  beforeEach(() => {
    // A launcher died right after spawning Vox Agents; nothing recorded it.
    table = [{ pid: 101, service: 'bridge-service' }, { pid: 102, service: 'mcp-server' },
      { pid: 103, service: 'vox-agents' }, { pid: 104, service: 'vox-agents' }];
    signals = [];
  });

  it('finds this package\'s services and their children in the process table, and nothing else', async () => {
    const proc = join(root, 'proc');
    const marker = `VOX_DEORUM_PACKAGE=${resolve(root)}`;
    const environ: Record<string, string[]> = {
      101: ['PATH=/bin', marker, 'VOX_DEORUM_SERVICE=vox-agents'],
      102: [marker, 'VOX_DEORUM_SERVICE=vox-agents', 'CLAUDE=1'],
      103: [`VOX_DEORUM_PACKAGE=${resolve(root, 'other')}`, 'VOX_DEORUM_SERVICE=vox-agents'],
      104: ['PATH=/bin'],
      [process.pid]: [marker],
    };
    for (const [pid, entries] of Object.entries(environ)) {
      await mkdir(join(proc, pid), { recursive: true });
      await writeFile(join(proc, pid, 'environ'), entries.join('\0') + '\0');
    }
    await mkdir(join(proc, '105'));
    await mkdir(join(proc, 'self'));
    expect((await findPackageProcesses(root, proc)).sort((a, b) => a.pid - b.pid))
      .toEqual([{ pid: 101, service: 'vox-agents' }, { pid: 102, service: 'vox-agents' }]);
    await expect(findPackageProcesses(root, join(root, 'missing'))).rejects.toThrow();
  });

  it('stops Vox Agents first, then the rest, before reaping the prefix and starting new services', async () => {
    stopPrefix.mockImplementation(async () => {
      // Nothing that could restart the old game is left when the prefix is reaped.
      expect(table).toEqual([]);
      events.push('stop prefix');
    });
    const run = supervisor(undefined, { processes, signal: signal(true) }).run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    expect(signals).toEqual(['SIGKILL vox-agents', 'SIGKILL vox-agents', 'SIGTERM bridge-service', 'SIGTERM mcp-server']);
    expect(events.slice(0, 2)).toEqual(['stop prefix', 'start bridge-service']);
    exit('vox-agents', 0);
    expect(await run).toBe(0);
  });

  it('refuses to launch and leaves the prefix alone while an old Vox Agents will not stop', async () => {
    timeouts.service = 50;
    timeouts.kill = 50;
    expect(await supervisor(undefined, { processes, signal: signal(false) }).run()).toBe(1);
    expect(signals).toEqual(['SIGKILL vox-agents', 'SIGKILL vox-agents']);
    expect(events).toEqual([]);
    // The lock is free again for the next attempt.
    const release = await acquireLock(lockAddress(root));
    await release();
  });

  it('refuses to launch when the process table cannot be read', async () => {
    const unreadable = async () => { throw new Error('ENOENT /proc'); };
    expect(await supervisor(undefined, { processes: unreadable, signal: signal(true) }).run()).toBe(1);
    expect(signals).toEqual([]);
    expect(events).toEqual([]);
  });

  it('marks every service with the package and its workspace so a later launch can find it', async () => {
    const run = supervisor().run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    for (const [name, child] of children) {
      const env = (child as unknown as { options: SpawnOptions }).options.env!;
      expect(env, name).toMatchObject({
        VOX_DEORUM_PACKAGE: resolve(root), VOX_DEORUM_SERVICE: name,
        DB_DOCUMENTS_PATH: join(root, 'Documents'), DB_GAME_DATA_PATH: resolve(join(root, 'temp', 'runs')),
      });
    }
    exit('vox-agents', 0);
    expect(await run).toBe(0);
  });

  it('does not reap the prefix during shutdown while Vox Agents could still restart the game', async () => {
    timeouts.agents = 50;
    timeouts.kill = 50;
    behaviors['vox-agents'] = { exitOn: [] };
    const launcher = supervisor();
    const run = launcher.run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    launcher.interrupt();
    expect(await run).toBe(1);
    expect(events.slice(4)).toEqual(['SIGTERM vox-agents', 'SIGKILL vox-agents', 'SIGTERM mcp-server', 'SIGTERM bridge-service']);
  });
});

describe('Supervisor', () => {
  it('asks for setup before touching the prefix', async () => {
    await rm(join(root, '.wine'), { recursive: true });
    expect(await supervisor().run()).toBe(1);
    expect(events).toEqual([]);
  });

  it('creates the Civ V user tree when the export omitted empty Documents folders', async () => {
    const run = supervisor().run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    const user = join(root, 'Documents', 'My Games', "Sid Meier's Civilization 5");
    for (const folder of [user, join(user, 'ModdedSaves', 'single', 'auto'), join(user, 'VoxDeorumRL')]) {
      await expect(access(folder), folder).resolves.toBeUndefined();
    }
    exit('vox-agents', 0);
    expect(await run).toBe(0);
  });

  it('reaps stale games, starts in order, and stops in reverse once Vox Agents finishes', async () => {
    const run = supervisor().run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    const agents = children.get('vox-agents')! as unknown as { args: string[]; options: SpawnOptions };
    expect(agents.args).toEqual(['--import', './dist/instrumentation.js', 'dist/strategist/console.js',
      '--config', 'self-play.json', '--headless']);
    expect(agents.options.detached).toBe(true);
    exit('vox-agents', 0);
    expect(await run).toBe(0);
    expect(events).toEqual(['stop prefix', 'start bridge-service', 'start mcp-server', 'start vox-agents',
      'stop prefix', 'SIGTERM mcp-server', 'SIGTERM bridge-service']);
  });

  it('stops Vox Agents first on interrupt and confirms the prefix before MCP and Bridge', async () => {
    const launcher = supervisor();
    const run = launcher.run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    launcher.interrupt();
    expect(await run).toBe(0);
    expect(events.slice(4)).toEqual(['SIGTERM vox-agents', 'stop prefix', 'SIGTERM mcp-server', 'SIGTERM bridge-service']);
  });

  it('kills a hung Vox Agents and still empties the prefix before stopping the rest', async () => {
    timeouts.agents = 50;
    behaviors['vox-agents'] = { exitOn: ['SIGKILL'] };
    const launcher = supervisor();
    const run = launcher.run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    launcher.interrupt();
    expect(await run).toBe(0);
    expect(events.slice(4)).toEqual(['SIGTERM vox-agents', 'SIGKILL vox-agents', 'stop prefix',
      'SIGTERM mcp-server', 'SIGTERM bridge-service']);
  });

  it('stops everything and fails when a service dies during play', async () => {
    const run = supervisor().run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    exit('mcp-server', 1);
    expect(await run).toBe(1);
    expect(events.slice(4)).toEqual(['SIGTERM vox-agents', 'stop prefix', 'SIGTERM bridge-service']);
  });

  it('fails when the game cannot be confirmed stopped, but still stops the services', async () => {
    const launcher = supervisor();
    const run = launcher.run();
    await vi.waitFor(() => expect(children.has('vox-agents')).toBe(true));
    stopPrefix.mockRejectedValueOnce(new Error('wineserver -w timed out'));
    exit('vox-agents', 0);
    expect(await run).toBe(1);
    expect(events.slice(-2)).toEqual(['SIGTERM mcp-server', 'SIGTERM bridge-service']);
  });

  it('does not start later services when an earlier one exits during startup', async () => {
    behaviors['bridge-service'] = { ready: false };
    const run = supervisor().run();
    await vi.waitFor(() => expect(children.has('bridge-service')).toBe(true));
    exit('bridge-service', 1);
    expect(await run).toBe(1);
    expect(events).toEqual(['stop prefix', 'start bridge-service', 'stop prefix']);
  });
});
