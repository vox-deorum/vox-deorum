import { beforeEach, describe, expect, it, vi } from 'vitest';

const { checkSetupStatus } = vi.hoisted(() => ({ checkSetupStatus: vi.fn() }));

// The log store connects as soon as the Debug view module loads.
vi.mock('@/api/client', () => ({ api: { checkSetupStatus, streamLogs: () => () => undefined } }));
// These views have their own named tests, so routing checks only the destination.
vi.mock('@/views/ConfigView.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/views/SessionView.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/views/WritingDeskView.vue', () => ({ default: { template: '<div />' } }));

import router from '@/router';
import ChatView from '@/views/ChatView.vue';
import ConfigView from '@/views/ConfigView.vue';
import DebugView from '@/views/DebugView.vue';
import SessionView from '@/views/SessionView.vue';
import WritingDeskView from '@/views/WritingDeskView.vue';

/** Return the path and view the router currently shows. */
function destination() {
  const matched = router.currentRoute.value.matched;
  return {
    path: router.currentRoute.value.fullPath,
    view: matched[matched.length - 1]?.components?.default,
  };
}

/** Visit a path and return the view the router renders there. */
async function viewAt(path: string) {
  await router.push(path);
  return destination().view;
}

describe('page routes', () => {
  it('opens the Debug, Writing Desk and Chat views at their supported paths', async () => {
    expect(await viewAt('/debug')).toBe(DebugView);
    expect(await viewAt('/debug/writing-desk')).toBe(WritingDeskView);
    expect(await viewAt('/chat')).toBe(ChatView);
  });
});

describe('root navigation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens guided setup, session control or the session fallback from the root', async () => {
    const openRoot = async () => {
      await router.push('/debug');
      await router.push('/');
      return destination();
    };

    checkSetupStatus.mockResolvedValueOnce({ configured: false });
    expect(await openRoot()).toEqual({ path: '/config?setup=1', view: ConfigView });
    checkSetupStatus.mockResolvedValueOnce({ configured: true });
    expect(await openRoot()).toEqual({ path: '/session', view: SessionView });
    checkSetupStatus.mockRejectedValueOnce(new Error('offline'));
    expect(await openRoot()).toEqual({ path: '/session', view: SessionView });
  });
});
