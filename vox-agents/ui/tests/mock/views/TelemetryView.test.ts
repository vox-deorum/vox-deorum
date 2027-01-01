import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import FileUpload from 'primevue/fileupload';
import TelemetryView from '@/views/TelemetryView.vue';
import { api } from '@/api/client';
import { ToolbarStub } from '../../helpers/stubs.js';

const { toastAdd } = vi.hoisted(() => ({ toastAdd: vi.fn() }));

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: toastAdd }) }));
vi.mock('@/api/client', () => ({ api: { uploadDatabase: vi.fn() } }));
vi.mock('@/stores/telemetry', async () => {
  const { ref } = await import('vue');
  return {
    activeSessions: ref([]),
    databases: ref([]),
    loading: ref(false),
    fetchTelemetryData: vi.fn(),
    startTelemetryPolling: () => () => {},
  };
});

describe('TelemetryView database upload', () => {
  it('should say why an upload failed', async () => {
    vi.mocked(api.uploadDatabase).mockRejectedValue(new Error('disk full'));
    const wrapper = mount(TelemetryView, { shallow: true, global: { stubs: { Toolbar: ToolbarStub } } });

    wrapper.findComponent(FileUpload).vm.$emit('uploader', { files: [new File(['x'], 'game.db')] });
    await flushPromises();

    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'disk full' }));
  });
});
