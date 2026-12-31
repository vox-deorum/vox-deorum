import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConfiguredModelsResponse } from '@/utils/types';
import { deferred } from '../../helpers/async.js';

const api = vi.hoisted(() => ({ getConfigModels: vi.fn(), getCurrentConfig: vi.fn(), updateCurrentConfig: vi.fn() }));
vi.mock('@/api/client', () => ({ api }));

/** A catalog with one model per ID. */
const catalog = (ids: string[], extra: Partial<ConfiguredModelsResponse> = {}): ConfiguredModelsResponse => ({
  models: ids.map(id => ({ id, provider: id.split('/')[0]!, name: id.split('/')[1]! })), connected: [], loading: [], failures: [], ...extra,
});

let store: typeof import('@/stores/model-catalog');
const listed = () => store.modelCatalog.models.map(({ id }) => id);

describe('model catalog', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    vi.resetModules();
    store = await import('@/stores/model-catalog');
  });

  it('asks again while a service is still loading, and only while a page is open', async () => {
    api.getConfigModels.mockResolvedValueOnce(catalog([], { loading: ['codex'] })).mockResolvedValue(catalog(['codex/terra']));
    const release = store.watchModelCatalog();
    const releaseSecond = store.watchModelCatalog();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.getConfigModels).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2500);
    expect(listed()).toEqual(['codex/terra']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.getConfigModels).toHaveBeenCalledTimes(2);

    release();
    releaseSecond();
    store.modelCatalog.loading = ['codex'];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.getConfigModels).toHaveBeenCalledTimes(2);
  });

  it('keeps the old list when a request fails or answers after a newer one', async () => {
    api.getConfigModels.mockResolvedValueOnce(catalog(['openai/old']));
    await store.reloadModelCatalog();
    api.getConfigModels.mockRejectedValueOnce(new Error('offline'));
    await store.reloadModelCatalog();
    expect(listed()).toEqual(['openai/old']);
    expect(store.modelCatalog.problem).toBe('offline');

    const late = deferred<ConfiguredModelsResponse>();
    api.getConfigModels.mockReturnValueOnce(late.promise).mockResolvedValueOnce(catalog(['openai/new']));
    const first = store.reloadModelCatalog();
    await store.reloadModelCatalog();
    late.resolve(catalog(['openai/stale']));
    await first;
    expect(listed()).toEqual(['openai/new']);
    expect(store.modelCatalog.problem).toBe('');
  });

  it('gives the outcome of a setup to the list that asked, and nothing when it is cancelled', async () => {
    api.getCurrentConfig.mockRejectedValue(new Error('offline'));
    api.getConfigModels.mockResolvedValue(catalog([]));
    const cancelled = store.setUpService('codex', 'chat');
    await vi.advanceTimersByTimeAsync(0);
    expect(store.serviceSetupRequest.value).toMatchObject({ service: 'codex', modelRole: 'chat' });
    store.finishServiceSetup(null);
    expect(await cancelled).toBeNull();
    expect(api.getConfigModels).not.toHaveBeenCalled();

    const saved = store.setUpService('openai', 'judge');
    await vi.advanceTimersByTimeAsync(0);
    const result = { model: catalog(['openai/chat']).models[0]!, apiKeys: { OPENAI_API_KEY: 'key' } };
    store.finishServiceSetup(result);
    expect(store.serviceSetupRequest.value).toBeNull();
    expect(listed()).toEqual(['openai/chat']);
    expect(await saved).toEqual(result);
    expect(api.getConfigModels).toHaveBeenCalledOnce();
  });

  it('does not open the wizard when the setup ended or another began before the settings arrived', async () => {
    const settings = [deferred<any>(), deferred<any>(), deferred<any>()];
    for (const { promise } of settings) api.getCurrentConfig.mockReturnValueOnce(promise);
    const left = store.setUpService('codex', 'chat');
    store.finishServiceSetup(null);
    settings[0]!.resolve({ config: null, apiKeys: {} });
    expect(await left).toBeNull();
    expect(store.serviceSetupRequest.value).toBeNull();

    const replaced = store.setUpService('codex', 'chat');
    void store.setUpService('openai', 'chat');
    settings[2]!.resolve({ config: null, apiKeys: {} });
    settings[1]!.resolve({ config: null, apiKeys: {} });
    expect(await replaced).toBeNull();
    expect(store.serviceSetupRequest.value?.service).toBe('openai');
  });
});
