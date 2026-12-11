import { channel } from 'node:diagnostics_channel';
import { expect, it, vi } from 'vitest';
import { startUnownedHttpFixture } from '../../../../scripts/tests/unowned-http-fixture.mjs';

it('blocks the startup resume request and health checks to an unowned bridge', async () => {
  const fixture = await startUnownedHttpFixture();
  vi.stubEnv('BRIDGE_SERVICE_URL', fixture.url);
  const requestErrors = channel('undici:request:error');
  const failures: unknown[] = [];
  /** Capture the socket rejection that reached the real Undici request. */
  const recordFailure = (message: unknown) => failures.push(message);
  requestErrors.subscribe(recordFailure);
  try {
    const { BridgeManager } = await import('../../../src/bridge/manager.js');
    const manager = new BridgeManager();
    try {
      await expect(manager.checkHealth()).rejects.toMatchObject({
        details: { originalError: { cause: { code: 'ERR_TEST_UNOWNED_ENDPOINT' } } },
      });
      await vi.waitFor(() => expect(failures).toContainEqual(expect.objectContaining({
        request: expect.objectContaining({ method: 'POST', path: '/external/resume' }),
        error: expect.objectContaining({ code: 'ERR_TEST_UNOWNED_ENDPOINT' }),
      })));
      expect(await fixture.connections()).toBe(0);
    } finally {
      await manager.shutdown();
    }
  } finally {
    requestErrors.unsubscribe(recordFailure);
    vi.unstubAllEnvs();
    await fixture.close();
  }
});
