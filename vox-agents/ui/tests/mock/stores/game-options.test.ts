import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { api } from '@/api/client';
import { gameOptions, gameOptionsState, watchGameOptions } from '@/stores/game-options';
import { gameOptions as offered } from '../../helpers/game-options.js';

const ready = { state: 'ready', options: offered() } as const;
const building = { state: 'building' } as const;
const unavailable = { state: 'unavailable', reason: 'No game data' } as const;

describe('game options store', () => {
  let request: MockInstance<typeof api.getGameOptions>;
  let release = (): void => undefined;

  beforeEach(() => {
    request = vi.spyOn(api, 'getGameOptions');
    gameOptionsState.value = null;
  });
  afterEach(() => release());

  it('follows a build until the options are there, even past a failed request', async () => {
    request.mockResolvedValueOnce(building).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(ready);
    release = watchGameOptions();
    await flushPromises();
    expect(gameOptions.value).toBeUndefined();

    await vi.advanceTimersByTimeAsync(20_000);
    expect(gameOptions.value).toEqual(ready.options);
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('stops asking when the last screen closes', async () => {
    request.mockResolvedValue(building);
    const releases = [watchGameOptions(), watchGameOptions()];
    await flushPromises();
    releases[0]!();
    const before = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(request.mock.calls.length).toBeGreaterThan(before);

    releases[1]!();
    const last = request.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    gameOptionsState.value = unavailable;
    window.dispatchEvent(new Event('focus'));
    expect(request).toHaveBeenCalledTimes(last);
  });

  it('asks again without options only when the player returns or opens a screen', async () => {
    request.mockResolvedValue(unavailable);
    release = watchGameOptions();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(request).toHaveBeenCalledTimes(1);

    watchGameOptions()();
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(2);

    request.mockResolvedValue(ready);
    window.dispatchEvent(new Event('focus'));
    await flushPromises();
    expect(gameOptions.value).toEqual(ready.options);
  });

  it('reports a server that does not answer as unavailable', async () => {
    request.mockRejectedValue(new Error('offline'));
    release = watchGameOptions();
    await flushPromises();
    expect(gameOptionsState.value).toEqual({ state: 'unavailable', reason: expect.stringContaining('offline') });
  });
});
