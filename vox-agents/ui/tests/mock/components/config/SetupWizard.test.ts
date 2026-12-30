import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent } from 'vue';
import SetupWizard from '@/components/config/SetupWizard.vue';
import { ModelDiscoveryError, type ModelDiscoveryErrorKind } from '@/api/client';
import type { VoxAgentsConfig } from '@/utils/types';
import { ButtonStub } from '../../../helpers/stubs.js';

const { api, push } = vi.hoisted(() => ({
  api: {
    discoverModels: vi.fn(),
    startCodexLogin: vi.fn(),
    getCodexLoginStatus: vi.fn(),
    updateCurrentConfig: vi.fn(),
  },
  push: vi.fn(),
}));

vi.mock('@/api/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api,
}));

vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }));

const DialogStub = defineComponent({
  props: ['visible'],
  emits: ['update:visible', 'hide'],
  template: '<div class="dialog-stub"><header><slot name="header" /></header><main><slot /></main><footer><slot name="footer" /></footer></div>',
});

const InputTextStub = defineComponent({
  props: ['modelValue', 'id', 'placeholder'],
  emits: ['update:modelValue'],
  template: '<input :id="id" class="input-text-stub" :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
});

const PasswordStub = defineComponent({
  props: ['modelValue', 'id'],
  emits: ['update:modelValue'],
  template: '<input :id="id" class="password-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
});

const config = {
  agent: { name: 'vox-deorum' },
  webui: { port: 5555, enabled: true },
  mcpServer: { transport: { type: 'http', endpoint: 'http://localhost' } },
  logging: { level: 'info' },
  llms: {
    existing: { provider: 'anthropic', name: 'old-model' },
    strategist: 'existing',
  },
  configsDir: 'configs',
  episodeDbPath: 'episodes.duckdb',
  telemetryDir: 'telemetry',
} as VoxAgentsConfig;

/** Earlier setup that left a judge and both tier aliases behind. */
const tieredConfig = {
  ...config,
  llms: { ...config.llms, small: 'existing', large: 'existing', evaluator: 'existing' },
} as VoxAgentsConfig;

const global = {
  stubs: {
    Dialog: DialogStub,
    Button: ButtonStub,
    InputText: InputTextStub,
    Password: PasswordStub,
    ProgressSpinner: { template: '<div class="spinner-stub" />' },
  },
  directives: { tooltip: () => undefined },
};

const codexModels = {
  provider: 'codex',
  models: [
    { id: 'codex/terra', name: 'terra' },
    { id: 'codex/luna', name: 'luna' },
    { id: 'codex/sol', name: 'sol' },
    { id: 'codex/nova', name: 'nova' },
  ],
  recommendedTiers: { default: 'codex/terra', small: 'codex/luna', large: 'codex/sol' },
};

/** Mount one visible wizard with the standard retained configuration. */
function mountWizard(apiKeys: Record<string, string> = {}, wizardConfig: VoxAgentsConfig = config): VueWrapper {
  return mount(SetupWizard, { props: { visible: true, apiKeys, config: wizardConfig }, global });
}

/** Find a rendered PrimeVue stub button by its visible label. */
function button(wrapper: VueWrapper, label: string) {
  const found = wrapper.findAll('.p-btn').find(candidate => candidate.text() === label);
  if (!found) throw new Error(`Button "${label}" was not found.`);
  return found;
}

/** Click a rendered PrimeVue stub button by its visible label. */
async function clickButton(wrapper: VueWrapper, label: string): Promise<void> {
  await button(wrapper, label).trigger('click');
}

/** Read the heading of the step on screen. */
function currentStep(wrapper: VueWrapper): string {
  return wrapper.get('#setup-wizard-title').text();
}

/** Report whether one radio choice is checked. */
function checked(wrapper: VueWrapper, selector: string): boolean {
  return (wrapper.get(selector).element as HTMLInputElement).checked;
}

/** Choose a setup door and, when needed, a service. */
async function choosePath(wrapper: VueWrapper, door: 'subscription' | 'api' | 'local', provider?: string): Promise<void> {
  await wrapper.get(`input[value="${door}"]`).setValue(true);
  if (provider) await wrapper.get('#setup-service').setValue(provider);
  await clickButton(wrapper, 'Next');
}

