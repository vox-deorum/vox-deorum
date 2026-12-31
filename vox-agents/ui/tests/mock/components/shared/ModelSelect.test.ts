import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import ModelSelect from '@/components/shared/ModelSelect.vue';
import { finishServiceSetup, modelCatalog, serviceSetupRequest } from '@/stores/model-catalog';

vi.mock('@/api/client', () => ({ api: {
  getConfigModels: vi.fn(() => new Promise(() => undefined)),
  getCurrentConfig: vi.fn(async () => ({ config: { llms: {} }, apiKeys: {} })),
} }));

const models = [{ id: 'openai/a', provider: 'openai', name: 'A' }, { id: 'openai/b', provider: 'openai', name: 'B' }];

/** Mount the real select with a parent that keeps its value. */
function mountSelect(props: Record<string, unknown> = {}): VueWrapper {
  const wrapper: VueWrapper = mount(ModelSelect, {
    attachTo: document.body,
    props: { modelValue: 'openai/a', 'onUpdate:modelValue': (value: string | null) => wrapper.setProps({ modelValue: value }), ...props },
    global: { plugins: [PrimeVue] },
  });
  return wrapper;
}

/** What the closed field shows. */
const shown = (wrapper: VueWrapper) => wrapper.get('[role="combobox"]').text();

/** Open the list and pick an entry by its label. */
async function pick(wrapper: VueWrapper, label: string): Promise<void> {
  await wrapper.get('[role="combobox"]').trigger('click');
  await flushPromises();
  document.querySelector(`[role="option"][aria-label="${label}"]`)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  await flushPromises();
}

describe('ModelSelect', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    Object.assign(modelCatalog, { ready: true, models, connected: ['openai'] });
  });

  it('chooses a known model and names it to the page', async () => {
    const wrapper = mountSelect();
    expect(shown(wrapper)).toBe('A');
    await pick(wrapper, 'B');
    expect(shown(wrapper)).toBe('B');
    expect(wrapper.emitted('choose')).toEqual([[models[1], {}]]);
    expect(serviceSetupRequest.value).toBeNull();
  });

  it('opens the wizard for a service, and keeps its value when the player cancels, every time', async () => {
    const wrapper = mountSelect({ modelRole: 'judge' });
    for (let attempt = 0; attempt < 2; attempt++) {
      await pick(wrapper, 'Set up ChatGPT');
      expect(serviceSetupRequest.value).toMatchObject({ service: 'codex', modelRole: 'judge' });
      expect(shown(wrapper)).toBe('A');
      finishServiceSetup(null);
      await flushPromises();
    }
    expect(shown(wrapper)).toBe('A');
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  });

  it('shows its value again after a search that ended in a cancelled setup', async () => {
    Object.assign(modelCatalog, { models: Array.from({ length: 20 }, (_, i) => ({ id: `openai/${i}`, provider: 'openai', name: `Model ${i}` })) });
    const wrapper = mountSelect({ modelValue: 'openai/3', apiKeys: { OPENROUTER_API_KEY: 'typed' } });
    await wrapper.get('[role="combobox"]').trigger('click');
    await flushPromises();
    const search = document.querySelector<HTMLInputElement>('input[placeholder="Search models"]')!;
    search.value = 'OpenRouter';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await flushPromises();
    document.querySelector('[role="option"][aria-label="Set up OpenRouter"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await flushPromises();
    expect(serviceSetupRequest.value?.apiKeys).toEqual({ OPENROUTER_API_KEY: 'typed' });
    finishServiceSetup(null);
    await flushPromises();
    expect(shown(wrapper)).toBe('Model 3');
  });

  it('takes the model the wizard saved', async () => {
    const wrapper = mountSelect();
    await pick(wrapper, 'Set up OpenRouter');
    const model = { id: 'openrouter/new', provider: 'openrouter', name: 'New' };
    finishServiceSetup({ model, apiKeys: { OPENROUTER_API_KEY: 'key' } });
    await flushPromises();
    expect(shown(wrapper)).toBe('New');
    expect(wrapper.emitted('choose')).toEqual([[model, { OPENROUTER_API_KEY: 'key' }]]);
    expect(wrapper.emitted('update:modelValue')).toEqual([['openrouter/new']]);
  });
});
