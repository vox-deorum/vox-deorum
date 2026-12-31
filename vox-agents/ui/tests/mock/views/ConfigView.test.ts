import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ConfigView from '@/views/ConfigView.vue';
import ApiKeysSection from '@/components/config/ApiKeysSection.vue';
import AgentModelMappings from '@/components/config/AgentModelMappings.vue';
import ModelDefinitions from '@/components/config/ModelDefinitions.vue';
import SetupWizard from '@/components/config/SetupWizard.vue';
import { api } from '@/api/client';
import type { AgentMapping, DiscoveredModel, LLMConfig, VoxAgentsConfig } from '@/utils/types';

type ConfirmationRequest = { accept?: () => void };

const { confirmRequire, route } = vi.hoisted(() => ({
  confirmRequire: vi.fn(),
  route: { query: {} as Record<string, string> },
}));

vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ replace: vi.fn() }) }));

vi.mock('primevue/useconfirm', () => ({
  useConfirm: () => ({ require: confirmRequire }),
}));

vi.mock('@/api/client', () => ({
  api: {
    getAgents: vi.fn(),
    getConfigModels: vi.fn(),
    getCurrentConfig: vi.fn(),
    updateCurrentConfig: vi.fn(),
  },
}));

/** Mount the settings page and wait for its configuration to load. */
async function mountView(llms: VoxAgentsConfig['llms'] = {}, apiKeys: Record<string, string> = {}): Promise<VueWrapper> {
  vi.mocked(api.getCurrentConfig).mockResolvedValue({ apiKeys, config: { llms } as VoxAgentsConfig });
  const wrapper = mount(ConfigView, { shallow: true });
  await flushPromises();
  return wrapper;
}

/** Click one header action by its visible label. */
async function click(wrapper: VueWrapper, label: string): Promise<void> {
  const button = wrapper.findAll('button-stub').find(candidate => candidate.attributes('label') === label);
  if (!button) throw new Error(`Button "${label}" was not found.`);
  await button.trigger('click');
  await flushPromises();
}

type MappingProps = InstanceType<typeof AgentModelMappings>['$props'];
type SettingsChild = typeof AgentModelMappings | typeof ModelDefinitions | typeof SetupWizard;

/** Emit one child event and let the page re-render. */
async function emitFrom(wrapper: VueWrapper, child: SettingsChild, event: string, ...args: unknown[]): Promise<void> {
  wrapper.findComponent(child).vm.$emit(event, ...args);
  await wrapper.vm.$nextTick();
}

/** Read one typed prop from the assignments card. */
function assignments<K extends keyof MappingProps>(wrapper: VueWrapper, prop: K): MappingProps[K] {
  return wrapper.findComponent(AgentModelMappings).props(prop);
}

/** Choose a model in one of the lists: the card names the model first, then assigns it. */
async function choose(wrapper: VueWrapper, model: DiscoveredModel, assign: [event: string, ...args: unknown[]], keys: Record<string, string> = {}): Promise<void> {
  await emitFrom(wrapper, AgentModelMappings, 'choose', model, keys);
  await emitFrom(wrapper, AgentModelMappings, ...assign);
}

/** Configuration the wizard saves after replacing the unsaved Main AI and embedder. */
const wizardSaved: VoxAgentsConfig = {
  agent: { name: 'vox-deorum' },
  webui: { port: 5555, enabled: true },
  mcpServer: { transport: { type: 'http', endpoint: 'http://localhost' } },
  logging: { level: 'info' },
  llms: {
    'openrouter/new-chat': { provider: 'openrouter', name: 'new-chat' },
    'openai/new-embedder': { provider: 'openai', name: 'new-embedder', options: { embeddingSize: 1024 } },
    default: 'openrouter/new-chat',
    evaluator: 'openrouter/new-chat',
    embedder: 'openai/new-embedder',
  },
  configsDir: 'configs',
  episodeDbPath: 'episodes.duckdb',
  telemetryDir: 'telemetry',
};

