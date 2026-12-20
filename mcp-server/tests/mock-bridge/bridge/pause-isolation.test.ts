import { createRequire } from 'node:module';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'win32')('pauses and resumes through the spawned bridge using only its test mutex', async () => {
  const name = process.env.TEST_PAUSE_MUTEX_NAME!;
  expect(name).toMatch(/^vox-deorum-pause-test-/);
  const { isActive }: typeof import('windows-mutex-prebuilt') = createRequire(import.meta.url)('windows-mutex-prebuilt');
  const { bridgeManager } = await import('../../../src/server.js');
  expect((await bridgeManager.checkHealth()).dll_connected).toBe(true);
  expect(isActive(name)).toBe(false);
  try {
    expect(await bridgeManager.pauseGame()).toBe(true);
    expect(isActive(name)).toBe(true);
  } finally {
    expect(await bridgeManager.resumeGame()).toBe(true);
    expect(isActive(name)).toBe(false);
  }
});
