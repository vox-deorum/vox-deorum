import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { spawnMockArchivist } from '../../../helpers/mock-archivist.js';

const marker = 'VD_TEST_ENV_CONFIG_MARKER';
let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'vox-env-config-'));
  vi.stubEnv(marker, undefined);
  await writeFile(join(directory, '.env'), `${marker}=disposable\n`);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it('skips the working directory .env during setup, imports and refresh', async () => {
  const cwd = process.cwd();
  process.chdir(directory);
  try {
    vi.resetModules();
    await import('../../../setup.js');
    expect(process.env[marker]).toBeUndefined();
    await import('../../../../src/agents/models/models.js');
    await import('../../../../src/instrumentation.js');
    const { refreshConfig } = await import('../../../../src/agents/config/load.js');
    refreshConfig();
    expect(process.env[marker]).toBeUndefined();

    // Confirm the fixture is visible to a normal runtime.
    vi.stubEnv('VD_SKIP_ENV_FILE', undefined);
    refreshConfig();
    expect(process.env[marker]).toBe('disposable');
  } finally {
    process.chdir(cwd);
  }
}, 45_000);

it('passes the guard to source CLI children even with NODE_ENV=production', async () => {
  const script = join(directory, 'cli.mts');
  const configModule = new URL('../../../../src/agents/config/load.ts', import.meta.url);
  await writeFile(script, `import ${JSON.stringify(configModule.href)};\n`
    + `process.stdout.write(JSON.stringify(process.env[${JSON.stringify(marker)}] ?? null));\n`);
  const child = spawnMockArchivist(script, [], {
    cwd: directory,
    env: { ...process.env, NODE_ENV: 'production', LOG_LEVEL: 'error' },
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  let output = '';
  let errors = '';
  child.stdout!.setEncoding('utf8').on('data', chunk => { output += chunk; });
  child.stderr!.setEncoding('utf8').on('data', chunk => { errors += chunk; });
  const [code] = await once(child, 'close');
  expect(code, errors).toBe(0);
  expect(output).toBe('null');
}, 35_000);
