/** Tests for the kept model lists of connected services, with real files in a temporary folder. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const mocks = vi.hoisted(() => {
  class DiscoveryError extends Error {
    constructor(public readonly kind: string, message: string) { super(message); }
  }
  return {
    DiscoveryError,
    config: { llms: {} as Record<string, unknown> },
    discoverModels: vi.fn(),
    proxy: { state: 'stopped', loginPrompt: undefined as unknown },
  };
});

vi.mock('../../../../src/agents/config/load.js', () => ({ config: mocks.config }));
vi.mock('../../../../src/agents/models/discovery.js', () => ({
  DiscoveryError: mocks.DiscoveryError, discoverModels: mocks.discoverModels, allowsUnlistedModelReferences: () => false,
}));
vi.mock('../../../../src/agents/models/providers/codex-proxy.js', () => ({ codexProxyManager: mocks.proxy }));

const originalCwd = process.cwd();
let workDir: string;
let catalog: typeof import('../../../../src/agents/models/catalog.js');
let resolution: typeof import('../../../../src/agents/models/resolution.js');

/** Load the modules as after a restart. The file stays. */
async function restart(): Promise<void> {
  vi.resetModules();
  catalog = await import('../../../../src/agents/models/catalog.js');
  resolution = await import('../../../../src/agents/models/resolution.js');
}

/** Models as a service lists them. */
const modelsOf = (provider: string, ...names: string[]) => names.map(name => ({ id: `${provider}/${name}`, provider, name }));

/** The names a service offers now. */
const namesOf = async (provider: string) => (await catalog.listModels(provider)).models.map(({ name }) => name);

/** Let a background lookup finish. */
const settle = () => new Promise(resolve => setImmediate(resolve));

/** Answer the next lookup when the test says so. */
function answerLater(): { resolve: (models: unknown) => void; reject: (error: Error) => void } {
  const answer = {} as { resolve: (models: unknown) => void; reject: (error: Error) => void };
  mocks.discoverModels.mockImplementationOnce(() => new Promise((resolve, reject) => Object.assign(answer, { resolve, reject })));
  return answer;
}

beforeEach(async () => {
  workDir = fs.mkdtempSync(path.join(tmpdir(), 'vox-catalog-'));
  process.chdir(workDir);
  mocks.discoverModels.mockReset();
  mocks.config.llms = {};
  Object.assign(mocks.proxy, { state: 'stopped', loginPrompt: undefined });
  for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'OPENROUTER_API_KEY', 'CHUTES_API_KEY',
    'SYNTHETIC_API_KEY', 'OPENAI_COMPATIBLE_URL', 'TYPESAFE_AI_API_KEY']) vi.stubEnv(key, '');
  await restart();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  process.chdir(originalCwd);
  // The logger may still be writing its file.
  fs.rmSync(workDir, { recursive: true, force: true, maxRetries: 5 });
});

