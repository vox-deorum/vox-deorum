import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import SessionView from '@/views/SessionView.vue';
import type { SessionConfigEntry } from '@/utils/types';
import { ButtonStub } from '../../helpers/stubs.js';

const { api, routerPush, routerReplace, route, store, confirm, toast, focusCreate } = vi.hoisted(() => ({
  api: {
    checkSetupStatus: vi.fn(), getSessionConfigs: vi.fn(), getAgents: vi.fn(), getConfigModels: vi.fn(),
    startSession: vi.fn(), deleteSessionConfig: vi.fn(),
  },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  route: { query: {} as Record<string, string> },
  store: { fetchFreshSessionStatus: vi.fn(), startSessionPolling: vi.fn() },
  confirm: { require: vi.fn() },
  toast: { add: vi.fn() },
  focusCreate: vi.fn(),
}));

vi.mock('@/api/client', () => ({ api }));
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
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

const SetupListStub = defineComponent({
  name: 'SetupList', props: ['setups', 'loading', 'error', 'busy'],
  emits: ['create', 'start', 'edit', 'duplicate', 'delete'],
  setup: (_props, { expose }) => expose({ focusCreate }),
  template: '<div />',
});
const SetupEditorStub = defineComponent({
  name: 'SetupEditor', props: ['visible', 'setup', 'editing', 'otherNames', 'choices'],
  emits: ['update:visible', 'saved'], template: '<div />',
});
const LaunchDialogStub = defineComponent({
  name: 'LaunchDialog', props: ['visible', 'step', 'lastStyle', 'leaders', 'choices'],
  emits: ['update:visible', 'update:step', 'choose', 'setUp'], template: '<div />',
});

/** Build a saved setup whose rivals have the given strategist. */
function entry(name = 'starter', strategist = 'simple-strategist'): SessionConfigEntry {
  return {
    name, filename: `${name}.json`, updatedAt: '2026-08-01T12:00:00.000Z', type: 'strategist', autoPlay: false,
    llmPlayers: { 1: { strategist } },
  };
}

const leaders = { count: 5, options: { model: 'openai/a', style: 'simple-strategist', everyTurns: 5, interruption: 'none' } };

/** Mount the page at an address. */
async function open(query: Record<string, string> = {}) {
  route.query = query;
  const wrapper = mount(SessionView, {
    global: {
      stubs: {
        ActiveSessionPanel: true, PlayersSummaryDialog: true, SetupList: SetupListStub, SetupEditor: SetupEditorStub,
        LaunchDialog: LaunchDialogStub, Message: true, Button: ButtonStub,
      },
    },
  });
  await flushPromises();
  return {
    wrapper,
    launch: wrapper.getComponent(LaunchDialogStub),
    list: wrapper.getComponent(SetupListStub),
    editor: () => wrapper.findComponent(SetupEditorStub),
    click: async (label: string) => {
      await wrapper.findAll('button').find(button => button.text() === label)!.trigger('click');
      await flushPromises();
    },
  };
}

/** Send an event from a child and let the page react. */
async function send(child: { vm: { $emit: (event: string, ...args: unknown[]) => void } }, event: string, ...args: unknown[]) {
  child.vm.$emit(event, ...args);
  await flushPromises();
}

