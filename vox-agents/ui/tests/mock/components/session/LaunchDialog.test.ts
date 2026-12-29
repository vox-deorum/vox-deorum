import { describe, expect, it } from 'vitest';
import { mount, type VueWrapper } from '@vue/test-utils';
import LaunchDialog from '@/components/session/LaunchDialog.vue';
import type { PlayStyle } from '@/utils/play-style';
import { ButtonStub } from '../../../helpers/stubs.js';

const DialogStub = {
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div v-if="visible"><slot name="header" /><slot /><slot name="footer" /></div>',
};

/** Open the dialog for a player with or without an earlier choice. */
function open(lastStyle: PlayStyle | null): VueWrapper {
  return mount(LaunchDialog, {
    props: { visible: true, lastStyle },
    attachTo: document.body,
    global: { stubs: { Dialog: DialogStub, Button: ButtonStub } },
  });
}

/** Read the heading that names the dialog, which belongs to the step on screen. */
const heading = (wrapper: VueWrapper) => wrapper.get('#launch-heading').text();

/** Find the buttons on screen by label. */
const button = (wrapper: VueWrapper, label: string) => wrapper.findAll('button').find(candidate => candidate.text() === label);

describe('LaunchDialog', () => {
  it('welcomes a new player, then asks for a choice before continuing', async () => {
    const wrapper = open(null);
    const welcome = heading(wrapper);
    await button(wrapper, 'Get started')!.trigger('click');

    expect(heading(wrapper)).not.toBe(welcome);
    expect(document.activeElement).toBe(wrapper.get('#launch-heading').element);
    expect(wrapper.findAll<HTMLInputElement>('input').some(input => input.element.checked)).toBe(false);
    expect(button(wrapper, 'Continue')!.attributes('disabled')).toBeDefined();

    await wrapper.get('input[value="diplomats"]').setValue(true);
    await button(wrapper, 'Continue')!.trigger('click');
    expect(wrapper.emitted('choose')).toEqual([['diplomats']]);
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
    wrapper.unmount();
  });

  it('opens on the question with the last choice for a returning player, with the overview one step back', async () => {
    const wrapper = open('vp');
    const question = heading(wrapper);
    expect(wrapper.get<HTMLInputElement>('input[value="vp"]').element.checked).toBe(true);

    await button(wrapper, 'Back')!.trigger('click');
    expect(heading(wrapper)).not.toBe(question);
    await button(wrapper, 'Get started')!.trigger('click');
    expect(heading(wrapper)).toBe(question);

    await button(wrapper, 'Continue')!.trigger('click');
    expect(wrapper.emitted('choose')).toEqual([['vp']]);
    wrapper.unmount();
  });

  it('marks only the choices that need a model', () => {
    const wrapper = open(null);
    const marked = wrapper.findAll('label').filter(choice => choice.find('[role="img"]').exists())
      .map(choice => choice.get<HTMLInputElement>('input').element.value);
    expect(marked).toEqual(['llm', 'diplomats']);
    wrapper.unmount();
  });
});
