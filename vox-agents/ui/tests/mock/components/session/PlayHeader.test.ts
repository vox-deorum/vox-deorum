import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import PlayHeader, { type Launch } from '@/components/session/PlayHeader.vue';
import type { SessionConfigEntry, SessionStatus, StrategistSessionConfig } from '@/utils/types';
import { ButtonStub, TagStub } from '../../../helpers/stubs.js';

const saved = '2026-08-01T12:00:00.000Z', later = '2026-08-02T12:00:00.000Z';

/** Build a saved setup with one LLM leader, whose ID differs from its name. */
function entry(name: string, extra: Partial<SessionConfigEntry> = {}): SessionConfigEntry {
  return {
    id: `${name}-id`, name, filename: `${name}.json`, updatedAt: saved, type: 'strategist', autoPlay: false,
    llmPlayers: { 1: { strategist: 'simple-strategist', llms: { default: 'openai/a' } }, 2: { strategist: 'none-strategist' } }, ...extra,
  };
}

/** Build a session that plays a game the player loaded with the setup Friday. */
function makeSession(overrides: Partial<SessionStatus> = {}, config: Partial<StrategistSessionConfig> = {}): SessionStatus {
  return {
    id: 'session-1', type: 'strategist', state: 'running', config: { ...entry('Friday'), gameMode: 'wait', ...config } as StrategistSessionConfig,
    startTime: new Date(), gameID: 'game-1', turn: 42, ...overrides,
  };
}

/** Build the start this page made with the setup Friday. */
const launch = (extra: Partial<Launch> = {}): Launch => ({ setup: entry('Friday'), way: 'open', joined: false, inGame: false, needsMods: false, ...extra });

/** Mount the top of the page. */
function show(props: Partial<InstanceType<typeof PlayHeader>['$props']> = {}, attach = false) {
  const wrapper = mount(PlayHeader, {
    ...(attach ? { attachTo: document.body } : {}),
    props: {
      playing: false, setups: [entry('Friday'), entry('Weekend')], busy: null, loading: false,
      llms: { 'openai/a': { provider: 'openai', name: 'Model A' } }, ...props,
    },
    global: { stubs: { Tag: TagStub, Button: ButtonStub } },
  });
  const button = (label: string) => wrapper.findAll('button').find(candidate => candidate.text().replace(/ \(.*\)$/, '') === label);
  return {
    wrapper, button,
    title: () => wrapper.get('h1').text(),
    labels: () => wrapper.findAll('button').map(candidate => candidate.text()),
    /** The number of Vox Populi leaders, or '' while it is unknown. */
    vpCount: () => wrapper.get('.play-players svg.vp').text(),
    players: () => wrapper.findAll('.play-players li').map(line => line.get(':scope > span').text()),
    waits: () => wrapper.find('.play-state .pi-spinner').exists(),
    asksForGame: () => /set up a game/i.test(wrapper.text()),
    pending: () => wrapper.find('.play-notice').exists(),
  };
}
/** Mount the top of the page for a session. */
const showGame = (session: SessionStatus, props: Partial<InstanceType<typeof PlayHeader>['$props']> = {}) =>
  show({ session, setup: session.config as StrategistSessionConfig, playing: true, ...props });

