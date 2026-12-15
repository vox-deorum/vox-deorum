import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import type { AgentInfo, SessionConfigEntry } from '@/utils/types';
import { ButtonStub, InputTextStub } from '../../helpers/stubs.js';

let SessionView: typeof import('@/views/SessionView.vue').default;

const { api, routerReplace, route, store, confirm, toast } = vi.hoisted(() => ({
  api: {
    getSessionConfigs: vi.fn(),
    getAgents: vi.fn(),
    getPacingInterruptions: vi.fn(),
    startSession: vi.fn(),
    saveSessionConfig: vi.fn(),
    deleteSessionConfig: vi.fn(),
  },
  routerReplace: vi.fn(),
  route: { query: { setup: 'game' as string | undefined } },
  store: { fetchFreshSessionStatus: vi.fn(), startSessionPolling: vi.fn() },
  confirm: { require: vi.fn() },
  toast: { add: vi.fn() },
}));

vi.mock('@/api/client', async importOriginal => ({
  ...(await importOriginal<typeof import('@/api/client')>()),
  api,
}));

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ replace: routerReplace }),
}));

vi.mock('@/stores/session', () => ({
  sessionStatus: ref({ active: false }),
  loading: ref(false),
  error: ref(null),
  fetchFreshSessionStatus: store.fetchFreshSessionStatus,
  stopSession: vi.fn(),
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
  startSessionPolling: store.startSessionPolling,
}));

vi.mock('primevue/useconfirm', () => ({ useConfirm: () => confirm }));
vi.mock('primevue/usetoast', () => ({ useToast: () => toast }));

const SessionConfigListStub = defineComponent({
  name: 'SessionConfigList',
  props: ['configs', 'agents', 'globalLlms', 'highlightedConfigName', 'startingSession'],
  emits: ['create', 'advancedCreate', 'start', 'edit', 'duplicate', 'delete'],
  template: '<div class="config-list-stub" />',
});

const GameSetupWizardStub = defineComponent({
  name: 'GameSetupWizard',
  props: ['visible', 'startWithoutAgents', 'agents', 'agentsLoading', 'agentsError', 'globalLlms', 'existingConfigNames'],
  emits: ['update:visible', 'saved', 'retryAgents', 'advanced'],
  template: '<div class="game-wizard-stub" />',
});

const GameModeDialogStub = defineComponent({
  name: 'GameModeDialog',
  props: ['visible', 'loading'],
  emits: ['update:visible', 'select'],
  template: '<div class="game-mode-stub" />',
});

/** Builds a fresh saved configuration entry so no case can change another's input. */
function makeConfig(name = 'starter'): SessionConfigEntry {
  return {
    name,
    filename: `${name}.json`,
    updatedAt: '2026-08-01T12:00:00.000Z',
    type: 'strategist',
    autoPlay: false,
    llmPlayers: { 1: { strategist: 'simple-strategist' } },
  };
}

/** Builds a fresh agent catalogue. */
function makeAgents(): AgentInfo[] {
  return [{
    name: 'simple-strategist',
    displayName: 'Simple LLM Strategist',
    description: 'A direct strategist',
    tags: ['strategist'],
    modelSize: 'default',
    offeredInSetup: true,
  }];
}

/** Mount the view with the real advanced editor and event-capable stubs for the other session children. */
function mountView() {
  return mount(SessionView, {
    global: {
      stubs: {
        ActiveSessionPanel: true,
        PlayersSummaryDialog: true,
        SessionConfigList: SessionConfigListStub,
        GameSetupWizard: GameSetupWizardStub,
        GameModeDialog: GameModeDialogStub,
        Message: { template: '<div class="message-stub"><slot /></div>' },
        Dialog: { props: ['visible'], template: '<div v-if="visible" class="config-dialog"><slot /><slot name="footer" /></div>' },
        Card: { template: '<div><slot name="content" /></div>' },
        Button: ButtonStub,
        InputText: InputTextStub,
        Textarea: true,
        Checkbox: true,
        SessionRunControls: true,
        PlayerConfigEditor: true,
      },
    },
  });
}

