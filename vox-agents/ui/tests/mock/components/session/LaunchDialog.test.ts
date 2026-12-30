import { describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import LaunchDialog, { type LaunchStep } from '@/components/session/LaunchDialog.vue';
import type { PlayStyle } from '@/utils/play-style';
import { ButtonStub, InputNumberStub } from '../../../helpers/stubs.js';

const DialogStub = {
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div v-if="visible"><slot name="header" /><slot /><slot name="footer" /></div>',
};

/** Open the dialog at a step, on a kind of leaders or none. */
function open(step: LaunchStep, lastStyle: PlayStyle | null, count = 3): VueWrapper {
  const wrapper: VueWrapper = mount(LaunchDialog, {
    props: {
      visible: true, step, lastStyle, count, busy: null,
      'onUpdate:step': (value: LaunchStep) => wrapper.setProps({ step: value }),
      'onUpdate:count': (value: number) => wrapper.setProps({ count: value }),
    },
    attachTo: document.body,
    global: { stubs: { Dialog: DialogStub, Button: ButtonStub, SetupSelect: true, InputNumber: InputNumberStub } },
  });
  return wrapper;
}

/** Read the heading that names the dialog, which belongs to the step on screen. */
const heading = (wrapper: VueWrapper) => wrapper.get('#launch-heading').text();

/** Find a button by its label or accessible name. */
const button = (wrapper: VueWrapper, label: string) => wrapper.findAll('button')
  .find(candidate => candidate.text() === label || candidate.attributes('aria-label') === label);

/** Whether a button cannot be pressed. */
const disabled = (wrapper: VueWrapper, label: string) => button(wrapper, label)!.attributes('disabled') !== undefined;

describe('LaunchDialog', () => {
  it('welcomes a new player, then asks for a choice before anything can go on', async () => {
    const wrapper = open('about', null);
    const welcome = heading(wrapper);
    await button(wrapper, 'Get started')!.trigger('click');

    expect(heading(wrapper)).not.toBe(welcome);
    expect(document.activeElement).toBe(wrapper.get('#launch-heading').element);
    const ways = ['All options', 'Open Civ V', 'Quick start'];
    expect(ways.map(way => disabled(wrapper, way))).toEqual([true, true, true]);

    await wrapper.get('input[value="llm"]').setValue(true);
    for (const way of ways) await button(wrapper, way)!.trigger('click');
    expect(wrapper.emitted('choose')).toEqual([['llm', 'options'], ['llm', 'open'], ['llm', 'new']]);
    wrapper.unmount();
  });

  it('asks how many LLM leaders only when there are some, within what a game holds', async () => {
    const wrapper = open('choice', 'llm', 20);
    expect(wrapper.get<HTMLInputElement>('input[value="llm"]').element.checked).toBe(true);
    await button(wrapper, 'One more')!.trigger('click');
    expect(wrapper.emitted('update:count')).toEqual([[21]]);
    expect(disabled(wrapper, 'One more')).toBe(true);
    for (const style of ['diplomats', 'vp']) {
      await wrapper.get(`input[value="${style}"]`).setValue(true);
      expect(button(wrapper, 'One more')).toBeUndefined();
    }
    wrapper.unmount();
  });

  it('only saves while a game runs', async () => {
    const wrapper = open('choice', 'vp');
    await wrapper.setProps({ playing: true });
    expect([button(wrapper, 'Quick start'), button(wrapper, 'Open Civ V')]).toEqual([undefined, undefined]);
    await button(wrapper, 'Save')!.trigger('click');
    expect(wrapper.emitted('choose')).toEqual([['vp', 'save']]);
    wrapper.unmount();
  });

  it('takes no second choice while one is being carried out', async () => {
    const wrapper = open('choice', 'llm');
    await wrapper.setProps({ busy: 'open' });
    expect(['All options', 'Open Civ V', 'Quick start'].map(way => disabled(wrapper, way))).toEqual([true, true, true]);
    wrapper.unmount();
  });

  it('marks only the choices that need a model', () => {
    const wrapper = open('choice', null);
    const marked = wrapper.findAll('label').filter(choice => choice.find('[role="img"]').exists())
      .map(choice => choice.get<HTMLInputElement>('input').element.value);
    expect(marked).toEqual(['llm', 'diplomats']);
    wrapper.unmount();
  });
});
