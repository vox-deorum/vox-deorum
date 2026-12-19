import { afterEach, describe, expect, it, vi } from 'vitest';

const mutex = vi.hoisted(() => ({
  names: [] as string[],
  release: vi.fn(),
  gamepipe: {} as { pauseMutex?: string }
}));
vi.mock('windows-mutex-prebuilt', () => ({
  Mutex: class {
    constructor(name: string) { mutex.names.push(name); }
    release = mutex.release;
  }
}));
vi.mock('../../../src/utils/config.js', () => ({ config: { gamepipe: mutex.gamepipe } }));
vi.mock('../../../src/services/dll-connector.js', () => ({ dllConnector: { on: vi.fn() } }));

describe.skipIf(process.platform !== 'win32')('manual and load-control mutex', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    mutex.names.length = 0;
    mutex.release.mockClear();
    vi.resetModules();
  });

  it.each([
    ['TurnByTurn_private', 'test-mutex', 'TurnByTurn_private'],
    [undefined, 'test-mutex', 'test-mutex'],
    [undefined, undefined, 'TurnByTurn'],
  ])('uses only the selected name through pause, resume and finalization', async (privateName, testName, expected) => {
    mutex.gamepipe.pauseMutex = privateName;
    vi.stubEnv('TEST_PAUSE_MUTEX_NAME', testName);
    const { pauseManager } = await import('../../../src/services/pause-manager.js');
    expect(pauseManager.pauseGame()).toBe(true);
    expect(pauseManager.pauseGame()).toBe(true);
    expect(pauseManager.resumeGame()).toBe(true);
    expect(pauseManager.pauseGame()).toBe(true);
    pauseManager.finalize();
    expect(mutex.names).toEqual([expected, expected]);
    expect(mutex.release).toHaveBeenCalledTimes(2);
    expect(pauseManager.isGamePaused()).toBe(false);
  });
});
