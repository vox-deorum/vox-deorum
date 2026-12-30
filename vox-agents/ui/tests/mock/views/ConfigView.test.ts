import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import ConfigView from '@/views/ConfigView.vue';
import AgentModelMappings from '@/components/config/AgentModelMappings.vue';
import ModelDiscoveryDialog from '@/components/config/ModelDiscoveryDialog.vue';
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
    getCurrentConfig: vi.fn(),
    updateCurrentConfig: vi.fn(),
  },
}));

/** Mount the settings page and wait for its configuration to load. */
async function mountView(llms: VoxAgentsConfig['llms'] = {}): Promise<VueWrapper> {
  vi.mocked(api.getCurrentConfig).mockResolvedValue({ apiKeys: {}, config: { llms } as VoxAgentsConfig });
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
type SettingsChild = typeof AgentModelMappings | typeof ModelDiscoveryDialog | typeof ModelDefinitions | typeof SetupWizard;

/** Emit one child event and let the page re-render. */
async function emitFrom(wrapper: VueWrapper, child: SettingsChild, event: string, ...args: unknown[]): Promise<void> {
  wrapper.findComponent(child).vm.$emit(event, ...args);
  await wrapper.vm.$nextTick();
}

/** Read one typed prop from the assignments card. */
function assignments<K extends keyof MappingProps>(wrapper: VueWrapper, prop: K): MappingProps[K] {
  return wrapper.findComponent(AgentModelMappings).props(prop);
}

/** Report whether the discovery dialog is open. */
function discoveryOpen(wrapper: VueWrapper): boolean {
  return wrapper.findComponent(ModelDiscoveryDialog).props('visible') as boolean;
}

/** Choose a model in the open discovery dialog, then close it the way the dialog does. */
async function discover(wrapper: VueWrapper, model: DiscoveredModel): Promise<void> {
  expect(discoveryOpen(wrapper)).toBe(true);
  await emitFrom(wrapper, ModelDiscoveryDialog, 'select', model);
  await emitFrom(wrapper, ModelDiscoveryDialog, 'update:visible', false);
  expect(discoveryOpen(wrapper)).toBe(false);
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
    vi.mocked(api.getAgents).mockResolvedValue({ agents: [] });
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

  it('offers synthesizable tier and embedder choices and saves tiers apart from agent assignments', async () => {
    const wrapper = await mountView({ 'openrouter/quick': { provider: 'openrouter', name: 'quick' }, small: 'openrouter/quick' });
    expect(assignments(wrapper, 'mappings')).toHaveLength(0);
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ default: null, small: 'openrouter/quick' });

    await emitFrom(wrapper, AgentModelMappings, 'update:tierModel', 'default', 'openrouter/new-chat-model');
    await emitFrom(wrapper, AgentModelMappings, 'update:embedderModel', 'openai/new-embedder');
    await emitFrom(wrapper, AgentModelMappings, 'update:mappings', [{ agent: 'Strategist', model: 'openrouter/quick' }]);

    expect(assignments(wrapper, 'availableModels')).toContainEqual({ label: 'openrouter/new-chat-model', value: 'openrouter/new-chat-model' });
    expect(assignments(wrapper, 'embeddingModels')).toContainEqual({ label: 'openai/new-embedder', value: 'openai/new-embedder' });
    expect(assignments(wrapper, 'mappings').map(mapping => mapping.agent)).toEqual(['Strategist']);
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ default: 'openrouter/new-chat-model', small: 'openrouter/quick' });
    expect(await saveAll(wrapper)).toMatchObject({
      default: 'openrouter/new-chat-model',
      small: 'openrouter/quick',
      Strategist: 'openrouter/quick',
      embedder: 'openai/new-embedder',
    });
  });

  it('adds discovered models locally, keeps an existing definition for a duplicate and saves both', async () => {
    const wrapper = await mountView();
    await emitFrom(wrapper, ModelDefinitions, 'update:models', [
      { id: 'openrouter/existing', provider: 'openrouter', name: 'curated-name', options: { reasoningEffort: 'low' } },
    ] satisfies LLMConfig[]);
    await emitFrom(wrapper, AgentModelMappings, 'update:mappings', [
      { agent: 'Strategist', model: 'old-model' },
      { agent: 'Diplomat', model: 'old-model' },
    ] satisfies AgentMapping[]);

    expect(discoveryOpen(wrapper)).toBe(false);
    await emitFrom(wrapper, AgentModelMappings, 'discover-model', 0);
    await discover(wrapper, { id: 'openrouter/discovered', provider: 'openrouter', name: 'discovered', recommendedOptions: { reasoningEffort: 'high' } });
    await emitFrom(wrapper, AgentModelMappings, 'discover-model', 1);
    await discover(wrapper, { id: 'openrouter/existing', provider: 'openrouter', name: 'replacement-name', recommendedOptions: { reasoningEffort: 'high' } });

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

  it('assigns discovered tier and embedder models and saves a cleared tier as unset', async () => {
    const wrapper = await mountView();
    expect(discoveryOpen(wrapper)).toBe(false);
    await emitFrom(wrapper, AgentModelMappings, 'discover-tier', 'large');
    await discover(wrapper, { id: 'openrouter/deep', provider: 'openrouter', name: 'deep-chat' });
    expect(assignments(wrapper, 'tierModels')).toMatchObject({ large: 'openrouter/deep' });
    await emitFrom(wrapper, AgentModelMappings, 'discover-embedder');
    await discover(wrapper, { id: 'openai/embed', provider: 'openai', name: 'embed', recommendedOptions: { embeddingSize: 1536 } });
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
});