/** Reach the Main AI list through OpenRouter with an entered key. */
async function discoverOpenRouter(wrapper: VueWrapper): Promise<void> {
  await choosePath(wrapper, 'api', 'openrouter');
  await wrapper.get('#setup-OPENROUTER_API_KEY').setValue('entered-key');
  await clickButton(wrapper, 'Check and continue');
  await flushPromises();
}

/** Reach the Main AI list through a ChatGPT sign-in that is already ready. */
async function discoverCodex(wrapper: VueWrapper): Promise<void> {
  api.getCodexLoginStatus.mockResolvedValue({ state: 'ready', login: null, error: null });
  api.discoverModels.mockResolvedValue(codexModels);
  await choosePath(wrapper, 'subscription', 'codex');
  await flushPromises();
}

/** Pick a radio choice in one named group, opening the full list for a custom model. */
async function choose(wrapper: VueWrapper, group: string, value: string, customId?: string): Promise<void> {
  await wrapper.get(`input[name="${group}"][value="${value}"]`).setValue(true);
  if (customId) await wrapper.get(`input[name="${group}-model"][value="${customId}"]`).setValue(true);
}

/** Save from the confirmation step and return the model entries sent to the server. */
async function save(wrapper: VueWrapper): Promise<Record<string, unknown>> {
  await clickButton(wrapper, 'Save & start playing');
  await flushPromises();
  const calls = api.updateCurrentConfig.mock.calls;
  return calls[calls.length - 1]![0].config.llms;
}

/** Return the confirmation summary as label and value pairs. */
function summary(wrapper: VueWrapper): Record<string, string> {
  return Object.fromEntries(wrapper.findAll('.setup-wizard-tier-row')
    .map(row => [row.get('dt').text(), row.get('dd').text()]));
}

