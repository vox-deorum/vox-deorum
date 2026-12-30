import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import OpeningDialog from '@/components/session/OpeningDialog.vue';
import { launchSetup } from '@/utils/play-style';
import { ButtonStub } from '../../../helpers/stubs.js';

/** Show what comes next after a start. */
function show(props: { way: 'new' | 'open'; ready?: boolean; needsMods?: boolean }) {
  return mount(OpeningDialog, {
    props: { visible: true, setup: { ...launchSetup('llm', 3), name: 'Friday' }, ready: false, needsMods: false, ...props },
    global: { stubs: { Dialog: { template: '<div><slot name="header" /><slot /><slot name="footer" /></div>' }, Button: ButtonStub } },
  });
}

describe('OpeningDialog', () => {
  it('names the setup a new game gets when the player opens Civ V, but not for a game that starts by itself', () => {
    expect(show({ way: 'open' }).text()).toContain('Friday');
    const fresh = show({ way: 'new' });
    expect(fresh.text()).toContain('3 LLM leaders');
    expect(fresh.text()).not.toMatch(/start or load/i);
  });

  it('announces a wait only when Civ V still has to start', () => {
    expect(show({ way: 'open' }).find('.pi-spinner').exists()).toBe(true);
    expect(show({ way: 'open', ready: true }).find('.pi-spinner').exists()).toBe(false);
  });

  it('lists the mods for a Civ V that may lack them', () => {
    expect(show({ way: 'open', ready: true, needsMods: true }).text()).toContain('(5) Vox Deorum');
    expect(show({ way: 'open', ready: true }).text()).not.toContain('(5) Vox Deorum');
  });

  it('closes when the player has read it', async () => {
    const wrapper = show({ way: 'open' });
    await wrapper.get('button').trigger('click');
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });
});
