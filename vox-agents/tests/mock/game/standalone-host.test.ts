import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getStandaloneFolders, prepareStandalone } from '../../../src/game/standalone-config.js';
import { StandaloneHost } from '../../../src/game/standalone-host.js';
import { resolveGameSettings } from '../../../src/game/game-settings.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));
vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn() }));
vi.mock('../../../src/game/standalone-config.js', () => ({
  prepareStandalone: vi.fn(),
  getStandaloneFolders: vi.fn(),
}));

describe('StandaloneHost', () => {
  let userDir: string;
  let autosave: string;
  let host: StandaloneHost;
  let child: ChildProcess;

  beforeEach(async () => {
    userDir = await mkdtemp(join(tmpdir(), 'vd-tests-'));
    autosave = join(userDir, 'ModdedSaves', 'single', 'auto');
    await mkdir(autosave, { recursive: true });
    host = new StandaloneHost();
    vi.mocked(getStandaloneFolders).mockResolvedValue({ userDir, gameDir: userDir });
    vi.mocked(prepareStandalone).mockResolvedValue({ executable: 'VP64Server.exe', configPath: 'server.cfg' });
    vi.mocked(delay).mockImplementation(() => new Promise(() => {}));
    vi.mocked(spawn).mockImplementation(() => {
      child = Object.assign(new EventEmitter(), {
        pid: 123,
        kill: vi.fn(() => child.emit('close', null)),
      }) as unknown as ChildProcess;
      queueMicrotask(() => child.emit('spawn'));
      return child;
    });
  });

  afterEach(async () => {
    host.destroy();
    await host.killGame();
    await rm(userDir, { recursive: true });
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  /** Write a candidate with an explicit modification time to avoid filesystem clock ties. */
  async function save(name: string, time: number): Promise<string> {
    const path = join(autosave, name);
    await writeFile(path, 'CIV5');
    await utimes(path, time, time);
    return path;
  }

  it('pins --load across early failures, then prefers the latest owned playable slot', async () => {
    const original = await save('AutoSave.Civ5Save', 1);
    await save('VD-finished-1.Civ5Save', 2);
    await save('VD-finished-Victory.Civ5Save', 3);
    await host.startGame('LoadGame.lua');
    child.emit('close', 1);
    await save('other.Civ5Save', 10);
    expect(await host.hasCheckpoint()).toBe(false);
    const recover = () => host.startGame('LoadGame.lua');
    await recover();
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].loadSave).toBe(original);
    child.emit('close', 1);
    const latest = await save(host.prefix + '-1.Civ5Save', 3);
    await save(host.prefix + '-2.Civ5Save', 2);
    await save(host.prefix + '-Victory.Civ5Save', 4);
    await save(host.prefix + '-2.Civ5Save.tmp', 5);
    expect(await host.hasCheckpoint()).toBe(true);
    await recover();
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].loadSave).toBe(latest);
  });

  it('reuses the same random and configured seeds when retrying turn zero, and passes the settings through', async () => {
    vi.stubEnv('gamepipe_TCP_PORT', '4112');
    const settings = resolveGameSettings({ llmPlayers: { 7: { strategist: 'none-strategist' } }, game: { speed: 'Quick' } });
    await host.startGame('StartGame.lua', false, { sync: 123 }, settings);
    const seeds = vi.mocked(prepareStandalone).mock.lastCall![0].seeds;
    expect(seeds).toEqual({ sync: 123, map: expect.any(Number) });
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].settings).toBe(settings);
    expect(vi.mocked(spawn).mock.lastCall![2]?.env?.VOX_DEORUM_TCP_PORT).toBe('4112');
    child.emit('close', 1);
    await host.startGame('StartGame.lua', false, undefined, settings);
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].seeds).toEqual(seeds);
    expect(vi.mocked(prepareStandalone).mock.lastCall![0].settings).toBe(settings);
  });

  it('keeps crash diagnostics without retaining private database copies', async () => {
    await host.startGame('StartGame.lua');
    const { runDir } = vi.mocked(prepareStandalone).mock.lastCall![0];
    try {
      await writeFile(join(runDir, 'server.log'), 'crash');
      await writeFile(join(runDir, 'game.db'), 'private');
      child.emit('close', 1);
      await vi.waitFor(async () => expect(await readdir(runDir)).toEqual(['server.log']));
    } finally {
      await rm(runDir, { recursive: true, force: true });
    }
  });

  it('never falls back to another game after a fresh start', async () => {
    await host.startGame('StartGame.lua');
    child.emit('close', 1);
    await save('other.Civ5Save', 2);
    await expect(host.startGame('LoadGame.lua')).rejects.toThrow();
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('reports crashes but accepts graceful exit even if the close reply is lost', async () => {
    const exited = vi.fn();
    host.onGameExit(exited);
    await host.startGame('StartGame.lua');
    child.emit('close', 1);
    expect(exited).toHaveBeenCalledWith(1);
    await host.startGame('StartGame.lua');
    await host.close(async () => {
      child.emit('close', 0);
      throw new Error('IPC closed');
    });
    expect(child.kill).not.toHaveBeenCalled();
    expect(exited).toHaveBeenCalledTimes(1);
  });

  it('bounds an unresponsive close request by killing the child', async () => {
    await host.startGame('StartGame.lua');
    vi.mocked(delay).mockResolvedValue(undefined);
    await host.close(() => new Promise(() => {}));
    expect(child.kill).toHaveBeenCalledOnce();
  });
});