/** Save the whole form and return the model entries sent to the server. */
async function saveAll(wrapper: VueWrapper): Promise<Record<string, unknown>> {
  await click(wrapper, 'Save All');
  const calls = vi.mocked(api.updateCurrentConfig).mock.calls;
  return calls[calls.length - 1]![0].config!.llms;
}

describe('ConfigView', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    route.query = {};
    // Loaded once for all tests, because the page keeps it.
    vi.mocked(api.getAgents).mockResolvedValue({ agents: [{ name: 'diplomat' }] as never });
    vi.mocked(api.getConfigModels).mockResolvedValue({ models: [], connected: [], loading: [], failures: [] });
  });

  it('opens guided setup from the header action and from a first-run link', async () => {
    const wrapper = await mountView();
    expect(wrapper.findComponent(SetupWizard).props('visible')).toBe(false);
    await click(wrapper, 'Setup wizard');
    expect(wrapper.findComponent(SetupWizard).props('visible')).toBe(true);

    route.query = { setup: 'diplomats' };
    const firstRun = await mountView();
    expect(firstRun.findComponent(SetupWizard).props()).toMatchObject({ visible: true, playStyle: 'diplomats', start: undefined });
    route.query = { setup: 'llm', start: 'Friday', way: 'open' };
    const resumed = await mountView();
    expect(resumed.findComponent(SetupWizard).props('start')).toEqual({ name: 'Friday', way: 'open' });
    await emitFrom(resumed, SetupWizard, 'update:visible', false);
    await click(resumed, 'Setup wizard');
    expect(resumed.findComponent(SetupWizard).props('start')).toBeUndefined();
    expect(resumed.findComponent(SetupWizard).props('playStyle')).toBeUndefined();
  });

  it('hands unsaved edits to the wizard and saves what the wizard wrote', async () => {
    const wrapper = await mountView();
    await emitFrom(wrapper, AgentModelMappings, 'update:tierModel', 'default', 'openrouter/unsaved-chat');
    await emitFrom(wrapper, AgentModelMappings, 'update:embedderModel', 'openai/unsaved-embedder');
    await emitFrom(wrapper, ModelDefinitions, 'update:models', [
      { id: 'openrouter/unsaved-chat', provider: 'openrouter', name: 'unsaved-chat', options: {} },
      { id: 'openai/unsaved-embedder', provider: 'openai', name: 'unsaved-embedder', options: { embeddingSize: 1536 } },
    ] satisfies LLMConfig[]);
    await click(wrapper, 'Setup wizard');

    expect((wrapper.findComponent(SetupWizard).props('config') as VoxAgentsConfig).llms).toMatchObject({
      default: 'openrouter/unsaved-chat',
      embedder: 'openai/unsaved-embedder',
      'openrouter/unsaved-chat': { provider: 'openrouter', name: 'unsaved-chat' },
      'openai/unsaved-embedder': { provider: 'openai', name: 'unsaved-embedder' },
    });

    await emitFrom(wrapper, SetupWizard, 'update:config', wizardSaved);
    expect(assignments(wrapper, 'mappings')).toHaveLength(0);
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ default: 'openrouter/new-chat', small: null });
    expect(assignments(wrapper, 'evaluatorModel')).toBe('openrouter/new-chat');
    expect(assignments(wrapper, 'embedderModel')).toBe('openai/new-embedder');

    expect(await saveAll(wrapper)).toEqual({
      'openrouter/new-chat': { id: 'openrouter/new-chat', provider: 'openrouter', name: 'new-chat' },
      'openai/new-embedder': { id: 'openai/new-embedder', provider: 'openai', name: 'new-embedder', options: { embeddingSize: 1024 } },
      default: 'openrouter/new-chat',
      evaluator: 'openrouter/new-chat',
      embedder: 'openai/new-embedder',
    });
  });

  it('saves tiers apart from agent assignments', async () => {
    const wrapper = await mountView({ 'openrouter/quick': { provider: 'openrouter', name: 'quick' }, small: 'openrouter/quick' });
    expect(assignments(wrapper, 'mappings')).toHaveLength(0);
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ default: null, small: 'openrouter/quick' });

    await emitFrom(wrapper, AgentModelMappings, 'update:tierModel', 'default', 'openrouter/new-chat-model');
    await emitFrom(wrapper, AgentModelMappings, 'update:embedderModel', 'openai/new-embedder');
    await emitFrom(wrapper, AgentModelMappings, 'update:mappings', [{ agent: 'Strategist', model: 'openrouter/quick' }]);

    expect(assignments(wrapper, 'mappings').map(mapping => mapping.agent)).toEqual(['Strategist']);
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ default: 'openrouter/new-chat-model', small: 'openrouter/quick' });
    expect(await saveAll(wrapper)).toMatchObject({
      default: 'openrouter/new-chat-model',
      small: 'openrouter/quick',
      Strategist: 'openrouter/quick',
      embedder: 'openai/new-embedder',
    });
  });

  it('defines chosen models locally, keeps an existing definition for a duplicate and saves both', async () => {
    const wrapper = await mountView();
    await emitFrom(wrapper, ModelDefinitions, 'update:models', [
      { id: 'openrouter/existing', provider: 'openrouter', name: 'curated-name', options: { reasoningEffort: 'low' } },
    ] satisfies LLMConfig[]);
    await emitFrom(wrapper, AgentModelMappings, 'update:mappings', [
      { agent: 'Strategist', model: 'old-model' },
      { agent: 'Diplomat', model: 'old-model' },
    ] satisfies AgentMapping[]);

    await choose(wrapper, { id: 'openrouter/discovered', provider: 'openrouter', name: 'discovered', recommendedOptions: { reasoningEffort: 'high' } },
      ['update:mappings', [{ agent: 'Strategist', model: 'openrouter/discovered' }, { agent: 'Diplomat', model: 'old-model' }]]);
    await choose(wrapper, { id: 'openrouter/existing', provider: 'openrouter', name: 'replacement-name', recommendedOptions: { reasoningEffort: 'high' } },
      ['update:mappings', [{ agent: 'Strategist', model: 'openrouter/discovered' }, { agent: 'Diplomat', model: 'openrouter/existing' }]]);

    expect(wrapper.findComponent(ModelDefinitions).props('models').map((model: LLMConfig) => model.name))
      .toEqual(['curated-name', 'discovered']);
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();
    expect(await saveAll(wrapper)).toEqual({
      'openrouter/existing': { id: 'openrouter/existing', provider: 'openrouter', name: 'curated-name', options: { reasoningEffort: 'low' } },
      'openrouter/discovered': { id: 'openrouter/discovered', provider: 'openrouter', name: 'discovered', options: { reasoningEffort: 'high' } },
      Strategist: 'openrouter/discovered',
      Diplomat: 'openrouter/existing',
    });
  });

  it('assigns chosen tier and embedder models and saves a cleared tier as unset', async () => {
    const wrapper = await mountView();
    await choose(wrapper, { id: 'openrouter/deep', provider: 'openrouter', name: 'deep-chat' }, ['update:tierModel', 'large', 'openrouter/deep']);
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ large: 'openrouter/deep' });
    await choose(wrapper, { id: 'openai/embed', provider: 'openai', name: 'embed', recommendedOptions: { embeddingSize: 1536 } }, ['update:embedderModel', 'openai/embed']);
    expect(assignments(wrapper, 'embedderModel')).toBe('openai/embed');

    await emitFrom(wrapper, AgentModelMappings, 'update:tierModel', 'large', null);
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ large: null });
    const saved = await saveAll(wrapper);
    expect(saved).toMatchObject({
      'openrouter/deep': { provider: 'openrouter', name: 'deep-chat' },
      'openai/embed': { provider: 'openai', name: 'embed', options: { embeddingSize: 1536 } },
      embedder: 'openai/embed',
    });
    expect(saved).not.toHaveProperty('large');
  });

  it('keeps assignments while another definition exists and confirms before clearing them', async () => {
    const wrapper = await mountView();
    await emitFrom(wrapper, ModelDefinitions, 'update:models', [
      { id: 'openrouter/shared', provider: 'openrouter', name: 'first', options: {} },
      { id: 'openrouter/shared', provider: 'openrouter', name: 'second', options: {} },
    ] satisfies LLMConfig[]);
    await emitFrom(wrapper, AgentModelMappings, 'update:mappings', [{ agent: 'Strategist', model: 'openrouter/shared' }]);
    const names = () => wrapper.findComponent(ModelDefinitions).props('models').map((model: LLMConfig) => model.name);

    await emitFrom(wrapper, ModelDefinitions, 'delete-model', 1);
    expect(names()).toEqual(['first']);
    expect(assignments(wrapper, 'mappings')).toEqual([{ agent: 'Strategist', model: 'openrouter/shared' }]);
    expect(confirmRequire).not.toHaveBeenCalled();

    await emitFrom(wrapper, ModelDefinitions, 'delete-model', 0);
    expect(names()).toEqual(['first']);
    (confirmRequire.mock.calls[0]?.[0] as ConfirmationRequest).accept?.();
    await wrapper.vm.$nextTick();
    expect(names()).toEqual([]);
    expect(assignments(wrapper, 'mappings')).toHaveLength(0);
  });

  it('clears a saved key together with its new server address, and never sends a key that was not set', async () => {
    const wrapper = await mountView({}, { OPENAI_COMPATIBLE_URL: 'http://old', OPENAI_COMPATIBLE_API_KEY: 'old-key' });
    const keys = wrapper.findComponent(ApiKeysSection);
    keys.vm.$emit('update:modelValue', { ...keys.props('modelValue'), OPENAI_COMPATIBLE_URL: 'http://new', OPENAI_COMPATIBLE_API_KEY: '' });
    await wrapper.vm.$nextTick();
    await saveAll(wrapper);
    expect(vi.mocked(api.updateCurrentConfig).mock.calls[0]![0].apiKeys).toEqual({ OPENAI_COMPATIBLE_URL: 'http://new', OPENAI_COMPATIBLE_API_KEY: '' });
  });

  it('saves a role that points to another role as it was written, together with the keys', async () => {
    const wrapper = await mountView({ default: 'openai/gpt-5', small: 'default' }, { OPENAI_API_KEY: 'key' });
    expect(await saveAll(wrapper)).toEqual({ default: 'openai/gpt-5', small: 'default' });
    expect(vi.mocked(api.updateCurrentConfig).mock.calls[0]![0].apiKeys).toEqual({ OPENAI_API_KEY: 'key' });
  });

  it('offers no definition under the name of what uses it', async () => {
    const model = { provider: 'openai', name: 'a' };
    const wrapper = await mountView({ default: model, 'diplomat.small': model, careful: model });
    expect(assignments(wrapper, 'definitions').map(({ id }) => id)).toEqual(['careful']);
  });

  it('keeps unsaved edits when a list sets up a service, and saves its key with them', async () => {
    const wrapper = await mountView({ 'openrouter/quick': { provider: 'openrouter', name: 'quick' }, small: 'openrouter/quick' });
    await emitFrom(wrapper, AgentModelMappings, 'update:tierModel', 'small', null);
    await choose(wrapper, { id: 'openai/new', provider: 'openai', name: 'new' }, ['update:tierModel', 'default', 'openai/new'], { OPENAI_API_KEY: 'from-wizard' });

    expect(assignments(wrapper, 'tierModels')).toEqual({ default: 'openai/new', small: null, large: null });
    expect(assignments(wrapper, 'definitions').map(({ id }) => id)).toEqual(['openrouter/quick', 'openai/new']);
    // The wizard saved the service. The page's own edits still wait for Save All.
    expect(api.updateCurrentConfig).not.toHaveBeenCalled();
    expect(await saveAll(wrapper)).toEqual({
      'openrouter/quick': { id: 'openrouter/quick', provider: 'openrouter', name: 'quick' },
      'openai/new': { id: 'openai/new', provider: 'openai', name: 'new' },
      default: 'openai/new',
    });
    expect(vi.mocked(api.updateCurrentConfig).mock.calls[0]![0].apiKeys).toEqual({ OPENAI_API_KEY: 'from-wizard' });
  });
});
