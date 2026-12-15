import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { api } from '@/api/client';
import { healthStatus, startHealthPolling } from '@/stores/health';
import type { HealthStatus } from '@/utils/types';

afterEach(() => {
  healthStatus.value = null;
});

describe('health polling', () => {
  it('shows a failed poll as disconnected', async () => {
    const connected = { status: 'ok' } as unknown as HealthStatus;
    vi.spyOn(api, 'getHealth')
      .mockResolvedValueOnce(connected)
      .mockRejectedValueOnce(new Error('offline'));

    const release = startHealthPolling();
    await flushPromises();
    expect(healthStatus.value).toEqual(connected);

    await vi.advanceTimersToNextTimerAsync();
    expect(healthStatus.value).toBeNull();

    release();
  });
});