/** Clicks Save in the open advanced editor. */
async function saveEditor(wrapper: ReturnType<typeof mount>): Promise<void> {
  const saveButton = wrapper.get('.config-dialog').findAll('button').find(button => button.text() === 'Save');
  if (!saveButton) throw new Error('Missing Save button.');
  await saveButton.trigger('click');
  await flushPromises();
}

/** Reports whether any toast was an error. */
function errorToastShown(): boolean {
  return toast.add.mock.calls.some(([message]) => message.severity === 'error');
}

describe('SessionView', () => {
  beforeEach(async () => {
    vi.resetAllMocks();
    // Reload the component so each case gets a fresh catalogue cache.
    vi.resetModules();
    SessionView = (await import('@/views/SessionView.vue')).default;
    route.query = { setup: undefined };
    store.startSessionPolling.mockReturnValue(() => undefined);
    store.fetchFreshSessionStatus.mockResolvedValue(undefined);
    api.getSessionConfigs.mockResolvedValue({ configs: [makeConfig()], globalLlms: { default: 'openai/gpt-5-mini' } });
    api.getAgents.mockResolvedValue({ agents: makeAgents() });
    api.getPacingInterruptions.mockResolvedValue({ interruptions: [] });
  });

  it('opens agentic game setup from the model setup handoff and clears the trigger', async () => {
    route.query = { setup: 'game' };
    const wrapper = mountView();
    await flushPromises();

    expect(wrapper.findComponent(GameSetupWizardStub).props()).toMatchObject({ visible: true, startWithoutAgents: false });
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
  });

  it('opens zero-seat setup once from the skipped-model handoff, clears the trigger and keeps saved choices', async () => {
    route.query = { setup: 'game-without-agents' };
    const wrapper = mountView();
    await flushPromises();
    const wizard = wrapper.findComponent(GameSetupWizardStub);

    expect(wizard.props()).toMatchObject({ visible: true, startWithoutAgents: true, existingConfigNames: ['starter'], agents: makeAgents() });
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
    expect(wrapper.findComponent(SessionConfigListStub).props()).toMatchObject({ configs: [makeConfig()], globalLlms: { default: 'openai/gpt-5-mini' } });

    wizard.vm.$emit('update:visible', false);
    wrapper.findComponent(SessionConfigListStub).vm.$emit('create');
    await flushPromises();
    expect(wizard.props()).toMatchObject({ visible: true, startWithoutAgents: false });
  });

  it('shows a saved wizard config from the reloaded list, then launches it and refreshes status after the start resolves', async () => {
    const wrapper = mountView();
    await flushPromises();
    const { filename: _filename, updatedAt: _updatedAt, ...plainConfig } = makeConfig('new-game');
    api.getSessionConfigs.mockResolvedValue({ configs: [makeConfig(), makeConfig('new-game')], globalLlms: {} });

    await wrapper.findComponent(GameSetupWizardStub).vm.$emit('saved', plainConfig, true);
    await flushPromises();

    const list = wrapper.findComponent(SessionConfigListStub);
    expect(list.props('configs').map((entry: SessionConfigEntry) => entry.name)).toEqual(['starter', 'new-game']);
    expect(list.props('highlightedConfigName')).toBe('new-game');
    expect(wrapper.findComponent(GameModeDialogStub).props('visible')).toBe(true);

    let finishStart!: () => void;
    api.startSession.mockReturnValue(new Promise<void>(resolve => { finishStart = resolve; }));
    await wrapper.findComponent(GameModeDialogStub).vm.$emit('select', 'load');
    await flushPromises();
    expect(api.startSession).toHaveBeenCalledWith(plainConfig, 'load');
    expect(store.fetchFreshSessionStatus).not.toHaveBeenCalled();

    finishStart();
    await flushPromises();
    expect(store.fetchFreshSessionStatus).toHaveBeenCalled();
    expect(errorToastShown()).toBe(false);
  });

  it('shows a failed launch and lets the list start again', async () => {
    api.startSession.mockRejectedValue(new Error('game is not running'));
    const wrapper = mountView();
    await flushPromises();

    await wrapper.findComponent(SessionConfigListStub).vm.$emit('start', makeConfig());
    await wrapper.findComponent(GameModeDialogStub).vm.$emit('select', 'start');
    await flushPromises();

    expect(errorToastShown()).toBe(true);
    expect(store.fetchFreshSessionStatus).not.toHaveBeenCalled();
    expect(wrapper.findComponent(SessionConfigListStub).props('startingSession')).toBe(false);
  });

  it('deletes the selected saved file after confirmation', async () => {
    api.deleteSessionConfig.mockResolvedValue({});
    api.getSessionConfigs.mockResolvedValue({ configs: [makeConfig(), { ...makeConfig('My game!'), filename: 'My game_.json' }], globalLlms: {} });
    const wrapper = mountView();
    await flushPromises();

    await wrapper.findComponent(SessionConfigListStub).vm.$emit('delete', { ...makeConfig('My game!'), filename: 'My game_.json' });
    expect(api.deleteSessionConfig).not.toHaveBeenCalled();
    await confirm.require.mock.calls[0]?.[0].accept();
    await flushPromises();

    expect(api.deleteSessionConfig).toHaveBeenCalledWith('My game_.json');
  });

  it('keeps saved configurations usable, retries the agent catalogue and falls back to the advanced editor', async () => {
    api.getAgents
      .mockRejectedValueOnce(new Error('catalogue unavailable'))
      .mockResolvedValueOnce({ agents: makeAgents() });
    const wrapper = mountView();
    await flushPromises();
    const wizard = wrapper.findComponent(GameSetupWizardStub);

    expect(wrapper.findComponent(SessionConfigListStub).props('configs')).toEqual([makeConfig()]);
    expect(wrapper.find('.message-stub').text()).toContain('catalogue unavailable');
    expect(wizard.props('agentsError')).toContain('catalogue unavailable');
    await wizard.vm.$emit('retryAgents');
    await flushPromises();
    expect(wizard.props()).toMatchObject({ agents: makeAgents(), agentsError: null });
    expect(wrapper.find('.message-stub').exists()).toBe(false);

    await wizard.vm.$emit('advanced');
    await flushPromises();
    expect(wizard.props('visible')).toBe(false);
    expect(wrapper.find('.config-dialog').exists()).toBe(true);
  });

  it('saves a duplicate through the editor under a unique copy name without renaming the original', async () => {
    api.getSessionConfigs.mockResolvedValue({ configs: [makeConfig(), makeConfig('starter-copy')], globalLlms: {} });
    api.saveSessionConfig.mockResolvedValue({});
    const original = makeConfig();
    const wrapper = mountView();
    await flushPromises();

    await wrapper.findComponent(SessionConfigListStub).vm.$emit('duplicate', original);
    await flushPromises();
    expect((wrapper.get('#configName').element as HTMLInputElement).value).toBe('starter-copy-2');
    await saveEditor(wrapper);

    expect(api.saveSessionConfig).toHaveBeenCalledWith('starter-copy-2', {
      name: 'starter-copy-2', type: 'strategist', autoPlay: false, llmPlayers: { 1: { strategist: 'simple-strategist' } },
    });
    expect(original.name).toBe('starter');
    expect(wrapper.find('.config-dialog').exists()).toBe(false);
  });

  it('keeps the advanced editor open and shows the failure when a save is rejected', async () => {
    api.saveSessionConfig.mockRejectedValue(new Error('disk full'));
    const wrapper = mountView();
    await flushPromises();

    await wrapper.findComponent(SessionConfigListStub).vm.$emit('edit', makeConfig());
    await flushPromises();
    await saveEditor(wrapper);

    expect(api.saveSessionConfig).toHaveBeenCalled();
    expect(errorToastShown()).toBe(true);
    expect(wrapper.find('.config-dialog').exists()).toBe(true);
  });
});
