import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import SessionView from '@/views/SessionView.vue';
import { RequestError } from '@/api/client';
import { sessionStatus } from '@/stores/session';
import type { SessionConfigEntry, SessionStatusResponse, StrategistSessionConfig } from '@/utils/types';
import { ButtonStub } from '../../helpers/stubs.js';

const { api, routerPush, routerReplace, route, store, confirm, toast, headerFocus } = vi.hoisted(() => ({
  api: {
    checkSetupStatus: vi.fn(), getSessionConfigs: vi.fn(), getAgents: vi.fn(), getConfigModels: vi.fn(),
    startSession: vi.fn(), saveChoices: vi.fn(), switchSetup: vi.fn(), stopSession: vi.fn(), deleteSessionConfig: vi.fn(),
  },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  route: { query: {} as Record<string, string> },
  store: { fetchStatusAfterStart: vi.fn(), fetchFreshSessionStatus: vi.fn(), startSessionPolling: vi.fn(), stopSession: vi.fn() },
  confirm: { require: vi.fn() },
  toast: { add: vi.fn() },
  headerFocus: vi.fn(),
}));

vi.mock('@/api/client', async importOriginal => ({ ...await importOriginal<typeof import('@/api/client')>(), api }));
vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: routerPush, replace: routerReplace }),
}));
vi.mock('@/stores/session', () => ({
  sessionStatus: ref({ active: false }),
  loading: ref(false),
  error: ref(null),
  fetchStatusAfterStart: store.fetchStatusAfterStart,
  fetchFreshSessionStatus: store.fetchFreshSessionStatus,
  stopSession: store.stopSession,
  pauseSession: vi.fn(),
  resumeSession: vi.fn(),
  startSessionPolling: store.startSessionPolling,
}));
vi.mock('primevue/useconfirm', () => ({ useConfirm: () => confirm }));
vi.mock('primevue/usetoast', () => ({ useToast: () => toast }));

const SetupListStub = defineComponent({
  name: 'SetupList', props: ['setups', 'loading', 'error', 'busy', 'chosen', 'playing', 'loaded', 'canSwitch', 'used', 'next'],
  emits: ['create', 'choose', 'use', 'edit', 'duplicate', 'delete'], template: '<div />',
});
const SetupEditorStub = defineComponent({
  name: 'SetupEditor', props: ['visible', 'setup', 'editing', 'fresh', 'playing', 'inUse', 'otherNames', 'choices'],
  emits: ['update:visible', 'saved'], template: '<div />',
});
const LaunchDialogStub = defineComponent({
  name: 'LaunchDialog', props: ['visible', 'step', 'count', 'tacticalDifficulty', 'lastStyle', 'playing', 'busy'],
  emits: ['update:visible', 'update:step', 'update:count', 'update:tacticalDifficulty', 'choose'], template: '<div />',
});
const HeaderStub = defineComponent({
  name: 'PlayHeader', props: ['setup', 'playing', 'session', 'launch', 'failure', 'setups', 'llms', 'busy', 'loading', 'applying'],
  emits: ['play', 'newSetup', 'viewPlayers', 'togglePause', 'stop', 'undo', 'apply', 'logs'],
  methods: { focus: headerFocus }, template: '<div />',
});
/** The frame of the question about an open Civ V, whose own buttons and text are real. */
const DialogStub = {
  props: ['visible', 'closable'], emits: ['update:visible', 'after-hide'],
  template: '<div v-if="visible" class="question"><slot name="header" /><slot /><slot name="footer" /></div>',
};

/** Build a saved setup whose rivals have the given strategist. */
function entry(name = 'starter', strategist = 'simple-strategist'): SessionConfigEntry {
  return {
    id: `${name}-id`, name, filename: `${name}.json`, updatedAt: '2026-08-01T12:00:00.000Z', type: 'strategist', autoPlay: false,
    llmPlayers: { 1: { strategist } },
  };
}