describe('listModels', () => {
  it('asks a service once and answers from the kept list, also after a restart', async () => {
    mocks.discoverModels.mockResolvedValue(modelsOf('openai', 'gpt-a'));
    expect(await namesOf('openai')).toEqual(['gpt-a']);
    expect(await namesOf('openai')).toEqual(['gpt-a']);
    await restart();
    expect(await namesOf('openai')).toEqual(['gpt-a']);
    expect(mocks.discoverModels).toHaveBeenCalledOnce();
  });

  it('answers with an old list at once and refreshes it for the next time, unless that fails', async () => {
    mocks.discoverModels.mockResolvedValueOnce(modelsOf('openai', 'gpt-a'));
    await namesOf('openai');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + catalog.modelListMaxAgeMs + 1 });

    mocks.discoverModels.mockRejectedValueOnce(new mocks.DiscoveryError('network', 'offline'));
    expect(await catalog.listModels('openai')).toEqual({ models: modelsOf('openai', 'gpt-a'), loading: true });
    await settle();
    // A service that is offline is not asked again with every request.
    expect(await catalog.listModels('openai')).toEqual({ models: modelsOf('openai', 'gpt-a') });
    expect(mocks.discoverModels).toHaveBeenCalledTimes(2);

    vi.setSystemTime(Date.now() + catalog.modelListMaxAgeMs + 1);
    mocks.discoverModels.mockResolvedValueOnce(modelsOf('openai', 'gpt-b'));
    expect(await catalog.listModels('openai')).toEqual({ models: modelsOf('openai', 'gpt-a'), loading: true });
    await settle();
    expect(await namesOf('openai')).toEqual(['gpt-b']);
    expect(mocks.discoverModels).toHaveBeenCalledTimes(3);
  });

  it.each(['not json', '[]', '{"openai":{"models":[{"id":1}],"fetchedAt":1}}'])('looks a list up again when the file is damaged: %s', async content => {
    fs.mkdirSync('cache');
    fs.writeFileSync(path.join('cache', 'model-catalogs.json'), content);
    mocks.discoverModels.mockResolvedValue(modelsOf('openai', 'gpt-a'));
    expect(await namesOf('openai')).toEqual(['gpt-a']);
  });

  it('works when the file cannot be written', async () => {
    fs.writeFileSync('cache', 'a file where the folder should be');
    mocks.discoverModels.mockResolvedValue(modelsOf('openai', 'gpt-a'));
    expect(await namesOf('openai')).toEqual(['gpt-a']);
    expect(await namesOf('openai')).toEqual(['gpt-a']);
    expect(mocks.discoverModels).toHaveBeenCalledOnce();
  });

  it('reports a slow first lookup as loading, and shares it with the next request', async () => {
    vi.useFakeTimers();
    const answer = answerLater();
    const first = catalog.listModels('openai');
    await vi.advanceTimersByTimeAsync(catalog.modelListWaitMs);
    expect(await first).toEqual({ models: [], loading: true });

    const second = catalog.listModels('openai');
    await vi.advanceTimersByTimeAsync(10);
    answer.resolve(modelsOf('openai', 'gpt-a'));
    expect((await second).models).toEqual(modelsOf('openai', 'gpt-a'));
    expect(mocks.discoverModels).toHaveBeenCalledOnce();
  });

  it('reports a failure that came after the wait to the next request, instead of loading for ever', async () => {
    vi.useFakeTimers();
    const answer = answerLater();
    const first = catalog.listModels('openai');
    await vi.advanceTimersByTimeAsync(catalog.modelListWaitMs);
    expect((await first).loading).toBe(true);
    answer.reject(new mocks.DiscoveryError('network', 'offline'));
    await vi.advanceTimersByTimeAsync(10);
    expect(await catalog.listModels('openai')).toEqual({ models: [], failure: 'offline' });
    expect(mocks.discoverModels).toHaveBeenCalledOnce();
  });

  it('asks a local server again soon, and at once while it has no models', async () => {
    mocks.discoverModels.mockResolvedValueOnce([]).mockResolvedValueOnce(modelsOf('openai-compatible', 'first'));
    expect(await namesOf('openai-compatible')).toEqual([]);
    expect(await namesOf('openai-compatible')).toEqual(['first']);
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2 * 60 * 1000 });
    mocks.discoverModels.mockResolvedValueOnce(modelsOf('openai-compatible', 'second'));
    await namesOf('openai-compatible');
    await settle();
    expect(await namesOf('openai-compatible')).toEqual(['second']);
  });

  it('drops a kept list when the service refuses the key, and asks again next time', async () => {
    mocks.discoverModels.mockResolvedValueOnce(modelsOf('openai', 'gpt-a'));
    await namesOf('openai');
    await restart();
    vi.stubEnv('OPENAI_API_KEY', 'refused');
    mocks.discoverModels.mockRejectedValue(new mocks.DiscoveryError('auth', 'refused'));
    catalog.prepareModelLists();
    await settle();
    expect(await catalog.listModels('openai')).toEqual({ models: [], refused: true, failure: 'refused' });
    await restart();
    expect((await catalog.listModels('openai')).refused).toBe(true);
    mocks.discoverModels.mockResolvedValue(modelsOf('openai', 'gpt-b'));
    expect(await namesOf('openai')).toEqual(['gpt-b']);
  });

  it.each(['answers', 'fails'])('ignores a lookup with the old key that %s after the key changed', async outcome => {
    const old = answerLater();
    const waiting = catalog.listModels('openai');
    await settle();
    catalog.forgetModels('openai');
    mocks.discoverModels.mockResolvedValue(modelsOf('openai', 'gpt-new'));
    expect(await namesOf('openai')).toEqual(['gpt-new']);

    if (outcome === 'answers') old.resolve(modelsOf('openai', 'gpt-old'));
    else old.reject(new mocks.DiscoveryError('auth', 'refused'));
    // The request that waited for it asks again instead of showing the old key's answer.
    expect(await waiting).toEqual({ models: [], loading: true });
    expect(await namesOf('openai')).toEqual(['gpt-new']);
  });

  it('asks for the ChatGPT sign-in instead of waiting for it, also when it has a list from before', async () => {
    mocks.discoverModels.mockResolvedValueOnce(modelsOf('codex', 'gpt-a'));
    expect(await namesOf('codex')).toEqual(['gpt-a']);
    mocks.proxy.loginPrompt = { verificationUrl: 'https://auth.openai.com/device', userCode: 'CODE' };
    mocks.discoverModels.mockReturnValue(new Promise(() => undefined));
    expect(await catalog.listModels('codex')).toMatchObject({ models: [], refused: true, failure: expect.any(String) });
  });
});

