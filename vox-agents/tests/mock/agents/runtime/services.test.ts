import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { desktopTarget } from '../../../../src/game/windows-process.js';

const forks = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), fork: forks,
}));
vi.mock('../../../../src/game/instance.js', () => ({ spawnWriter: (spawn: () => unknown) => spawn() }));

/** Report an owned listener, simulating a port taken by another process after exit. */
class Child extends EventEmitter {
  pid = 1;
  exitCode: number | null = null;
  signalCode = null;
  connected = true;
  send = vi.fn();
  /** Simulate the Node IPC shutdown path. */
  disconnect() {
    this.exitCode = 0;
    this.emit('exit', 0);
  }
}

/** Let this portal take the desktop claim, with services that start at once. */
function mockControlledDesktop() {
  vi.doMock('node:net', async importOriginal => ({
    ...await importOriginal<typeof import('node:net')>(),
    createServer: () => Object.assign(new EventEmitter(), {
      listen: (_pipe: string, accept: () => void) => accept(), close: vi.fn(),
    }),
  }));
  let port = 8100;
  forks.mockImplementation(() => {
    const child = new Child();
    queueMicrotask(() => child.emit('message', { ready: ++port }));
    return child;
  });
}

type OpenGame = { pid: number; launched: boolean } | null;

/** Load the services with the given Civ V open, or with what `game` finds at each look. */
async function withOpenGame(game: OpenGame | (() => OpenGame)) {
  const runtime = await import('../../../../src/agents/runtime/services.js');
  const { voxCivilization } = await import('../../../../src/game/vox-civilization.js');
  vi.spyOn(voxCivilization, 'findOpenGame').mockImplementation(async () => typeof game === 'function' ? game() : game);
  return runtime;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.doUnmock('node:net');
  vi.doUnmock('node:fs/promises');
  forks.mockReset();
  vi.resetModules();
});

it('directs a contender to the controlling portal until the claim and game disappear', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', 'webui');
  vi.stubEnv('gamepipe_ID', 'fixture');
  const pipes = ['tmp-app.fixture', 'vox-deorum-desktop-controller'];
  const owner = 'http://127.0.0.1:5556';
  vi.doMock('node:fs/promises', async importOriginal => ({
    ...await importOriginal<typeof import('node:fs/promises')>(), readdir: async () => pipes,
  }));
  vi.doMock('node:net', async importOriginal => ({
    ...await importOriginal<typeof import('node:net')>(),
    createServer: () => {
      const server = new EventEmitter();
      return Object.assign(server, { listen: () => server.emit('error', new Error('occupied')) });
    },
    connect: () => {
      const socket = new EventEmitter();
      queueMicrotask(() => socket.emit('data', Buffer.from(owner)));
      return Object.assign(socket, { setTimeout: vi.fn(), destroy: vi.fn() });
    },
  }));
  const runtime = await import('../../../../src/agents/runtime/services.js');
  expect(await runtime.publisherAwake()).toBe(true);
  await expect(runtime.ensureDesktop()).rejects.toBeInstanceOf(runtime.DesktopControlledError);
  expect(await runtime.closableGame()).toBeUndefined();
  expect(await runtime.publisherAwake()).toBe(false);
  await expect(runtime.closeOpenGame(100, () => false)).rejects.toThrow(owner);
  const contender = runtime.launchServices(false);
  expect(contender.ownerUrl).toBe(owner);
  expect(contender.failure).toBeUndefined();
  expect(forks).not.toHaveBeenCalled();
  pipes.length = 0;
  expect(await runtime.publisherAwake()).toBe(false);
  const idle = runtime.launchServices(false);
  expect(idle.ownerUrl).toBeUndefined();
  expect(idle.failure).toBeUndefined();
  expect(idle).toMatchObject({ bridge: 'On demand', mcp: 'On demand' });
  pipes.push('tmp-app.fixture');
  expect(await runtime.publisherAwake()).toBe(true);
});

it('keeps a failed MCP start visible after unwind and excludes error details from the issue link', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', 'headless');
  vi.stubEnv('gamepipe_ID', '');
  vi.stubEnv('gamepipe_TCP_PORT', '');
  vi.stubEnv('VOX_DEORUM_PAUSE_MUTEX_NAME', '');
  const bridge = new Child();
  forks.mockImplementationOnce(() => {
    queueMicrotask(() => bridge.emit('message', { ready: 5000 }));
    return bridge;
  }).mockImplementationOnce(() => { throw new Error('key=secret /private/config'); });
  const runtime = await import('../../../../src/agents/runtime/services.js');
  runtime.portalBound('http://127.0.0.1:5556', vi.fn(), '0.15.0 (123abcd)');
  await expect(runtime.ensureServices()).rejects.toThrow('secret');
  const status = runtime.launchServices(false);
  expect(bridge.exitCode).toBe(0);
  expect(status).toMatchObject({ bridge: 'Stopped', mcp: 'Startup failed' });
  expect(status.failure?.remedy).toBeTruthy();
  const issue = new URL(status.failure!.issue);
  expect(issue.pathname).toBe('/CIVITAS-John/vox-deorum/issues/new');
  expect(issue.searchParams.get('template')).toBe('bug_report.md');
  expect(issue.searchParams.get('title')).toContain('MCP');
  expect(issue.searchParams.get('body')).toContain('0.15.0');
  expect(issue.searchParams.get('body')).toContain(process.platform);
  expect(decodeURIComponent(issue.search)).not.toMatch(/secret|private|config/);
});

