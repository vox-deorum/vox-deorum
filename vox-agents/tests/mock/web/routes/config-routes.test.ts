/** Supertest coverage for the portal config router and its loopback guard. */
import { afterEach, describe, it, expect, beforeEach, vi, type Mock } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Stub config loading and reloading while retaining the real in-memory config.
vi.mock('../../../../src/agents/config/load.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../src/agents/config/load.js')>();
  return {
    ...actual,
    loadVoxConfig: vi.fn(actual.loadVoxConfig),
    refreshConfig: vi.fn(),
  };
});

const routeMocks = vi.hoisted(() => ({
  discoverModels: vi.fn(),
  ensureCodexProxy: vi.fn(),
  proxy: { state: 'stopped', loginPrompt: undefined as unknown },
}));

vi.mock('../../../../src/agents/models/discovery.js', () => {
  class DiscoveryError extends Error {
    constructor(public readonly kind: string, public readonly status: number, message: string, options?: ErrorOptions) {
      super(message, options);
    }
  }
  return { discoverModels: routeMocks.discoverModels, DiscoveryError, allowsUnlistedModelReferences: (provider: string) => provider === 'claude-code' };
});

vi.mock('../../../../src/agents/models/providers/codex-proxy.js', async (importOriginal) => ({
  CodexProxyError: (await importOriginal<typeof import('../../../../src/agents/models/providers/codex-proxy.js')>()).CodexProxyError,
  codexProxyManager: routeMocks.proxy,
  ensureCodexProxy: routeMocks.ensureCodexProxy,
}));

import configRoutes from '../../../../src/web/routes/config.js';
import { requireLoopbackRequest } from '../../../../src/web/loopback.js';
import { config, loadVoxConfig, refreshConfig } from '../../../../src/agents/config/load.js';
import { defaultConfig } from '../../../../src/agents/config/defaults.js';
import * as envFile from '../../../../src/agents/config/env.js';
import { providerCredentials } from '../../../../src/types/constants.js';

const app = express();
app.use('/api', requireLoopbackRequest);
app.use(express.json());
app.use('/api/config', configRoutes);

const originalLlms = structuredClone(config.llms);
const missingEnvPath = join(tmpdir(), 'vd-config-routes-missing', '.env');

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(envFile, 'getEnvFilePath').mockReturnValue(missingEnvPath);
  (loadVoxConfig as Mock).mockReturnValue({ llms: { default: defaultConfig.llms.default } });
  routeMocks.discoverModels.mockReset();
  routeMocks.ensureCodexProxy.mockReset().mockResolvedValue(undefined);
  routeMocks.proxy.state = 'stopped';
  routeMocks.proxy.loginPrompt = undefined;
  for (const { required, optional = [] } of Object.values(providerCredentials)) {
    for (const key of [...required, ...optional]) vi.stubEnv(key, '');
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  config.llms = structuredClone(originalLlms);
});

