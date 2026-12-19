import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStandaloneFolders, prepareStandalone } from '../../../src/game/standalone-config.js';
import { StandaloneHost } from '../../../src/game/standalone-host.js';
import { stopWinePrefix, toWindowsPaths } from '../../../src/portable/wine.js';

// Run the host as it runs from the exported Linux folder.
vi.mock('../../../src/portable/layout.js', async importOriginal => {
  const layout = await importOriginal<typeof import('../../../src/portable/layout.js')>();
  const { tmpdir: temp } = await import('node:os');
  return {
    ...layout,
    isPortable: () => true,
    portableLayout: (root?: string) => ({ ...layout.portableLayout(root), runs: join(temp(), 'vd-wine-test-runs') }),
  };
});
vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));
vi.mock('../../../src/game/standalone-config.js', () => ({
  prepareStandalone: vi.fn(),
  getStandaloneFolders: vi.fn(),
}));
vi.mock('../../../src/portable/wine.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/portable/wine.js')>(),
  toWindowsPaths: vi.fn(),
  stopWinePrefix: vi.fn(),
}));

describe('StandaloneHost under Wine', () => {
  let userDir: string;
  let host: StandaloneHost;
  let child: ChildProcess;

  beforeEach(async () => {
    userDir = await mkdtemp(join(tmpdir(), 'vd wine tests '));
    host = new StandaloneHost();
    vi.stubEnv('VOX_DEORUM_LAUNCHER', '1');
    vi.stubEnv('gamepipe_TCP_PORT', '4112');
    vi.stubEnv('gamepipe_ID', 'vd-test');
    vi.stubEnv('OPENAI_API_KEY', 'secret');
    vi.stubEnv('DISPLAY', ':0');
    vi.stubEnv('VOX_RL_CAPTURE_ROOT', join(userDir, 'VoxDeorumRL'));
    vi.mocked(getStandaloneFolders).mockResolvedValue({ userDir, gameDir: join(userDir, 'game') });
    vi.mocked(prepareStandalone).mockResolvedValue({ executable: '/vd root/VP64Server.exe', configPath: '/run dir/server.cfg' });
    vi.mocked(toWindowsPaths).mockImplementation(async paths => paths.map(path => `Z:${path.replaceAll('/', '\\')}`));
    vi.mocked(stopWinePrefix).mockResolvedValue(undefined);
    vi.mocked(delay).mockImplementation(() => new Promise(() => {}));
    vi.mocked(spawn).mockImplementation(() => {
      child = Object.assign(new EventEmitter(), {
        pid: 123,
        kill: vi.fn(() => { queueMicrotask(() => child.emit('close', null)); return true; }),
      }) as unknown as ChildProcess;
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
  });

  afterEach(async () => {
    host.destroy();
    vi.mocked(stopWinePrefix).mockResolvedValue(undefined);
    await host.killGame();
    await rm(userDir, { recursive: true });
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it('refuses to start outside the launcher that owns the prefix', async () => {
    vi.stubEnv('VOX_DEORUM_LAUNCHER', '');
    await expect(host.startGame('StartGame.lua')).rejects.toThrow(/vox-deorum\.sh/);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('starts the server through Wine with Windows paths, the prepared game and a restricted environment', async () => {
    await host.startGame('StartGame.lua');
    const options = vi.mocked(prepareStandalone).mock.lastCall![0];
    expect(options.preparedGame).toBe(join(userDir, 'game'));
    // The export still ships its own cache files, so no game data build runs here.
    expect(options.gameData).toBeUndefined();
    expect(await options.toGamePaths!(['/a b/c'])).toEqual(['Z:\\a b\\c']);
    const [command, args, spawnOptions] = vi.mocked(spawn).mock.lastCall!;
    expect(command).toBe('wine');
    expect(args).toEqual(['Z:\\vd root\\VP64Server.exe', '--config', 'Z:\\run dir\\server.cfg']);
    const env = spawnOptions!.env!;
    expect(env).toMatchObject({ VOX_DEORUM_TCP_PORT: '4112', VOX_DEORUM_PIPE_NAME: 'vd-test' });
    expect(env.VOX_RL_CAPTURE_ROOT).toMatch(/^Z:.*\\VoxDeorumRL$/);
    expect(env.WINEPREFIX).toMatch(/\.wine$/);
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.DISPLAY).toBeUndefined();
  });

  it('reports a wrapper exit only after the prefix is empty, and holds the next game until then', async () => {
    let finishStop!: () => void;
    vi.mocked(stopWinePrefix).mockImplementationOnce(() => new Promise(done => { finishStop = done; }));
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    child.emit('close', 0);
    await Promise.resolve();
    expect(exited).not.toHaveBeenCalled();

    const next = new StandaloneHost();
    const starting = next.startGame('StartGame.lua');
    await new Promise(done => setImmediate(done));
    expect(spawn).toHaveBeenCalledTimes(1);
    finishStop();
    await starting;
    expect(exited).toHaveBeenCalledWith(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    next.destroy();
    await next.killGame();
  });

  it('kills the game through the prefix, not just the Wine wrapper', async () => {
    await host.startGame('StartGame.lua');
    expect(await host.killGame()).toBe(true);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    expect(stopWinePrefix).toHaveBeenCalledOnce();
  });

  it('shares one delayed watchdog stop with the wrapper exit and recovers only after it', async () => {
    let finishStop!: () => void;
    vi.mocked(stopWinePrefix).mockImplementationOnce(() => new Promise(done => { finishStop = done; }));
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    const first = child;
    const killed = host.killGame();
    // The wrapper closes at once, but the watchdog's prefix stop is still running.
    await new Promise(done => setImmediate(done));
    expect(first.kill).toHaveBeenCalledWith('SIGKILL');
    expect(stopWinePrefix).toHaveBeenCalledOnce();
    expect(exited).not.toHaveBeenCalled();
    const recovery = host.startGame('LoadGame.lua').catch(() => false);
    await new Promise(done => setImmediate(done));
    expect(spawn).toHaveBeenCalledOnce();

    finishStop();
    expect(await killed).toBe(true);
    expect(exited).toHaveBeenCalledWith(null);
    await recovery;
    // No second stop ran after the first completed, so nothing can kill the next game.
    expect(stopWinePrefix).toHaveBeenCalledOnce();
  });

  it('holds a start in another host until the active game has started and stopped', async () => {
    let finishPrepare!: () => void;
    vi.mocked(prepareStandalone).mockImplementationOnce(() => new Promise(done => {
      finishPrepare = () => done({ executable: '/vd root/VP64Server.exe', configPath: '/run dir/server.cfg' });
    }));
    const starting = host.startGame('StartGame.lua');
    await vi.waitFor(() => expect(prepareStandalone).toHaveBeenCalledOnce());
    const next = new StandaloneHost();
    const nextStarting = next.startGame('StartGame.lua');
    await new Promise(done => setImmediate(done));
    expect(prepareStandalone).toHaveBeenCalledOnce();

    finishPrepare();
    expect(await starting).toBe(true);
    await new Promise(done => setImmediate(done));
    expect(prepareStandalone).toHaveBeenCalledOnce();
    child.emit('close', 0);
    expect(await nextStarting).toBe(true);
    expect(spawn).toHaveBeenCalledTimes(2);
    next.destroy();
    await next.killGame();
  });

  // Runs last: the failure deliberately blocks every later game in this process.
  it('keeps the run files, fails the session and blocks every later start when the prefix cannot be confirmed empty', async () => {
    vi.mocked(stopWinePrefix).mockRejectedValueOnce(new Error('wineserver -w timed out'));
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    const runDir = vi.mocked(prepareStandalone).mock.lastCall![0].runDir;
    expect(await host.killGame()).toBe(false);
    await vi.waitFor(() => expect(exited).toHaveBeenCalled());
    expect(exited).toHaveBeenCalledWith(null, expect.objectContaining({ message: expect.stringMatching(/Cannot confirm.*timed out/) }));
    await expect(access(runDir)).resolves.toBeUndefined();
    expect(stopWinePrefix).toHaveBeenCalledOnce();
    await expect(host.startGame('StartGame.lua')).rejects.toThrow(/Cannot confirm/);
    await expect(host.close(async () => undefined)).rejects.toThrow(/Cannot confirm/);
    expect(await host.killGame()).toBe(false);
    const next = new StandaloneHost();
    await expect(next.startGame('StartGame.lua')).rejects.toThrow(/Cannot confirm/);
    expect(spawn).toHaveBeenCalledTimes(1);
  });
});
