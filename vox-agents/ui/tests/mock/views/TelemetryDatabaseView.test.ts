import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import TelemetryDatabaseView from '@/views/TelemetryDatabaseView.vue';
import StrategistTurnDialog from '@/components/telemetry/strategist/StrategistTurnDialog.vue';
import TurnViewButton from '@/components/telemetry/strategist/TurnViewButton.vue';
import { api } from '@/api/client';
import type { Span } from '@/utils/types';
import { deferred } from '../../helpers/async.js';
import { ToolbarStub } from '../../helpers/stubs.js';

const { toastAdd } = vi.hoisted(() => ({ toastAdd: vi.fn() }));

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { filename: 'game.db' } }),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }));

vi.mock('@/api/client', () => ({
  api: { getDatabaseTraces: vi.fn(), getTraceSpans: vi.fn() },
}));

/** Build a strategist turn trace for rendering and request selection. */
function createTrace(traceId: string, spanId: string, name = 'strategist.turn.1'): Span {
  return {
    contextId: 'context', turn: 1, traceId, spanId, parentSpanId: null,
    name, startTime: 1, endTime: 2, durationMs: 1,
    attributes: {}, statusCode: 0, statusMessage: null,
  };
}

/** Mount the database view with its child components stubbed. */
function mountView() {
  return mount(TelemetryDatabaseView, {
    shallow: true,
    global: { directives: { tooltip: () => {} }, stubs: { Toolbar: ToolbarStub } },
  });
}

describe('TelemetryDatabaseView turn requests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(api.getDatabaseTraces).mockResolvedValue({ traces: [createTrace('older', 'old-root'), createTrace('latest', 'latest-root')] });
  });

  it('should keep the latest selected turn through stale successes and errors', async () => {
    const firstOlder = deferred<{ spans: Span[] }>();
    const firstLatest = deferred<{ spans: Span[] }>();
    const nextOlder = deferred<{ spans: Span[] }>();
    const nextLatest = deferred<{ spans: Span[] }>();
    vi.mocked(api.getTraceSpans)
      .mockReturnValueOnce(firstOlder.promise).mockReturnValueOnce(firstLatest.promise)
      .mockReturnValueOnce(nextOlder.promise).mockReturnValueOnce(nextLatest.promise);
    const wrapper = mountView();
    await flushPromises();
    const [olderTrace, latestTrace] = [createTrace('older', 'old-root'), createTrace('latest', 'latest-root')];

    let buttons = wrapper.findAllComponents(TurnViewButton);
    await buttons[0]!.trigger('click');
    await buttons[1]!.trigger('click');
    firstLatest.resolve({ spans: [latestTrace] });
    await flushPromises();
    firstOlder.resolve({ spans: [olderTrace] });
    await flushPromises();
    expect(wrapper.findComponent(StrategistTurnDialog).props('root')).toMatchObject({ traceId: 'latest' });

    buttons = wrapper.findAllComponents(TurnViewButton);
    await buttons[0]!.trigger('click');
    await buttons[1]!.trigger('click');
    nextOlder.reject(new Error('stale failure'));
    await flushPromises();
    expect(toastAdd).not.toHaveBeenCalled();
    expect(buttons[1]!.props('loading')).toBe(true);

    const retriedLatest = { ...latestTrace, name: 'strategist.turn.2' };
    nextLatest.resolve({ spans: [retriedLatest] });
    await flushPromises();
    expect(buttons[1]!.props('loading')).toBe(false);
    expect(wrapper.findComponent(StrategistTurnDialog).props('root')).toMatchObject({ traceId: 'latest', name: 'strategist.turn.2' });
    wrapper.unmount();
  });

  it('should show traces completed since the database was opened after Refresh', async () => {
    vi.mocked(api.getDatabaseTraces).mockResolvedValueOnce({ traces: [] }).mockResolvedValueOnce({ traces: [{
      ...createTrace('request', 'writer-root'), name: 'agent.newspaper-writer', turn: null,
    }] });
    const wrapper = mountView();
    await flushPromises();
    expect(wrapper.text()).toContain('No traces found');
    await wrapper.get('[aria-label="Refresh traces"]').trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('agent.newspaper-writer');
    wrapper.unmount();
  });

  it('should append older pages and return Refresh to the first page', async () => {
    const initialPage = Array.from({ length: 1000 }, (_, index) =>
      createTrace(`initial-${index}`, `initial-root-${index}`, index ? `turn-${index}` : 'agent.initial-kept'));
    const olderPage = [createTrace('older-1', 'older-root-1', 'agent.older-added'), createTrace('older-2', 'older-root-2', 'turn-older')];
    vi.mocked(api.getDatabaseTraces)
      .mockResolvedValueOnce({ traces: initialPage })
      .mockResolvedValueOnce({ traces: olderPage })
      .mockResolvedValueOnce({ traces: initialPage });
    const wrapper = mountView();
    await flushPromises();
    expect(wrapper.text()).toContain('agent.initial-kept');

    const loadOlder = wrapper.findAll('button-stub').find(button => button.attributes('label') === 'Load older traces')!;
    await loadOlder.trigger('click');
    await flushPromises();
    expect(api.getDatabaseTraces).toHaveBeenLastCalledWith('game.db', expect.any(Number), 1000);

    wrapper.findComponent({ name: 'InputText' }).vm.$emit('update:modelValue', 'agent.');
    await flushPromises();
    expect(wrapper.text()).toContain('agent.initial-kept');
    expect(wrapper.text()).toContain('agent.older-added');

    await wrapper.get('[aria-label="Refresh traces"]').trigger('click');
    await flushPromises();
    expect(api.getDatabaseTraces).toHaveBeenLastCalledWith('game.db', expect.any(Number), 0);
    expect(wrapper.text()).toContain('agent.initial-kept');
    expect(wrapper.text()).not.toContain('agent.older-added');
    wrapper.unmount();
  });
});
