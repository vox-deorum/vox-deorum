import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import ToastService from 'primevue/toastservice';
import ExitDialog from '@/components/shared/ExitDialog.vue';
import { api, RequestError } from '@/api/client';
import type { DebugExit, DebugExitRefusal } from '@/utils/types';

/** Open the dialog, rendered in place, about what an exit would close. */
async function openDialog(closes: DebugExit['closes'], afterQuit = false) {
  vi.spyOn(api, 'getExit').mockResolvedValue({ launch: 'this-launch', game: 'this-game', closes });
  vi.spyOn(api, 'exitLaunch').mockResolvedValue({ exiting: true });
  const wrapper = mount(ExitDialog, {
    global: {
      plugins: [PrimeVue, ToastService],
      stubs: { Dialog: { props: ['visible', 'header'], template: '<div v-if="visible" role="dialog"><slot/><slot name="footer"/></div>' } },
    },
  });
  await wrapper.vm.ask(afterQuit);
  await flushPromises();
  return wrapper;
}

/** Press a button by its label. */
async function press(wrapper: Awaited<ReturnType<typeof openDialog>>, label: string) {
  await wrapper.findAll('button').find(button => button.text() === label)!.trigger('click');
  await flushPromises();
}

afterEach(() => vi.restoreAllMocks());

it.each([
  ['game', false, 'Exit both', true],
  ['game', false, 'Exit Vox Deorum', false],
  ['nothing', false, 'Exit', false],
  ['nothing', true, 'Exit', false],
] as const)('with %s open (after a quit: %s), %s asks to close Civ V: %s', async (closes, afterQuit, label, closeDesktop) => {
  const wrapper = await openDialog(closes, afterQuit);
  expect(api.exitLaunch).not.toHaveBeenCalled();
  await press(wrapper, label);
  expect(api.exitLaunch).toHaveBeenCalledWith({ launch: 'this-launch', game: 'this-game', closeDesktop, withoutSaving: false });
  // Nothing is left to choose once the exit is on its way.
  expect(wrapper.findAll('button')).toHaveLength(0);
});

it('offers to exit without saving only after the save failed', async () => {
  const wrapper = await openDialog('game');
  expect(wrapper.text()).not.toContain('Exit without saving');
  const refusal: DebugExitRefusal = { error: 'Not now.', reason: 'saveFailed' };
  vi.mocked(api.exitLaunch).mockRejectedValueOnce(new RequestError('Not now.', refusal));
  await press(wrapper, 'Exit both');
  expect(wrapper.text()).toContain('Not now.');
  await press(wrapper, 'Exit without saving');
  expect(api.exitLaunch).toHaveBeenLastCalledWith({ launch: 'this-launch', game: 'this-game', closeDesktop: true, withoutSaving: true });
});
