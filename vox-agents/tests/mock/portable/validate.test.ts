import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { validatePackage, validateRuntime } from '../../../src/portable/validate.js';

it('tells the owner to re-export when the copied folder is incomplete', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vd empty '));
  try {
    const problems = await validatePackage(root);
    expect(problems.length).toBeGreaterThan(5);
    expect(problems.map(entry => entry.problem).join('\n')).toMatch(/VP64Server\.exe[\s\S]*Communitu_79a\.lua/);
    expect(new Set(problems.map(entry => entry.fix))).toEqual(new Set([expect.stringMatching(/npm run package:linux/)]));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('loads the native and patched modules that setup installs', async () => {
  expect(await validateRuntime()).toEqual([]);
});
