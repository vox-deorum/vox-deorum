import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import ChatView from '@/views/ChatView.vue'
import { api, RequestError } from '@/api/client'
import { gameLeaders, leadersState } from '@/stores/leaders'
import { chatSessions } from '@/stores/telemetry'
import type { EnvoyThread, GameLeadersResponse } from '@/utils/types'
import { deferred } from '../../helpers/async.js'
import { ButtonStub } from '../../helpers/stubs.js'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/api/client', async importOriginal => ({
  ...await importOriginal<typeof import('@/api/client')>(),
  api: {
    getSessionStatus: vi.fn(), getGameLeaders: vi.fn(), getPlayersSummary: vi.fn(), getAgentChats: vi.fn(), createAgentChat: vi.fn(),
  },
}))

const stubs = {
  Button: ButtonStub,
  Message: { template: '<div class="message"><slot /></div>' },
  ProgressSpinner: true,
  NewChatDialog: { name: 'NewChatDialog', props: ['visible', 'contextId'], template: '<div />' },
  DeleteSessionDialog: { name: 'DeleteSessionDialog', props: ['modelValue', 'session'], template: '<div />' },
}

const running = { active: true, session: { state: 'running', gameID: 'game', turn: 124 } }
const playing: GameLeadersResponse = {
  gameID: 'game', turn: 124,
  you: { playerID: 0, met: true, name: 'Greece', leader: 'Alexander' },
  leaders: [
    { playerID: 1, met: false, contextId: 'game-player-1' },
    { playerID: 2, met: false, contextId: 'game-player-2' },
    { playerID: 5, met: true, name: 'China', leader: 'Wu Zetian', contextId: 'game-player-5', lastTurn: 98 },
    { playerID: 6, met: true, name: 'Polynesia', leader: 'Kamehameha', contextId: 'game-player-6', lastTurn: 124 },
    { playerID: 8, met: true, name: 'Brazil', leader: 'Pedro II', contextId: 'game-player-8' },
    { playerID: 9, met: true, name: 'Siam', leader: 'Ramkhamhaeng' },
  ],
}
const summary = {
  gameID: 'game',
  players: {
    1: { Civilization: 'Japan', Leader: 'Oda Nobunaga' },
    2: { Civilization: 'Russia', Leader: 'Catherine' },
  },
}

/** A chat in which a player's agent answers another seat. */
function chat(overrides: Partial<EnvoyThread>): EnvoyThread {
  return {
    id: 'chat', agent: 2, gameID: 'game', player1ID: 0, player2ID: 2, player2Role: 'diplomat',
    player2Identity: { name: 'Russia', leader: 'Catherine' },
    diplomacy: true, contextType: 'live', contextId: 'game-player-2', messages: [], ...overrides,
  }
}

/** Open the page. */
async function openPage() {
  const wrapper = mount(ChatView, { global: { stubs } })
  await flushPromises()
  return wrapper
}

const leaderRows = (wrapper: VueWrapper) => wrapper.findAll('[aria-labelledby="chat-leaders"] li')
const otherRows = (wrapper: VueWrapper) => wrapper.findAll('[aria-labelledby="chat-other"] li')