/** The status of a session that plays a game with a setup. */
const running = (setup = entry(), extra: object = {}) => ({
  active: true, session: { id: 's', type: 'strategist', state: 'running', config: setup, startTime: new Date(), gameID: 'game', turn: 3, ...extra },
}) as SessionStatusResponse;

/** Mount the page at an address. */
async function open(query: Record<string, string> = {}) {
  route.query = query;
  const wrapper = mount(SessionView, {
    global: {
      stubs: {
        PlayHeader: HeaderStub, PlayersSummaryDialog: true, SetupList: SetupListStub, SetupEditor: SetupEditorStub,
        LaunchDialog: LaunchDialogStub, Message: { template: '<div role="alert"><slot /></div>' }, Button: ButtonStub, Dialog: DialogStub,
      },
    },
  });
  await flushPromises();
  return {
    wrapper,
    launch: wrapper.getComponent(LaunchDialogStub),
    list: wrapper.findComponent(SetupListStub),
    editor: () => wrapper.findComponent(SetupEditorStub),
    header: () => wrapper.findComponent(HeaderStub),
    question: () => wrapper.find('.question'),
    /** The labels of the buttons in the question that can be pressed. */
    answers: () => wrapper.findAll('.question button').filter(button => button.attributes('disabled') === undefined).map(button => button.text()),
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
    sessionStatus.value = { active: false };
    store.startSessionPolling.mockReturnValue(() => undefined);
    store.fetchStatusAfterStart.mockResolvedValue({ active: true });
    store.fetchFreshSessionStatus.mockImplementation(async () => sessionStatus.value);
    api.checkSetupStatus.mockResolvedValue({ configured: true });
    api.getSessionConfigs.mockResolvedValue({ configs: [entry()], globalLlms: {} });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getConfigModels.mockResolvedValue({ models: [], failures: [] });
    api.startSession.mockResolvedValue({ joined: false, inGame: false });
    api.saveChoices.mockImplementation(async (setup: StrategistSessionConfig) => ({ name: setup.name }));
    api.switchSetup.mockResolvedValue({ success: true });
    api.deleteSessionConfig.mockResolvedValue({});
  });

  it('opens the New setup dialog at launch, on the welcome first and on the last choice later', async () => {
    expect((await open()).launch.props('visible')).toBe(false);

    const first = await open({ setup: 'launch' });
    expect(first.launch.props()).toMatchObject({ visible: true, step: 'about', lastStyle: null });
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
    await send(first.launch, 'choose', 'vp', 'open');

    expect((await open({ setup: 'launch' })).launch.props()).toMatchObject({ visible: true, step: 'choice', lastStyle: 'vp' });
  });

  it('has one way to make a setup, which starts from the questions', async () => {
    const page = await open();
    await send(page.header(), 'newSetup');
    expect(page.launch.props()).toMatchObject({ visible: true, step: 'choice', playing: false });
  });

  it.each([['new', 'start'], ['open', 'wait']])('saves the answers as a setup and plays it: %s', async (way, mode) => {
    // Another setup has the name, so the server gives this one a number.
    api.saveChoices.mockResolvedValue({ name: '5 LLM leaders 2' });
    const { launch, header } = await open({ setup: 'launch' });
    await send(launch, 'update:count', 5);
    await send(launch, 'choose', 'llm', way);
    const saved = api.saveChoices.mock.calls[0]![0] as StrategistSessionConfig;
    expect(Object.values(saved.llmPlayers).filter(player => player.strategist === 'simple-strategist')).toHaveLength(5);
    expect(api.startSession.mock.calls).toEqual([['5 LLM leaders 2', mode, undefined, undefined]]);
    expect(launch.props('visible')).toBe(false);
    expect(header().props('launch')).toMatchObject({ way, joined: false, setup: { name: '5 LLM leaders 2' } });
    expect((await open()).launch.props('count')).toBe(5);
  });

  it('only saves the answers when asked', async () => {
    const { launch } = await open({ setup: 'launch' });
    await send(launch, 'choose', 'vp', 'save');
    expect(api.saveChoices).toHaveBeenCalledOnce();
    expect(api.startSession).not.toHaveBeenCalled();
    expect(launch.props('visible')).toBe(false);
  });

  it('shows all options of the answers without saving them, under a free name', async () => {
    const { launch, editor } = await open({ setup: 'launch' });
    await send(launch, 'update:tacticalDifficulty', 'HANDICAP_DEITY');
    await send(launch, 'choose', 'llm', 'options');
    const { name } = editor().props('setup');
    expect(editor().props()).toMatchObject({ visible: true, editing: false, fresh: true, setup: { game: { tacticalSearchDifficulty: 'HANDICAP_DEITY' } } });
    expect(launch.props('visible')).toBe(false);
    expect(api.saveChoices).not.toHaveBeenCalled();

    api.getSessionConfigs.mockResolvedValue({ configs: [entry(name)], globalLlms: {} });
    const again = await open({ setup: 'launch' });
    await send(again.launch, 'choose', 'llm', 'options');
    expect(again.editor().props('setup').name).toBe(`${name} 2`);
  });

  it('keeps the dialog open when the answers cannot be saved', async () => {
    api.saveChoices.mockRejectedValue(new Error('disk full'));
    const { launch } = await open({ setup: 'launch' });
    await send(launch, 'choose', 'vp', 'open');
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'disk full' }));
    expect(api.startSession).not.toHaveBeenCalled();
    expect(launch.props()).toMatchObject({ visible: true, busy: null });
  });

  it.each([['new', 'start'], ['open', 'wait']])('plays a saved setup by its name: %s', async (way, mode) => {
    const { header } = await open();
    await send(header(), 'play', way);
    expect(api.startSession.mock.calls).toEqual([['starter', mode, undefined, undefined]]);
    expect(store.fetchStatusAfterStart).toHaveBeenCalled();
  });

  it.each([
    ['none is connected', { configured: false }],
    ['the connected one cannot work', { configured: true, problem: 'The key was refused.' }],
  ])('connects an AI before it plays a setup with LLM leaders or diplomats when %s, and never without an LLM', async (_label, check) => {
    api.checkSetupStatus.mockResolvedValue(check);
    const builtIn = { ...entry('built-in'), llmPlayers: {} };
    api.getSessionConfigs.mockResolvedValue({ configs: [entry(), builtIn], globalLlms: {} });
    const { header, list, launch } = await open({ setup: 'launch' });
    await send(list, 'choose', entry());
    await send(header(), 'play', 'open');
    expect(routerPush).toHaveBeenLastCalledWith({ path: '/config', query: { setup: 'llm', leaders: '1', start: 'starter', way: 'open' } });
    await send(launch, 'choose', 'diplomats', 'new');
    expect(routerPush).toHaveBeenLastCalledWith({ path: '/config', query: { setup: 'diplomats', start: api.saveChoices.mock.calls[0]![0].name, way: 'new' } });
    expect(launch.props('visible')).toBe(false);
    expect(api.startSession).not.toHaveBeenCalled();
    await send(list, 'choose', builtIn);
    await send(header(), 'play', 'new');
    expect(api.startSession.mock.calls).toEqual([['built-in', 'start', undefined, undefined]]);
  });

  it.each([
    ['needs none, as every player has another model', 'openai/own', 'openai/main', 0],
    ['is the model the setup names', 'openai/main', 'openai/main', 1],
    ['serves a player without a model', undefined, 'openai/main', 1],
    ['has another name in the settings', 'openai/main', 'careful', 1],
  ])('checks the Main AI only for a setup that uses it: it %s', async (_label, own, main, checks) => {
    const setup = entry();
    for (const player of Object.values(setup.llmPlayers)) player.llms = own ? { default: own } : undefined;
    api.getSessionConfigs.mockResolvedValue({ configs: [setup], globalLlms: { default: main, careful: { provider: 'openai', name: 'main' } } });
    const { header } = await open();
    await send(header(), 'play', 'new');
    expect(api.checkSetupStatus).toHaveBeenCalledTimes(checks);
    expect(api.startSession).toHaveBeenCalledOnce();
  });

  it('says why the player has to connect an AI again', async () => {
    api.checkSetupStatus.mockResolvedValue({ configured: true, problem: 'The key was refused.' });
    const { header } = await open();
    await send(header(), 'play', 'new');
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ detail: 'The key was refused.' }));
  });

  it('starts anyway when the AI cannot be checked', async () => {
    api.checkSetupStatus.mockRejectedValue(new Error('no answer'));
    const { header } = await open();
    await send(header(), 'play', 'new');
    expect(api.startSession).toHaveBeenCalledOnce();
  });

  it.each([
    ['play', false], ['play', true], ['apply', false], ['apply', true],
  ])('does nothing more for a player who went to another page during the check: %s, connected %s', async (action, configured) => {
    let answer!: (check: object) => void;
    api.checkSetupStatus.mockReturnValue(new Promise(resolve => { answer = resolve; }));
    if (action === 'apply') sessionStatus.value = running();
    const { header, wrapper } = await open();
    await send(header(), action, 'new');
    expect(api.checkSetupStatus).toHaveBeenCalledOnce();
    wrapper.unmount();
    answer({ configured });
    await flushPromises();
    for (const call of [routerPush, api.startSession, api.stopSession]) expect(call).not.toHaveBeenCalled();
  });

  it('asks no AI service for its models just to show the page', async () => {
    const { header } = await open();
    expect(header().props('setup')).toBeDefined();
    expect(api.getConfigModels).not.toHaveBeenCalled();
  });

  it('shows the setup played or changed last, until the player chooses another', async () => {
    const setups = [
      { ...entry('older'), updatedAt: '2026-05-01T00:00:00Z' },
      { ...entry('played'), updatedAt: '2026-01-01T00:00:00Z', lastPlayed: '2026-05-03T00:00:00Z' },
      { ...entry('changed'), updatedAt: '2026-05-02T00:00:00Z' },
    ];
    api.getSessionConfigs.mockResolvedValue({ configs: setups, globalLlms: {} });
    const { header, list } = await open();
    expect(list.props('setups').map((setup: SessionConfigEntry) => setup.name)).toEqual(['played', 'changed', 'older']);
    expect(header().props('setup').name).toBe('played');
    await send(list, 'choose', setups[0]);
    expect(header().props('setup').name).toBe('older');
    expect(list.props('chosen').name).toBe('older');
    await send(header(), 'play', 'new');
    expect(api.startSession.mock.calls[0]![0]).toBe('older');
  });

  it('offers the first setup to a player who has none, but not when they could not be loaded', async () => {
    api.getSessionConfigs.mockResolvedValue({ configs: [], globalLlms: {} });
    const page = await open();
    expect(page.header().props('setup')).toBeUndefined();
    api.getSessionConfigs.mockRejectedValue(new Error('disk unreadable'));
    const failed = await open();
    expect(failed.header().exists()).toBe(false);
    expect(failed.list.props('error')).toContain('disk unreadable');
  });

  it.each([['open', 'wait'], ['new', 'start']])('goes on with the setup the player was starting before connecting an AI: %s', async (way, mode) => {
    // The setup can name a model of its own that the wizard does not change, so the player is not sent back.
    api.checkSetupStatus.mockResolvedValue({ configured: true, problem: 'The model is gone.' });
    const { launch } = await open({ setup: 'llm', start: 'starter', way });
    expect(routerPush).not.toHaveBeenCalled();
    expect(api.startSession.mock.calls).toEqual([['starter', mode, undefined, undefined]]);
    expect(launch.props('visible')).toBe(false);
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
  });

  it('asks how to play after an AI was connected for no setup', async () => {
    expect((await open({ setup: 'vp' })).launch.props()).toMatchObject({ visible: true, step: 'choice', lastStyle: 'vp' });
    expect(api.startSession).not.toHaveBeenCalled();
  });

  describe('while Civ V starts', () => {
    it('shows the setup it starts with, then the one the game really uses', async () => {
      api.getSessionConfigs.mockResolvedValue({ configs: [entry(), entry('Weekend')], globalLlms: {} });
      const page = await open();
      await send(page.header(), 'play', 'open');
      expect(page.header().props()).toMatchObject({ playing: true, setup: { name: 'starter' }, launch: { way: 'open', needsMods: false } });
      sessionStatus.value = running(entry('Weekend'));
      await flushPromises();
      expect(page.header().props('setup').name).toBe('Weekend');
      expect(page.list.props()).toMatchObject({ playing: true, loaded: true, used: 'Weekend-id' });
    });

    it('offers to play again when the start fails', async () => {
      const page = await open();
      await send(page.header(), 'play', 'new');
      sessionStatus.value = { active: false, failure: 'no such model' };
      await flushPromises();
      expect(page.header().props()).toMatchObject({ playing: false, launch: null, failure: 'no such model', setup: { name: 'starter' } });
    });

    it('keeps the setup at the top between the games of a run', async () => {
      const page = await open();
      sessionStatus.value = running(entry('Run'));
      await flushPromises();
      sessionStatus.value = { active: false, starting: true };
      await flushPromises();
      expect(page.header().props()).toMatchObject({ playing: true, setup: { name: 'Run' } });
    });
  });

  describe('the setup of the running game', () => {
    beforeEach(() => {
      api.getSessionConfigs.mockResolvedValue({ configs: [entry(), entry('Weekend')], globalLlms: {} });
      sessionStatus.value = running();
    });

    it('marks it in the list, and lets the player edit it under its name', async () => {
      const page = await open();
      expect(page.list.props()).toMatchObject({ playing: true, used: 'starter-id' });
      await send(page.list, 'edit', entry());
      expect(page.editor().props()).toMatchObject({ visible: true, editing: true, playing: true, inUse: true });
      await send(page.list, 'edit', entry('Weekend'));
      expect(page.editor().props('inUse')).toBe(false);
    });

    it('can go back to the setup in use', async () => {
      const page = await open();
      await send(page.header(), 'undo', entry());
      expect(api.switchSetup.mock.calls).toEqual([['game', 'starter']]);
    });

    it('is switched for this game only, and stays until the player applies it', async () => {
      const page = await open();
      await send(page.list, 'use', entry('Weekend'));
      expect(api.switchSetup.mock.calls).toEqual([['game', 'Weekend']]);
      expect(store.fetchFreshSessionStatus).toHaveBeenCalled();
      expect(store.stopSession).not.toHaveBeenCalled();

      api.switchSetup.mockRejectedValue(new Error('not being played'));
      await send(page.list, 'use', entry('Weekend'));
      expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'not being played' }));
    });

    it('sends one switch at a time', async () => {
      let done!: () => void;
      api.switchSetup.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve; }));
      const page = await open();
      await send(page.list, 'use', entry('Weekend'));
      await send(page.list, 'use', entry('Friday'));
      expect(api.switchSetup).toHaveBeenCalledTimes(1);
      done();
      await flushPromises();
      await send(page.list, 'use', entry('Friday'));
      expect(api.switchSetup).toHaveBeenCalledTimes(2);
    });

    it.each([[undefined, 'starter'], ['Weekend-id', 'Weekend']])('is applied by reconnecting to the open game, switched to %s', async (nextSetup, name) => {
      sessionStatus.value = running(entry(), { nextSetup });
      api.startSession.mockResolvedValue({ joined: true, inGame: true });
      let stopped!: () => void;
      api.stopSession.mockReturnValue(new Promise<void>(resolve => { stopped = () => { sessionStatus.value = { active: false }; resolve(); }; }));
      store.fetchStatusAfterStart.mockImplementation(async () => sessionStatus.value = running(entry(name)));
      const page = await open();
      await send(page.header(), 'apply');
      expect(page.header().props('applying')).toBe(true);
      expect(api.startSession).not.toHaveBeenCalled();
      expect(api.stopSession.mock.calls).toEqual([['game']]);
      stopped();
      await flushPromises();
      expect(api.startSession.mock.calls).toEqual([[name, 'wait', undefined, undefined]]);
      expect(page.header().props()).toMatchObject({ applying: false, session: { config: { name } } });
    });

    it('is not applied before an AI is connected, and the game goes on', async () => {
      api.checkSetupStatus.mockResolvedValue({ configured: false });
      const page = await open();
      await send(page.header(), 'apply');
      expect(routerPush).toHaveBeenCalledWith({ path: '/config', query: { setup: 'llm', leaders: '1', start: 'starter', way: 'open' } });
      expect(api.stopSession).not.toHaveBeenCalled();
      expect(page.header().props('applying')).toBe(false);
    });

    it('is applied once an AI is connected, unless another setup is in use by then', async () => {
      api.stopSession.mockImplementation(async () => { sessionStatus.value = { active: false }; });
      const resumed = { setup: 'llm', start: 'starter', way: 'open' };
      sessionStatus.value = running(entry('Weekend'));
      await open(resumed);
      expect(api.stopSession).not.toHaveBeenCalled();
      expect(api.startSession).not.toHaveBeenCalled();
      sessionStatus.value = running();
      const { launch } = await open(resumed);
      expect(api.stopSession.mock.calls).toEqual([['game']]);
      expect(api.startSession.mock.calls).toEqual([['starter', 'wait', undefined, undefined]]);
      expect(launch.props('visible')).toBe(false);
    });

    it('is left alone when the player was starting a new game before connecting an AI', async () => {
      await open({ setup: 'llm', start: 'starter', way: 'new' });
      expect(api.stopSession).not.toHaveBeenCalled();
      expect(api.startSession).not.toHaveBeenCalled();
    });

    it('leads to the top after a switch, where it is applied', async () => {
      const page = await open();
      await send(page.list, 'use', entry('Weekend'));
      expect(headerFocus).toHaveBeenCalledOnce();
    });

    it('reports when it cannot be applied', async () => {
      api.stopSession.mockImplementation(async () => { sessionStatus.value = { active: false }; });
      api.startSession.mockRejectedValue(new Error('game is gone'));
      const page = await open();
      await send(page.header(), 'apply');
      expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'game is gone' }));
      expect(page.header().props('playing')).toBe(false);
    });
  });

  it('reports no failure for a start whose status cannot be read yet', async () => {
    store.fetchStatusAfterStart.mockResolvedValue(null);
    const page = await open();
    await send(page.header(), 'play', 'new');
    expect(toast.add).not.toHaveBeenCalled();
    expect(page.header().props('playing')).toBe(true);
  });

  it('does not announce a game that already failed to start', async () => {
    store.fetchStatusAfterStart.mockResolvedValue({ active: false, failure: 'no such model' });
    const page = await open();
    await send(page.header(), 'play', 'new');
    expect(toast.add).not.toHaveBeenCalled();
    expect(page.header().props('launch')).toBeNull();
  });

  it('lets the player stop a game that has no session yet, and start no other', async () => {
    const page = await open();
    sessionStatus.value = { active: false, starting: true };
    await flushPromises();
    expect(page.list.props('playing')).toBe(true);
    await send(page.header(), 'stop');
    expect(store.stopSession).not.toHaveBeenCalled();
    confirm.require.mock.calls[0]![0].accept();
    expect(store.stopSession).toHaveBeenCalledOnce();
    // Its setup may have a new "last played" once it is over.
    api.getSessionConfigs.mockClear();
    sessionStatus.value = { active: false };
    await flushPromises();
    expect(page.list.props('playing')).toBe(false);
    expect(api.getSessionConfigs).toHaveBeenCalled();
  });

  it('reports a failed start and lets the player try again', async () => {
    api.startSession.mockRejectedValue(new Error('game is not installed'));
    const { header, list } = await open();
    await send(header(), 'play', 'new');
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'game is not installed' }));
    expect(store.fetchStatusAfterStart).not.toHaveBeenCalled();
    expect(list.props('busy')).toBe(false);
  });

  describe('when Civ V is already open', () => {
    const closeAndStart = 'Close Civ V and start', reopen = 'Reopen with the mods', keep = 'Keep it open';
    /** Refuse the next start, with the question the server wants answered or a plain message. */
    const refuse = (message: string, reason?: string, pid = 100) =>
      api.startSession.mockRejectedValueOnce(new RequestError(message, { error: message, ...(reason && { reason, pid }) } as never));
    /** The answers sent with each start. */
    const sent = () => api.startSession.mock.calls.map(call => call[2]);
    /** Leave the next start unanswered until the returned function is called. */
    function hold() {
      let answer!: (response: object) => void;
      api.startSession.mockReturnValueOnce(new Promise(resolve => { answer = resolve; }));
      return async (response: object) => { answer(response); await flushPromises(); };
    }

    it.each([
      ['a setup', async (page: Awaited<ReturnType<typeof open>>) => send(page.header(), 'play', 'new')],
      ['the editor', async (page: Awaited<ReturnType<typeof open>>) => { await send(page.list, 'edit', entry()); await send(page.editor(), 'saved', entry(), 'new'); }],
    ])('closes it for a new game from %s, and waits without taking a second answer', async (_from, start) => {
      const page = await open();
      refuse('It is open.', 'open');
      await start(page);
      expect(page.answers()).toEqual(['Cancel', closeAndStart]);
      expect(toast.add).not.toHaveBeenCalled();

      const goOn = hold();
      await page.click(closeAndStart);
      expect(page.answers()).toEqual([]);
      expect(page.question().get('[role="status"]').text()).not.toBe('');
      await page.click(closeAndStart);
      await page.click('Cancel');
      expect(sent()).toEqual([undefined, 'close']);
      await goOn({ joined: false });
      expect(page.question().exists()).toBe(false);
      expect(page.header().props('launch')).toMatchObject({ way: 'new', joined: false });
    });

    it('starts nothing when the player cancels, and can start again', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.header(), 'play', 'new');
      expect(page.list.props('busy')).toBe(true);
      await page.click('Cancel');
      expect(page.question().exists()).toBe(false);
      expect(page.list.props('busy')).toBe(false);
      expect(sent()).toEqual([undefined]);
      expect(toast.add).not.toHaveBeenCalled();
      await send(page.header(), 'play', 'new');
      expect(sent()).toEqual([undefined, undefined]);
    });

    it.each([
      [reopen, 'close', false],
      [keep, 'join', true],
      // The player closed the game before answering.
      [keep, 'join', false],
    ])('offers the mods to a game opened without them: %s', async (label, answer, joined) => {
      const page = await open();
      refuse('No mods.', 'openWithoutMods');
      await send(page.header(), 'play', 'open');
      expect(page.answers()).toEqual([keep, reopen]);
      api.startSession.mockResolvedValue({ joined, inGame: false });
      await page.click(label);
      expect(sent()).toEqual([undefined, answer]);
      // The steps to turn on the mods show only for a game that may lack them.
      expect(page.header().props('launch')).toMatchObject({ joined, needsMods: joined });
    });

    it('says that it joined the open game, without a question', async () => {
      api.startSession.mockResolvedValue({ joined: true, inGame: false });
      const page = await open();
      await send(page.header(), 'play', 'open');
      expect(page.question().exists()).toBe(false);
      expect(page.header().props('launch')).toMatchObject({ joined: true, needsMods: false });
    });

    it('shows in the question why Civ V did not close, and lets the player try again or cancel', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.header(), 'play', 'new');
      refuse('It is still open.');
      await page.click(closeAndStart);
      expect(page.question().get('[role="alert"]').text()).toBe('It is still open.');
      expect(page.answers()).toEqual(['Cancel', closeAndStart]);
      refuse('It is still open.');
      await page.click(closeAndStart);
      expect(sent()).toEqual([undefined, 'close', 'close']);
      await page.click('Cancel');
      expect(page.question().exists()).toBe(false);
      expect(toast.add).not.toHaveBeenCalled();

      // A later question starts clean.
      refuse('It is open.', 'open');
      await send(page.header(), 'play', 'new');
      expect(page.question().find('[role="alert"]').exists()).toBe(false);
    });

    it('answers about the game it asked about, also after a second question about another one', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.header(), 'play', 'new');
      refuse('Another one is open.', 'open', 200);
      await page.click(closeAndStart);
      expect(page.answers()).toEqual(['Cancel', closeAndStart]);
      await page.click(closeAndStart);
      expect(api.startSession.mock.calls.map(call => call.slice(2))).toEqual([[undefined, undefined], ['close', 100], ['close', 200]]);
    });

    it('keeps the New setup dialog as it was until the start goes on', async () => {
      const page = await open({ setup: 'vp' });
      refuse('No mods.', 'openWithoutMods');
      await send(page.launch, 'choose', 'vp', 'open');
      expect(page.launch.props()).toMatchObject({ visible: true, step: 'choice', busy: 'open' });
      page.wrapper.getComponent(DialogStub).vm.$emit('update:visible', false);
      await flushPromises();
      expect(page.question().exists()).toBe(false);
      expect(page.launch.props()).toMatchObject({ visible: true, step: 'choice', busy: null });
      await send(page.launch, 'choose', 'vp', 'open');
      expect(page.launch.props('visible')).toBe(false);
    });
  });

  it('edits a setup under its own name and copies one under a free name', async () => {
    api.getSessionConfigs.mockResolvedValue({ configs: [entry(), entry('starter copy')], globalLlms: {} });
    const { list, editor } = await open();
    await send(list, 'edit', { ...entry(), lastPlayed: '2026-08-02T12:00:00.000Z' });
    expect(editor().props()).toMatchObject({ visible: true, editing: true, otherNames: ['starter copy'] });
    expect(editor().props('setup')).not.toHaveProperty('lastPlayed');

    await send(list, 'duplicate', { ...entry(), lastPlayed: '2026-08-02T12:00:00.000Z' });
    expect(editor().props()).toMatchObject({ editing: false, setup: { name: 'starter copy 2' }, otherNames: ['starter', 'starter copy'] });
  });

  it('lists a saved setup and plays it only when asked', async () => {
    const { list, editor } = await open();
    await send(list, 'edit', entry());
    api.getSessionConfigs.mockResolvedValue({ configs: [entry(), entry('new')], globalLlms: {} });
    await send(editor(), 'saved', entry('new'));
    expect(list.props('setups').map((setup: SessionConfigEntry) => setup.name)).toEqual(['new', 'starter']);
    expect(api.startSession).not.toHaveBeenCalled();
    await send(editor(), 'saved', entry('new'), 'open');
    expect(api.startSession.mock.calls).toEqual([['new', 'wait', undefined, undefined]]);
  });

  it('deletes a setup only after the player confirms', async () => {
    const { list } = await open();
    await send(list, 'delete', { ...entry('My game!'), filename: 'My game_.json' });
    expect(api.deleteSessionConfig).not.toHaveBeenCalled();
    await confirm.require.mock.calls[0]![0].accept();
    expect(api.deleteSessionConfig).toHaveBeenCalledWith('My game_.json');
  });
});
