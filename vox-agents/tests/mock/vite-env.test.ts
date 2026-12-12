import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveConfig } from 'vite';
import { expect, it, vi } from 'vitest';
import bridge from '../../../bridge-service/vitest.config.js';
import mcp from '../../../mcp-server/vitest.config.js';
import newspaper from '../../newspaper/vite.config.js';
import dashboard from '../../ui/vitest.config.js';
import agents from '../../vitest.config.js';

const marker = 'VITE_VD_TEST_ENV_MARKER';

it.each([
  ['Vox Agents', agents],
  ['dashboard', dashboard],
  ['Bridge Service', bridge],
  ['MCP Server', mcp],
  ['newspaper test build', newspaper],
] as const)('leaves .env unread in %s', async (_name, config) => {
  const root = await mkdtemp(join(tmpdir(), 'vox-vite-env-'));
  try {
    vi.stubEnv(marker, undefined);
    await writeFile(join(root, '.env'), `${marker}=disposable\n`);
    const options = { ...config, root, configFile: false } as const;
    const resolved = config === newspaper
      ? await resolveConfig(options, 'build', 'production')
      : await resolveConfig(options, 'serve', 'test');
    expect(resolved.env[marker]).toBeUndefined();
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
