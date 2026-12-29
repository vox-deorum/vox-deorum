import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import SessionView from '@/views/SessionView.vue';
import { RequestError } from '@/api/client';
import { sessionStatus } from '@/stores/session';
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
  store: { fetchStatusAfterStart: vi.fn(), startSessionPolling: vi.fn(), stopSession: vi.fn() },
  confirm: { require: vi.fn() },
  toast: { add: vi.fn() },
  focusCreate: vi.fn(),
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
  stopSession: store.stopSession,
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
  name: 'LaunchDialog', props: ['visible', 'step', 'tacticalDifficulty', 'lastStyle', 'leaders', 'choices', 'busy'],
  emits: ['update:visible', 'update:step', 'update:tacticalDifficulty', 'choose', 'setUp'], template: '<div />',
});
/** The frame of the question about an open Civ V, whose own buttons and text are real. */
const DialogStub = {
  props: ['visible', 'closable'], emits: ['update:visible', 'after-hide'],
  template: '<div v-if="visible" class="question"><slot name="header" /><slot /><slot name="footer" /></div>',
};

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
    api.checkSetupStatus.mockResolvedValue({ configured: true });
    api.getSessionConfigs.mockResolvedValue({ configs: [entry()], globalLlms: {} });
    api.getAgents.mockResolvedValue({ agents: [] });
    api.getConfigModels.mockResolvedValue({ models: [], failures: [] });
    api.startSession.mockResolvedValue({ joined: false });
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
    expect(api.startSession.mock.calls[0]!.slice(0, 2)).toMatchObject([{ name: '', llmPlayers: {} }, 'wait']);

    localStorage.setItem('playStyle', 'llm');
    await (await open()).click('Load a game');
    expect(Object.keys(api.startSession.mock.calls[1]![0].llmPlayers)).toHaveLength(3);
  });

  it('remembers the Tactical Difficulty for games in Civ V, loaded games and new setups', async () => {
    api.getSessionConfigs.mockResolvedValue({ configs: [], globalLlms: {} });
    const { launch } = await open({ setup: 'launch' });
    await send(launch, 'update:tacticalDifficulty', 'HANDICAP_DEITY');
    await send(launch, 'choose', 'vp');

    const later = await open();
    expect(later.launch.props('tacticalDifficulty')).toBe('HANDICAP_DEITY');
    await later.click('Load a game');
    const game = { tacticalSearchDifficulty: 'HANDICAP_DEITY' };
    expect(api.startSession.mock.calls.map(([config]) => config.game)).toEqual([game, game]);
    await send(later.list, 'create');
    expect(later.editor().props('setup').game).toEqual(game);
  });

  it('starts a new game from a setup, without what the list added to it', async () => {
    const { list } = await open();
    await send(list, 'start', { ...entry(), lastPlayed: '2026-08-02T12:00:00.000Z' });
    const { filename: _filename, updatedAt: _updatedAt, ...plain } = entry();
    expect(api.startSession.mock.calls).toEqual([[plain, 'start', undefined, undefined]]);
    expect(store.fetchStatusAfterStart).toHaveBeenCalled();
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
    expect(api.startSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'starter' }), 'start', undefined, undefined);
    expect(launch.props('visible')).toBe(false);
    expect(routerReplace).toHaveBeenCalledWith({ query: {} });
    expect(localStorage.getItem('playStyle')).toBe('vp');

    expect((await open({ setup: 'llm', start: '' })).launch.props('visible')).toBe(false);
    expect(api.startSession).toHaveBeenLastCalledWith(expect.objectContaining({ name: '' }), 'wait', undefined, undefined);
  });

  it('reports no failure for a start whose status cannot be read yet', async () => {
    store.fetchStatusAfterStart.mockResolvedValue(null);
    await send((await open()).list, 'start', entry());
    expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success' }));
  });

  it('does not announce a game that already failed to start', async () => {
    store.fetchStatusAfterStart.mockResolvedValue({ active: false, failure: 'no such model' });
    await send((await open()).list, 'start', entry());
    expect(toast.add).not.toHaveBeenCalled();
  });

  it('lets the player stop a game that has no session yet, and start no other', async () => {
    const page = await open();
    sessionStatus.value = { active: false, starting: true };
    await flushPromises();
    expect(page.list.props('busy')).toBe(true);
    await page.click('Stop');
    expect(store.stopSession).not.toHaveBeenCalled();
    confirm.require.mock.calls[0]![0].accept();
    expect(store.stopSession).toHaveBeenCalledOnce();
    // Its setup may have a new "last played" once it is over.
    api.getSessionConfigs.mockClear();
    sessionStatus.value = { active: false };
    await flushPromises();
    expect(page.list.props('busy')).toBe(false);
    expect(api.getSessionConfigs).toHaveBeenCalled();
  });

  it('reports a failed start and lets the player try again', async () => {
    api.startSession.mockRejectedValue(new Error('game is not installed'));
    const { list } = await open();
    await send(list, 'start', entry());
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
      ['a setup', async (page: Awaited<ReturnType<typeof open>>) => send(page.list, 'start', entry())],
      ['the editor', async (page: Awaited<ReturnType<typeof open>>) => { await send(page.list, 'create'); await send(page.editor(), 'saved', entry(), true); }],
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
      expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ severity: 'success', summary: 'Civ V is opening' }));
    });

    it('starts nothing when the player cancels, and can start again', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.list, 'start', entry());
      expect(page.list.props('busy')).toBe(true);
      await page.click('Cancel');
      expect(page.question().exists()).toBe(false);
      expect(page.list.props('busy')).toBe(false);
      expect(sent()).toEqual([undefined]);
      expect(toast.add).not.toHaveBeenCalled();
      await send(page.list, 'start', entry());
      expect(sent()).toEqual([undefined, undefined]);
    });

    it.each([
      [reopen, 'close', false, 'Civ V is opening'],
      [keep, 'join', true, 'Connected to your open Civ V'],
      // The player closed the game before answering.
      [keep, 'join', false, 'Civ V is opening'],
    ])('offers the mods to a game opened without them: %s', async (label, answer, joined, summary) => {
      const page = await open();
      refuse('No mods.', 'openWithoutMods');
      await page.click('Load a game');
      expect(page.answers()).toEqual([keep, reopen]);
      api.startSession.mockResolvedValue({ joined });
      await page.click(label);
      expect(sent()).toEqual([undefined, answer]);
      expect(toast.add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ summary }));
      // The steps to turn on the mods stay on screen only for a game that may lack them.
      expect(toast.add.mock.calls[0]![0].life === undefined).toBe(joined);
    });

    it('says that it joined the open game, without a question', async () => {
      api.startSession.mockResolvedValue({ joined: true });
      const page = await open();
      await page.click('Load a game');
      expect(page.question().exists()).toBe(false);
      expect(toast.add).toHaveBeenCalledWith(expect.objectContaining({ summary: 'Connected to your open Civ V' }));
    });

    it('shows in the question why Civ V did not close, and lets the player try again or cancel', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.list, 'start', entry());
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
      await send(page.list, 'start', entry());
      expect(page.question().find('[role="alert"]').exists()).toBe(false);
    });

    it('answers about the game it asked about, also after a second question about another one', async () => {
      const page = await open();
      refuse('It is open.', 'open');
      await send(page.list, 'start', entry());
      refuse('Another one is open.', 'open', 200);
      await page.click(closeAndStart);
      expect(page.answers()).toEqual(['Cancel', closeAndStart]);
      await page.click(closeAndStart);
      expect(api.startSession.mock.calls.map(call => call.slice(2))).toEqual([[undefined, undefined], ['close', 100], ['close', 200]]);
    });

    it('keeps the launch dialog as it was until the start goes on', async () => {
      const page = await open({ setup: 'llm' });
      for (const [step, choose] of [['leaders', () => send(page.launch, 'setUp', 'civ', leaders)], ['choice', () => send(page.launch, 'choose', 'vp')]] as const) {
        await send(page.launch, 'update:step', step);
        refuse('No mods.', 'openWithoutMods');
        await choose();
        expect(page.launch.props()).toMatchObject({ visible: true, step, busy: true });
        page.wrapper.getComponent(DialogStub).vm.$emit('update:visible', false);
        await flushPromises();
        expect(page.question().exists()).toBe(false);
        expect(page.launch.props()).toMatchObject({ visible: true, step, busy: false });
      }
      await send(page.launch, 'choose', 'vp');
      expect(page.launch.props('visible')).toBe(false);
    });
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
    expect(api.startSession).toHaveBeenCalledWith(expect.objectContaining({ name: 'new' }), 'start', undefined, undefined);
  });

  it('deletes a setup only after the player confirms', async () => {
    const { list } = await open();
    await send(list, 'delete', { ...entry('My game!'), filename: 'My game_.json' });
    expect(api.deleteSessionConfig).not.toHaveBeenCalled();
    await confirm.require.mock.calls[0]![0].accept();
    expect(api.deleteSessionConfig).toHaveBeenCalledWith('My game_.json');
  });
});
