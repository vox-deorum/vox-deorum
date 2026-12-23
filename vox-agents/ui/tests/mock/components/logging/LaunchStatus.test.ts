import { expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import LaunchStatus from '@/components/logging/LaunchStatus.vue';
import { api } from '@/api/client';
import type { DebugLaunch } from '@/utils/types';

const launch: DebugLaunch = {
  target: 'this-game', dashboard: 'http://127.0.0.1:5556', game: 'desktop',
  name: 'Duel', turn: 20, bridge: 52184, mcp: 4000, exiting: false,
};

/** Render the controls inline so the test can use real button and checkbox events. */
async function screen(data: DebugLaunch) {
  vi.spyOn(api, 'getLaunch').mockResolvedValue(data);
  vi.spyOn(api, 'exitLaunch').mockResolvedValue({ exiting: true });
  const wrapper = mount(LaunchStatus, {
    global: {
      plugins: [PrimeVue],
      stubs: {
        Dialog: { props: ['visible'], template: '<div v-if="visible" role="dialog"><slot/><slot name="footer"/></div>' },
      },
    },
  });
  await flushPromises();
  return wrapper;
}

it.each([
  ['desktop', true], ['desktop', false], ['headless', false], ['session', false],
] as const)('confirms %s exit with closeDesktop=%s', async (game, closeDesktop) => {
  const wrapper = await screen({ ...launch, game });
  await wrapper.get('button').trigger('click');
  expect(api.exitLaunch).not.toHaveBeenCalled();
  const dialog = wrapper.get('[role="dialog"]');
  const checkbox = dialog.find('input[type="checkbox"]');
  expect(checkbox.exists()).toBe(game === 'desktop');
  if (game === 'desktop') {
    expect((checkbox.element as HTMLInputElement).checked).toBe(true);
    if (!closeDesktop) await checkbox.setValue(false);
  }
  await dialog.get('button.p-button-danger').trigger('click');
  await flushPromises();
  expect(api.exitLaunch).toHaveBeenCalledWith({ target: launch.target, confirmed: true, closeDesktop });
  expect(wrapper.find('button').exists()).toBe(false);
  vi.mocked(api.getLaunch).mockRejectedValue(new Error('offline'));
  await vi.advanceTimersByTimeAsync(2000);
  const calls = vi.mocked(api.getLaunch).mock.calls.length;
  await vi.advanceTimersByTimeAsync(4000);
  expect(api.getLaunch).toHaveBeenCalledTimes(calls);
});

it('updates a replacement port on retry and leaves the game running on navigation', async () => {
  const failure: DebugLaunch = {
    ...launch, bridge: 'Stopped', retry: 'Bridge',
    failure: { reason: 'stopped', remedy: 'retry', issue: 'https://github.com/CIVITAS-John/vox-deorum/issues/new' },
  };
  vi.spyOn(api, 'retryService').mockResolvedValue(launch);
  const wrapper = await screen(failure);
  await wrapper.get('.p-message button').trigger('click');
  await flushPromises();
  expect(api.retryService).toHaveBeenCalledWith(failure);
  expect(wrapper.text()).toContain('52184');
  wrapper.unmount();
  await vi.advanceTimersByTimeAsync(4000);
  expect(api.getLaunch).toHaveBeenCalledTimes(1);
  expect(api.exitLaunch).not.toHaveBeenCalled();
});

it('links to another controller only while it owns the desktop', async () => {
  const idle: DebugLaunch = { ...launch, game: 'none', bridge: 'On demand', mcp: 'On demand' };
  const ownerUrl = 'http://127.0.0.1:5555';
  const wrapper = await screen({ ...idle, ownerUrl });
  expect(wrapper.findAll('a').map(link => link.attributes('href'))).toEqual([ownerUrl]);
  vi.mocked(api.getLaunch).mockResolvedValue(idle);
  await vi.advanceTimersByTimeAsync(2000);
  expect(wrapper.find('a').exists()).toBe(false);
});
