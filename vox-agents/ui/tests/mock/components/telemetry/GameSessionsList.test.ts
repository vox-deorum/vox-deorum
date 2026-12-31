import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import GameSessionsList from '@/components/telemetry/GameSessionsList.vue';
import type { TelemetrySession } from '@/utils/types';
import { ButtonStub, TagStub, ToolbarStub } from '../../../helpers/stubs.js';

const stubs = { Toolbar: ToolbarStub, Tag: TagStub, Button: ButtonStub };

/** Build a telemetry session fixture with optional field overrides. */
function makeSession(overrides: Partial<TelemetrySession> = {}): TelemetrySession {
  return {
    sessionId: 'session-1',
    gameID: 'game-1',
    playerID: '2',
    ...overrides,
  };
}

describe('GameSessionsList', () => {
  it('emits session selection from both the row and view button', async () => {
    const wrapper = mount(GameSessionsList, { props: { sessions: [makeSession()] }, global: { stubs } });

    await wrapper.get('.table-row').trigger('click');
    expect(wrapper.emitted('session-selected')?.[0]).toEqual(['session-1']);

    await wrapper.get('.p-btn').trigger('click');
    expect(wrapper.emitted('session-selected')?.[1]).toEqual(['session-1']);
  });
});
