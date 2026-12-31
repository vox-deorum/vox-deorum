import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PlayersSummaryDialog from '@/components/session/PlayersSummaryDialog.vue';
import { api } from '@/api/client';

const stubs = {
  Dialog: {
    props: ['visible'],
    emits: ['update:visible', 'hide'],
    template: '<section><slot name="header" /><slot /></section>'
  },
  ProgressSpinner: { template: '<span />' }
};

beforeEach(() => {
  vi.useFakeTimers();
});

describe('PlayersSummaryDialog', () => {
  it('loads active telemetry sessions while visible and releases polling when closed', async () => {
    vi.spyOn(api, 'getPlayersSummary').mockResolvedValue({
      players: { '0': { Civilization: 'Rome', Leader: 'Augustus', IsMajor: true } },
      unmet: [],
      assignments: {}
    });
    const telemetryRequest = vi.spyOn(api, 'getTelemetrySessions').mockResolvedValue({
      sessions: [{ sessionId: 'telemetry-1', playerID: '0' }]
    });
    const wrapper = mount(PlayersSummaryDialog, {
      props: { visible: false },
      global: { stubs }
    });

    await wrapper.setProps({ visible: true });
    await flushPromises();
    expect(telemetryRequest).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.telemetry-link').exists()).toBe(true);

    await wrapper.setProps({ visible: false });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(telemetryRequest).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });

  describe('with a civilization the person has not met', () => {
    const rome = { Civilization: 'Rome', Leader: 'Augustus', IsMajor: true, Score: 111 };
    const poland = { Civilization: 'Poland', Leader: 'Casimir', IsMajor: true, Score: 987 };

    /** Open the dialog in a game whose server leaves Poland out unless everyone is asked for. */
    async function open() {
      vi.spyOn(api, 'getTelemetrySessions').mockResolvedValue({ sessions: [{ sessionId: 'telemetry-5', playerID: '5' }] });
      const summary = vi.spyOn(api, 'getPlayersSummary').mockImplementation(async everyone => ({
        gameID: 'a', players: { 0: rome, ...(everyone ? { 5: poland } : {}) }, unmet: [5],
        assignments: { 5: { strategist: 'simple', configSlot: 5 } },
      }));
      const wrapper = mount(PlayersSummaryDialog, { props: { visible: false }, global: { stubs } });
      await wrapper.setProps({ visible: true });
      await flushPromises();
      return { wrapper, summary };
    }

    it('shows it only after a click, and hides it again', async () => {
      const { wrapper, summary } = await open();
      expect(wrapper.findAll('.table-row')).toHaveLength(2);
      expect(summary).toHaveBeenLastCalledWith(false);
      expect(wrapper.find('.telemetry-link').exists()).toBe(false);

      await wrapper.findAll('.table-row')[1]!.trigger('click');
      await flushPromises();
      expect(wrapper.text()).toContain('Poland');
      expect(wrapper.text()).toContain('987');

      await wrapper.find('.player-toggle').trigger('click');
      expect(wrapper.html()).not.toMatch(/Poland|987/);
      wrapper.unmount();
    });

    it('forgets the choice when it closes or another game is loaded', async () => {
      const { wrapper, summary } = await open();
      await wrapper.find('.player-toggle').trigger('click');
      await flushPromises();
      await wrapper.setProps({ visible: false });
      await wrapper.setProps({ visible: true });
      await flushPromises();
      expect(wrapper.html()).not.toContain('Poland');

      await wrapper.find('.player-toggle').trigger('click');
      await flushPromises();
      expect(wrapper.text()).toContain('Poland');
      summary.mockResolvedValue({ gameID: 'b', players: { 0: rome, 5: { ...poland, Civilization: 'Japan' } }, unmet: [5] });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(wrapper.html()).not.toMatch(/Poland|Japan/);
      wrapper.unmount();
    });
  });
});
