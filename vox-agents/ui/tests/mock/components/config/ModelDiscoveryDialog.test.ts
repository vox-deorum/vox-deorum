import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent } from 'vue';
import ModelDiscoveryDialog from '@/components/config/ModelDiscoveryDialog.vue';
import { ModelDiscoveryError } from '@/api/client';
import { ButtonStub } from '../../../helpers/stubs.js';

const { api } = vi.hoisted(() => ({
  api: { discoverModels: vi.fn() },
}));

vi.mock('@/api/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api,
}));

const DialogStub = defineComponent({
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div class="dialog-stub"><main><slot /></main><footer><slot name="footer" /></footer></div>',
});

const DropdownStub = defineComponent({
  props: ['modelValue', 'options', 'id'],
  emits: ['update:modelValue'],
  template: '<select :id="id" class="dropdown-stub" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option value="">Choose a service</option><option v-for="option in options" :key="option.value" :value="option.value">{{ option.label }}</option></select>',
});

const InputTextStub = defineComponent({
  props: ['modelValue', 'id', 'placeholder'],
  emits: ['update:modelValue'],
  template: '<input :id="id" class="input-text-stub" :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
});

const PasswordStub = defineComponent({
  props: ['modelValue', 'inputId'],
  emits: ['update:modelValue'],
  template: '<input :id="inputId" class="password-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
});

const global = {
  stubs: {
    Dialog: DialogStub,
    Dropdown: DropdownStub,
    InputText: InputTextStub,
    Password: PasswordStub,
    Button: ButtonStub,
  },
  directives: { tooltip: () => undefined },
};

const openrouterKey = '#model-discovery-OPENROUTER_API_KEY';

/** Mount one open model-discovery dialog with optional stored credentials. */
function mountDialog(apiKeys: Record<string, string> = {}): VueWrapper {
  return mount(ModelDiscoveryDialog, { props: { visible: true, apiKeys }, global });
}

/** Find and click a rendered PrimeVue stub button by its visible label. */
async function clickButton(wrapper: VueWrapper, label: string): Promise<void> {
  const button = wrapper.findAll('.p-btn').find(candidate => candidate.text() === label);
  if (!button) throw new Error(`Button "${label}" was not found.`);
  await button.trigger('click');
}

/** Choose one provider through the dialog's service control. */
async function chooseProvider(wrapper: VueWrapper, provider: string): Promise<void> {
  await wrapper.find('#model-discovery-provider').setValue(provider);
}

/** Discover the supplied provider and wait for the model list to render. */
async function discoverProvider(wrapper: VueWrapper, provider = 'openrouter'): Promise<void> {
  await chooseProvider(wrapper, provider);
  await clickButton(wrapper, 'Check and continue');
  await flushPromises();
}

/** Read the current value of one credential input. */
function inputValue(wrapper: VueWrapper, selector: string): string {
  return (wrapper.get(selector).element as HTMLInputElement).value;
}

/** Return the model IDs offered in the picking step. */
function listedModels(wrapper: VueWrapper): string[] {
  return wrapper.findAll('.setup-wizard-model strong').map(node => node.text());
}

/** Return the most recent payload of one emitted event. */
function lastEmitted(wrapper: VueWrapper, event: string): unknown[] | undefined {
  const events = wrapper.emitted(event) ?? [];
  return events[events.length - 1];
}