describe('prepareModelLists', () => {
  it('refreshes the connected services, and starts Codex only when its proxy already runs', async () => {
    mocks.discoverModels.mockImplementation(async (provider: string) => modelsOf(provider, 'model'));
    vi.stubEnv('OPENAI_API_KEY', 'key');
    mocks.config.llms = { default: 'codex/gpt-main', 'claude-code/sonnet': { provider: 'claude-code', name: 'sonnet' } };

    catalog.prepareModelLists();
    await settle();
    expect(mocks.discoverModels.mock.calls.map(([provider]) => provider).sort()).toEqual(['claude-code', 'openai']);

    mocks.proxy.state = 'ready';
    catalog.prepareModelLists();
    await settle();
    expect(mocks.discoverModels).toHaveBeenCalledWith('codex', {});
  });

  it('replaces the list of an earlier run', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'key');
    mocks.discoverModels.mockResolvedValueOnce(modelsOf('openai', 'gpt-a'));
    await namesOf('openai');
    await restart();
    mocks.discoverModels.mockResolvedValueOnce(modelsOf('openai', 'gpt-b'));
    catalog.prepareModelLists();
    await settle();
    expect(await namesOf('openai')).toEqual(['gpt-b']);
  });
});

describe('game starts', () => {
  it('accept a model of the new local server after switching servers', async () => {
    mocks.discoverModels.mockResolvedValue(modelsOf('openai-compatible', 'old'));
    await resolution.ensureModelsResolved(['openai-compatible/old']);
    catalog.forgetModels('openai-compatible');
    mocks.discoverModels.mockResolvedValue(modelsOf('openai-compatible', 'new'));

    await resolution.ensureModelsResolved(['openai-compatible/new']);
    await expect(resolution.ensureModelsResolved(['openai-compatible/old'])).rejects.toThrow('openai-compatible/old');
  });

  it('accept a model that appeared on the list after an earlier game start', async () => {
    mocks.discoverModels.mockResolvedValue(modelsOf('openai', 'gpt-a'));
    await resolution.ensureModelsResolved(['openai/gpt-a']);
    mocks.discoverModels.mockResolvedValue(modelsOf('openai', 'gpt-a', 'gpt-b'));
    expect(await namesOf('openai')).toContain('gpt-b');
    await resolution.ensureModelsResolved(['openai/gpt-b']);
  });
});
