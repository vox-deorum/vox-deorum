import { describe, expect, it } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import OpenGameDialog from '@/components/session/OpenGameDialog.vue';
import { ButtonStub } from '../../../helpers/stubs.js';

const DialogStub = { template: '<div><slot name="header" /><slot /><slot name="footer" /></div>' };

describe('OpenGameDialog', () => {
  it.each([
    ['join', 'Keep it open'],
    ['close', 'Reopen with the mods'],
  ] as const)('returns the focus to the answer that failed, %s', async (answer, label) => {
    const wrapper = mount(OpenGameDialog, {
      props: { visible: true, reason: 'openWithoutMods', waiting: null, problem: '' },
      attachTo: document.body,
      global: { stubs: { Dialog: DialogStub, Button: ButtonStub, Message: true } },
    });
    await wrapper.setProps({ waiting: answer });
    await flushPromises();
    expect(document.activeElement?.tagName).toBe('H2');
    await wrapper.setProps({ waiting: null, problem: 'It failed.' });
    await flushPromises();
    expect(document.activeElement?.textContent?.trim()).toBe(label);
    wrapper.unmount();
  });
});