describe('SetupWizard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.startCodexLogin.mockResolvedValue({ state: 'starting' });
    api.getCodexLoginStatus.mockResolvedValue({ state: 'starting', login: null, error: null });
    api.updateCurrentConfig.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks the current step and requires a door and service before progressing', async () => {
    const wrapper = mountWizard();
    expect(currentStep(wrapper)).toContain('power your AI');
    expect(button(wrapper, 'Next').attributes('disabled')).toBeDefined();

    await wrapper.get('input[value="subscription"]').setValue(true);
    expect(button(wrapper, 'Next').attributes('disabled')).toBeDefined();
    await wrapper.get('#setup-service').setValue('synthetic');
    expect(button(wrapper, 'Next').attributes('disabled')).toBeUndefined();

    await clickButton(wrapper, 'Next');
    expect(currentStep(wrapper)).toContain('account');
  });

  it('opens game setup without discovering or saving models when agentic AI is skipped', async () => {
    const wrapper = mountWizard();
    await clickButton(wrapper, 'Play without agentic AI');
    expect(push).toHaveBeenCalledWith('/session?setup=vp');
    expect(api.discoverModels).not.toHaveBeenCalled();
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();
  });

  it('uses saved credentials that arrive while open and submits the edited value once', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model-a', name: 'Model A' }] });
    const wrapper = mountWizard();
    await wrapper.setProps({ apiKeys: { OPENROUTER_API_KEY: 'loaded-key' } });
    await choosePath(wrapper, 'api', 'openrouter');

    expect((wrapper.get('#setup-OPENROUTER_API_KEY').element as HTMLInputElement).value).toBe('loaded-key');
    await wrapper.get('#setup-OPENROUTER_API_KEY').setValue('new-key');
    await clickButton(wrapper, 'Check and continue');
    await flushPromises();

    expect(api.discoverModels.mock.calls).toEqual([['openrouter', { OPENROUTER_API_KEY: 'new-key' }]]);
    expect(currentStep(wrapper)).toContain('Main AI');
  });

  it('sorts and filters models by stable id without losing the selection', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'openrouter',
      models: [{ id: 'openrouter/zeta', name: 'Zeta' }, { id: 'openrouter/alpha', name: 'Alpha' }],
    });
    const wrapper = mountWizard();
    await discoverOpenRouter(wrapper);
    const listed = () => wrapper.findAll('.setup-wizard-model strong').map(node => node.text());

    expect(listed()).toEqual(['openrouter/alpha', 'openrouter/zeta']);
    await choose(wrapper, 'setup-model', 'openrouter/alpha');
    await wrapper.get('#setup-model-filter').setValue('zeta');
    expect(listed()).toEqual(['openrouter/zeta']);
    await wrapper.get('#setup-model-filter').setValue('missing');
    expect(listed()).toEqual([]);
    await wrapper.get('#setup-model-filter').setValue('');

    expect(listed()).toEqual(['openrouter/alpha', 'openrouter/zeta']);
    expect(checked(wrapper, 'input[value="openrouter/alpha"]')).toBe(true);
  });

  it('offers retry with recovery guidance that matches each discovery failure', async () => {
    const cues: Record<ModelDiscoveryErrorKind, RegExp> = {
      auth: /accept/i,
      network: /connection/i,
      provider: /nothing was saved/i,
      'missing-credential': /\badd\b/i,
      unsupported: /another service/i,
    };
    const kinds = Object.keys(cues) as ModelDiscoveryErrorKind[];
    const wrapper = mountWizard();
    await choosePath(wrapper, 'api', 'openrouter');
    const guidance: Partial<Record<ModelDiscoveryErrorKind, string>> = {};

    for (const kind of kinds) {
      api.discoverModels.mockRejectedValueOnce(new ModelDiscoveryError('raw failure', kind));
      await clickButton(wrapper, kind === kinds[0] ? 'Check and continue' : 'Try again');
      await flushPromises();
      guidance[kind] = wrapper.get('.setup-wizard-error-panel p').text();
      expect(button(wrapper, 'Try again').attributes('disabled')).toBeUndefined();
      expect(button(wrapper, 'Back').exists()).toBe(true);
    }

    for (const kind of kinds) {
      expect(guidance[kind]).not.toContain('raw failure');
      for (const other of kinds) expect(cues[other].test(guidance[kind]!)).toBe(other === kind);
    }
    expect(currentStep(wrapper)).toContain('account');
  });

  it('saves discovered and existing definitions, keeping user options and aliases', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'openrouter',
      models: [
        { id: 'openrouter/new', name: 'new', recommendedOptions: { reasoningEffort: 'high' } },
        { id: 'openrouter/curated', name: 'curated', recommendedOptions: { concurrencyLimit: 1, reasoningEffort: 'high' } },
        { id: 'openrouter/aliased', name: 'aliased' },
      ],
      recommendedTiers: { small: 'openrouter/aliased' },
    });
    const retained = {
      ...config,
      llms: {
        ...config.llms,
        'openrouter/curated': { provider: 'openrouter', name: 'curated-name', options: { reasoningEffort: 'low' as const } },
        'openrouter/aliased': 'existing',
      },
    } as VoxAgentsConfig;
    const wrapper = mountWizard({ OPENAI_API_KEY: 'unrelated-key' }, retained);

    await discoverOpenRouter(wrapper);
    await choose(wrapper, 'setup-model', 'openrouter/new');
    await clickButton(wrapper, 'Next');
    await choose(wrapper, 'setup-judge', 'custom', 'openrouter/curated');
    await clickButton(wrapper, 'Next');
    expect(checked(wrapper, 'input[name="setup-quick"][value="openrouter/aliased"]')).toBe(true);
    await clickButton(wrapper, 'Next');

    expect(await save(wrapper)).toEqual({
      existing: { provider: 'anthropic', name: 'old-model' },
      strategist: 'existing',
      'openrouter/new': { provider: 'openrouter', name: 'new', options: { reasoningEffort: 'high' } },
      'openrouter/curated': { provider: 'openrouter', name: 'curated-name', options: { concurrencyLimit: 1, reasoningEffort: 'low' } },
      'openrouter/aliased': 'existing',
      default: 'openrouter/new',
      evaluator: 'openrouter/curated',
      small: 'openrouter/aliased',
    });
    expect(api.updateCurrentConfig.mock.calls[0]![0].apiKeys)
      .toEqual({ OPENAI_API_KEY: 'unrelated-key', OPENROUTER_API_KEY: 'entered-key' });
    expect(push).toHaveBeenCalledWith({ path: '/session', query: { setup: 'llm' } });
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });

  it('defaults to no judge and clears earlier optional assignments when nothing is recommended', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'openrouter',
      models: [{ id: 'openrouter/model-a', name: 'Model A' }, { id: 'openrouter/model-b', name: 'Model B' }],
    });
    const wrapper = mountWizard({}, tieredConfig);

    await discoverOpenRouter(wrapper);
    expect(checked(wrapper, 'input[value="openrouter/model-a"]')).toBe(false);
    expect(button(wrapper, 'Next').attributes('disabled')).toBeDefined();
    await choose(wrapper, 'setup-model', 'openrouter/model-a');
    await clickButton(wrapper, 'Next');
    expect(checked(wrapper, 'input[name="setup-judge"][value=""]')).toBe(true);
    await clickButton(wrapper, 'Next');

    expect(currentStep(wrapper)).toContain('Ready to play');
    const saved = await save(wrapper);
    expect(saved.default).toBe('openrouter/model-a');
    expect(saved).not.toHaveProperty('small');
    expect(saved).not.toHaveProperty('large');
    expect(saved).not.toHaveProperty('evaluator');
  });

  it('keeps a current judge, previews recommended helpers and skips both of them', async () => {
    const wrapper = mountWizard({}, tieredConfig);
    await discoverCodex(wrapper);
    expect(checked(wrapper, 'input[value="codex/terra"]')).toBe(true);
    await clickButton(wrapper, 'Next');
    expect(wrapper.find('.setup-tier-card .setup-wizard-badge').exists()).toBe(false);
    await choose(wrapper, 'setup-judge', 'keep');
    await clickButton(wrapper, 'Next');

    expect(currentStep(wrapper)).toContain('judge hands work to');
    expect(checked(wrapper, 'input[name="setup-quick"][value="codex/luna"]')).toBe(true);
    expect(checked(wrapper, 'input[name="setup-deep"][value="codex/sol"]')).toBe(true);
    await clickButton(wrapper, 'Skip: use Main AI for both');

    expect(currentStep(wrapper)).toContain('Ready to play');
    const saved = await save(wrapper);
    expect(saved).toMatchObject({ default: 'codex/terra', evaluator: 'existing' });
    expect(saved).not.toHaveProperty('small');
    expect(saved).not.toHaveProperty('large');
  });

  it('requires a model for a custom judge and saves a custom Deep AI while Quick uses Main', async () => {
    const wrapper = mountWizard();
    await discoverCodex(wrapper);
    await clickButton(wrapper, 'Next');
    await choose(wrapper, 'setup-judge', 'custom');
    expect(button(wrapper, 'Next').attributes('disabled')).toBeDefined();
    await choose(wrapper, 'setup-judge-model', 'codex/luna');
    await clickButton(wrapper, 'Next');

    await choose(wrapper, 'setup-quick', '');
    await choose(wrapper, 'setup-deep', 'custom');
    expect(button(wrapper, 'Next').attributes('disabled')).toBeDefined();
    await choose(wrapper, 'setup-deep-model', 'codex/nova');
    await clickButton(wrapper, 'Next');

    expect(summary(wrapper)).toMatchObject({
      'Main AI': 'terra', 'Judge AI': 'luna', 'Quick AI': 'Same as Main AI', 'Deep AI': 'nova',
    });
    const saved = await save(wrapper);
    expect(saved).toMatchObject({ default: 'codex/terra', evaluator: 'codex/luna', large: 'codex/nova' });
    expect(saved['codex/nova']).toEqual({ provider: 'codex', name: 'nova' });
    expect(saved).not.toHaveProperty('small');
  });

  it('preserves non-empty API-key drafts when the selected service has no credential fields', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'claude-code',
      models: [{ id: 'claude-code/claude-fable-5-1[1m]', name: 'claude-fable-5-1[1m]' }],
    });
    const wrapper = mountWizard({ OPENAI_API_KEY: 'unrelated-key' });
    await choosePath(wrapper, 'subscription', 'claude-code');
    await clickButton(wrapper, 'Check and continue');
    await flushPromises();
    await choose(wrapper, 'setup-model', 'claude-code/claude-fable-5-1[1m]');
    await clickButton(wrapper, 'Next');
    await clickButton(wrapper, 'Next');

    expect((await save(wrapper))['claude-code/claude-fable-5-1[1m]'])
      .toEqual({ provider: 'claude-code', name: 'claude-fable-5-1[1m]' });
    expect(api.updateCurrentConfig.mock.calls[0]![0].apiKeys).toEqual({ OPENAI_API_KEY: 'unrelated-key' });
  });

  it('hands the play style it was opened for to game setup', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model', name: 'model' }] });
    const wrapper = mountWizard();
    await wrapper.setProps({ playStyle: 'diplomats' });
    await discoverOpenRouter(wrapper);
    await choose(wrapper, 'setup-model', 'openrouter/model');
    await clickButton(wrapper, 'Next');
    await clickButton(wrapper, 'Next');
    await save(wrapper);

    expect(push).toHaveBeenCalledWith({ path: '/session', query: { setup: 'diplomats' } });
  });

  it('hands back the setup the player was starting', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model', name: 'model' }] });
    const wrapper = mountWizard();
    await wrapper.setProps({ start: { name: 'Friday & friends', way: 'open' } });
    await discoverOpenRouter(wrapper);
    await choose(wrapper, 'setup-model', 'openrouter/model');
    await clickButton(wrapper, 'Next');
    await clickButton(wrapper, 'Next');
    await save(wrapper);

    expect(push).toHaveBeenLastCalledWith({ path: '/session', query: { setup: 'llm', start: 'Friday & friends', way: 'open' } });
  });

  it('keeps the confirmation open when saving fails and completes on a later save', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model', name: 'model' }] });
    api.updateCurrentConfig.mockRejectedValueOnce(new Error('The settings file is unavailable.'));
    const wrapper = mountWizard();
    await discoverOpenRouter(wrapper);
    await choose(wrapper, 'setup-model', 'openrouter/model');
    await clickButton(wrapper, 'Next');
    await clickButton(wrapper, 'Next');
    await save(wrapper);

    expect(wrapper.get('.setup-wizard-error-panel').text()).toContain('The settings file is unavailable.');
    expect(currentStep(wrapper)).toContain('Ready to play');
    expect(wrapper.emitted('update:visible')).toBeUndefined();
    expect(push).not.toHaveBeenCalled();

    await save(wrapper);
    expect(push).toHaveBeenCalledWith({ path: '/session', query: { setup: 'llm' } });
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });

  it('retries a failed ChatGPT sign-in start and moves on once sign-in is ready', async () => {
    vi.useFakeTimers();
    api.startCodexLogin
      .mockRejectedValueOnce(new Error('Sign-in could not start.'))
      .mockResolvedValueOnce({ state: 'starting' });
    api.getCodexLoginStatus
      .mockResolvedValueOnce({
        state: 'starting',
        login: { verificationUrl: 'https://example.com/login', userCode: 'ABCD-EFGH' },
        error: null,
      })
      .mockResolvedValue({ state: 'ready', login: null, error: null });
    api.discoverModels.mockResolvedValue({ provider: 'codex', models: [{ id: 'codex/gpt-5', name: 'gpt-5' }] });
    const wrapper = mountWizard();

    await choosePath(wrapper, 'subscription', 'codex');
    await flushPromises();
    expect(wrapper.text()).toContain('Sign-in could not start.');
    expect(wrapper.text()).not.toContain('ABCD-EFGH');
    await clickButton(wrapper, 'Retry');
    await flushPromises();
    expect(wrapper.text()).toContain('ABCD-EFGH');
    await clickButton(wrapper, 'Copy code');
    await flushPromises();
    expect(wrapper.find('.setup-wizard-error').exists()).toBe(true);
    expect(api.discoverModels).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    await flushPromises();
    expect(api.discoverModels).toHaveBeenCalledWith('codex', {});
    expect(currentStep(wrapper)).toContain('Main AI');
    expect(wrapper.text()).toContain('codex/gpt-5');
  });

  it('stops checking ChatGPT sign-in after closing and after unmounting', async () => {
    vi.useFakeTimers();
    const wrapper = mountWizard();
    await choosePath(wrapper, 'subscription', 'codex');
    await flushPromises();
    api.getCodexLoginStatus.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.getCodexLoginStatus).toHaveBeenCalled();
    await clickButton(wrapper, 'Cancel');
    api.getCodexLoginStatus.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.getCodexLoginStatus).not.toHaveBeenCalled();

    await wrapper.setProps({ visible: false });
    await wrapper.setProps({ visible: true });
    await choosePath(wrapper, 'subscription', 'codex');
    await flushPromises();
    wrapper.unmount();
    api.getCodexLoginStatus.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.getCodexLoginStatus).not.toHaveBeenCalled();
  });
});
