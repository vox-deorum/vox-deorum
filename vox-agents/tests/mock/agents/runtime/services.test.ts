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

afterEach(() => vi.unstubAllEnvs());

it('rebinds surviving MCP, exhausts Bridge alone and stops only the selected launch', async () => {
  vi.stubEnv('VD_LAUNCH_MODE', 'headless');
  vi.stubEnv('CI', 'true');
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
    expect(failure).toHaveBeenCalledOnce();
    expect(children).toHaveLength(5);
    expect(survivor.exitCode).toBeNull();
    runtime.retryService();
    await vi.waitFor(() => expect(runtime.serviceStatus().bridge).toBe(8106));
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
