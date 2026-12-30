import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import SetupList from '@/components/session/SetupList.vue';
import type { SessionConfigEntry } from '@/utils/types';
import { gameOptions } from '../../../helpers/game-options.js';
import { ButtonStub, TagStub, ToolbarStub } from '../../../helpers/stubs.js';

const { api } = vi.hoisted(() => ({ api: { getGameOptions: vi.fn(async (): Promise<unknown> => ({ state: 'building' })) } }));
vi.mock('@/api/client', () => ({ api }));

/** Build a saved setup. */
function entry(name: string, updatedAt: string, lastPlayed?: string): SessionConfigEntry {
  return {
    name, filename: `${name}.json`, updatedAt, type: 'strategist', autoPlay: false,
    llmPlayers: { 1: { strategist: 'simple-strategist' } }, ...(lastPlayed ? { lastPlayed } : {}),
  };
}

/** Mount the list. */
function mountList(setups: SessionConfigEntry[], props: { busy?: boolean; playing?: boolean; used?: string; next?: string; error?: string } = {}) {
  return mount(SetupList, {
    props: { setups, loading: false, error: null, busy: false, playing: false, ...props },
    global: { stubs: { Toolbar: ToolbarStub, Button: ButtonStub, Tag: TagStub, Message: { template: '<div role="alert"><slot /></div>' }, ProgressSpinner: true } },
  });
}

describe('SetupList', () => {
  it('lists the setups by when they were last played or changed', () => {
    const wrapper = mountList([
      entry('changed', '2026-05-02T00:00:00Z'),
      entry('older', '2026-05-01T00:00:00Z', '2026-04-01T00:00:00Z'),
      entry('played', '2026-01-01T00:00:00Z', '2026-05-03T00:00:00Z'),
    ]);
    expect(wrapper.findAll('h4').map(name => name.text())).toEqual(['played', 'changed', 'older']);
  });

  it('acts on the setup whose button was used', async () => {
    const setups = [entry('one', '2026-05-02T00:00:00Z'), entry('two', '2026-05-01T00:00:00Z')];
    const wrapper = mountList(setups);
    for (const action of ['New game with', 'Open Civ V with', 'Edit', 'Duplicate', 'Delete']) await wrapper.get(`[aria-label="${action} two"]`).trigger('click');
    expect(wrapper.emitted('play')).toEqual([[setups[1], 'new'], [setups[1], 'open']]);
    for (const event of ['edit', 'duplicate', 'delete']) expect(wrapper.emitted(event)).toEqual([[setups[1]]]);
  });

  it('opens Civ V only with a setup the player plays in, and marks one that is only watched', () => {
    const wrapper = mountList([{ ...entry('stream', '2026-05-02T00:00:00Z'), autoPlay: true }, entry('mine', '2026-05-01T00:00:00Z')]);
    const [stream, mine] = wrapper.findAll('li');
    expect([stream!.find('.p-tag').exists(), mine!.find('.p-tag').exists()]).toEqual([true, false]);
    expect([stream!.html().includes('Open Civ V'), mine!.html().includes('Open Civ V')]).toEqual([false, true]);
  });

  it('starts no second game but still lets the player change setups', async () => {
    const setups = ['one', 'two', 'three'].map(name => ({ ...entry(name, '2026-05-02T00:00:00Z'), id: `${name}-id` }));
    const wrapper = mountList(setups, { busy: true });
    const starts = () => wrapper.findAll('[aria-label*=" with "]');
    expect(starts().every(button => button.attributes('disabled') !== undefined)).toBe(true);
    await wrapper.setProps({ busy: false, playing: true, used: 'one-id', next: 'two-id' });
    expect(starts()).toEqual([]);
    expect(wrapper.findAll('.p-tag').map(tag => tag.text())).toEqual(['Playing']);
    const disabled = (label: string) => wrapper.get(`[aria-label="${label}"]`).attributes('disabled') !== undefined;
    expect([disabled('Edit one'), disabled('Delete one'), disabled('Delete two'), disabled('Delete three')]).toEqual([false, true, true, false]);
  });

  it('names a setup\'s map as the player\'s game does once that is known', async () => {
    api.getGameOptions.mockResolvedValueOnce({ state: 'ready', options: gameOptions() });
    const wrapper = mountList([{ ...entry('one', '2026-05-02T00:00:00Z'), game: { mapScript: 'Assets\\Maps\\Lakes.lua' } }]);
    expect(wrapper.text()).toContain('Lakes');
    await flushPromises();
    expect(wrapper.text()).toContain('Great Lakes');
    wrapper.unmount();
  });

  it('shows a failed load instead of saying there are no setups', () => {
    const empty = mountList([]).text();
    const failed = mountList([], { error: 'disk unreadable' });
    expect(failed.get('[role="alert"]').text()).toContain('disk unreadable');
    expect(failed.text()).not.toContain(empty.replace('Your setups', '').trim());
  });
});
