import { describe, it, expect } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import ChatSessionsList from '@/components/chat/ChatSessionsList.vue'
import type { EnvoyThread } from '@/utils/types'
import { ButtonStub, TagStub, ToolbarStub } from '../../../helpers/stubs.js'

function makeSession(overrides: Partial<EnvoyThread> = {}): EnvoyThread {
  return {
    id: 's1',
    agent: 0,
    title: 'Rome ↔ Egypt',
    gameID: 'game-1',
    player1ID: 0,
    player2ID: 1,
    player1Role: 'diplomat',
    player2Role: 'the leader',
    contextType: 'live',
    contextId: 'game-1-player-0',
    messages: [],
    ...overrides,
  } as EnvoyThread
}

/** Fresh sessions per mount: a stored title, an untitled envoy thread, and an untitled older thread with no role. */
function makeSessions(): EnvoyThread[] {
  return [
    makeSession(),
    makeSession({ id: 's2', title: undefined, agent: 1, player2Role: 'envoy', gameID: 'game-2' }),
    makeSession({ id: 's3', title: undefined, agent: 1, player2Role: undefined, gameID: 'game-3' }),
  ]
}

/** Mounts the list over the given sessions. */
function mountList(sessions: EnvoyThread[]) {
  return mount(ChatSessionsList, {
    props: { sessions },
    global: { stubs: { Toolbar: ToolbarStub, Tag: TagStub, Button: ButtonStub } },
  })
}

/** Reads each row's cell text keyed by the visible column header. */
function rowCells(wrapper: VueWrapper): Record<string, string>[] {
  const headers = Array.from(wrapper.find('.table-header').element.children).map(h => h.textContent!.trim())
  return wrapper.findAll('.table-row').map(row =>
    Object.fromEntries(Array.from(row.element.children).map((cell, i) => [headers[i], cell.textContent!.trim()])))
}

describe('ChatSessionsList', () => {
  it('lists each session with its title or a fallback naming the voicing agent and game', () => {
    const wrapper = mountList(makeSessions())
    const rows = rowCells(wrapper)
    expect(rows).toHaveLength(3)
    expect(wrapper.find('.p-tag').text()).toBe('3')

    expect(rows[0]!.Session).toBe('Rome ↔ Egypt')
    expect(rows[1]!.Session).toContain('envoy')
    expect(rows[1]!.Session).toContain('game-2')
    expect(rows[1]!.Agent).toBe('envoy')
    expect(rows[2]!.Session).toContain('agent')
    expect(rows[2]!.Session).toContain('game-3')
    expect(rows[2]!.Session).not.toContain('envoy')
    expect(rows[2]!.Agent).toBe('agent')
    expect(rows.map(r => r.Game)).toEqual(['game-1', 'game-2', 'game-3'])
  })

  it('selects a row, and resumes or deletes its session without also selecting it', async () => {
    const sessions = makeSessions()
    const wrapper = mountList(sessions)
    const row = wrapper.findAll('.table-row')[1]!

    await row.trigger('click')
    expect(wrapper.emitted('session-selected')).toEqual([[sessions[1]]])

    await row.findAll('.p-btn').find(b => b.text() === 'Resume')!.trigger('click')
    await row.findAll('.p-btn').find(b => b.attributes('data-icon') === 'pi pi-trash')!.trigger('click')
    expect(wrapper.emitted('session-resume')).toEqual([['s2']])
    expect(wrapper.emitted('session-delete')).toEqual([['s2']])
    expect(wrapper.emitted('session-selected')).toHaveLength(1)
  })
})
