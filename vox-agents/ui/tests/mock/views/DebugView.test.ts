import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent } from 'vue';
import { createMemoryHistory, createRouter } from 'vue-router';
import DebugView from '@/views/DebugView.vue';
import LogFileViewer from '@/components/logging/LogFileViewer.vue';
import { api } from '@/api/client';
import type { DebugStatusResponse, ShowNewspaperResponse } from '@/utils/types';
import { deferred } from '../../helpers/async';

const { toastAdd } = vi.hoisted(() => ({ toastAdd: vi.fn() }));

vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }));
vi.mock('@/components/logging/LogViewer.vue', () => ({ default: { template: '<div />' } }));

const TabsStub = defineComponent({
  name: 'Tabs',
  props: ['value', 'lazy'],
  template: '<div><slot /></div>',
});

const SlotStub = defineComponent({ template: '<div><slot /></div>' });

const ButtonStub = defineComponent({
  name: 'Button',
  props: ['label', 'loading', 'disabled', 'as', 'to', 'href', 'download'],
  emits: ['click'],
  template: `<router-link v-if="as === 'router-link'" :to="to">{{ label }}</router-link>
    <a v-else-if="as === 'a'" :href="href" :download="download">{{ label }}</a>
    <button v-else :disabled="disabled" @click="$emit('click')">{{ label }}</button>`,
});

/** Build a debug status response with no log files. */
function status(civLogging: boolean): DebugStatusResponse {
  return { civLogging, sources: { agents: [], bridge: [], mcp: [], civ5: [] } };
}

/** Mount the debug view with its panels stubbed out. */
async function mountView() {
  const empty = { template: '<div />' };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/debug', component: empty }, { path: '/debug/writing-desk', component: empty }],
  });
  await router.push('/debug');
  const wrapper = mount(DebugView, {
    shallow: true,
    global: {
      directives: { tooltip: () => {} },
      plugins: [router],
      stubs: {
        Tabs: TabsStub, TabPanels: SlotStub, TabPanel: SlotStub, Button: ButtonStub, RouterLink: false, ToggleSwitch: false,
      },
    },
  });
  return { wrapper, router };
}

/** Find the header action with the given label. */
function findButton(wrapper: Awaited<ReturnType<typeof mountView>>['wrapper'], label: string) {
  const button = wrapper.findAll('button').find(candidate => candidate.text() === label);
  expect(button).toBeDefined();
  return button!;
}

beforeEach(() => {
  toastAdd.mockClear();
  vi.spyOn(api, 'getDebugStatus').mockResolvedValue(status(false));
});

describe('DebugView newspaper display', () => {
  it('should prevent a duplicate request, report failure and retry until the game opens it', async () => {
    const first = deferred<ShowNewspaperResponse>();
    const retry = deferred<ShowNewspaperResponse>();
    const showNewspaper = vi.spyOn(api, 'showNewspaper')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(retry.promise);
    const { wrapper } = await mountView();
    await flushPromises();
    const button = findButton(wrapper, 'Show newspaper');

    await button.trigger('click');
    expect(showNewspaper).toHaveBeenCalledTimes(1);
    await button.trigger('click');
    expect(showNewspaper).toHaveBeenCalledTimes(1);
    expect(toastAdd).not.toHaveBeenCalled();

    first.reject(new Error('No loaded game is available.'));
    await flushPromises();
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'error',
      detail: 'No loaded game is available.',
    }));

    await button.trigger('click');
    expect(showNewspaper).toHaveBeenCalledTimes(2);
    retry.resolve({ success: true, issueId: 'issue-17', key: 'cached-key' });
    await flushPromises();
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'success',
      detail: expect.stringContaining('issue-17'),
    }));
  });
});

describe('DebugView controls', () => {
  it('restores the logging switch and explains a failed save, then warns of a restart after a retry', async () => {
    const setCivLogging = vi.spyOn(api, 'setCivLogging')
      .mockRejectedValueOnce(new Error('config.ini is read-only'))
      .mockResolvedValueOnce({ civLogging: true });
    const { wrapper } = await mountView();
    await flushPromises();
    const toggle = wrapper.get('input[role="switch"]');
    expect((toggle.element as HTMLInputElement).checked).toBe(false);

    await toggle.setValue(true);
    await flushPromises();

    expect(setCivLogging).toHaveBeenCalledTimes(1);
    expect((toggle.element as HTMLInputElement).checked).toBe(false);
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({
      severity: 'error',
      detail: 'config.ini is read-only',
    }));

    await toggle.setValue(true);
    await flushPromises();

    expect(setCivLogging).toHaveBeenCalledTimes(2);
    expect((toggle.element as HTMLInputElement).checked).toBe(true);
    expect(wrapper.text()).toContain('Restart Civ 5 to apply');
  });

  it('keeps a saved logging switch when an older log-file refresh returns afterwards', async () => {
    vi.spyOn(api, 'setCivLogging').mockResolvedValueOnce({ civLogging: true });
    const { wrapper } = await mountView();
    await flushPromises();
    const toggle = wrapper.get('input[role="switch"]');

    const refresh = deferred<DebugStatusResponse>();
    vi.mocked(api.getDebugStatus).mockReturnValueOnce(refresh.promise);
    const civ5Files = wrapper.findAllComponents(LogFileViewer).find(viewer => viewer.props('source') === 'civ5')!;
    civ5Files.vm.$emit('refresh');

    await toggle.setValue(true);
    await flushPromises();
    expect((toggle.element as HTMLInputElement).checked).toBe(true);

    // The refresh was requested before the save, so its old value must not undo it.
    refresh.resolve(status(false));
    await flushPromises();
    expect((toggle.element as HTMLInputElement).checked).toBe(true);
    expect(wrapper.text()).toContain('Restart Civ 5 to apply');
  });

  it('offers the documented log bundle as the download action', async () => {
    const { wrapper } = await mountView();
    const link = wrapper.findAll('a').find(anchor => anchor.text() === 'Download all');

    expect(link).toBeDefined();
    expect(link!.attributes('href')).toBe('/api/debug/bundle');
    expect(link!.attributes('download')).toBeDefined();
  });

  it('should navigate to the Writing Desk from Debug', async () => {
    const { wrapper, router } = await mountView();
    const link = wrapper.findAll('a').find(anchor => anchor.text() === 'Writing Desk');
    expect(link).toBeDefined();

    await link!.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/debug/writing-desk');
  });
});
