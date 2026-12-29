import { describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import LaunchDialog, { type LaunchStep } from '@/components/session/LaunchDialog.vue';
import type { PlayStyle } from '@/utils/play-style';
import { defaultLeaderOptions } from '@/utils/setup-form';
import { ButtonStub, InputNumberStub } from '../../../helpers/stubs.js';

const DialogStub = {
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div v-if="visible"><slot name="header" /><slot /><slot name="footer" /></div>',
};

/** Open the dialog at a step for a player with or without an earlier choice. */
function open(step: LaunchStep, lastStyle: PlayStyle | null, count = 3): VueWrapper {
  const wrapper: VueWrapper = mount(LaunchDialog, {
    props: {
      visible: true, step, lastStyle, leaders: { count, options: { ...defaultLeaderOptions } },
      choices: { models: [], strategists: [], problem: '' },
      'onUpdate:step': (value: LaunchStep) => wrapper.setProps({ step: value }),
    },
    attachTo: document.body,
    global: { stubs: { Dialog: DialogStub, Button: ButtonStub, SetupSelect: true, InputNumber: InputNumberStub, LeaderOptions: true } },
  });
  return wrapper;
}

/** Read the heading that names the dialog, which belongs to the step on screen. */
const heading = (wrapper: VueWrapper) => wrapper.get('#launch-heading').text();

/** Find a button by its label or accessible name. */
const button = (wrapper: VueWrapper, label: string) => wrapper.findAll('button')
  .find(candidate => candidate.text().includes(label) || candidate.attributes('aria-label') === label)!;

describe('LaunchDialog', () => {
  it('welcomes a new player, then asks for a choice before continuing', async () => {
    const wrapper = open('about', null);
    const welcome = heading(wrapper);
    await button(wrapper, 'Get started').trigger('click');

    expect(heading(wrapper)).not.toBe(welcome);
    expect(document.activeElement).toBe(wrapper.get('#launch-heading').element);
    expect(wrapper.findAll<HTMLInputElement>('input[type="radio"]').some(input => input.element.checked)).toBe(false);
    expect(button(wrapper, 'Continue').attributes('disabled')).toBeDefined();

    await wrapper.get('input[value="llm"]').setValue(true);
    await button(wrapper, 'Continue').trigger('click');
    expect(wrapper.emitted('choose')).toEqual([['llm']]);
    wrapper.unmount();
  });

  it('starts from the last choice, with the overview one step back', async () => {
    const wrapper = open('choice', 'llm');
    const question = heading(wrapper);
    expect(wrapper.get<HTMLInputElement>('input[value="llm"]').element.checked).toBe(true);

    await button(wrapper, 'Back').trigger('click');
    expect(heading(wrapper)).not.toBe(question);
    await button(wrapper, 'Get started').trigger('click');
    expect(heading(wrapper)).toBe(question);
    wrapper.unmount();
  });

  it('takes no second choice while Civ V is being opened', async () => {
    const wrapper = open('choice', 'vp');
    await wrapper.setProps({ busy: true });
    expect(button(wrapper, 'Open Civ V').attributes('disabled')).toBeDefined();
    await wrapper.setProps({ step: 'leaders' });
    expect(wrapper.findAll('.launch-way').map(way => way.attributes('disabled') !== undefined)).toEqual([true, true]);
    wrapper.unmount();
  });

  it('says that both kinds of Vox Populi leaders open the game right away', async () => {
    const wrapper = open('choice', 'llm');
    for (const style of ['diplomats', 'vp']) {
      await wrapper.get(`input[value="${style}"]`).setValue(true);
      expect(button(wrapper, 'Continue')).toBeUndefined();
      await button(wrapper, 'Open Civ V').trigger('click');
    }
    expect(wrapper.emitted('choose')).toEqual([['diplomats'], ['vp']]);
    wrapper.unmount();
  });

  it('marks only the choices that need a model', () => {
    const wrapper = open('choice', null);
    const marked = wrapper.findAll('label').filter(choice => choice.find('[role="img"]').exists())
      .map(choice => choice.get<HTMLInputElement>('input').element.value);
    expect(marked).toEqual(['llm', 'diplomats']);
    wrapper.unmount();
  });

  it('sends the LLM leaders to the place where the player sets up the game', async () => {
    const wrapper = open('leaders', 'llm', 20);
    await button(wrapper, 'One more').trigger('click');
    expect(button(wrapper, 'One more').attributes('disabled')).toBeDefined();
    await button(wrapper, 'Set up in Vox Deorum').trigger('click');
    for (let clicks = 0; clicks < 19; clicks++) await button(wrapper, 'One fewer').trigger('click');
    await button(wrapper, 'Set up in Civ V').trigger('click');

    expect(wrapper.emitted('setUp')).toEqual([
      ['vd', { count: 21, options: defaultLeaderOptions }],
      ['civ', { count: 2, options: defaultLeaderOptions }],
    ]);
    wrapper.unmount();
  });
});
