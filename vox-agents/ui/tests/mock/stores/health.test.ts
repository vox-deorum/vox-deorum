import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { api } from '@/api/client';
import { healthStatus, startHealthPolling } from '@/stores/health';
import { logger } from '@/utils/logger';
import type { HealthStatus } from '@/utils/types';

afterEach(() => {
  vi.restoreAllMocks();
  healthStatus.value = null;
});

describe('health polling', () => {
  it('shows a failed poll as disconnected without logging', async () => {
    const connected = { status: 'ok' } as unknown as HealthStatus;
    const request = vi.spyOn(api, 'getHealth')
      .mockResolvedValueOnce(connected)
      .mockRejectedValueOnce(new Error('offline'));
    const errorLog = vi.spyOn(logger, 'error');
    const warnLog = vi.spyOn(logger, 'warn');
    const consoleError = vi.spyOn(console, 'error');

    const releaseFirst = startHealthPolling();
    await flushPromises();
    expect(healthStatus.value).toEqual(connected);

    const releaseSecond = startHealthPolling();
    await flushPromises();
    expect(request).toHaveBeenCalledTimes(2);
    expect(healthStatus.value).toBeNull();
    expect(errorLog).not.toHaveBeenCalled();
    expect(warnLog).not.toHaveBeenCalled();
    expect(consoleError).not.toHaveBeenCalled();

    releaseFirst();
    releaseSecond();
  });
});