it.each(['interactive', 'unattended'])('rebinds MCP and handles Bridge exhaustion in an %s headless launch', async kind => {
  vi.stubEnv('VD_LAUNCH_MODE', 'headless');
  vi.stubEnv('CI', kind === 'unattended' ? 'true' : undefined);
  const terminal = Object.create(process.stdin, { isTTY: { value: true } });
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(terminal);
  vi.stubEnv('gamepipe_ID', '');
  vi.stubEnv('gamepipe_TCP_PORT', '');
  vi.stubEnv('VOX_DEORUM_PAUSE_MUTEX_NAME', '');
  const children: Child[] = [];
  forks.mockImplementation(() => {
    const child = new Child();
    const port = 8100 + children.push(child);
    queueMicrotask(() => child.emit('message', { ready: port }));
    return child;
  });
  const runtime = await import('../../../../src/agents/runtime/services.js');
  const failure = vi.fn();
  runtime.portalBound('http://localhost', failure);
  try {
    await runtime.ensureServices();
    const survivor = children[1];
    children[0].disconnect();
    await vi.waitFor(() => expect(runtime.serviceStatus().bridge).toBe(8103));
    expect(forks.mock.calls[2][2].env.PORT).toBe('8101');
    expect(survivor.send.mock.calls.map(call => call[0])).toEqual([{ bridgePort: null }, { bridgePort: 8103 }]);
    for (const index of [2, 3, 4]) {
      children[index].disconnect();
      await vi.waitFor(() => expect(runtime.serviceStatus().repairing).toBe(false));
    }
    expect(failure).toHaveBeenCalledTimes(kind === 'unattended' ? 1 : 0);
    expect(runtime.launchServices(false)).toMatchObject({ retry: 'Bridge', bridge: 'Stopped', mcp: 8102 });
    expect(children).toHaveLength(5);
    expect(survivor.exitCode).toBeNull();
    if (kind === 'interactive') {
      runtime.retryService();
      await vi.waitFor(() => expect(runtime.serviceStatus().bridge).toBe(8106));
    }
  } finally {
    await runtime.stopServices();
  }
  expect(children.every(child => child.exitCode === 0)).toBe(true);
});

it('keeps the desktop close bound to one PID across shutdown', async () => {
  const desktop = new Set([100, 200]);
  const run = vi.fn(async (command: string) => {
    if (command.startsWith('taskkill')) desktop.delete(Number(command.match(/PID (\d+)/)?.[1]));
    return { stdout: [...desktop].map(pid => '"CivilizationV.exe","' + pid + '"').join('\n') };
  });
  await expect(desktopTarget(null, true, run)).rejects.toThrow();
  const close = await desktopTarget(100, true, run);
  await close?.();
  expect([...desktop]).toEqual([200]);
  await expect(desktopTarget(100, true, run)).rejects.toThrow();
  desktop.clear();
  expect(await desktopTarget(100, true, run)).toBeUndefined();
});

it('ends Civ V at once only when it is the only one open', async () => {
  let open = [100, 200];
  const run = vi.fn(async (command: string) => {
    if (command.startsWith('taskkill /F')) open = [];
    return { stdout: open.map(pid => `"CivilizationV.exe","${pid}"`).join('\n') };
  });
  await expect(desktopTarget(100, true, run, true)).rejects.toThrow();
  open = [100];
  const close = await desktopTarget(100, true, run, true);
  await close?.();
  expect(open).toEqual([]);
});

it.each([
  ['closed', null, []],
  ['inGame', { pid: 100, launched: false }, ['TMP-APP.fixture']],
  ['launched', { pid: 100, launched: true }, ['tmp-app.another']],
  ['other', { pid: 100, launched: false }, []],
])('tells that Civ V is %s', async (state, game, pipes) => {
  vi.stubEnv('gamepipe_ID', 'fixture');
  vi.doMock('node:fs/promises', async importOriginal => ({
    ...await importOriginal<typeof import('node:fs/promises')>(), readdir: async () => pipes,
  }));
  const runtime = await withOpenGame(game);
  expect(await runtime.openGameState()).toEqual(game ? { state, pid: 100 } : { state });
});