describe('config routes', () => {
  describe('loopback guard', () => {
    const blockedRequests = [
      ['a foreign origin', '127.0.0.1:3000', 'https://attacker.test'],
      ['a malformed origin', '127.0.0.1:3000', 'not an origin'],
      ['a DNS-rebinding host without Origin', 'portal.test:3000', undefined],
      ['a DNS-rebinding host with its own origin', 'portal.test:3000', 'http://portal.test:3000'],
    ] as const;

    it.each(blockedRequests)('should reject %s before writing config or exposing secrets', async (_label, host, origin) => {
      const readFile = vi.spyOn(fs, 'readFile').mockResolvedValue('OPENAI_API_KEY=sk-test');
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
      routeMocks.proxy.loginPrompt = { verificationUrl: 'https://auth.openai.com/device', userCode: 'SECRET-CODE' };

      const call = request(app).post('/api/config').set('Host', host);
      if (origin !== undefined) call.set('Origin', origin);
      const res = await call.send({ apiKeys: { OPENAI_API_KEY: 'new-key' }, config: { agent: { name: 'changed' } } });

      expect(res.status).toBe(403);
      expect(res.body).toEqual({ error: 'This request is not allowed to access the local service.' });
      expect(readFile).not.toHaveBeenCalled();
      expect(writeFile).not.toHaveBeenCalled();
      expect(res.text).not.toContain('sk-test');
      expect(res.text).not.toContain('new-key');
      expect(res.text).not.toContain('SECRET-CODE');
    });
  });

  it('leaves the working directory .env unread and unchanged in a test', async () => {
    vi.restoreAllMocks();
    const cwd = process.cwd();
    const marker = 'VD_TEST_ENV_ROUTE_MARKER';
    const file = `${marker}=disposable\n`;
    const envDir = await fs.mkdtemp(join(tmpdir(), 'vox-config-route-'));
    try {
      vi.stubEnv(marker, undefined);
      await fs.writeFile(join(envDir, '.env'), file);
      process.chdir(envDir);

      const readFile = vi.spyOn(fs, 'readFile');
      const result = await request(app).get('/api/config').expect(200);
      expect(result.body.apiKeys).toEqual({});
      await request(app).post('/api/config').send({ apiKeys: { OPENAI_API_KEY: 'test-key' } }).expect(200);
      expect(process.env[marker]).toBeUndefined();
      expect(readFile).not.toHaveBeenCalled();
      expect(await fs.readFile('.env', 'utf8')).toBe(file);
    } finally {
      process.chdir(cwd);
      await fs.rm(envDir, { recursive: true, force: true });
    }
  });

  describe('GET /api/config', () => {
    it('should return the merged config and parsed .env keys to a cross-port loopback origin', async () => {
      (loadVoxConfig as Mock).mockReturnValue({ agent: { name: 'vox' } });
      vi.spyOn(fs, 'readFile').mockResolvedValue('OPENAI_API_KEY=sk-test\nFOO=bar');

      const res = await request(app)
        .get('/api/config')
        .set('Host', '127.0.0.1:3000')
        .set('Origin', 'http://localhost:5173');

      expect(res.status).toBe(200);
      expect(res.body.config).toEqual({ agent: { name: 'vox' } });
      expect(res.body.apiKeys).toEqual({ OPENAI_API_KEY: 'sk-test', FOO: 'bar' });
    });

    it('still returns 200 with empty apiKeys when .env is missing', async () => {
      (loadVoxConfig as Mock).mockReturnValue({ agent: { name: 'vox' } });
      vi.spyOn(fs, 'readFile').mockRejectedValue(new Error('ENOENT'));

      const res = await request(app).get('/api/config');

      expect(res.status).toBe(200);
      expect(res.body.apiKeys).toEqual({});
    });

    it('returns 500 when the config cannot be loaded', async () => {
      (loadVoxConfig as Mock).mockImplementation(() => {
        throw new Error('parse error');
      });

      const res = await request(app).get('/api/config');

      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('GET /api/config/check', () => {
    it('reports unconfigured when no required credential or changed default is present', async () => {
      const res = await request(app).get('/api/config/check');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ configured: false });
    });

    it('requires a local server for the shipped default, or a changed default', async () => {
      vi.stubEnv('OPENAI_API_KEY', 'configured-key');
      await expect(request(app).get('/api/config/check')).resolves.toMatchObject({ body: { configured: false } });
      vi.stubEnv('OPENAI_COMPATIBLE_URL', 'http://localhost:1234/v1');
      await expect(request(app).get('/api/config/check')).resolves.toMatchObject({ body: { configured: true } });

      vi.stubEnv('OPENAI_COMPATIBLE_URL', '');
      (loadVoxConfig as Mock).mockReturnValue({ llms: { default: 'openai-compatible/MiniMax-M3' } });
      await expect(request(app).get('/api/config/check')).resolves.toMatchObject({ body: { configured: true } });
    });
  });

  describe('GET /api/config/check with a Main AI', () => {
    /** Choose a Main AI, in the file and in the running process. */
    function choose(model: string, llms: object = {}): void {
      config.llms = { default: model, ...llms };
      (loadVoxConfig as Mock).mockReturnValue({ llms: config.llms });
    }

    /** Choose a Main AI and give its test an outcome, then ask for the check. */
    async function check(model: string, outcome: { models?: string[]; fails?: [kind: string, message: string, cause?: Error] }, llms: object = {}) {
      const { DiscoveryError } = await import('../../../../src/agents/models/discovery.js');
      choose(model, llms);
      if (outcome.fails) routeMocks.discoverModels.mockRejectedValue(new DiscoveryError(outcome.fails[0] as never, 400, outcome.fails[1], { cause: outcome.fails[2] }));
      else routeMocks.discoverModels.mockResolvedValue((outcome.models ?? []).map((id) => ({ id, name: id.slice(id.indexOf('/') + 1) })));
      return (await request(app).get('/api/config/check').expect(200)).body;
    }

    it('reports no problem when the service still offers the model', async () => {
      expect(await check('openai/gpt-test', { models: ['openai/gpt-test'] })).toEqual({ configured: true });
    });

    it.each(['auth', 'missing-credential', 'network'])('says why the service cannot be used: %s', async (kind) => {
      expect(await check('openai/gpt-test', { fails: [kind, 'It said no.'] })).toEqual({ configured: true, problem: 'It said no.' });
    });

    it('does not hold a game back when the service only has a bad moment', async () => {
      expect(await check('openai/gpt-test', { fails: ['provider', 'Try later.'] })).toEqual({ configured: true });
    });

    it('names a model that is gone, also when the wizard saved its definition', async () => {
      const saved = { 'openai/gpt-old': { provider: 'openai', name: 'gpt-old' } };
      for (const llms of [{}, saved]) {
        expect((await check('openai/gpt-old', { models: ['openai/gpt-test'] }, llms)).problem).toContain('openai/gpt-old');
      }
    });

    it.each([
      ['anthropic/claude-test', 'anthropic/claude-test-20260101'],
      ['anthropic/claude-test-latest', 'anthropic/claude-test-20260101'],
      ['openrouter/maker/model:nitro', 'openrouter/maker/model'],
    ])('accepts another name for a listed model: %s', async (model, listed) => {
      expect(await check(model, { models: [listed] })).toEqual({ configured: true });
    });

    it.each([[false, true], [true, false]])('tells a Codex proxy that cannot start from one that may later: retryable %s', async (retryable, refused) => {
      const { CodexProxyError } = await import('../../../../src/agents/models/providers/codex-proxy.js');
      const { problem } = await check('codex/gpt-test', { fails: ['provider', 'No proxy.', new CodexProxyError('The command is missing.', retryable)] });
      expect(problem).toBe(refused ? 'The command is missing.' : undefined);
    });

    it('does not compare a Vertex AI model with the list of another service', async () => {
      vi.stubEnv('GOOGLE_GENAI_USE_VERTEXAI', 'true');
      expect(await check('google/gemini-own', { models: ['google/gemini-test'] })).toEqual({ configured: true });
    });

    it('accepts a model that can work without being listed', async () => {
      const own = { 'openai-compatible/own': { provider: 'openai-compatible', name: 'own' } };
      expect(await check('openai-compatible/own', { models: ['openai-compatible/other'] }, own)).toEqual({ configured: true });
      expect(await check('claude-code/own', { models: ['claude-code/other'] })).toEqual({ configured: true });
    });

    it('reports a Codex sign-in that waits for the player, and otherwise does not wait for a slow service', async () => {
      choose('codex/gpt-test');
      routeMocks.discoverModels.mockReturnValue(new Promise(() => undefined));
      // Only the test's own time limit is skipped.
      const setTimer = globalThis.setTimeout;
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, delay?: number) => setTimer(run, delay === 5_000 ? 0 : delay)) as typeof setTimeout);
      expect((await request(app).get('/api/config/check')).body).toEqual({ configured: true });
      routeMocks.proxy.loginPrompt = { verificationUrl: 'https://auth.openai.com/device', userCode: 'CODE' };
      expect((await request(app).get('/api/config/check')).body.problem).toBeTruthy();
    });
  });

  describe('POST /api/config/models', () => {
    it('returns discovered models using request credentials', async () => {
      routeMocks.discoverModels.mockResolvedValue([{ id: 'openai/gpt-test', name: 'gpt-test' }]);

      const res = await request(app).post('/api/config/models').send({
        provider: 'openai', credentials: { OPENAI_API_KEY: 'request-key' },
      });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ provider: 'openai', models: [{ id: 'openai/gpt-test', name: 'gpt-test' }] });
      expect(routeMocks.discoverModels).toHaveBeenCalledWith('openai', { OPENAI_API_KEY: 'request-key' });
    });

    it('returns server-selected tier recommendations only when the catalog matches a rule', async () => {
      routeMocks.discoverModels.mockResolvedValue([
        { id: 'codex/gpt-5.6-terra', name: 'gpt-5.6-terra' },
        { id: 'codex/gpt-5.6-luna', name: 'gpt-5.6-luna' },
      ]);

      const matched = await request(app).post('/api/config/models').send({ provider: 'codex' });

      expect(matched.status).toBe(200);
      expect(matched.body).toMatchObject({
        provider: 'codex',
        recommendedTiers: { default: 'codex/gpt-5.6-terra', small: 'codex/gpt-5.6-luna' },
      });

      routeMocks.discoverModels.mockResolvedValue([{ id: 'openai/gpt-test', name: 'gpt-test' }]);
      const unmatched = await request(app).post('/api/config/models').send({ provider: 'openai' });

      expect(unmatched.status).toBe(200);
      expect(unmatched.body).not.toHaveProperty('recommendedTiers');
    });

    it('returns classified discovery failures', async () => {
      const { DiscoveryError } = await import('../../../../src/agents/models/discovery.js');
      routeMocks.discoverModels.mockRejectedValue(new DiscoveryError('missing-credential', 400, 'OpenAI requires OPENAI_API_KEY.'));

      const res = await request(app).post('/api/config/models').send({ provider: 'openai' });

      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'OpenAI requires OPENAI_API_KEY.', kind: 'missing-credential' });
    });

    it('rejects malformed discovery requests before contacting a provider', async () => {
      const res = await request(app).post('/api/config/models').send({ credentials: { OPENAI_API_KEY: 12 } });

      expect(res.status).toBe(400);
      expect(res.body.kind).toBe('unsupported');
      expect(routeMocks.discoverModels).not.toHaveBeenCalled();
    });
  });

  describe('GET /api/config/models', () => {
    it('skips unchanged built-in model definitions without their credentials', async () => {
      config.llms = structuredClone(defaultConfig.llms);
      routeMocks.discoverModels.mockResolvedValue([]);

      const res = await request(app).get('/api/config/models');

      expect(res.status).toBe(200);
      expect(routeMocks.discoverModels).not.toHaveBeenCalled();
      expect(res.body.failures).toEqual([]);
    });

    it.each(['codex', 'claude-code', 'aws'])('discovers a user-added no-key %s provider', async (provider) => {
      config.llms = {
        ...structuredClone(defaultConfig.llms),
        [`${provider}/custom`]: { provider, name: 'custom' },
      };
      routeMocks.discoverModels.mockResolvedValue([
        { id: `${provider}/custom`, provider, name: 'custom' },
      ]);

      const res = await request(app).get('/api/config/models');

      expect(res.status).toBe(200);
      expect(routeMocks.discoverModels).toHaveBeenCalledTimes(1);
      expect(routeMocks.discoverModels).toHaveBeenCalledWith(provider, {});
    });

    it('discovers a provider named by a provider-qualified global alias', async () => {
      config.llms = { default: 'codex/gpt-main' };
      routeMocks.discoverModels.mockResolvedValue([
        { id: 'codex/gpt-main', provider: 'codex', name: 'gpt-main' },
      ]);

      const res = await request(app).get('/api/config/models');

      expect(res.status).toBe(200);
      expect(routeMocks.discoverModels).toHaveBeenCalledWith('codex', {});
      expect(res.body.models).toEqual([{ id: 'codex/gpt-main', provider: 'codex', name: 'gpt-main' }]);
    });

    it('names the model LLM leaders use when they have their own in the settings', async () => {
      config.llms = {
        default: 'openai/gpt-main', 'simple-strategist': 'openai/gpt-leader',
        'openai/gpt-main': { provider: 'openai', name: 'gpt-main' }, 'openai/gpt-leader': { provider: 'openai', name: 'gpt-leader' },
      };
      routeMocks.discoverModels.mockResolvedValue([]);
      expect((await request(app).get('/api/config/models')).body.defaultModel.id).toBe('openai/gpt-leader');
    });

    it('merges configured provider catalogs and retains failures from other providers', async () => {
      config.llms = {
        default: 'openai/gpt-main',
        'openai/gpt-main': { provider: 'openai', name: 'gpt-main' },
        'openrouter/backup': { provider: 'openrouter', name: 'backup' },
        'codex/extra': { provider: 'codex', name: 'extra' },
      };
      vi.stubEnv('OPENAI_API_KEY', 'configured-key');
      routeMocks.discoverModels.mockImplementation(async (provider) => {
        if (provider === 'openai') {
          return [{ id: 'openai/gpt-main', provider: 'openai', name: 'gpt-main' }];
        }
        if (provider === 'codex') {
          return [{ id: 'codex/extra', provider: 'codex', name: 'extra' }];
        }
        throw new Error('catalog unavailable');
      });

      const res = await request(app).get('/api/config/models');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        defaultModel: { id: 'openai/gpt-main', provider: 'openai', name: 'gpt-main' },
        models: [
          { id: 'openai/gpt-main', provider: 'openai', name: 'gpt-main' },
          { id: 'codex/extra', provider: 'codex', name: 'extra' },
        ],
        failures: ['openrouter: catalog unavailable'],
      });
      expect(routeMocks.discoverModels).toHaveBeenCalledWith('openai', {});
      expect(routeMocks.discoverModels).toHaveBeenCalledWith('openrouter', {});
      expect(routeMocks.discoverModels).toHaveBeenCalledWith('codex', {});
    });

    it('falls back to literal non-embedding definitions when every catalog lookup fails', async () => {
      config.llms = {
        default: 'openai/gpt-main',
        'openai/gpt-main': { provider: 'openai', name: 'gpt-main' },
        'openai/embedder': { provider: 'openai', name: 'embedder', options: { embeddingSize: 1536 } },
        mainAlias: 'openai/gpt-main',
      };
      routeMocks.discoverModels.mockRejectedValue(new Error('offline'));

      const res = await request(app).get('/api/config/models');

      expect(res.status).toBe(200);
      expect(res.body.models).toEqual([{ id: 'openai/gpt-main', provider: 'openai', name: 'gpt-main' }]);
      expect(res.body.failures).toEqual(['openai: offline']);
      expect(res.body.models).not.toContainEqual(expect.objectContaining({ name: 'embedder' }));
    });

    it.each([
      { catalog: 'succeeds', failures: [] },
      { catalog: 'fails', failures: ['openai: offline'] },
    ])('should exclude evaluation-only providers when the catalog $catalog', async ({ catalog, failures }) => {
      config.llms = {
        default: 'openai/gpt-main',
        'openai/gpt-main': { provider: 'openai', name: 'gpt-main' },
        'typesafe/jev-latest': { provider: 'typesafe', name: 'jev-latest' },
        ...(catalog === 'succeeds' ? { evaluator: 'typesafe/jev-latest' } : {}),
      };
      vi.stubEnv('TYPESAFE_AI_API_KEY', 'configured-key');
      if (catalog === 'succeeds') {
        routeMocks.discoverModels.mockResolvedValue([
          { id: 'openai/gpt-main', provider: 'openai', name: 'gpt-main' },
        ]);
      } else {
        routeMocks.discoverModels.mockRejectedValue(new Error('offline'));
      }

      const res = await request(app).get('/api/config/models');

      expect(res.status).toBe(200);
      expect(routeMocks.discoverModels).toHaveBeenCalledWith('openai', {});
      expect(routeMocks.discoverModels).not.toHaveBeenCalledWith('typesafe', expect.anything());
      expect(res.body.models).toEqual([{ id: 'openai/gpt-main', provider: 'openai', name: 'gpt-main' }]);
      expect(res.body.failures).toEqual(failures);
      expect(JSON.stringify(res.body)).not.toContain('typesafe');
    });
  });

  describe('Codex setup routes', () => {
    it('should return the current state while Codex login is still pending', async () => {
      routeMocks.proxy.state = 'starting';
      routeMocks.ensureCodexProxy.mockReturnValue(new Promise(() => {}));

      const res = await request(app).post('/api/config/codex/login').timeout(2000);

      expect(res.status).toBe(202);
      expect(res.body).toEqual({ state: 'starting' });
      expect(routeMocks.ensureCodexProxy).toHaveBeenCalledOnce();
    });

    it('reports the temporary login prompt and latest startup error', async () => {
      routeMocks.proxy.state = 'starting';
      routeMocks.proxy.loginPrompt = { verificationUrl: 'https://auth.openai.com/device', userCode: 'ABCD-1234' };
      routeMocks.ensureCodexProxy.mockRejectedValue(new Error('Login unavailable'));
      await request(app).post('/api/config/codex/login');
      await new Promise((resolve) => setImmediate(resolve));

      const res = await request(app).get('/api/config/codex/status');
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({
        state: 'starting',
        login: { verificationUrl: 'https://auth.openai.com/device', userCode: 'ABCD-1234' },
        error: 'Login unavailable',
      });
    });
  });

  describe('POST /api/config', () => {
    it('writes the config diff and refreshes when config is provided', async () => {
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined as never);

      const res = await request(app)
        .post('/api/config')
        .send({ config: { agent: { name: 'changed' }, llms: {} } });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true });
      expect(writeFile).toHaveBeenCalled();
      const [target, contents] = writeFile.mock.calls[0]!;
      expect(String(target)).toContain('config.json');
      expect(JSON.parse(String(contents))).toMatchObject({ agent: { name: 'changed' } });
      expect(refreshConfig).toHaveBeenCalled();
    });

    it('merges and writes .env keys when apiKeys are provided', async () => {
      vi.spyOn(fs, 'readFile').mockResolvedValue('EXISTING=old' as never);
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined as never);

      const res = await request(app)
        .post('/api/config')
        .send({ apiKeys: { NEW_KEY: 'value' } });

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true });
      const envWrite = writeFile.mock.calls.find(([p]) => String(p).endsWith('.env'));
      expect(envWrite).toBeDefined();
      const written = String(envWrite![1]);
      expect(written).toContain('EXISTING=old');
      expect(written).toContain('NEW_KEY=value');
    });

    /** Points the routes at a real .env file holding the given content, for round trips. */
    async function withEnvFile(content: string, run: (envPath: string) => Promise<void>): Promise<void> {
      const envDir = await fs.mkdtemp(join(tmpdir(), 'vox-config-env-'));
      const envPath = join(envDir, '.env');
      try {
        await fs.writeFile(envPath, content);
        vi.mocked(envFile.getEnvFilePath).mockReturnValue(envPath);
        await run(envPath);
      } finally {
        await fs.rm(envDir, { recursive: true, force: true });
      }
    }

    it.each([
      ['a double quote', 'pa"ss'],
      ['multiple lines with backslashes', 'C:\\games\\civ\nsecond \\ line'],
      ['a #', 'ab#cd'],
      ['literal \\n text', 'a\\nb'],
      ['surrounding quotes', '"quoted"'],
      ['a leading quote', '"unclosed\\n'],
      ['outer spaces', '  padded  '],
      ['every quote style', 'a\'b"c`d'],
      ['a carriage return', 'one\r\ntwo'],
      ['a trailing backslash', 'C:\\dir\\'],
      ['a # and a trailing backslash', 'C:\\Games\\#1\\'],
      ['nothing', ''],
    ])('keeps a value with %s unchanged across repeated saves', async (_label, value) => {
      const keys = ['VD_TEST_ENV_VALUE', 'VD_TEST_ENV_KEPT', 'VD_TEST_ENV_LATER'];
      for (const key of keys) vi.stubEnv(key, undefined);
      const expected = { VD_TEST_ENV_KEPT: 'kept#value', VD_TEST_ENV_VALUE: value, VD_TEST_ENV_LATER: 'it\'s "later"' };

      await withEnvFile(`VD_TEST_ENV_KEPT='kept#value'\n`, async () => {
        await request(app).post('/api/config')
          .send({ apiKeys: { VD_TEST_ENV_VALUE: value, VD_TEST_ENV_LATER: expected.VD_TEST_ENV_LATER } })
          .expect(200);
        const first = await request(app).get('/api/config').expect(200);
        expect(first.body.apiKeys).toEqual(expected);
        expect(process.env.VD_TEST_ENV_VALUE).toBe(value);

        await request(app).post('/api/config').send({ apiKeys: first.body.apiKeys }).expect(200);
        await request(app).post('/api/config').send({ apiKeys: {} }).expect(200);
        const second = await request(app).get('/api/config').expect(200);
        expect(second.body.apiKeys).toEqual(expected);
      });
    });

    it('keeps a quoted directory ending in a backslash on the last line through saves of another key', async () => {
      const directory = 'C:\\Games\\#1\\';
      vi.stubEnv('VD_TEST_ENV_KEPT', undefined);
      vi.stubEnv('VD_TEST_ENV_VALUE', undefined);

      await withEnvFile(`VD_TEST_ENV_KEPT=old\nVD_TEST_ENV_VALUE='${directory}'\n`, async () => {
        for (const kept of ['first', 'second']) {
          await request(app).post('/api/config').send({ apiKeys: { VD_TEST_ENV_KEPT: kept } }).expect(200);
          const saved = await request(app).get('/api/config').expect(200);
          expect(saved.body.apiKeys).toEqual({ VD_TEST_ENV_KEPT: kept, VD_TEST_ENV_VALUE: directory });
        }
      });
    });

    it('rejects a value .env cannot hold, naming its key and leaving both files alone', async () => {
      const original = 'VD_TEST_ENV_KEPT=kept\n';
      await withEnvFile(original, async (envPath) => {
        const res = await request(app).post('/api/config')
          .send({ apiKeys: { VD_TEST_ENV_VALUE: 'secret\'"`#' }, config: { agent: { name: 'changed' }, llms: {} } });

        expect(res.status).toBe(400);
        expect(res.body.error).toContain('VD_TEST_ENV_VALUE');
        expect(res.body.error).not.toContain('secret');
        expect(await fs.readFile(envPath, 'utf-8')).toBe(original);
        expect(refreshConfig).not.toHaveBeenCalled();
      });
    });

    it('returns 500 when writing fails', async () => {
      vi.spyOn(fs, 'writeFile').mockRejectedValue(new Error('EACCES'));

      const res = await request(app)
        .post('/api/config')
        .send({ config: { agent: { name: 'x' }, llms: {} } });

      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
    });

    it('rejects an invalid prompts folder with its reason before writing anything', async () => {
      const writeFile = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined as never);

      const res = await request(app)
        .post('/api/config')
        .send({ apiKeys: { OPENAI_API_KEY: 'new-key' }, config: { agent: { name: 'changed' }, llms: {}, prompts: 'no-such-prompt-folder' } });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('no-such-prompt-folder');
      expect(writeFile).not.toHaveBeenCalled();
      expect(refreshConfig).not.toHaveBeenCalled();
    });

    it('preserves existing keys when the environment file cannot be read', async () => {
      vi.spyOn(fs, 'readFile').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
      const write = vi.spyOn(fs, 'writeFile').mockResolvedValue(undefined);
      await request(app).post('/api/config').send({ apiKeys: { OPENAI_API_KEY: 'new-key' } }).expect(500);
      expect(write).not.toHaveBeenCalled();
    });

    it('reports a partial save when the environment was written before config.json failed', async () => {
      vi.spyOn(fs, 'writeFile').mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
      const res = await request(app).post('/api/config')
        .send({ apiKeys: { OPENAI_API_KEY: 'new-key' }, config: { llms: {} } }).expect(500);
      expect(res.body.error).toContain('connection details were saved');
      expect(res.text).not.toContain('new-key');
    });

    it('does not write config.json or refresh when the .env write fails', async () => {
      const writeFile = vi.spyOn(fs, 'writeFile').mockRejectedValue(new Error('EACCES'));

      const res = await request(app)
        .post('/api/config')
        .send({ apiKeys: { OPENAI_API_KEY: 'new-key' }, config: { agent: { name: 'changed' }, llms: {} } });

      expect(res.status).toBe(500);
      expect(writeFile).toHaveBeenCalledTimes(1);
      expect(String(writeFile.mock.calls[0]![0])).toContain('.env');
      expect(refreshConfig).not.toHaveBeenCalled();
    });
  });
});
