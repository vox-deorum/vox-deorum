import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent } from 'vue';
import SetupWizard from '@/components/config/SetupWizard.vue';
import type { ModelRole } from '@/presentation/model-options';
import { modelCatalog } from '@/stores/model-catalog';
import { ModelDiscoveryError, type ModelDiscoveryErrorKind } from '@/api/client';
import type { VoxAgentsConfig } from '@/utils/types';
import { ButtonStub } from '../../../helpers/stubs.js';

const { api, push } = vi.hoisted(() => ({
  api: {
    discoverModels: vi.fn(),
    startCodexLogin: vi.fn(),
    getCodexLoginStatus: vi.fn(),
    startClaudeCodeLogin: vi.fn(),
    getClaudeCodeLoginStatus: vi.fn(),
    getCurrentConfig: vi.fn(),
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
  props: ['modelValue', 'inputId'],
  emits: ['update:modelValue'],
  template: '<input :id="inputId" class="password-stub" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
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
    Select: {
      props: ['modelValue', 'inputId', 'options'],
      emits: ['update:modelValue'],
      template: '<select :id="inputId" :value="modelValue" @change="$emit(\'update:modelValue\', $event.target.value)"><option v-for="item in options.flatMap(group => group.items)" :value="item.value">{{ item.label }}</option></select>',
    },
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
    { id: 'codex/terra', provider: 'codex', name: 'terra' },
    { id: 'codex/luna', provider: 'codex', name: 'luna' },
    { id: 'codex/sol', provider: 'codex', name: 'sol' },
    { id: 'codex/nova', provider: 'codex', name: 'nova' },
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
  if (provider) await choose(wrapper, 'setup-service', provider);
  await clickButton(wrapper, 'Continue');
}

/** Reach the Main AI list through OpenRouter with an entered key. */
async function discoverOpenRouter(wrapper: VueWrapper): Promise<void> {
  await choosePath(wrapper, 'api', 'openrouter');
  await wrapper.get('#setup-OPENROUTER_API_KEY').setValue('entered-key');
  await clickButton(wrapper, 'Find models');
  await flushPromises();
}

/** Reach the Main AI list through a ChatGPT sign-in that is already ready. */
async function discoverCodex(wrapper: VueWrapper): Promise<void> {
  api.getCodexLoginStatus.mockResolvedValue({ state: 'ready', phase: null, login: null, error: null });
  api.discoverModels.mockResolvedValue(codexModels);
  await choosePath(wrapper, 'subscription', 'codex');
  await flushPromises();
}

/** Press Connect for Claude Code with a sign-in that is already ready. */
async function connectClaude(wrapper: VueWrapper): Promise<void> {
  api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'ready', error: null });
  await clickButton(wrapper, 'Connect');
  await flushPromises();
}

/** List the footer's buttons, which must never offer a second sign-in while one runs. */
function footerButtons(wrapper: VueWrapper): string[] {
  return wrapper.findAll('footer .p-btn').map(node => node.text());
}

/** Pick a radio choice in one named group. */
async function choose(wrapper: VueWrapper, group: string, value: string): Promise<void> {
  await wrapper.get(`input[name="${group}"][value="${value}"]`).setValue(true);
}

/** Save from the model list and return the model entries sent to the server. */
async function save(wrapper: VueWrapper, label = 'Save changes'): Promise<Record<string, unknown>> {
  await clickButton(wrapper, label);
  await flushPromises();
  const calls = api.updateCurrentConfig.mock.calls;
  return calls[calls.length - 1]![0].config.llms;
}

describe('SetupWizard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    modelCatalog.models = [];
    api.startCodexLogin.mockResolvedValue({ state: 'starting' });
    api.getCodexLoginStatus.mockResolvedValue({ state: 'starting', phase: 'preparing', login: null, error: null });
    api.startClaudeCodeLogin.mockResolvedValue({ state: 'preparing' });
    api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'preparing', error: null });
    api.updateCurrentConfig.mockResolvedValue({ success: true });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('marks the current step and requires a door and service before progressing', async () => {
    const wrapper = mountWizard();
    expect(currentStep(wrapper)).toContain('connect');
    expect(button(wrapper, 'Continue').attributes('disabled')).toBeDefined();

    await wrapper.get('input[value="subscription"]').setValue(true);
    expect(button(wrapper, 'Continue').attributes('disabled')).toBeDefined();
    await choose(wrapper, 'setup-service', 'synthetic');
    expect(button(wrapper, 'Continue').attributes('disabled')).toBeUndefined();

    await clickButton(wrapper, 'Continue');
    expect(currentStep(wrapper)).toContain('Connect to');
  });

  it('returns to the selected play style without resuming a start or saving models', async () => {
    const wrapper = mountWizard();
    await wrapper.setProps({ playStyle: 'llm', leaders: 1, start: { name: 'starter', way: 'new' } });
    expect(wrapper.text()).toContain('1 LLM leader needs');
    await clickButton(wrapper, 'Change play style');
    expect(push).toHaveBeenCalledWith({ path: '/session', query: { setup: 'llm' } });
    expect(api.discoverModels).not.toHaveBeenCalled();
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();
  });

  it('uses saved credentials that arrive while open and submits the edited value once', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model-a', provider: 'openrouter', name: 'Model A' }] });
    const wrapper = mountWizard();
    await wrapper.setProps({ apiKeys: { OPENROUTER_API_KEY: 'loaded-key' } });
    await choosePath(wrapper, 'api', 'openrouter');

    expect((wrapper.get('#setup-OPENROUTER_API_KEY').element as HTMLInputElement).value).toBe('loaded-key');
    await wrapper.get('#setup-OPENROUTER_API_KEY').setValue('new-key');
    await clickButton(wrapper, 'Find models');
    await flushPromises();

    expect(api.discoverModels.mock.calls).toEqual([['openrouter', { OPENROUTER_API_KEY: 'new-key' }]]);
    expect(currentStep(wrapper)).toContain('Main AI');
  });

  it('sorts and filters models by stable id without losing the selection', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'openrouter',
      models: ['zeta', 'alpha', 'beta', 'gamma', 'delta'].map(name => ({ id: `openrouter/${name}`, provider: 'openrouter', name })),
    });
    const wrapper = mountWizard();
    await discoverOpenRouter(wrapper);
    const listed = () => wrapper.findAll('.setup-wizard-model strong').map(node => node.text());
    expect(listed()).toEqual(['alpha', 'beta', 'delta', 'gamma', 'zeta']);
    await choose(wrapper, 'setup-model', 'openrouter/alpha');
    await wrapper.get('#setup-model-filter').setValue('zeta');
    expect(listed()).toEqual(['alpha', 'zeta']);
    await wrapper.get('#setup-model-filter').setValue('missing');
    expect(listed()).toEqual(['alpha']);
    expect(wrapper.find('.setup-wizard-empty').exists()).toBe(true);
    await wrapper.get('#setup-model-filter').setValue('');
    expect(checked(wrapper, 'input[value="openrouter/alpha"]')).toBe(true);
  });

  it('filters non-chat models before recommending or saving a Main AI', async () => {
    api.discoverModels.mockResolvedValue({
      models: [
        { id: 'openai/text-embedding-test', provider: 'openai', name: 'text-embedding-test' },
        { id: 'openai/chat', provider: 'openai', name: 'chat' },
      ],
      recommendedTiers: { default: 'openai/text-embedding-test' },
    });
    const wrapper = mountWizard();
    await choosePath(wrapper, 'api', 'openai');
    await wrapper.get('#setup-OPENAI_API_KEY').setValue('  test  ');
    await clickButton(wrapper, 'Find models');
    await flushPromises();
    expect(api.discoverModels).toHaveBeenCalledWith('openai', { OPENAI_API_KEY: 'test' });
    expect(wrapper.find('input[value="openai/text-embedding-test"]').exists()).toBe(false);
    expect(button(wrapper, 'Save changes').attributes('disabled')).toBeDefined();
    await choose(wrapper, 'setup-model', 'openai/chat');
    expect((await save(wrapper)).default).toBe('openai/chat');
  });

  it('never sends a stored key to a different local server and clears it on save', async () => {
    const wrapper = mountWizard({ OPENAI_COMPATIBLE_URL: 'http://server/v1', OPENAI_COMPATIBLE_API_KEY: 'private' });
    api.discoverModels.mockResolvedValue({ models: [{ id: 'openai-compatible/local', provider: 'openai-compatible', name: 'local' }] });
    await choosePath(wrapper, 'local', 'ollama');
    await clickButton(wrapper, 'Find models');
    await flushPromises();
    expect(api.discoverModels).toHaveBeenCalledWith('openai-compatible', {
      OPENAI_COMPATIBLE_URL: 'http://127.0.0.1:11434/v1', OPENAI_COMPATIBLE_API_KEY: '',
    });
    await choose(wrapper, 'setup-model', 'openai-compatible/local');
    await save(wrapper);
    expect(api.updateCurrentConfig.mock.calls[0]![0].apiKeys.OPENAI_COMPATIBLE_API_KEY).toBe('');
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
      await clickButton(wrapper, kind === kinds[0] ? 'Find models' : 'Try again');
      await flushPromises();
      guidance[kind] = wrapper.get('.setup-wizard-error-panel p').text();
      expect(button(wrapper, 'Try again').attributes('disabled')).toBeUndefined();
      expect(button(wrapper, 'Back').exists()).toBe(true);
    }

    for (const kind of kinds) {
      expect(guidance[kind]).not.toContain('raw failure');
      for (const other of kinds) expect(cues[other].test(guidance[kind]!)).toBe(other === kind);
    }
    expect(currentStep(wrapper)).toContain('Connect to');
  });

  it('saves discovered and existing definitions, keeping user options and aliases', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'openrouter',
      models: [
        { id: 'openrouter/new', provider: 'openrouter', name: 'new', recommendedOptions: { reasoningEffort: 'high' } },
        { id: 'openrouter/curated', provider: 'openrouter', name: 'curated', recommendedOptions: { concurrencyLimit: 1, reasoningEffort: 'high' } },
        { id: 'openrouter/aliased', provider: 'openrouter', name: 'aliased' },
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
    await clickButton(wrapper, 'Customize models');
    await wrapper.get('input[name="use-judge"]').setValue(true);
    await wrapper.get('#evaluator').setValue('openrouter/curated');
    expect((wrapper.get('#small').element as HTMLSelectElement).value).toBe('openrouter/aliased');
    await clickButton(wrapper, 'Done');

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
    expect(push).not.toHaveBeenCalled();
    expect(wrapper.emitted('update:visible')).toEqual([[false]]);
  });

  it('requires a main model and removes the previous roles only when explicitly disabled', async () => {
    api.discoverModels.mockResolvedValue({ models: [{ id: 'openrouter/model-a', provider: 'openrouter', name: 'Model A' }] });
    const wrapper = mountWizard({}, tieredConfig);
    await discoverOpenRouter(wrapper);
    expect(button(wrapper, 'Save changes').attributes('disabled')).toBeDefined();
    await choose(wrapper, 'setup-model', 'openrouter/model-a');
    await clickButton(wrapper, 'Customize models');
    await wrapper.get('input[name="use-judge"]').setValue(false);
    await clickButton(wrapper, 'Done');
    expect(wrapper.text()).toContain('remove');
    const saved = await save(wrapper);
    expect(saved.default).toBe('openrouter/model-a');
    expect(saved).not.toHaveProperty('small');
    expect(saved).not.toHaveProperty('large');
    expect(saved).not.toHaveProperty('evaluator');
  });

  it('keeps inline Main AI options and manual tiers when Done leaves the Judge off', async () => {
    const main = { provider: 'codex', name: 'terra', options: { concurrencyLimit: 2 } };
    const llms = { ...config.llms, default: main, small: 'existing', large: 'existing' };
    const wrapper = mountWizard({}, { ...config, llms });
    api.getCodexLoginStatus.mockResolvedValue({ state: 'ready', phase: null, login: null, error: null });
    api.discoverModels.mockResolvedValue(codexModels);
    await clickButton(wrapper, 'Continue');
    await flushPromises();
    await clickButton(wrapper, 'Customize models');
    await clickButton(wrapper, 'Done');
    expect(await save(wrapper)).toEqual(llms);
  });

  it('ignores a late save response after navigating away', async () => {
    const wrapper = mountWizard();
    await wrapper.setProps({ playStyle: 'llm', start: { name: 'starter', way: 'new' } });
    await discoverCodex(wrapper);
    let finish!: () => void;
    api.updateCurrentConfig.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    await clickButton(wrapper, 'Save and start game');
    wrapper.unmount();
    finish();
    await flushPromises();
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps prior assignments when customization is cancelled after changing service', async () => {
    const wrapper = mountWizard({}, tieredConfig);
    await discoverCodex(wrapper);
    expect(checked(wrapper, 'input[value="codex/terra"]')).toBe(true);
    await clickButton(wrapper, 'Customize models');
    await wrapper.get('input[name="use-judge"]').setValue(false);
    await clickButton(wrapper, 'Cancel');
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();
    expect(await save(wrapper)).toMatchObject({ ...tieredConfig.llms, default: 'codex/terra' });
  });

  it('saves a custom judge and Deep AI while Quick uses Main', async () => {
    const wrapper = mountWizard();
    await discoverCodex(wrapper);
    await clickButton(wrapper, 'Customize models');
    expect(checked(wrapper, 'input[name="use-judge"]')).toBe(false);
    await wrapper.get('input[name="use-judge"]').setValue(true);
    await wrapper.get('#evaluator').setValue('codex/luna');
    await wrapper.get('#small').setValue('choice:main');
    await wrapper.get('#large').setValue('codex/nova');
    await clickButton(wrapper, 'Done');
    expect(wrapper.get('.setup-model-review').text()).toContain('Judge: luna · Quick: Main AI · Deep: nova');
    const saved = await save(wrapper);
    expect(saved).toMatchObject({ default: 'codex/terra', evaluator: 'codex/luna', large: 'codex/nova' });
    expect(saved['codex/nova']).toEqual({ provider: 'codex', name: 'nova' });
    expect(saved).not.toHaveProperty('small');
  });

  it('prefers a listed saved model to the service recommendation when reopening Settings', async () => {
    const wrapper = mountWizard({}, { ...config, llms: { default: 'codex/nova' } });
    expect(checked(wrapper, 'input[value="codex"]')).toBe(true);
    api.getCodexLoginStatus.mockResolvedValue({ state: 'ready', phase: null, login: null, error: null });
    api.discoverModels.mockResolvedValue(codexModels);
    await clickButton(wrapper, 'Continue');
    await flushPromises();
    expect(checked(wrapper, 'input[value="codex/nova"]')).toBe(true);
    expect((await save(wrapper)).default).toBe('codex/nova');
  });

  it('preserves non-empty API-key drafts when the selected service has no credential fields', async () => {
    api.discoverModels.mockResolvedValue({
      provider: 'claude-code',
      models: [{ id: 'claude-code/claude-fable-5-1[1m]', provider: 'claude-code', name: 'claude-fable-5-1[1m]' }],
    });
    const wrapper = mountWizard({ OPENAI_API_KEY: 'unrelated-key' });
    await choosePath(wrapper, 'subscription', 'claude-code');
    await connectClaude(wrapper);
    await choose(wrapper, 'setup-model', 'claude-code/claude-fable-5-1[1m]');

    expect((await save(wrapper))['claude-code/claude-fable-5-1[1m]'])
      .toEqual({ provider: 'claude-code', name: 'claude-fable-5-1[1m]' });
    expect(api.updateCurrentConfig.mock.calls[0]![0].apiKeys).toEqual({ OPENAI_API_KEY: 'unrelated-key' });
  });

  it('hands the play style it was opened for to game setup', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model', provider: 'openrouter', name: 'model' }] });
    const wrapper = mountWizard();
    await wrapper.setProps({ playStyle: 'diplomats' });
    await discoverOpenRouter(wrapper);
    await choose(wrapper, 'setup-model', 'openrouter/model');
    await save(wrapper, 'Save and continue');

    expect(push).toHaveBeenCalledWith({ path: '/session', query: { setup: 'diplomats' } });
  });

  it('hands back the setup the player was starting', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model', provider: 'openrouter', name: 'model' }] });
    const wrapper = mountWizard();
    await wrapper.setProps({ start: { name: 'Friday & friends', way: 'open' } });
    await discoverOpenRouter(wrapper);
    await choose(wrapper, 'setup-model', 'openrouter/model');
    await save(wrapper, 'Save and open Civ V');

    expect(push).toHaveBeenLastCalledWith({ path: '/session', query: { setup: 'llm', start: 'Friday & friends', way: 'open' } });
  });

  it('keeps the confirmation open when saving fails and completes on a later save', async () => {
    api.discoverModels.mockResolvedValue({ provider: 'openrouter', models: [{ id: 'openrouter/model', provider: 'openrouter', name: 'model' }] });
    api.updateCurrentConfig.mockRejectedValueOnce(new Error('The settings file is unavailable.'));
    const wrapper = mountWizard();
    await discoverOpenRouter(wrapper);
    await choose(wrapper, 'setup-model', 'openrouter/model');
    await save(wrapper);

    expect(wrapper.get('.setup-wizard-error-panel').text()).toContain('The settings file is unavailable.');
    expect(currentStep(wrapper)).toContain('Main AI');
    expect(wrapper.emitted('update:visible')).toBeUndefined();
    expect(push).not.toHaveBeenCalled();

    await save(wrapper);
    expect(push).not.toHaveBeenCalled();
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
        phase: 'signing-in',
        login: { verificationUrl: 'https://example.com/login', userCode: 'ABCD-EFGH' },
        error: null,
      })
      .mockResolvedValue({ state: 'ready', phase: null, login: null, error: null });
    api.discoverModels.mockResolvedValue({ provider: 'codex', models: [{ id: 'codex/gpt-5', provider: 'codex', name: 'gpt-5' }] });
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
    expect(wrapper.text()).toContain('gpt-5');
    expect(wrapper.text()).not.toContain('ABCD-EFGH');
  });

  it('stops checking ChatGPT sign-in after closing and after unmounting', async () => {
    vi.useFakeTimers();
    const wrapper = mountWizard();
    await choosePath(wrapper, 'subscription', 'codex');
    await flushPromises();
    api.getCodexLoginStatus.mockClear();
    await vi.advanceTimersByTimeAsync(2000);
    expect(api.getCodexLoginStatus).toHaveBeenCalled();
    await wrapper.setProps({ visible: false });
    api.getCodexLoginStatus.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.getCodexLoginStatus).not.toHaveBeenCalled();

    await wrapper.setProps({ visible: true });
    await choosePath(wrapper, 'subscription', 'codex');
    await flushPromises();
    wrapper.unmount();
    api.getCodexLoginStatus.mockClear();
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.getCodexLoginStatus).not.toHaveBeenCalled();
  });

  it('tells the Codex download apart from the ChatGPT sign-in', async () => {
    vi.useFakeTimers();
    const wrapper = mountWizard();
    await choosePath(wrapper, 'subscription', 'codex');
    await flushPromises();
    expect(wrapper.get('[aria-live]').text()).toMatch(/download/i);
    expect(footerButtons(wrapper)).toEqual(['Back']);

    api.getCodexLoginStatus.mockResolvedValue({ state: 'starting', phase: 'signing-in', login: null, error: null });
    await vi.advanceTimersByTimeAsync(2000);
    expect(wrapper.get('[aria-live]').text()).toMatch(/sign-in/i);
    expect(wrapper.get('[aria-live]').text()).not.toMatch(/download/i);
  });

  it('waits for the error of a Codex program that just ended', async () => {
    vi.useFakeTimers();
    api.getCodexLoginStatus
      .mockResolvedValueOnce({ state: 'stopped', phase: null, login: null, error: null })
      .mockResolvedValue({ state: 'stopped', phase: null, login: null, error: 'The proxy exited.' });
    const wrapper = mountWizard();
    await choosePath(wrapper, 'subscription', 'codex');
    await flushPromises();
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(wrapper.get('[role="alert"]').text()).toBe('The proxy exited.');
    expect(footerButtons(wrapper)).toEqual(['Back', 'Retry']);
  });

  describe('for Claude Code', () => {
    const models = { provider: 'claude-code', models: [{ id: 'claude-code/sonnet', provider: 'claude-code', name: 'sonnet' }] };

    /** Mount the wizard at the Claude Code step. */
    async function openClaude(): Promise<VueWrapper> {
      const wrapper = mountWizard();
      await choosePath(wrapper, 'subscription', 'claude-code');
      await flushPromises();
      return wrapper;
    }

    beforeEach(() => {
      vi.useFakeTimers();
      api.discoverModels.mockResolvedValue(models);
    });

    it('starts nothing before Connect, then follows the download and the browser sign-in to the models', async () => {
      const wrapper = await openClaude();
      await vi.advanceTimersByTimeAsync(5000);
      expect(api.startClaudeCodeLogin).not.toHaveBeenCalled();
      expect(api.getClaudeCodeLoginStatus).not.toHaveBeenCalled();

      await clickButton(wrapper, 'Connect');
      await flushPromises();
      expect(wrapper.find('.spinner-stub').exists()).toBe(true);
      expect(wrapper.get('[aria-live]').text()).toMatch(/download/i);
      expect(footerButtons(wrapper)).toEqual(['Back']);

      api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'signing-in', error: null });
      await vi.advanceTimersByTimeAsync(2000);
      expect(wrapper.get('[aria-live]').text()).toMatch(/browser/i);
      expect(wrapper.get('[aria-live]').text()).not.toMatch(/download/i);
      expect(footerButtons(wrapper)).toEqual(['Back']);
      expect(api.discoverModels).not.toHaveBeenCalled();

      api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'ready', error: null });
      await vi.advanceTimersByTimeAsync(2000);
      expect(api.discoverModels).toHaveBeenCalledWith('claude-code', {});
      expect(wrapper.find('input[value="claude-code/sonnet"]').exists()).toBe(true);
      expect(api.startClaudeCodeLogin).toHaveBeenCalledTimes(1);

      api.getClaudeCodeLoginStatus.mockClear();
      await vi.advanceTimersByTimeAsync(5000);
      expect(api.getClaudeCodeLoginStatus).not.toHaveBeenCalled();
    });

    it('goes from Connect straight to the models when already signed in', async () => {
      const wrapper = await openClaude();
      await connectClaude(wrapper);
      expect(wrapper.find('input[value="claude-code/sonnet"]').exists()).toBe(true);
    });

    it('shows why the setup failed and retries it', async () => {
      const wrapper = await openClaude();
      api.startClaudeCodeLogin.mockRejectedValueOnce(new Error('The portal is busy.'));
      await clickButton(wrapper, 'Connect');
      await flushPromises();
      expect(wrapper.get('[role="alert"]').text()).toBe('The portal is busy.');

      api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'stopped', error: 'The download failed.' });
      await clickButton(wrapper, 'Retry');
      await flushPromises();
      expect(wrapper.get('[role="alert"]').text()).toBe('The download failed.');
      expect(footerButtons(wrapper)).toEqual(['Back', 'Retry']);

      api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'ready', error: null });
      await clickButton(wrapper, 'Retry');
      await flushPromises();
      expect(wrapper.find('input[value="claude-code/sonnet"]').exists()).toBe(true);
    });

    it('offers Retry instead of checking forever when the setup was interrupted', async () => {
      const wrapper = await openClaude();
      await clickButton(wrapper, 'Connect');
      await flushPromises();
      api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'stopped', error: null });
      await vi.advanceTimersByTimeAsync(4000);
      expect(wrapper.find('[role="alert"]').exists()).toBe(true);
      expect(footerButtons(wrapper)).toEqual(['Back', 'Retry']);

      api.getClaudeCodeLoginStatus.mockClear();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(api.getClaudeCodeLoginStatus).not.toHaveBeenCalled();
    });

    it('signs in again when the model list is refused', async () => {
      const wrapper = await openClaude();
      api.discoverModels.mockRejectedValueOnce(new ModelDiscoveryError('expired', 'auth'));
      await connectClaude(wrapper);
      expect(wrapper.find('.setup-wizard-error-panel').exists()).toBe(true);
      expect(footerButtons(wrapper)).toEqual(['Back', 'Try again']);

      api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'signing-in', error: null });
      await clickButton(wrapper, 'Try again');
      await flushPromises();
      expect(api.startClaudeCodeLogin).toHaveBeenCalledTimes(2);
      expect(wrapper.find('.setup-wizard-error-panel').exists()).toBe(false);
      expect(footerButtons(wrapper)).toEqual(['Back']);

      api.getClaudeCodeLoginStatus.mockResolvedValue({ state: 'ready', error: null });
      await vi.advanceTimersByTimeAsync(2000);
      expect(wrapper.find('input[value="claude-code/sonnet"]').exists()).toBe(true);
    });

    it('stops checking after Back or closing, and follows the setup again on Connect', async () => {
      const wrapper = await openClaude();
      await clickButton(wrapper, 'Connect');
      await flushPromises();
      await clickButton(wrapper, 'Back');
      api.getClaudeCodeLoginStatus.mockClear();
      await vi.advanceTimersByTimeAsync(5000);
      expect(api.getClaudeCodeLoginStatus).not.toHaveBeenCalled();

      await clickButton(wrapper, 'Continue');
      await clickButton(wrapper, 'Connect');
      await flushPromises();
      expect(api.getClaudeCodeLoginStatus).toHaveBeenCalledTimes(1);
      await wrapper.setProps({ visible: false });
      await vi.advanceTimersByTimeAsync(5000);
      expect(api.getClaudeCodeLoginStatus).toHaveBeenCalledTimes(1);
      expect(api.discoverModels).not.toHaveBeenCalled();
    });
  });

  it('offers helpers from every connected service and defines each under its own provider', async () => {
    modelCatalog.models = [
      { id: 'anthropic/haiku', provider: 'anthropic', name: 'haiku', recommendedOptions: { reasoningEffort: 'low' } },
      { id: 'typesafe/jev', provider: 'typesafe', name: 'jev' },
      { id: 'codex/gone', provider: 'codex', name: 'gone' },
      { id: 'careful', provider: 'codex', name: 'terra', saved: true },
    ];
    const wrapper = mountWizard();
    await discoverCodex(wrapper);
    await clickButton(wrapper, 'Customize models');
    await wrapper.get('input[name="use-judge"]').setValue(true);
    const offered = (role: string) => wrapper.get(role).findAll('option').map(option => option.attributes('value'));
    expect(offered('#evaluator')).toEqual(expect.arrayContaining(['typesafe/jev', 'anthropic/haiku', 'codex/luna']));
    expect(offered('#small')).not.toContain('typesafe/jev');
    expect(offered('#small')).not.toContain('codex/gone');
    expect(offered('#small')).toContain('careful');
    expect(offered('#small').some(value => value?.startsWith('set-up'))).toBe(false);
    await wrapper.get('#evaluator').setValue('typesafe/jev');
    await wrapper.get('#small').setValue('anthropic/haiku');
    await clickButton(wrapper, 'Done');

    expect(await save(wrapper)).toMatchObject({
      evaluator: 'typesafe/jev', 'typesafe/jev': { provider: 'typesafe', name: 'jev' },
      small: 'anthropic/haiku', 'anthropic/haiku': { provider: 'anthropic', name: 'haiku', options: { reasoningEffort: 'low' } },
      default: 'codex/terra', 'codex/terra': { provider: 'codex', name: 'terra' },
    });
  });

  describe('for one model list', () => {
    /** Mount the wizard at one service, over a page with settings of its own. */
    function mountFor(service: string, modelRole: ModelRole = 'chat', apiKeys: Record<string, string> = {}): VueWrapper {
      return mount(SetupWizard, { props: { visible: true, apiKeys, config: null, service, modelRole }, global });
    }

    beforeEach(() => {
      // Someone changed the settings after the page behind loaded them.
      api.getCurrentConfig.mockResolvedValue({ config: { ...tieredConfig, prompts: 'mine' }, apiKeys: {} });
    });

    it('starts at the service and saves only its key and one model', async () => {
      api.discoverModels.mockResolvedValue({ models: [
        { id: 'openrouter/a', provider: 'openrouter', name: 'a', recommendedOptions: { reasoningEffort: 'high' } },
        { id: 'openrouter/b', provider: 'openrouter', name: 'b' },
      ] });
      const wrapper = mountFor('openrouter', 'chat', { OPENAI_API_KEY: 'unrelated' });
      expect(currentStep(wrapper)).toContain('OpenRouter');
      expect(button(wrapper, 'Cancel').exists()).toBe(true);
      await wrapper.get('#setup-OPENROUTER_API_KEY').setValue('entered-key');
      await clickButton(wrapper, 'Find models');
      await flushPromises();
      expect(wrapper.text()).not.toContain('Customize models');
      await choose(wrapper, 'setup-model', 'openrouter/a');
      await clickButton(wrapper, 'Use this model');
      await flushPromises();

      expect(api.updateCurrentConfig.mock.calls).toEqual([[{
        config: { ...tieredConfig, prompts: 'mine', llms: {
          ...tieredConfig.llms, 'openrouter/a': { provider: 'openrouter', name: 'a', options: { reasoningEffort: 'high' } },
        } },
        apiKeys: { OPENROUTER_API_KEY: 'entered-key' },
      }]]);
      expect(wrapper.emitted('connected')).toMatchObject([[{ model: { id: 'openrouter/a' }, apiKeys: { OPENROUTER_API_KEY: 'entered-key' } }]]);
      expect(push).not.toHaveBeenCalled();
    });

    it('offers only models that fit the list, and chooses a single one itself', async () => {
      api.discoverModels.mockResolvedValue({ models: [
        { id: 'openai/chat', provider: 'openai', name: 'chat' },
        { id: 'openai/text-embedding-3', provider: 'openai', name: 'text-embedding-3' },
      ] });
      for (const [role, id] of [['embedding', 'openai/text-embedding-3'], ['chat', 'openai/chat']] as const) {
        const wrapper = mountFor('openai', role, { OPENAI_API_KEY: 'key' });
        await clickButton(wrapper, 'Find models');
        await flushPromises();
        expect(wrapper.findAll('input[name="setup-model"]').map(input => input.attributes('value'))).toEqual([id]);
        expect(checked(wrapper, `input[value="${id}"]`)).toBe(true);
      }
    });

    it('sets up a service that only judges can use, but never offers it for the Main AI', async () => {
      api.discoverModels.mockResolvedValue({ models: [{ id: 'typesafe/jev', provider: 'typesafe', name: 'jev' }] });
      const judge = mountFor('typesafe', 'judge', { TYPESAFE_AI_API_KEY: 'key' });
      await clickButton(judge, 'Find models');
      await flushPromises();
      expect(checked(judge, 'input[value="typesafe/jev"]')).toBe(true);

      const main = mountWizard();
      await main.get('input[value="api"]').setValue(true);
      expect(main.find('input[value="typesafe"]').exists()).toBe(false);
    });

    it('starts a local model at the choice of server and clears the key of another one', async () => {
      api.discoverModels.mockResolvedValue({ models: [{ id: 'openai-compatible/local', provider: 'openai-compatible', name: 'local' }] });
      const wrapper = mountFor('openai-compatible', 'chat', { OPENAI_COMPATIBLE_URL: 'http://server/v1', OPENAI_COMPATIBLE_API_KEY: 'private' });
      expect(wrapper.find('input[name="setup-door"]').exists()).toBe(false);
      await choose(wrapper, 'setup-service', 'ollama');
      await clickButton(wrapper, 'Continue');
      await clickButton(wrapper, 'Find models');
      await flushPromises();
      await clickButton(wrapper, 'Use this model');
      await flushPromises();
      const apiKeys = { OPENAI_COMPATIBLE_URL: 'http://127.0.0.1:11434/v1', OPENAI_COMPATIBLE_API_KEY: '' };
      expect(api.updateCurrentConfig.mock.calls[0]![0].apiKeys).toEqual(apiKeys);
      expect(wrapper.emitted('connected')).toMatchObject([[{ apiKeys }]]);
    });

    it('keeps a saved definition of the chosen model', async () => {
      const mine = { provider: 'claude-code', name: 'sonnet', options: { concurrencyLimit: 4 } };
      api.getCurrentConfig.mockResolvedValue({ config: { ...config, llms: { 'claude-code/sonnet': mine } }, apiKeys: {} });
      api.discoverModels.mockResolvedValue({ models: [{ id: 'claude-code/sonnet', provider: 'claude-code', name: 'sonnet', recommendedOptions: { concurrencyLimit: 1 } }] });
      const wrapper = mountFor('claude-code');
      await connectClaude(wrapper);
      expect(await save(wrapper, 'Use this model')).toEqual({ 'claude-code/sonnet': mine });
      expect(api.updateCurrentConfig.mock.calls[0]![0]).not.toHaveProperty('apiKeys');
    });
  });
});