describe('ModelDiscoveryDialog', () => {
  beforeEach(() => {
    api.discoverModels.mockReset();
  });

  it('excludes AWS from the available services', () => {
    const wrapper = mountDialog();

    expect(wrapper.find('#model-discovery-provider').text()).not.toContain('AWS Bedrock');
  });

  it('sends an edited saved key and the default local server address to discovery', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model-a', name: 'Model A' }] });
    const wrapper = mountDialog({ OPENROUTER_API_KEY: 'stored-key' });

    await chooseProvider(wrapper, 'openrouter');
    expect(inputValue(wrapper, openrouterKey)).toBe('stored-key');
    await wrapper.get(openrouterKey).setValue('edited-key');
    await clickButton(wrapper, 'Check and continue');
    await flushPromises();
    await clickButton(wrapper, 'Back');
    await discoverProvider(wrapper, 'openai-compatible');

    expect(api.discoverModels.mock.calls).toEqual([
      ['openrouter', { OPENROUTER_API_KEY: 'edited-key' }],
      ['openai-compatible', { OPENAI_COMPATIBLE_URL: 'http://127.0.0.1:11434', OPENAI_COMPATIBLE_API_KEY: '' }],
    ]);
  });

  it('uses saved service connections from the desk and offers only chat models', async () => {
    const chat = { id: 'openai/model-a', provider: 'openai', name: 'model-a' };
    const embed = { id: 'openai/text-embedding-3-small', provider: 'openai', name: 'text-embedding-3-small' };
    api.discoverModels.mockResolvedValue({
      provider: 'openai', models: [chat, embed], recommendedTiers: { default: embed.id },
    });
    const wrapper = mount(ModelDiscoveryDialog, { props: { visible: true, savedConnection: true }, global });

    expect(wrapper.get('#model-discovery-provider').text()).not.toContain('TypeSafe');
    await chooseProvider(wrapper, 'openai');
    expect(wrapper.find('#model-discovery-OPENAI_API_KEY').exists()).toBe(false);
    await clickButton(wrapper, 'List models');
    await flushPromises();
    expect(api.discoverModels).toHaveBeenLastCalledWith('openai', {});
    expect(listedModels(wrapper)).toEqual([chat.id]);
    await wrapper.get(`input[value="${chat.id}"]`).setValue(true);
    await clickButton(wrapper, 'Add model');
    expect(wrapper.emitted('select')).toEqual([[chat]]);
    expect(wrapper.emitted('update:apiKeys')).toBeUndefined();
  });

  it('shows sorted models and selects the recommended default', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'openrouter',
      models: [
        { id: 'openrouter/zeta', name: 'Zeta' },
        { id: 'openrouter/alpha', name: 'Alpha' },
      ],
      recommendedTiers: { default: 'openrouter/zeta' },
    });
    const wrapper = mountDialog();

    await discoverProvider(wrapper);

    expect(listedModels(wrapper)).toEqual(['openrouter/alpha', 'openrouter/zeta']);
    expect((wrapper.get('input[value="openrouter/zeta"]').element as HTMLInputElement).checked).toBe(true);
  });

  it('points a failed Codex sign-in to the Setup wizard, unlike other services', async () => {
    api.discoverModels.mockRejectedValue(new ModelDiscoveryError('raw failure', 'auth'));
    const wrapper = mountDialog();

    await discoverProvider(wrapper, 'openrouter');
    expect(wrapper.find('.setup-wizard-error-panel').exists()).toBe(true);
    expect(wrapper.get('.setup-wizard-error-panel').text()).not.toContain('Setup wizard');
    await discoverProvider(wrapper, 'codex');

    expect(wrapper.get('.setup-wizard-error-panel').text()).toContain('Setup wizard');
    expect(listedModels(wrapper)).toEqual([]);
  });

  it('adds the chosen model and saves only credentials entered for its service', async () => {
    const bracketed = { id: 'claude-code/claude-fable-5-1[1m]', name: 'claude-fable-5-1[1m]' };
    const routed = { id: 'openrouter/model-a', name: 'Model A' };
    api.discoverModels
      .mockResolvedValueOnce({ provider: 'claude-code', models: [bracketed] })
      .mockResolvedValueOnce({ provider: 'openrouter', models: [routed] });
    const wrapper = mountDialog({ OPENAI_API_KEY: 'unrelated-key' });

    await discoverProvider(wrapper, 'claude-code');
    await wrapper.get(`input[value="${bracketed.id}"]`).setValue(true);
    await clickButton(wrapper, 'Add model');
    expect(lastEmitted(wrapper, 'select')).toEqual([bracketed]);
    expect(wrapper.emitted('update:apiKeys')).toBeUndefined();

    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await chooseProvider(wrapper, 'openrouter');
    await wrapper.get(openrouterKey).setValue('entered-key');
    await clickButton(wrapper, 'Check and continue');
    await flushPromises();
    await wrapper.get(`input[value="${routed.id}"]`).setValue(true);
    await clickButton(wrapper, 'Add model');

    expect(wrapper.emitted('update:apiKeys')).toEqual([[{ OPENAI_API_KEY: 'unrelated-key', OPENROUTER_API_KEY: 'entered-key' }]]);
    expect(lastEmitted(wrapper, 'select')).toEqual([routed]);
    expect(lastEmitted(wrapper, 'update:visible')).toEqual([false]);
  });

  it('resets the selected provider and credential draft when reopened', async () => {
    const wrapper = mountDialog({ OPENROUTER_API_KEY: 'stored-key' });

    await chooseProvider(wrapper, 'openrouter');
    await wrapper.get(openrouterKey).setValue('edited-key');
    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await chooseProvider(wrapper, 'openrouter');

    expect(inputValue(wrapper, openrouterKey)).toBe('stored-key');
  });

  it('ignores discovery results that arrive after closing or switching service', async () => {
    const pending: Array<(value: { provider: string; models: Array<{ id: string; name: string }> }) => void> = [];
    api.discoverModels.mockImplementation(() => new Promise(resolve => pending.push(resolve)));
    const result = { provider: 'openrouter', models: [{ id: 'openrouter/model-a', name: 'Model A' }] };
    const wrapper = mountDialog();

    await chooseProvider(wrapper, 'openrouter');
    await clickButton(wrapper, 'Check and continue');
    await wrapper.setProps({ visible: false });
    pending[0]!(result);
    await flushPromises();
    expect(listedModels(wrapper)).toEqual([]);
    await wrapper.setProps({ visible: true });
    expect(wrapper.find('#model-discovery-provider').exists()).toBe(true);
    expect(listedModels(wrapper)).toEqual([]);

    await chooseProvider(wrapper, 'openrouter');
    await clickButton(wrapper, 'Check and continue');
    await chooseProvider(wrapper, 'openai');
    pending[1]!(result);
    await flushPromises();

    expect(wrapper.find('#model-discovery-provider').exists()).toBe(true);
    expect(listedModels(wrapper)).toEqual([]);
  });
});