describe('SessionView', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    store.startSessionPolling.mockReturnValue(() => undefined);
    store.fetchFreshSessionStatus.mockResolvedValue({ active: true });
    api.checkSetupStatus.mockResolvedValue({ configured: true });
    api.getSessionConfigs.mockResolvedValue({ configs: [entry()], globalLlms: {} });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getConfigModels.mockResolvedValue({ models: [], failures: [] });
    api.startSession.mockResolvedValue({});
    api.deleteSessionConfig.mockResolvedValue({});
  });

  it('opens the launch dialog only at launch, on the welcome first and on the last choice later', async () => {
    expect((await open()).launch.props('visible')).toBe(false);

    const first = await open({ setup: 'launch' });
    expect(first.launch.props()).toMatchObject({ visible: true, step: 'about', lastStyle: null });
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
    await send(first.launch, 'choose', 'vp');

    expect((await open({ setup: 'launch' })).launch.props()).toMatchObject({ visible: true, step: 'choice', lastStyle: 'vp' });
  });

  it.each([
    ['diplomats', [{ strategist: 'none-strategist' }]],
    ['vp', []],
  ])('opens Civ V right away for %s', async (style, players) => {
    const { launch } = await open({ setup: 'launch' });
    await send(launch, 'choose', style);
    const [config, mode] = api.startSession.mock.calls[0]!;
    expect(mode).toBe('wait');
    expect(config.name).toBe('');
    expect(Object.values(config.llmPlayers)).toEqual(players);
    expect(launch.props('visible')).toBe(false);
  });

  it.each(['llm', 'diplomats'])('connects an AI first for %s when none is connected', async style => {
    api.checkSetupStatus.mockResolvedValue({ configured: false });
    const { launch } = await open({ setup: 'launch' });
    await send(launch, 'choose', style);
    expect(routerPush.mock.calls).toEqual([[`/config?setup=${style}`]]);
    expect(launch.props('visible')).toBe(false);
    expect(api.startSession).not.toHaveBeenCalled();
  });

  it('never asks for an AI for Vox Populi leaders', async () => {
    api.checkSetupStatus.mockResolvedValue({ configured: false });
    await send((await open({ setup: 'launch' })).launch, 'choose', 'vp');
    expect(routerPush).not.toHaveBeenCalled();
    expect(api.startSession).toHaveBeenCalled();
  });

  it('asks how many LLM leaders, opens Civ V with them and remembers them', async () => {
    const { launch } = await open({ setup: 'launch' });
    await send(launch, 'choose', 'llm');
    expect(launch.props()).toMatchObject({ visible: true, step: 'leaders' });

    await send(launch, 'setUp', 'civ', leaders);
    const [config, mode] = api.startSession.mock.calls[0]!;
    expect(mode).toBe('wait');
    expect(Object.keys(config.llmPlayers)).toHaveLength(5);
    expect((await open()).launch.props('leaders')).toEqual(leaders);
  });

  it('continues where the player was after connecting an AI', async () => {
    expect((await open({ setup: 'llm' })).launch.props()).toMatchObject({ visible: true, step: 'leaders' });
    expect(api.startSession).not.toHaveBeenCalled();
    await open({ setup: 'diplomats' });
    expect(api.startSession.mock.calls[0]![1]).toBe('wait');
    expect(routerReplace).toHaveBeenLastCalledWith({ query: {} });
  });

  it('leads to the saved setups, or to a new one with the chosen leaders when there are none', async () => {
    const some = await open({ setup: 'llm' });
    await send(some.launch, 'setUp', 'vd', leaders);
    expect(focusCreate).toHaveBeenCalled();
    expect(some.editor().exists()).toBe(false);

    api.getSessionConfigs.mockResolvedValue({ configs: [], globalLlms: {} });
    const none = await open({ setup: 'llm' });
    await send(none.launch, 'setUp', 'vd', leaders);
    expect(none.editor().props()).toMatchObject({ visible: true, editing: false });
    expect(Object.values(none.editor().props('setup').llmPlayers).filter(player => (player as { strategist: string }).strategist === 'simple-strategist')).toHaveLength(5);
    expect(api.startSession).not.toHaveBeenCalled();
  });

  it('opens Civ V to load a game with the leaders the player chose last', async () => {
    await (await open()).click('Load a game');
    expect(api.startSession.mock.calls[0]).toMatchObject([{ name: '', llmPlayers: {} }, 'wait']);

    localStorage.setItem('playStyle', 'llm');
    await (await open()).click('Load a game');
    expect(Object.keys(api.startSession.mock.calls[1]![0].llmPlayers)).toHaveLength(3);
  });

  it('starts a new game from a setup, without what the list added to it', async () => {
    const { list } = await open();
    await send(list, 'start', { ...entry(), lastPlayed: '2026-08-02T12:00:00.000Z' });
    const { filename: _filename, updatedAt: _updatedAt, ...plain } = entry();
    expect(api.startSession).toHaveBeenCalledWith(plain, 'start');
    expect(store.fetchFreshSessionStatus).toHaveBeenCalled();
  });

  it('connects an AI before it starts a setup with LLM leaders, and not for Vox Populi leaders', async () => {
    api.checkSetupStatus.mockResolvedValue({ configured: false });
    const { list } = await open();
    await send(list, 'start', entry());
    expect(routerPush).toHaveBeenCalledWith('/config?setup=llm&start=starter');
    expect(api.startSession).not.toHaveBeenCalled();
    await send(list, 'start', entry('built-in', 'none-strategist'));
    expect(api.startSession).toHaveBeenCalled();
  });

  it('goes on with the setup or the saved game the player was starting before connecting an AI', async () => {
    localStorage.setItem('playStyle', 'vp');
    const { launch } = await open({ setup: 'llm', start: 'starter' });
    expect(api.startSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'starter' }), 'start');
    expect(launch.props('visible')).toBe(false);
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
    expect(localStorage.getItem('playStyle')).toBe('vp');

    expect((await open({ setup: 'llm', start: '' })).launch.props('visible')).toBe(false);
    expect(api.startSession).toHaveBeenLastCalledWith(expect.objectContaining({ name: '' }), 'wait');
  });

  it('does not announce a game that already failed to start', async () => {
    store.fetchFreshSessionStatus.mockResolvedValue({ active: false, failure: 'no such model' });
    await send((await open()).list, 'start', entry());
    expect(toast.add).not.toHaveBeenCalled();
  });

  it('reports a failed start and lets the player try again', async () => {
    api.startSession.mockRejectedValue(new Error('game is not installed'));
    const { list } = await open();
    await send(list, 'start', entry());
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'game is not installed' }));
    expect(store.fetchFreshSessionStatus).not.toHaveBeenCalled();
    expect(list.props('busy')).toBe(false);
  });

  it('edits a setup under its own name and copies one under a free name', async () => {
    api.getSessionConfigs.mockResolvedValue({ configs: [entry(), entry('starter copy')], globalLlms: {} });
    const { list, editor } = await open();
    await send(list, 'edit', { ...entry(), lastPlayed: '2026-08-02T12:00:00.000Z' });
    expect(editor().props()).toMatchObject({ visible: true, editing: true, otherNames: ['starter copy'] });
    expect(editor().props('setup')).not.toHaveProperty('lastPlayed');

    await send(list, 'duplicate', { ...entry(), formerNames: ['old'], lastPlayed: '2026-08-02T12:00:00.000Z' });
    expect(editor().props()).toMatchObject({ editing: false, setup: { name: 'starter copy 2' }, otherNames: ['starter', 'starter copy'] });
    // Games played under an older name belong to the first setup.
    expect(editor().props('setup')).not.toHaveProperty('formerNames');
  });

  it('lists a saved setup and starts it only when asked', async () => {
    const { list, editor } = await open();
    await send(list, 'create');
    api.getSessionConfigs.mockResolvedValue({ configs: [entry(), entry('new')], globalLlms: {} });
    await send(editor(), 'saved', entry('new'), false);
    expect(list.props('setups').map((setup: SessionConfigEntry) => setup.name)).toEqual(['starter', 'new']);
    expect(api.startSession).not.toHaveBeenCalled();
    await send(editor(), 'saved', entry('new'), true);
    expect(api.startSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'new' }), 'start');
  });

  it('deletes a setup only after the player confirms', async () => {
    const { list } = await open();
    await send(list, 'delete', { ...entry('My game!'), filename: 'My game_.json' });
    expect(api.deleteSessionConfig).not.toHaveBeenCalled();
    await confirm.require.mock.calls[0]![0].accept();
    expect(api.deleteSessionConfig).toHaveBeenCalledWith('My game_.json');
  });
});
