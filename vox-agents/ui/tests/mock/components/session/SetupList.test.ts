import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import SetupList from '@/components/session/SetupList.vue';
import type { SessionConfigEntry } from '@/utils/types';
import { gameOptions } from '../../../helpers/game-options.js';
import { ButtonStub, TagStub, ToolbarStub } from '../../../helpers/stubs.js';

const { api } = vi.hoisted(() => ({ api: { getGameOptions: vi.fn(async (): Promise<unknown> => ({ state: 'building' })) } }));
vi.mock('@/api/client', () => ({ api }));

/** Build a saved setup. */
function entry(name: string, extra: Partial<SessionConfigEntry> = {}): SessionConfigEntry {
  return {
    id: `${name}-id`, name, filename: `${name}.json`, updatedAt: '2026-05-02T00:00:00Z', type: 'strategist', autoPlay: false,
    llmPlayers: { 1: { strategist: 'simple-strategist' } }, ...extra,
  };
}

/** The menu of a setup, which shows its entries as buttons once it is opened. */
const MenuStub = {
  props: ['model'], emits: ['show', 'hide'],
  data: () => ({ shown: false }),
  methods: {
    /** Open or close the menu, as its button does. */
    toggle(this: { shown: boolean; $emit: (event: string) => void }) { this.shown = !this.shown; this.$emit(this.shown ? 'show' : 'hide'); },
  },
  template: '<div v-if="shown" class="menu"><button v-for="item in model" :key="item.label" :disabled="item.disabled" @click="item.command()">{{ item.label }}</button></div>',
};

/** Mount the list. */
function mountList(setups: SessionConfigEntry[], props: Partial<InstanceType<typeof SetupList>['$props']> = {}) {
  const wrapper = mount(SetupList, {
    props: { setups, loading: false, error: null, busy: false, playing: false, loaded: false, canSwitch: false, ...props },
    global: { stubs: { Toolbar: ToolbarStub, Button: ButtonStub, Tag: TagStub, Menu: MenuStub, Message: { template: '<div role="alert"><slot /></div>' }, ProgressSpinner: true } },
  });
  const row = (name: string) => wrapper.findAll('li').find(item => item.get('.setup-name').text().startsWith(name))!;
  const more = (name: string) => row(name).get('[aria-haspopup]');
  return {
    wrapper, row,
    tags: (name: string) => row(name).findAll('.p-tag').map(tag => tag.text()),
    more,
    menuItem: async (name: string, label: string) => {
      if (!row(name).find('.menu').exists()) await more(name).trigger('click');
      return row(name).findAll('.menu button').find(item => item.text() === label)!;
    },
    use: (name: string) => row(name).find('[aria-label^="Use in this game"]'),
  };
}

describe('SetupList', () => {
  it('brings the setup the player clicks to the top, and marks the one that is there', async () => {
    const setups = [entry('one'), entry('two')];
    const { wrapper, row } = mountList(setups, { chosen: setups[0] });
    const pressed = () => ['one', 'two'].map(name => row(name).get('.setup-facts').attributes('aria-pressed'));
    expect(pressed()).toEqual(['true', 'false']);
    await row('two').get('.setup-facts').trigger('click');
    expect(wrapper.emitted('choose')).toEqual([[setups[1]]]);
    await wrapper.setProps({ chosen: setups[1] });
    expect(pressed()).toEqual(['false', 'true']);
  });

  it('acts on the setup whose button was used', async () => {
    const setups = [entry('one'), entry('two')];
    const { wrapper, menuItem } = mountList(setups);
    await wrapper.get('[aria-label="Edit two"]').trigger('click');
    await (await menuItem('two', 'Duplicate')).trigger('click');
    await (await menuItem('two', 'Delete')).trigger('click');
    for (const event of ['edit', 'duplicate', 'delete']) expect(wrapper.emitted(event)).toEqual([[setups[1]]]);
  });

  it('says whether the menu of a setup is open', async () => {
    const { more } = mountList([entry('one'), entry('two')]);
    const open = () => ['one', 'two'].map(name => more(name).attributes('aria-expanded'));
    await more('two').trigger('click');
    expect(open()).toEqual(['false', 'true']);
    await more('two').trigger('click');
    expect(open()).toEqual(['false', 'false']);
  });

  it('changes no setup while a start is on its way', async () => {
    const { wrapper } = mountList([entry('one')], { busy: true });
    expect(wrapper.findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true);
  });

  it('marks a setup that is only watched', () => {
    const { tags } = mountList([entry('stream', { autoPlay: true }), entry('mine')]);
    expect([tags('stream').length, tags('mine').length]).toEqual([1, 0]);
  });

  it('gives the running game another setup, and keeps the ones it needs', async () => {
    const setups = [entry('one'), entry('two'), entry('three'), entry('stream', { autoPlay: true })];
    const { wrapper, row, tags, menuItem, use } = mountList(setups, { playing: true, loaded: true, canSwitch: true, used: 'one-id', next: 'two-id' });
    expect([tags('one'), tags('two'), tags('three')]).toEqual([['Playing'], ['Next'], []]);
    // One that only watches would take over the player's civilization.
    expect(['one', 'two', 'three', 'stream'].map(name => use(name).exists())).toEqual([false, false, true, false]);
    const kept = [];
    for (const name of ['one', 'two', 'three']) kept.push((await menuItem(name, 'Delete')).attributes('disabled') !== undefined);
    expect(kept).toEqual([true, true, false]);
    await use('three').trigger('click');
    expect(wrapper.emitted('use')).toEqual([[setups[2]]]);
    // The top belongs to the game now.
    await row('three').get('.setup-facts').trigger('click');
    expect(wrapper.emitted('choose')).toBeUndefined();
  });

  it('offers no other setup before the game is loaded', () => {
    const { tags, use } = mountList([entry('one'), entry('two')], { playing: true, used: 'one-id' });
    expect(tags('one')).toEqual(['Starting']);
    expect(use('two').exists()).toBe(false);
  });

  it('names a setup\'s map as the player\'s game does once that is known', async () => {
    api.getGameOptions.mockResolvedValueOnce({ state: 'ready', options: gameOptions() });
    const { wrapper } = mountList([entry('one', { game: { mapScript: 'Assets\\Maps\\Lakes.lua' } })]);
    expect(wrapper.text()).toContain('Lakes');
    await flushPromises();
    expect(wrapper.text()).toContain('Great Lakes');
    wrapper.unmount();
  });

  it('shows why the setups could not be loaded', () => {
    expect(mountList([], { error: 'disk unreadable' }).wrapper.get('[role="alert"]').text()).toContain('disk unreadable');
  });
});