it('offers to save a connected game even when Windows misses the process or pipe', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', 'webui');
  mockControlledDesktop();
  vi.doMock('node:fs/promises', async importOriginal => ({
    ...await importOriginal<typeof import('node:fs/promises')>(), readdir: async () => [],
  }));
  const runtime = await withOpenGame(null);
  const { voxCivilization } = await import('../../../../src/game/vox-civilization.js');
  const bound = vi.spyOn(voxCivilization, 'getProcessId').mockReturnValue(100);
  await runtime.ensureDesktop();
  const bridge = forks.mock.results[0].value as Child;
  bridge.emit('message', { connected: true });
  expect(await runtime.closableGame()).toEqual({ pid: 100, inGame: true, connection: 1 });

  bridge.emit('message', { connected: false });
  expect(await runtime.closableGame()).toEqual({ pid: 100, inGame: false, connection: 1 });

  // After Stop the session forgets the process, but Bridge can still see a loaded game.
  bound.mockReturnValue(null);
  bridge.emit('message', { connected: true });
  expect(await runtime.closableGame()).toEqual({ pid: null, inGame: true, connection: 2 });
  bridge.emit('message', { connected: false });
  vi.mocked(voxCivilization.findOpenGame).mockResolvedValue({ pid: 100, launched: false });
  expect(await runtime.closableGame()).toBeUndefined();
  vi.mocked(voxCivilization.findOpenGame).mockResolvedValue({ pid: 100, launched: true });
  expect(await runtime.closableGame()).toEqual({ pid: 100, inGame: false, connection: 2 });
  await runtime.stopServices();
});

it.each(['closes', 'stays open'])('asks Civ V to close and reports that it %s', async outcome => {
  vi.stubEnv('VD_LAUNCH_MODE', 'webui');
  mockControlledDesktop();
  let open = true;
  const runtime = await withOpenGame(() => open ? { pid: 100, launched: false } : null);
  const run = vi.fn(async (command: string) => {
    // A player who takes a while to answer Civ V's own question.
    if (command.startsWith('taskkill') && outcome === 'closes') setTimeout(() => { open = false; }, 10_000);
    return { stdout: open ? '"CivilizationV.exe","100"' : 'INFO: No tasks are running.' };
  });
  vi.useFakeTimers();
  const closing = runtime.closeOpenGame(100, () => false, run);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await closing).toBe(outcome === 'closes');
  const kills = run.mock.calls.map(([command]) => command).filter(command => command.startsWith('taskkill'));
  expect(kills).toHaveLength(1);
  expect(kills[0]).not.toMatch(/\/F\b/);
  await runtime.stopServices();
});

it('leaves alone a Civ V that replaced the one the player agreed to close', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', 'webui');
  mockControlledDesktop();
  const runtime = await withOpenGame({ pid: 200, launched: false });
  const run = vi.fn(async () => ({ stdout: '"CivilizationV.exe","200"' }));
  expect(await runtime.closeOpenGame(100, () => false, run)).toBe(false);
  expect(run).not.toHaveBeenCalled();
  await runtime.stopServices();
});

it('closes nothing once the player stopped the start', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', 'webui');
  mockControlledDesktop();
  const runtime = await withOpenGame({ pid: 100, launched: false });
  const run = vi.fn(async (_command: string) => ({ stdout: '"CivilizationV.exe","100"' }));
  expect(await runtime.closeOpenGame(100, () => true, run)).toBe(false);
  expect(run.mock.calls.filter(([command]) => command.startsWith('taskkill'))).toEqual([]);
  await runtime.stopServices();
});

it('closes nothing when the start is stopped while the game is being checked', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', 'webui');
  mockControlledDesktop();
  const runtime = await withOpenGame({ pid: 100, launched: false });
  let checks = 0;
  const run = vi.fn(async (_command: string) => { checks++; return { stdout: '"CivilizationV.exe","100"' }; });
  expect(await runtime.closeOpenGame(100, () => checks >= 2, run)).toBe(false);
  expect(run.mock.calls.filter(([command]) => command.startsWith('taskkill'))).toEqual([]);
  await runtime.stopServices();
});

it('closes nothing without control of the desktop', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', undefined);
  const runtime = await withOpenGame({ pid: 100, launched: true });
  const run = vi.fn(async () => ({ stdout: '"CivilizationV.exe","100"' }));
  await expect(runtime.closeOpenGame(100, () => false, run)).rejects.toBeInstanceOf(runtime.DesktopControlledError);
  expect(run).not.toHaveBeenCalled();
});
