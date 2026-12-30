import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import SessionView from '@/views/SessionView.vue';
import { RequestError } from '@/api/client';
import { sessionStatus } from '@/stores/session';
import type { SessionConfigEntry, SessionStatusResponse, StrategistSessionConfig } from '@/utils/types';
import { ButtonStub } from '../../helpers/stubs.js';

const { api, routerPush, routerReplace, route, store, confirm, toast } = vi.hoisted(() => ({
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
  name: 'SetupList', props: ['setups', 'loading', 'error', 'busy', 'playing', 'used', 'next'],
  emits: ['play', 'edit', 'duplicate', 'delete'], template: '<div />',
});
const SetupEditorStub = defineComponent({
  name: 'SetupEditor', props: ['visible', 'setup', 'editing', 'fresh', 'playing', 'inUse', 'otherNames', 'choices'],
  emits: ['update:visible', 'saved'], template: '<div />',
});
const LaunchDialogStub = defineComponent({
  name: 'LaunchDialog', props: ['visible', 'step', 'count', 'tacticalDifficulty', 'lastStyle', 'playing', 'busy'],
  emits: ['update:visible', 'update:step', 'update:count', 'update:tacticalDifficulty', 'choose'], template: '<div />',
});
const OpeningDialogStub = defineComponent({
  name: 'OpeningDialog', props: ['visible', 'setup', 'way', 'ready', 'needsMods'], emits: ['update:visible'], template: '<div />',
});
const PanelStub = defineComponent({
  name: 'ActiveSessionPanel', props: ['session', 'loading', 'setups', 'choices', 'applying'],
  emits: ['viewPlayers', 'togglePause', 'stop', 'edit', 'switch', 'apply'], template: '<div />',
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
        ActiveSessionPanel: PanelStub, PlayersSummaryDialog: true, OpeningDialog: OpeningDialogStub, SetupList: SetupListStub, SetupEditor: SetupEditorStub,
        LaunchDialog: LaunchDialogStub, Message: { template: '<div role="alert"><slot /></div>' }, Button: ButtonStub, Dialog: DialogStub,
      },
    },
  });
  await flushPromises();
  return {
    wrapper,
    launch: wrapper.getComponent(LaunchDialogStub),
    list: wrapper.getComponent(SetupListStub),
    editor: () => wrapper.findComponent(SetupEditorStub),
    panel: () => wrapper.findComponent(PanelStub),
    /** What the page says while Civ V starts, or undefined. */
    opening: () => { const dialog = wrapper.findComponent(OpeningDialogStub); return dialog.exists() && dialog.props('visible') ? dialog.props() : undefined; },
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
    await page.click('New setup');
    expect(page.launch.props()).toMatchObject({ visible: true, step: 'choice', playing: false });
  });

  it.each([['new', 'start'], ['open', 'wait']])('saves the answers as a setup and plays it: %s', async (way, mode) => {
    // Another setup has the name, so the server gives this one a number.
    api.saveChoices.mockResolvedValue({ name: '5 LLM leaders 2' });
    const { launch, opening } = await open({ setup: 'launch' });
    await send(launch, 'update:count', 5);
    await send(launch, 'choose', 'llm', way);
    const saved = api.saveChoices.mock.calls[0]![0] as StrategistSessionConfig;
    expect(Object.values(saved.llmPlayers).filter(player => player.strategist === 'simple-strategist')).toHaveLength(5);
    expect(api.startSession.mock.calls).toEqual([['5 LLM leaders 2', mode, undefined, undefined]]);
    expect(launch.props('visible')).toBe(false);
    expect(opening()).toMatchObject({ way, ready: false, setup: { name: '5 LLM leaders 2' } });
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
    const { list } = await open();
    await send(list, 'play', entry(), way);
    expect(api.startSession.mock.calls).toEqual([['starter', mode, undefined, undefined]]);
    expect(store.fetchStatusAfterStart).toHaveBeenCalled();
  });

  it('connects an AI before it plays a setup with LLM leaders or diplomats, and never without an LLM', async () => {
    api.checkSetupStatus.mockResolvedValue({ configured: false });
    const { list, launch } = await open({ setup: 'launch' });
    await send(list, 'play', entry(), 'open');
    expect(routerPush).toHaveBeenLastCalledWith({ path: '/config', query: { setup: 'llm', leaders: '1', start: 'starter', way: 'open' } });
    await send(launch, 'choose', 'diplomats', 'new');
    expect(routerPush).toHaveBeenLastCalledWith({ path: '/config', query: { setup: 'diplomats', start: api.saveChoices.mock.calls[0]![0].name, way: 'new' } });
    expect(launch.props('visible')).toBe(false);
    expect(api.startSession).not.toHaveBeenCalled();
    await send(list, 'play', { ...entry('built-in'), llmPlayers: {} }, 'new');
    expect(api.startSession).toHaveBeenCalledOnce();
  });

  it.each([['open', 'wait'], ['new', 'start']])('goes on with the setup the player was starting before connecting an AI: %s', async (way, mode) => {
    const { launch } = await open({ setup: 'llm', start: 'starter', way });
    expect(api.startSession.mock.calls).toEqual([['starter', mode, undefined, undefined]]);
    expect(launch.props('visible')).toBe(false);
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
  });

  it('asks how to play after an AI was connected for no setup', async () => {
    expect((await open({ setup: 'vp' })).launch.props()).toMatchObject({ visible: true, step: 'choice', lastStyle: 'vp' });
    expect(api.startSession).not.toHaveBeenCalled();
  });

  describe('while Civ V starts', () => {
    it('says what comes next until a game is loaded', async () => {
      const page = await open();
      await send(page.list, 'play', entry(), 'open');
      sessionStatus.value = running(entry(), { state: 'starting', gameID: undefined });
      await flushPromises();
      expect(page.opening()).toMatchObject({ way: 'open', needsMods: false });
      sessionStatus.value = running();
      await flushPromises();
      expect(page.opening()).toBeUndefined();
    });

    it('stops saying it when the start fails, or when the player has read it', async () => {
      const page = await open();
      await send(page.list, 'play', entry(), 'new');
      sessionStatus.value = { active: false, failure: 'no such model' };
      await flushPromises();
      expect(page.opening()).toBeUndefined();
      await send(page.list, 'play', entry(), 'new');
      await send(page.wrapper.getComponent(OpeningDialogStub), 'update:visible', false);
      expect(page.opening()).toBeUndefined();
    });

    it('says nothing when a game is already loaded', async () => {
      api.startSession.mockResolvedValue({ joined: true, inGame: true });
      const page = await open();
      await send(page.list, 'play', entry(), 'open');
      expect(page.opening()).toBeUndefined();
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
      await send(page.panel(), 'edit', entry());
      expect(page.editor().props()).toMatchObject({ visible: true, editing: true, playing: true, inUse: true });
      await send(page.list, 'edit', entry('Weekend'));
      expect(page.editor().props('inUse')).toBe(false);
    });

    it('is switched for this game only, and stays until the player applies it', async () => {
      const page = await open();
      await send(page.panel(), 'switch', entry('Weekend'));
      expect(api.switchSetup.mock.calls).toEqual([['game', 'Weekend']]);
      expect(store.fetchFreshSessionStatus).toHaveBeenCalled();
      expect(store.stopSession).not.toHaveBeenCalled();

      api.switchSetup.mockRejectedValue(new Error('not being played'));
      await send(page.panel(), 'switch', entry('Weekend'));
      expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'not being played' }));
    });

    it('sends one switch at a time', async () => {
      let done!: () => void;
      api.switchSetup.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve; }));
      const page = await open();
      await send(page.panel(), 'switch', entry('Weekend'));
      await send(page.panel(), 'switch', entry('Friday'));
      expect(api.switchSetup).toHaveBeenCalledTimes(1);
      done();
      await flushPromises();
      await send(page.panel(), 'switch', entry('Friday'));
      expect(api.switchSetup).toHaveBeenCalledTimes(2);
    });

    it.each([[undefined, 'starter'], ['Weekend-id', 'Weekend']])('is applied by reconnecting to the open game, switched to %s', async (nextSetup, name) => {
      sessionStatus.value = running(entry(), { nextSetup });
      api.startSession.mockResolvedValue({ joined: true, inGame: true });
      let stopped!: () => void;
      api.stopSession.mockReturnValue(new Promise<void>(resolve => { stopped = () => { sessionStatus.value = { active: false }; resolve(); }; }));
      store.fetchStatusAfterStart.mockImplementation(async () => sessionStatus.value = running(entry(name)));
      const page = await open();
      await send(page.panel(), 'apply');
      expect(page.panel().props('applying')).toBe(true);
      expect(api.startSession).not.toHaveBeenCalled();
      expect(api.stopSession.mock.calls).toEqual([['game']]);
      stopped();
      await flushPromises();
      expect(api.startSession.mock.calls).toEqual([[name, 'wait', undefined, undefined]]);
      expect(page.panel().props()).toMatchObject({ applying: false, session: { config: { name } } });
      expect(page.opening()).toBeUndefined();
    });

    it('is not applied before an AI is connected, and the game goes on', async () => {
      api.checkSetupStatus.mockResolvedValue({ configured: false });
      const page = await open();
      await send(page.panel(), 'apply');
      expect(routerPush).toHaveBeenCalledWith({ path: '/config', query: { setup: 'llm', leaders: '1', start: 'starter', way: 'open' } });
      expect(api.stopSession).not.toHaveBeenCalled();
      expect(page.panel().props('applying')).toBe(false);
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

    it('reports when it cannot be applied', async () => {
      api.stopSession.mockImplementation(async () => { sessionStatus.value = { active: false }; });
      api.startSession.mockRejectedValue(new Error('game is gone'));
      const page = await open();
      await send(page.panel(), 'apply');
      expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'error', detail: 'game is gone' }));
      expect(page.panel().exists()).toBe(false);
      expect(page.list.props('playing')).toBe(false);
    });
  });

  it('reports no failure for a start whose status cannot be read yet', async () => {
    store.fetchStatusAfterStart.mockResolvedValue(null);
    const page = await open();
    await send(page.list, 'play', entry(), 'new');
    expect(toast.add).not.toHaveBeenCalled();
    expect(page.opening()).toBeDefined();
  });

  it('does not announce a game that already failed to start', async () => {
    store.fetchStatusAfterStart.mockResolvedValue({ active: false, failure: 'no such model' });
    const page = await open();
    await send(page.list, 'play', entry(), 'new');
    expect(toast.add).not.toHaveBeenCalled();
    expect(page.opening()).toBeUndefined();
  });

  it('lets the player stop a game that has no session yet, and start no other', async () => {
    const page = await open();
    sessionStatus.value = { active: false, starting: true };
    await flushPromises();
    expect(page.list.props('playing')).toBe(true);
    await page.click('Stop');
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
    const { list } = await open();
    await send(list, 'play', entry(), 'new');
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
      ['a setup', async (page: Awaited<ReturnType<typeof open>>) => send(page.list, 'play', entry(), 'new')],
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
      expect(page.opening()).toMatchObject({ way: 'new', ready: false });
    });

    it('starts nothing when the player cancels, and can start again', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.list, 'play', entry(), 'new');
      expect(page.list.props('busy')).toBe(true);
      await page.click('Cancel');
      expect(page.question().exists()).toBe(false);
      expect(page.list.props('busy')).toBe(false);
      expect(sent()).toEqual([undefined]);
      expect(toast.add).not.toHaveBeenCalled();
      await send(page.list, 'play', entry(), 'new');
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
      await send(page.list, 'play', entry(), 'open');
      expect(page.answers()).toEqual([keep, reopen]);
      api.startSession.mockResolvedValue({ joined, inGame: false });
      await page.click(label);
      expect(sent()).toEqual([undefined, answer]);
      // The steps to turn on the mods show only for a game that may lack them.
      expect(page.opening()).toMatchObject({ ready: joined, needsMods: joined });
    });

    it('says that it joined the open game, without a question', async () => {
      api.startSession.mockResolvedValue({ joined: true, inGame: false });
      const page = await open();
      await send(page.list, 'play', entry(), 'open');
      expect(page.question().exists()).toBe(false);
      expect(page.opening()).toMatchObject({ ready: true, needsMods: false });
    });

    it('shows in the question why Civ V did not close, and lets the player try again or cancel', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.list, 'play', entry(), 'new');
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
      await send(page.list, 'play', entry(), 'new');
      expect(page.question().find('[role="alert"]').exists()).toBe(false);
    });

    it('answers about the game it asked about, also after a second question about another one', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.list, 'play', entry(), 'new');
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
    expect(list.props('setups').map((setup: SessionConfigEntry) => setup.name)).toEqual(['starter', 'new']);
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
