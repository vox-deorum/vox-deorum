import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getSessionStatus } = vi.hoisted(() => ({ getSessionStatus: vi.fn() }));

// The log store connects as soon as the Debug view module loads.
vi.mock('@/api/client', () => ({ api: { getSessionStatus, streamLogs: () => () => undefined } }));
// These views have their own named tests, so routing checks only the destination.
vi.mock('@/views/SessionView.vue', () => ({ default: { template: '<div />' } }));
vi.mock('@/views/WritingDeskView.vue', () => ({ default: { template: '<div />' } }));

import router from '@/router';
import ChatView from '@/views/ChatView.vue';
import DebugView from '@/views/DebugView.vue';
import NewspaperView from '@/views/NewspaperView.vue';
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

describe('newspaper addresses', () => {
  it.each(['/papers', '/papers/5', '/papers/5/live%2F5%2F120', '/papers/past/old', '/papers/past/old/5', '/papers/past/old/5/live%2F5%2F120'])(
    'opens %s in the one view that keeps what was shown', async path => expect(await viewAt(path)).toBe(NewspaperView),
  );
});

describe('root navigation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('opens the launch dialog from the root, but not over a running game or without the server', async () => {
    const openRoot = async () => {
      await router.push('/debug');
      await router.push('/');
      return destination();
    };

    getSessionStatus.mockResolvedValueOnce({ active: false });
    expect(await openRoot()).toEqual({ path: '/session?setup=launch', view: SessionView });
    getSessionStatus.mockResolvedValueOnce({ active: true });
    expect(await openRoot()).toEqual({ path: '/session', view: SessionView });
    getSessionStatus.mockRejectedValueOnce(new Error('offline'));
    expect(await openRoot()).toEqual({ path: '/session', view: SessionView });
  });
});
