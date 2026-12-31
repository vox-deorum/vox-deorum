import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import NewChatDialog from '@/components/chat/launch/NewChatDialog.vue'
import { api } from '@/api/client'
import { deferred } from '../../../../helpers/async.js'
import { ButtonStub } from '../../../../helpers/stubs.js'

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/api/client', () => ({
  api: { getGameLeaders: vi.fn(), getPlayersSummary: vi.fn(), createAgentChat: vi.fn() },
}))

const stubs = {
  Dialog: { props: ['visible'], template: '<div><slot /><slot name="footer" /></div>' },
  Button: ButtonStub,
  ProgressSpinner: true,
  AutoComplete: {
    props: ['modelValue'], emits: ['update:modelValue'],
    template: '<input class="role" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />',
  },
  Select: {
    props: ['modelValue', 'options', 'labelId'], emits: ['update:modelValue'],
    template: '<select :id="labelId" :value="modelValue" @change="$emit(\'update:modelValue\', Number($event.target.value))"><option v-for="one in options" :key="one.value" :value="one.value">{{ one.label }}</option></select>',
  },
}

/** The person plays Greece, has not met Russia, and nobody answers for Japan. */
const game = {
  gameID: 'game', turn: 12,
  you: { playerID: 0, met: true, name: 'Greece', leader: 'Alexander' },
  leaders: [
    { playerID: 1, met: true, name: 'Japan', leader: 'Oda Nobunaga' },
    { playerID: 2, met: false, contextId: 'game-player-2' },
    { playerID: 3, met: true, name: 'Portugal', leader: 'Maria I', contextId: 'game-player-3' },
  ],
}
const summary = {
  gameID: 'game',
  players: {
    0: { Civilization: 'Greece', Leader: 'Alexander' },
    1: { Civilization: 'Japan', Leader: 'Oda Nobunaga' },
    2: { Civilization: 'Russia', Leader: 'Catherine' },
    3: { Civilization: 'Portugal', Leader: 'Maria I' },
  },
}

/** Open the dialog, optionally with a leader already chosen. */
async function openDialog(leaderId?: number, contextId = leaderId === undefined ? undefined : `game-player-${leaderId}`) {
  const wrapper = mount(NewChatDialog, { props: { visible: true, contextId }, global: { stubs } })
  await flushPromises()
  return wrapper
}

/** The labels of one list of choices. */
const labels = (wrapper: VueWrapper, id: string) => wrapper.findAll(`#${id} option`).map(option => option.text())

/** Send the form. */
async function submit(wrapper: VueWrapper) {
  await wrapper.get('form').trigger('submit')
  await flushPromises()
}

describe('NewChatDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(api.getGameLeaders).mockResolvedValue(game)
    vi.mocked(api.getPlayersSummary).mockResolvedValue(summary as never)
    vi.mocked(api.createAgentChat).mockResolvedValue({ id: 'chat-1' } as never)
  })

  it('names every leader who can answer, met or not', async () => {
    const wrapper = await openDialog()
    expect(labels(wrapper, 'new-chat-leader')).toEqual(['Catherine of Russia', 'Maria I of Portugal'])
  })

  it('lets an observer question the chosen leader\'s spokesperson', async () => {
    const wrapper = await openDialog(3)
    await submit(wrapper)

    const request = vi.mocked(api.createAgentChat).mock.calls[0]![0]
    expect(request).toMatchObject({ agentName: 'spokesperson', contextId: 'game-player-3', callerPlayerID: -1 })
    expect(request.mode).toBeUndefined()
    expect(request).not.toHaveProperty('callerIdentity')
    expect(wrapper.find('.role').exists()).toBe(false)
    expect(push).toHaveBeenCalledWith({ name: 'chat-detail', params: { sessionId: 'chat-1' } })
    expect(wrapper.emitted('update:visible')).toEqual([[false]])
  })

  it('has the diplomat talk only with another civilization, first of all the person\'s own', async () => {
    const wrapper = await openDialog(3)
    await wrapper.get('input[value="diplomat"]').setValue()
    expect(labels(wrapper, 'new-chat-caller')).toEqual(['Alexander of Greece (you)', 'Oda Nobunaga of Japan', 'Catherine of Russia'])

    await wrapper.get('.role').setValue('a spy')
    await submit(wrapper)
    expect(api.createAgentChat).toHaveBeenLastCalledWith({
      mode: 'diplomacy', contextId: 'game-player-3',
      targetPlayerID: 3, targetIdentity: { name: 'Portugal', leader: 'Maria I' },
      callerPlayerID: 0, callerIdentity: { name: 'Greece', leader: 'Alexander' }, callerRole: 'a spy',
    })
  })

  it('never lets a civilization talk to itself', async () => {
    const wrapper = await openDialog(3)
    await wrapper.get('#new-chat-caller').setValue(2)
    await wrapper.get('#new-chat-leader').setValue(2)
    await submit(wrapper)
    expect(api.createAgentChat).toHaveBeenLastCalledWith(expect.objectContaining({ contextId: 'game-player-2', callerPlayerID: 0 }))
  })

  it('keeps the form and says why when the chat cannot start', async () => {
    vi.mocked(api.createAgentChat).mockRejectedValueOnce(new Error('Connection not found'))
    const wrapper = await openDialog()
    await submit(wrapper)
    expect(wrapper.get('[role="alert"]').text()).toBe('Connection not found')
    expect(wrapper.emitted('update:visible')).toBeUndefined()
  })

  it('does not open a chat that arrives after the dialog was cancelled', async () => {
    const late = deferred<never>()
    vi.mocked(api.createAgentChat).mockReturnValueOnce(late.promise)
    const wrapper = await openDialog()
    await submit(wrapper)
    await wrapper.setProps({ visible: false })
    late.resolve({ id: 'chat-1' } as never)
    await flushPromises()
    expect(push).not.toHaveBeenCalled()
  })

  it('starts nothing for a leader of another game', async () => {
    const wrapper = await openDialog(undefined, 'old-player-3')
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  it('does not mix the leaders of two games', async () => {
    vi.mocked(api.getPlayersSummary).mockResolvedValue({ ...summary, gameID: 'other' } as never)
    const wrapper = await openDialog()
    expect(wrapper.find('form').exists()).toBe(false)
    expect(wrapper.find('[role="alert"]').exists()).toBe(true)
  })

  it('ignores an answer for an opening that was closed', async () => {
    const late = deferred<typeof game>()
    vi.mocked(api.getGameLeaders).mockReturnValueOnce(late.promise)
    const wrapper = await openDialog()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true, contextId: 'game-player-3' })
    await flushPromises()
    late.resolve({ ...game, leaders: [] })
    await flushPromises()
    expect(labels(wrapper, 'new-chat-leader')).toHaveLength(2)
  })
})
