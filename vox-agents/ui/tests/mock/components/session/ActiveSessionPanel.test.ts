import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ActiveSessionPanel from '@/components/session/ActiveSessionPanel.vue';
import type { SessionStatus, StrategistSessionConfig } from '@/utils/types';
import { ButtonStub, TagStub, ToolbarStub } from '../../../helpers/stubs.js';

/** Build a strategist configuration for the active session fixture. */
function makeConfig(): StrategistSessionConfig {
  return {
    name: 'test-config',
    type: 'strategist',
    autoPlay: true,
    gameMode: 'start',
    repetition: 2,
    llmPlayers: {},
  };
}

/** Build an active session fixture with optional status overrides. */
function makeSession(overrides: Partial<SessionStatus> = {}): SessionStatus {
  return {
    id: 'session-1',
    type: 'strategist',
    state: 'running',
    config: makeConfig(),
    startTime: new Date(Date.now() - 65_000),
    gameID: 'game-1',
    turn: 42,
    ...overrides,
  };
}

/** Mount the panel for a session, and read its state tag and whether it asks for the next game. */
function show(overrides: Partial<SessionStatus>) {
  const wrapper = mount(ActiveSessionPanel, {
    props: { session: makeSession(overrides), loading: false },
    global: { stubs: { Toolbar: ToolbarStub, Tag: TagStub, Button: ButtonStub, Message: { props: ['severity'], template: '<p :data-severity="severity"><slot /></p>' } } },
  });
  return {
    wrapper,
    tag: () => wrapper.get('.p-tag').text(),
    asksForGame: () => wrapper.find('[data-severity="info"]').exists(),
  };
}

describe('ActiveSessionPanel', () => {
  it('renders elapsed time and swaps Pause for Resume when paused', () => {
    const wrapper = mount(ActiveSessionPanel, {
      props: { session: makeSession({ paused: true }), loading: false },
      global: { stubs: { Toolbar: ToolbarStub, Tag: TagStub, Button: ButtonStub } },
    });

    expect(wrapper.text()).toContain('Paused');
    expect(wrapper.text()).toContain('1m 5s');
    expect(wrapper.get('button[data-icon="pi pi-play"]').text()).toBe('Resume');
  });

  it('asks for the next game at the main menu, until one is played', async () => {
    const { wrapper, tag, asksForGame } = show({ playerLeft: 'menu' });
    expect(tag()).toMatch(/main menu/i);
    expect(asksForGame()).toBe(true);

    await wrapper.setProps({ session: makeSession() });
    expect(tag()).toBe('Running');
    expect(asksForGame()).toBe(false);
  });

  it.each(['starting', 'recovering'] as const)('asks for the next game when the player leaves while it is %s', (state) => {
    const { tag, asksForGame } = show({ state, playerLeft: 'menu' });
    expect(tag()).toMatch(/main menu/i);
    expect(asksForGame()).toBe(true);
  });

  it('says that another game is loading, with nothing for the player to do', () => {
    const { tag, asksForGame } = show({ playerLeft: 'load' });
    expect(tag()).toMatch(/loading/i);
    expect(asksForGame()).toBe(false);
  });

  it('keeps the usual display after the player quits, since the session is ending', () => {
    const { tag, asksForGame } = show({ playerLeft: 'quit' });
    expect(tag()).toBe('Running');
    expect(asksForGame()).toBe(false);
  });

  it.each([['error', 'Error'], ['stopping', 'Stopping']] as const)('never hides the %s state', (state, label) => {
    const { wrapper, tag, asksForGame } = show({ state, playerLeft: 'menu', error: 'The game did not answer' });
    expect(tag()).toBe(label);
    expect(asksForGame()).toBe(false);
    expect(wrapper.text()).toContain('The game did not answer');
  });
});
