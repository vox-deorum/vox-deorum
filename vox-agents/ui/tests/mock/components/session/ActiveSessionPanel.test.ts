import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ActiveSessionPanel from '@/components/session/ActiveSessionPanel.vue';
import type { LeaderChoices } from '@/stores/leader-choices';
import type { SessionConfigEntry, SessionStatus, StrategistSessionConfig } from '@/utils/types';
import { ButtonStub, TagStub } from '../../../helpers/stubs.js';

const saved = '2026-08-01T12:00:00.000Z', later = '2026-08-02T12:00:00.000Z';

/** Build a saved setup with one LLM leader, whose ID differs from its name. */
function entry(name: string, extra: Partial<SessionConfigEntry> = {}): SessionConfigEntry {
  return {
    id: `${name}-id`, name, filename: `${name}.json`, updatedAt: saved, type: 'strategist', autoPlay: false,
    llmPlayers: { 1: { strategist: 'simple-strategist', pacing: { everyTurns: 5 }, llms: { default: 'openai/a' } }, 2: { strategist: 'none-strategist' } }, ...extra,
  };
}

/** Build a session that plays a game the player loaded with the setup Friday. */
function makeSession(overrides: Partial<SessionStatus> = {}, config: Partial<StrategistSessionConfig> = {}): SessionStatus {
  return {
    id: 'session-1', type: 'strategist', state: 'running', config: { ...entry('Friday'), gameMode: 'wait', ...config } as StrategistSessionConfig,
    startTime: new Date(Date.now() - 65_000), gameID: 'game-1', turn: 42, ...overrides,
  };
}

/** The menu of setups, with its entries as buttons. */
const MenuStub = {
  props: ['model'],
  template: '<div class="menu"><button v-for="item in model" :key="item.label" :data-chosen="item.chosen" @click="item.command()">{{ item.label }}</button></div>',
};

/** Mount the panel for a session. */
function show(session: SessionStatus, props: { setups?: SessionConfigEntry[]; applying?: boolean; choices?: LeaderChoices } = {}) {
  const wrapper = mount(ActiveSessionPanel, {
    props: {
      session, loading: false, setups: [entry('Friday'), entry('Weekend')],
      choices: { models: [{ id: 'openai/a', name: 'Model A', provider: 'openai' }], strategists: [], problem: '' }, ...props,
    },
    global: { stubs: { Tag: TagStub, Button: ButtonStub, Menu: MenuStub, Message: { template: '<p><slot /></p>' } } },
  });
  return {
    wrapper,
    tag: () => wrapper.get('.p-tag').text(),
    asksForGame: () => /start or load a game/i.test(wrapper.text()),
    button: (label: string) => wrapper.findAll('button').find(candidate => candidate.text() === label),
    chosen: () => wrapper.findAll('.menu [data-chosen="true"]').map(item => item.text()),
  };
}