describe('PlayHeader', () => {
  describe('without a game', () => {
    it('offers both ways to play the chosen setup, one at a time', async () => {
      const { wrapper, title, button, players } = show({ setup: entry('Friday') });
      expect(title()).toBe('Friday');
      expect(players()).toEqual(expect.arrayContaining([expect.stringContaining('Model A'), expect.stringContaining('Vox Populi')]));
      await button('Quick start')!.trigger('click');
      await button('Open Civ V')!.trigger('click');
      expect(wrapper.emitted('play')).toEqual([['new'], ['open']]);
      await wrapper.setProps({ busy: 'new' });
      expect([button('Quick start'), button('Open Civ V')].every(candidate => candidate!.attributes('disabled') !== undefined)).toBe(true);
    });

    it('only starts new games with a setup whose game plays itself', () => {
      const { labels } = show({ setup: entry('Stream', { autoPlay: true }) });
      expect(labels()).toHaveLength(1);
      expect(labels()).not.toContain('Open Civ V');
    });

    it('leads a player without setups to the first one', async () => {
      const { wrapper, button, labels } = show({ setups: [] });
      expect(labels()).toEqual(['New setup']);
      await button('New setup')!.trigger('click');
      expect(wrapper.emitted('newSetup')).toHaveLength(1);
    });

    it('says why the last game stopped, and leads to the logs', async () => {
      const { wrapper, button } = show({ setup: entry('Friday'), failure: 'no such model' });
      expect(wrapper.get('[role="alert"]').text()).toContain('no such model');
      await button('Logs')!.trigger('click');
      expect(wrapper.emitted('logs')).toHaveLength(1);
      expect(button('Quick start')).toBeDefined();
    });
  });

  describe('who plays', () => {
    it('counts Vox Populi leaders only when the size of the game is known', () => {
      const setup = entry('Friday');
      // Before a start, the player can still open a game of any size. A quick start has the setup's four players.
      expect(show({ setup }).vpCount()).toBe('');
      expect(show({ setup }).button('Quick start')!.text()).toContain('4');
      expect(show({ setup, playing: true, launch: launch() }).vpCount()).toBe('');
      expect(show({ setup, playing: true, launch: launch({ way: 'new' }) }).vpCount()).toBe('2');
      expect(show({ setup: entry('Stream', { autoPlay: true }) }).vpCount()).toBe('3');
      // A loaded game lists every computer player.
      const llmPlayers = { ...setup.llmPlayers, 3: { strategist: 'none-strategist' }, 4: { strategist: 'none-strategist' } };
      expect(showGame(makeSession({}, { llmPlayers })).vpCount()).toBe('3');
    });

    it('gives no number of Vox Populi leaders when only the game knows it', () => {
      const { players } = showGame(makeSession({}, { llmPlayers: {} }));
      expect(players()).toEqual(['You', 'Vox Populi']);
    });

    it('names the default model only for the thinking style it belongs to', () => {
      const llms = { default: 'openai/b', 'openai/b': { provider: 'openai', name: 'Model B' } };
      const text = (strategist: string) => show({ setup: entry('Friday', { llmPlayers: { 1: { strategist } } }), llms }).wrapper.text();
      expect(text('simple-strategist')).toContain('Model B');
      expect(text('simple-strategist-staffed')).not.toContain('Model B');
    });
  });

  describe('while Civ V starts', () => {
    it('asks for a game only when the player opened Civ V themselves', () => {
      const opened = show({ playing: true, setup: entry('Friday'), launch: launch() });
      expect([opened.waits(), opened.asksForGame()]).toEqual([true, true]);
      const fresh = show({ playing: true, setup: entry('Friday'), launch: launch({ way: 'new' }) });
      expect([fresh.waits(), fresh.asksForGame()]).toEqual([true, false]);
      expect(fresh.labels()).toEqual(['Stop']);
    });

    it('waits for the player when Civ V was already open', () => {
      const joined = show({ playing: true, setup: entry('Friday'), launch: launch({ joined: true }) });
      expect([joined.waits(), joined.asksForGame()]).toEqual([false, true]);
    });

    it('has nothing for the player to do when a game was already loaded there', () => {
      const joined = show({ playing: true, setup: entry('Friday'), launch: launch({ joined: true, inGame: true }) });
      expect([joined.waits(), joined.asksForGame()]).toEqual([true, false]);
    });

    it('lists the mods for a Civ V that may lack them, until a game is loaded', async () => {
      const { wrapper } = show({ playing: true, setup: entry('Friday'), launch: launch({ joined: true, needsMods: true }) });
      expect(wrapper.text()).toContain('(5) Vox Deorum');
      await wrapper.setProps({ session: makeSession() });
      expect(wrapper.text()).not.toContain('(5) Vox Deorum');
    });

    it('reads what comes next from the session when another page started it', () => {
      const starting = { state: 'starting', gameID: undefined, turn: undefined } as const;
      expect(showGame(makeSession(starting)).asksForGame()).toBe(true);
      expect(showGame(makeSession(starting, { gameMode: 'start' })).asksForGame()).toBe(false);
    });
  });

  describe('during a game', () => {
    it('shows its turn and lets the player pause and resume it', async () => {
      const { wrapper, button } = showGame(makeSession());
      expect(wrapper.text()).toContain('Turn 42');
      await button('Pause')!.trigger('click');
      expect(wrapper.emitted('togglePause')).toHaveLength(1);
      await wrapper.setProps({ session: makeSession({ paused: true }) });
      expect(wrapper.get('.p-tag').text()).toBe('Paused');
      expect([!!button('Resume'), !!button('Pause')]).toEqual([true, false]);
    });

    it.each(['starting', 'running', 'recovering'] as const)('asks for the next one when the player leaves while it is %s, until one is played', async state => {
      const { wrapper, asksForGame, labels } = showGame(makeSession({ state, playerLeft: 'menu' }));
      expect(asksForGame()).toBe(true);
      expect(labels()).toEqual(['Stop']);
      await wrapper.setProps({ session: makeSession() });
      expect(asksForGame()).toBe(false);
    });

    it('says that another game is loading, with nothing for the player to do', () => {
      const { waits, asksForGame } = showGame(makeSession({ playerLeft: 'load' }));
      expect([waits(), asksForGame()]).toEqual([true, false]);
    });

    it('keeps the usual display after the player quits, since the session is ending', () => {
      const { wrapper, asksForGame } = showGame(makeSession({ playerLeft: 'quit' }));
      expect(wrapper.text()).toContain('Turn 42');
      expect(asksForGame()).toBe(false);
    });

    it.each(['error', 'stopping'] as const)('never hides a problem in the %s state', state => {
      const { wrapper, asksForGame } = showGame(makeSession({ state, playerLeft: 'menu', error: 'The game did not answer' }));
      expect(wrapper.get('[role="alert"]').text()).toContain('The game did not answer');
      expect(asksForGame()).toBe(false);
    });

    it('shows that it is stopping', () => {
      const { waits, asksForGame } = showGame(makeSession({ state: 'stopping', playerLeft: 'menu' }));
      expect([waits(), asksForGame()]).toEqual([true, false]);
    });
  });

  describe('changing the setup of the game', () => {
    it('offers to apply another setup, or to go back to the one in use', async () => {
      const setups = [entry('Friday'), entry('Weekend')];
      const { wrapper, button, pending } = showGame(makeSession(), { setups });
      expect(pending()).toBe(false);
      await wrapper.setProps({ session: makeSession({ nextSetup: 'Weekend-id' }) });
      expect(wrapper.get('.play-notice').text()).toContain('Weekend');
      await button('Apply now')!.trigger('click');
      await button('Undo')!.trigger('click');
      expect(wrapper.emitted('apply')).toHaveLength(1);
      expect(wrapper.emitted('undo')).toEqual([[setups[0]]]);
    });

    it('offers to apply a setup that was saved after the game got it, also under another name', async () => {
      const { wrapper, button } = showGame(makeSession(), { setups: [entry('Renamed', { id: 'Friday-id', updatedAt: later })] });
      expect(button('Apply now')).toBeDefined();
      expect(button('Undo')).toBeUndefined();
      // The list has not loaded the version in use yet.
      const newer = makeSession({}, { updatedAt: '2026-08-03T12:00:00.000Z' } as Partial<SessionConfigEntry>);
      await wrapper.setProps({ session: newer, setup: newer.config as StrategistSessionConfig });
      expect(button('Apply now')).toBeUndefined();
    });

    it.each([
      ['a watched game', { autoPlay: true }, {}],
      ['a run of games', { repetition: 'auto' as const }, {}],
      ['a setup that would take over the player\'s civilization', {}, { autoPlay: true }],
    ])('waits for the next game instead of reconnecting to it: %s', (_label, used, changed) => {
      const { button, pending } = showGame(makeSession({}, used), { setups: [entry('Friday', { updatedAt: later, ...changed })] });
      expect(pending()).toBe(true);
      expect(button('Apply now')).toBeUndefined();
    });

    it('does not offer to go back to a setup that now only watches', () => {
      const setups = [entry('Friday', { autoPlay: true }), entry('Weekend')];
      const { button } = showGame(makeSession({ nextSetup: 'Weekend-id' }), { setups });
      expect(button('Apply now')).toBeDefined();
      expect(button('Undo')).toBeUndefined();
    });

    it('takes no action while it reconnects', () => {
      const { wrapper, pending, waits } = showGame(makeSession({ nextSetup: 'Weekend-id' }), { applying: true });
      expect([waits(), pending()]).toEqual([true, false]);
      expect(wrapper.findAll('button').every(button => button.attributes('disabled') !== undefined)).toBe(true);
    });
  });

  it('keeps the keyboard focus here when the button the player used goes away', async () => {
    const { wrapper, button } = show({ setup: entry('Friday') }, true);
    button('Quick start')!.element.focus();
    await button('Quick start')!.trigger('click');
    await wrapper.setProps({ playing: true, launch: launch({ way: 'new' }) });
    await wrapper.vm.$nextTick();
    expect(document.activeElement).toBe(wrapper.get('h1').element);
    wrapper.unmount();
  });
});
