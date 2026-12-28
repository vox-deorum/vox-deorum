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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.doUnmock('node:net');
  vi.doUnmock('node:fs/promises');
  forks.mockReset();
  vi.resetModules();
});

it('directs a contender to the controlling dashboard until the claim and game disappear', async () => {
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
  expect(await runtime.publisherAwake()).toBe(false);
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
  runtime.dashboardBound('http://127.0.0.1:5556', vi.fn(), '0.15.0 (123abcd)');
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
  runtime.dashboardBound('http://localhost', failure);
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
  await close();
  expect([...desktop]).toEqual([200]);
});