describe('ActiveSessionPanel', () => {
  it('shows the setup the game really uses, with its leaders, turn and time', () => {
    const { wrapper } = show(makeSession());
    expect(wrapper.get('h3').text()).toBe('Friday');
    for (const fact of ['1 LLM leader', 'Model A', 'every 5 turns', '1 Vox Populi leader', 'Turn 42', '1m']) expect(wrapper.text()).toContain(fact);
  });

  it('gives no number of Vox Populi leaders when only the game knows it', () => {
    const { wrapper } = show(makeSession({}, { llmPlayers: {} }));
    expect(wrapper.text()).toContain('Vox Populi leaders');
    expect(wrapper.text()).not.toMatch(/\d Vox Populi|LLM/);
  });

  it('names the default model only for the thinking style it belongs to', () => {
    const choices = { models: [], defaultModel: { id: 'openai/b', name: 'Model B', provider: 'openai' }, strategists: [], problem: '' };
    const text = (strategist: string) => show(makeSession({}, { llmPlayers: { 1: { strategist } } }), { choices }).wrapper.text();
    expect(text('simple-strategist')).toContain('Model B');
    expect(text('simple-strategist-staffed')).not.toContain('Model B');
  });

  it('swaps Pause for Resume when paused', () => {
    const { wrapper, button } = show(makeSession({ paused: true }));
    expect(wrapper.text()).toContain('Paused');
    expect([!!button('Resume'), !!button('Pause')]).toEqual([true, false]);
  });

  describe('changing the setup', () => {
    it('switches to another setup the player plays in, and waits to apply it', async () => {
      const setups = [entry('Friday'), entry('Weekend'), entry('Stream', { autoPlay: true })];
      const { wrapper, button, chosen } = show(makeSession(), { setups });
      expect(chosen()).toEqual(['Friday']);
      expect(button('Stream')).toBeUndefined();
      expect(button('Apply now')).toBeUndefined();
      await button('Weekend')!.trigger('click');
      expect(wrapper.emitted('switch')).toEqual([[setups[1]]]);

      await wrapper.setProps({ session: makeSession({ nextSetup: 'Weekend-id' }) });
      expect(wrapper.get('.session-pending').text()).toContain('Weekend');
      expect(chosen()).toEqual(['Weekend']);
      await button('Apply now')!.trigger('click');
      expect(wrapper.emitted('apply')).toHaveLength(1);
    });

    it('offers to apply a setup that was saved after the game got it, also under another name', async () => {
      const changed = entry('Renamed', { id: 'Friday-id', updatedAt: later });
      const { wrapper, button } = show(makeSession(), { setups: [changed] });
      expect(button('Apply now')).toBeDefined();
      await button('Edit')!.trigger('click');
      expect(wrapper.emitted('edit')).toEqual([[changed]]);
      // The list has not loaded the version in use yet.
      await wrapper.setProps({ session: makeSession({}, { updatedAt: '2026-08-03T12:00:00.000Z' }) });
      expect(button('Apply now')).toBeUndefined();
    });

    it('cannot reconnect to a watched game, so its changes wait for the next one', () => {
      const { wrapper, button } = show(makeSession({}, { autoPlay: true }), { setups: [entry('Friday', { updatedAt: later })] });
      expect(wrapper.find('.session-pending').exists()).toBe(true);
      expect([button('Apply now'), button('Switch')]).toEqual([undefined, undefined]);
    });

    it('waits for the next game instead of ending a run of games or handing the player\'s civilization to the AI', () => {
      const setups = [entry('Friday', { updatedAt: later })];
      const run = show(makeSession({}, { repetition: 'auto' }), { setups });
      const taken = show(makeSession(), { setups: [entry('Friday', { updatedAt: later, autoPlay: true })] });
      for (const { wrapper, button } of [run, taken]) {
        expect(wrapper.find('.session-pending').exists()).toBe(true);
        expect(button('Apply now')).toBeUndefined();
      }
    });

    it('offers no edit for a setup that is gone', () => {
      expect(show(makeSession(), { setups: [] }).button('Edit')).toBeUndefined();
    });

    it('takes no action while it reconnects', () => {
      const { wrapper, tag } = show(makeSession({ nextSetup: 'Weekend-id' }), { applying: true });
      expect(tag()).toBe('Applying');
      expect(wrapper.find('.session-pending').exists()).toBe(false);
      expect(wrapper.findAll('.session-actions > button').every(button => button.attributes('disabled') !== undefined)).toBe(true);
    });
  });

  describe('without a game', () => {
    it('asks for one after Civ V was opened, but not when a new game loads by itself', () => {
      const opened = show(makeSession({ state: 'starting', gameID: undefined, turn: undefined }));
      expect(opened.tag()).toMatch(/waiting/i);
      expect(opened.asksForGame()).toBe(true);
      expect([opened.button('Switch'), opened.button('Pause')]).toEqual([undefined, undefined]);
      expect(opened.button('Stop')).toBeDefined();
      const fresh = show(makeSession({ state: 'starting', gameID: undefined, turn: undefined }, { gameMode: 'start' }));
      expect(fresh.tag()).toBe('Starting');
      expect(fresh.asksForGame()).toBe(false);
    });

    it.each(['starting', 'running', 'recovering'] as const)('asks for the next one when the player leaves while it is %s, until one is played', async state => {
      const { wrapper, tag, asksForGame, button } = show(makeSession({ state, playerLeft: 'menu' }));
      expect(tag()).toMatch(/waiting/i);
      expect(asksForGame()).toBe(true);
      expect(button('Switch')).toBeUndefined();
      await wrapper.setProps({ session: makeSession() });
      expect(tag()).toBe('Running');
      expect(asksForGame()).toBe(false);
    });

    it('says that another game is loading, with nothing for the player to do', () => {
      const { tag, asksForGame } = show(makeSession({ playerLeft: 'load' }));
      expect(tag()).toMatch(/loading/i);
      expect(asksForGame()).toBe(false);
    });

    it('keeps the usual display after the player quits, since the session is ending', () => {
      const { tag, asksForGame } = show(makeSession({ playerLeft: 'quit' }));
      expect(tag()).toBe('Running');
      expect(asksForGame()).toBe(false);
    });
  });

  it.each([['error', 'Error'], ['stopping', 'Stopping']] as const)('never hides the %s state', (state, label) => {
    const { wrapper, tag, asksForGame } = show(makeSession({ state, playerLeft: 'menu', error: 'The game did not answer' }));
    expect(tag()).toBe(label);
    expect(asksForGame()).toBe(false);
    expect(wrapper.text()).toContain('The game did not answer');
  });
});
