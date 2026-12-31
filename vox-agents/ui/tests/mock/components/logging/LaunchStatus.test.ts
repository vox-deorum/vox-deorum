import { expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import LaunchStatus from '@/components/logging/LaunchStatus.vue';
import { api } from '@/api/client';
import type { DebugLaunch } from '@/utils/types';

const launch: DebugLaunch = {
  target: 'this-game', portal: 'http://127.0.0.1:5556', game: 'desktop',
  name: 'Duel', turn: 20, bridge: 52184, mcp: 4000, exiting: false,
};

/** Show the status of a launch. */
async function screen(data: DebugLaunch) {
  vi.spyOn(api, 'getLaunch').mockResolvedValue(data);
  const wrapper = mount(LaunchStatus, { global: { plugins: [PrimeVue] } });
  await flushPromises();
  return wrapper;
}

it('stops asking once an exiting launch is gone', async () => {
  await screen({ ...launch, exiting: true });
  vi.mocked(api.getLaunch).mockRejectedValue(new Error('offline'));
  await vi.advanceTimersByTimeAsync(2000);
  const calls = vi.mocked(api.getLaunch).mock.calls.length;
  await vi.advanceTimersByTimeAsync(4000);
  expect(api.getLaunch).toHaveBeenCalledTimes(calls);
});

it('updates a replacement port on retry and stops polling on navigation', async () => {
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