describe('ChatView', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    gameLeaders.value = null
    leadersState.value = 'loading'
    chatSessions.value = []
    vi.mocked(api.getSessionStatus).mockResolvedValue(running as never)
    vi.mocked(api.getGameLeaders).mockResolvedValue(playing)
    vi.mocked(api.getPlayersSummary).mockResolvedValue(summary as never)
    vi.mocked(api.getAgentChats).mockResolvedValue({ chats: [] })
    vi.mocked(api.createAgentChat).mockResolvedValue({ id: 'dipl:game:0:6' } as never)
  })

  it('lists met leaders by their latest conversation, with unmet ones last', async () => {
    const rows = leaderRows(await openPage()).map(row => row.text())
    expect(rows).toHaveLength(6)
    expect(rows[0]).toContain('Kamehameha of Polynesia')
    expect(rows[0]).toContain('Continue')
    expect(rows[1]).toContain('Wu Zetian of China')
    expect(rows[2]).toContain('Pedro II of Brazil')
    expect(rows[2]).not.toContain('Continue')
    expect(rows[3]).toContain('Ramkhamhaeng of Siam')
  })

  it('offers no conversation with a leader who has no diplomat', async () => {
    const row = leaderRows(await openPage())[3]!
    expect(row.find('button').exists()).toBe(false)
  })

  it('names an unmet leader only while the person asks to see it', async () => {
    const wrapper = await openPage()
    const [first, second] = leaderRows(wrapper).slice(4)
    expect(first!.text()).toBe(second!.text())
    expect(api.getPlayersSummary).not.toHaveBeenCalled()

    await first!.get('button').trigger('click')
    await flushPromises()
    expect(first!.text()).toContain('Oda Nobunaga of Japan')
    expect(wrapper.html()).not.toContain('Russia')

    await first!.get('button').trigger('click')
    expect(wrapper.html()).not.toContain('Japan')
    expect(first!.text()).toBe(second!.text())
  })

  it('takes a reveal back when the person clicks again before the name arrives', async () => {
    const late = deferred<never>()
    vi.mocked(api.getPlayersSummary).mockReturnValue(late.promise)
    const wrapper = await openPage()
    const row = leaderRows(wrapper)[4]!.get('button')
    await row.trigger('click')
    await row.trigger('click')
    late.resolve(summary as never)
    await flushPromises()
    expect(wrapper.html()).not.toContain('Japan')

    // Asking again counts, whatever happens to the answer that was taken back.
    const [first, second] = [deferred<never>(), deferred<never>()]
    vi.mocked(api.getPlayersSummary).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    for (let click = 0; click < 3; click++) await row.trigger('click')
    first.reject(new Error('Too slow'))
    await flushPromises()
    second.resolve(summary as never)
    await flushPromises()
    expect(wrapper.html()).toContain('Japan')
    expect(wrapper.text()).not.toContain('Too slow')
  })

  it('never shows a name from another game', async () => {
    vi.mocked(api.getPlayersSummary).mockResolvedValue({ ...summary, gameID: 'other' } as never)
    const wrapper = await openPage()
    await leaderRows(wrapper)[4]!.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.html()).not.toContain('Japan')
  })

  it('waits while the game is opening, without the leaders of the last visit', async () => {
    gameLeaders.value = playing
    leadersState.value = 'ready'
    vi.mocked(api.getGameLeaders).mockRejectedValue(new RequestError('Game not loaded yet', undefined, 409))
    const wrapper = mount(ChatView, { global: { stubs } })
    await wrapper.vm.$nextTick()
    expect(leaderRows(wrapper)).toHaveLength(0)
    await flushPromises()
    expect(leaderRows(wrapper)).toHaveLength(0)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })

  it('stays where the person went when a conversation opens late', async () => {
    const late = deferred<never>()
    vi.mocked(api.createAgentChat).mockReturnValueOnce(late.promise)
    const wrapper = await openPage()
    await leaderRows(wrapper)[0]!.get('button').trigger('click')
    wrapper.unmount()
    late.resolve({ id: 'dipl:game:0:6' } as never)
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })

  it('hides revealed leaders again when another game is loaded', async () => {
    const wrapper = await openPage()
    await leaderRows(wrapper)[4]!.get('button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('Japan')
    gameLeaders.value = { ...playing, gameID: 'other' }
    await flushPromises()
    expect(wrapper.text()).not.toContain('Japan')
  })

  it('opens the conversation the person shares with Civ V', async () => {
    const wrapper = await openPage()
    await leaderRows(wrapper)[0]!.get('button').trigger('click')
    await flushPromises()
    expect(api.createAgentChat).toHaveBeenCalledWith(expect.objectContaining({
      mode: 'diplomacy', contextId: 'game-player-6', targetPlayerID: 6, callerPlayerID: 0,
      callerIdentity: { name: 'Greece', leader: 'Alexander' },
    }))
    expect(push).toHaveBeenCalledWith({ name: 'chat-detail', params: { sessionId: 'dipl:game:0:6' } })
  })

  it('asks how to talk when the person only watches', async () => {
    vi.mocked(api.getGameLeaders).mockResolvedValue({ ...playing, you: undefined })
    const wrapper = await openPage()
    await leaderRows(wrapper)[0]!.get('button').trigger('click')
    expect(api.createAgentChat).not.toHaveBeenCalled()
    expect(wrapper.getComponent({ name: 'NewChatDialog' }).props()).toMatchObject({ visible: true, contextId: 'game-player-6' })
  })

  it('lists as alternative every chat except the person\'s own and those of another game\'s diplomats', async () => {
    vi.mocked(api.getAgentChats).mockResolvedValue({ chats: [
      chat({ id: 'own' }),
      chat({ id: 'as-germany', player1ID: 2, player2ID: 10, player1Role: 'diplomat', player1Identity: { name: 'Russia', leader: 'Catherine' }, player2Identity: { name: 'Germany', leader: 'Bismarck' } }),
      chat({ id: 'old-game', gameID: 'old', player2ID: 3, agent: 3 }),
      chat({ id: 'observer', diplomacy: false, player1ID: -1, player2Role: 'spokesperson' }),
    ] })
    const rows = otherRows(await openPage())
    expect(rows).toHaveLength(2)
    expect(rows[0]!.text()).toContain('Germany')
    expect(rows[1]!.text()).toContain('Spokesperson')

    await rows[0]!.get('button').trigger('click')
    expect(push).toHaveBeenCalledWith({ name: 'chat-detail', params: { sessionId: 'as-germany' } })
  })

  it('keeps chats about stored games when no game runs, and offers no new one', async () => {
    vi.mocked(api.getSessionStatus).mockResolvedValue({ active: false })
    vi.mocked(api.getAgentChats).mockResolvedValue({ chats: [chat({ id: 'stored', diplomacy: false, contextType: 'database' })] })
    const wrapper = await openPage()
    expect(api.getGameLeaders).not.toHaveBeenCalled()
    expect(otherRows(wrapper)).toHaveLength(1)
    expect(wrapper.findAll('.p-btn').map(button => button.text())).not.toContain('New chat')
  })

  it('leads to the setup when the game has no diplomats', async () => {
    vi.mocked(api.getGameLeaders).mockResolvedValue({ ...playing, leaders: playing.leaders.map(leader => ({ ...leader, contextId: undefined })) })
    const wrapper = await openPage()
    expect(leaderRows(wrapper)).toHaveLength(0)
    await wrapper.get('.p-btn').trigger('click')
    expect(push).toHaveBeenCalledWith({ name: 'session' })
  })

  it('shows a failure and loads again on request', async () => {
    vi.mocked(api.getGameLeaders).mockRejectedValueOnce(new Error('MCP is down'))
    const wrapper = await openPage()
    expect(wrapper.get('[role="alert"]').text()).toContain('MCP is down')
    await wrapper.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(leaderRows(wrapper)).toHaveLength(6)
  })

  it('follows the game while open and stops when closed', async () => {
    const wrapper = await openPage()
    await vi.advanceTimersByTimeAsync(30000)
    const reads = vi.mocked(api.getGameLeaders).mock.calls.length
    expect(reads).toBeGreaterThan(1)
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(30000)
    expect(api.getGameLeaders).toHaveBeenCalledTimes(reads)
  })
})
