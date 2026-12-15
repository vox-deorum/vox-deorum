import { describe, it, expect, vi, beforeEach } from 'vitest'
import { defineComponent } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { deferred } from '../../../../helpers/async.js'
import { ButtonStub, TagStub } from '../../../../helpers/stubs.js'

let AgentSelectDialog: typeof import('@/components/chat/launch/AgentSelectDialog.vue').default

// --- Mocks -----------------------------------------------------------------

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

vi.mock('@/api/client', () => ({
  api: {
    getAgents: vi.fn(),
    getPlayersSummary: vi.fn(),
    createAgentChat: vi.fn(),
  },
}))

import { api } from '@/api/client'

// Lightweight stand-ins for the PrimeVue chrome.
const Dialog = {
  props: ['visible'],
  template: `<div class="p-dialog"><slot name="header" /><div class="p-dialog-content"><slot /></div><div class="p-dialog-footer"><slot name="footer" /></div></div>`,
}
const ProgressSpinner = { template: '<div class="p-spinner" />' }
const AutoComplete = {
  props: ['modelValue'],
  emits: ['update:modelValue', 'complete'],
  template: `<input class="p-autocomplete" :value="modelValue" @input="$emit('update:modelValue', $event.target.value)" />`,
}
const Select = defineComponent({
  props: ['modelValue', 'options', 'optionLabel', 'optionValue'],
  emits: ['update:modelValue', 'change'],
  methods: {
    label(o: any) {
      return (this as any).optionLabel ? o[(this as any).optionLabel] : o
    },
    pick(o: any) {
      const value = (this as any).optionValue ? o[(this as any).optionValue] : o
      this.$emit('update:modelValue', value)
      this.$emit('change', { value })
    },
  },
  template: `<div class="p-select"><button v-for="(o, i) in options" :key="i" class="opt" @click="pick(o)">{{ label(o) }}</button></div>`,
})
const SelectButton = defineComponent({
  props: ['modelValue', 'options', 'optionLabel', 'optionValue'],
  emits: ['update:modelValue', 'change'],
  methods: {
    pick(o: any) {
      const v = (this as any).optionValue ? o[(this as any).optionValue] : o
      this.$emit('update:modelValue', v)
      this.$emit('change', { value: v })
    },
  },
  template: `<div class="p-selectbutton"><button v-for="(o, i) in options" :key="i" class="mode-opt" @click="pick(o)">{{ o[optionLabel] }}</button></div>`,
})

const stubs = {
  Dialog,
  Tag: TagStub,
  Button: ButtonStub,
  ProgressSpinner,
  AutoComplete,
  Select,
  SelectButton,
}

const AGENTS = {
  agents: [
    { name: 'diplomat', description: 'voices a civ', tags: ['active-game', 'diplomatic'] },
    { name: 'negotiator', description: 'deal specialist', tags: ['active-game', 'diplomatic'] },
    { name: 'spokesperson', description: 'spokesperson', tags: ['active-game', 'diplomatic'] },
  ],
}

// Player 1 = Rome (the AI seat chosen via the session), Player 2 = Egypt (the human seat).
const PLAYERS = {
  players: {
    '1': { Leader: 'Augustus', Civilization: 'Rome' },
    '2': { Leader: 'Cleopatra', Civilization: 'Egypt' },
  },
  assignments: {
    1: { strategist: 'simple', diplomat: 'diplomat', configSlot: 1 },
    2: { strategist: 'human-strategist', configSlot: 2 },
  },
}

const CONTEXT_ID = 'game-abc-player-1'
const SECOND_CONTEXT_ID = 'game-def-player-2'

/** Mount the dialog hidden, then open it so the visible-watcher fires (as in real usage). */
async function openDialog(props: Record<string, unknown> = { contextId: CONTEXT_ID }) {
  const wrapper = mount(AgentSelectDialog, {
    props: { visible: false, ...props } as never,
    global: { stubs },
  })
  await flushPromises()
  await wrapper.setProps({ visible: true })
  await flushPromises()
  return wrapper
}

function clickButton(wrapper: any, label: string) {
  const btn = wrapper.findAll('.p-btn').find((b: any) => b.text() === label)
  if (!btn) throw new Error(`Button "${label}" not found`)
  return btn.trigger('click')
}

/** Switch an active-game dialog to civ-to-civ diplomacy and start the conversation. */
async function startDiplomacy(wrapper: any) {
  await wrapper.findAll('.mode-opt').find((b: any) => b.text().includes('Diplomacy'))!.trigger('click')
  await flushPromises()
  await clickButton(wrapper, 'Start Conversation')
  await flushPromises()
}

describe('AgentSelectDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    // Reload the component so each case gets a fresh catalogue cache.
    vi.resetModules()
    AgentSelectDialog = (await import('@/components/chat/launch/AgentSelectDialog.vue')).default
    ;(api.getAgents as any).mockResolvedValue(AGENTS)
    ;(api.getPlayersSummary as any).mockResolvedValue(PLAYERS)
    ;(api.createAgentChat as any).mockResolvedValue({ id: 'sess-1' })
  })

  it('launches a live diplomacy chat with the chosen seat and opens the created thread', async () => {
    const wrapper = await openDialog()
    expect(wrapper.find('h2').text()).toContain('Rome')

    await startDiplomacy(wrapper)

    expect(api.createAgentChat).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'diplomacy',
        contextId: CONTEXT_ID,
        targetPlayerID: 1, // Rome, the seat named by the contextId.
        targetIdentity: { name: 'Rome', leader: 'Augustus' },
        callerPlayerID: 2, // the human seat speaks to it.
        callerIdentity: { name: 'Egypt', leader: 'Cleopatra' },
      })
    )
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'chat-detail', params: { sessionId: 'sess-1' } })
    )
  })

  it('omits the negotiator from the observer chat list', async () => {
    const wrapper = await openDialog()

    const names = wrapper.findAll('.table-row .col-fixed-150').map(c => c.text())
    expect(names).toEqual(['diplomat', 'spokesperson'])
  })

  it('sends the selected agent name from the list and from a voice override', async () => {
    const voice = (name: string) =>
      ({ name, description: name, tags: ['active-game', 'diplomatic'], modelSize: 'default' as const, diplomacyOnly: true })
    vi.mocked(api.getAgents).mockResolvedValue({ agents: [voice('diplomat'), voice('spokesperson')] })

    // Picking the diplomat from the list launches it as the voice.
    let wrapper = await openDialog()
    await wrapper.findAll('.table-row').find(row => row.text().includes('diplomat'))!.trigger('click')
    await flushPromises()
    await clickButton(wrapper, 'Start Conversation')
    await flushPromises()
    expect(api.createAgentChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'diplomacy', agentName: 'diplomat' })
    )

    // Overriding the voice after picking the diplomat launches the override instead.
    wrapper = await openDialog()
    await wrapper.findAll('.table-row').find(row => row.text().includes('diplomat'))!.trigger('click')
    await flushPromises()
    const voiceSelect = wrapper.findAll('.p-select')[1]!
    await voiceSelect.findAll('.opt').find(option => option.text() === 'spokesperson')!.trigger('click')
    await clickButton(wrapper, 'Start Conversation')
    await flushPromises()
    expect(api.createAgentChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ mode: 'diplomacy', agentName: 'spokesperson' })
    )
  })

  it('submits a stored span turn of zero and leaves out a missing one', async () => {
    let wrapper = await openDialog({
      contextId: CONTEXT_ID,
      span: { name: 'conflicting-turns', turn: 12, attributes: { turn: 0 } },
    })
    await startDiplomacy(wrapper)
    expect(api.createAgentChat).toHaveBeenLastCalledWith(expect.objectContaining({ turn: 0 }))

    wrapper = await openDialog({
      contextId: CONTEXT_ID,
      span: { name: 'unturned-span', turn: null, attributes: {} },
    })
    await startDiplomacy(wrapper)
    expect((api.createAgentChat as any).mock.lastCall[0]).not.toHaveProperty('turn')
  })

  it('sends the hardcoded observer identity for an observer chat', async () => {
    const wrapper = await openDialog()

    // Step 1: pick the diplomat, advance to the identity step.
    const row = wrapper.findAll('.table-row').find(r => r.text().includes('diplomat'))!
    await row.trigger('click')
    await clickButton(wrapper, 'Next')
    await flushPromises()

    // Step 2: a role, and the Observer affiliation (last option in the "Representing" select).
    await wrapper.find('.p-autocomplete').setValue('a journalist')
    const selects = wrapper.findAll('.p-select')
    const repSelect = selects[selects.length - 1]!
    const observerOpt = repSelect.findAll('.opt').find((o: any) => o.text() === 'Observer')!
    await observerOpt.trigger('click')

    await clickButton(wrapper, 'Start Chat')
    await flushPromises()

    expect(api.createAgentChat).toHaveBeenCalledWith(
      expect.objectContaining({
        agentName: 'diplomat',
        contextId: CONTEXT_ID,
        callerPlayerID: -1,
        callerIdentity: { name: 'an observer', leader: '' },
      })
    )
    const request = vi.mocked(api.createAgentChat).mock.calls[0]![0]
    expect(request.mode).not.toBe('diplomacy')
    expect(request.targetPlayerID).toBeUndefined()
  })

  it('opens the requested chat when a failed launch is retried', async () => {
    vi.mocked(api.getAgents).mockResolvedValue({
      agents: [{ name: 'telepathist', description: 'database analyst', tags: ['telepathist'], modelSize: 'default' }],
    })
    vi.mocked(api.createAgentChat)
      .mockRejectedValueOnce(new Error('Chat creation failed'))
      .mockResolvedValueOnce({ id: 'sess-retried' } as never)
    const wrapper = await openDialog({ databasePath: 'telemetry/example.db' })

    await wrapper.find('.table-row').trigger('click')
    await clickButton(wrapper, 'Start Chat')
    await flushPromises()
    expect(wrapper.find('.error-container').text()).toContain('Chat creation failed')
    expect(push).not.toHaveBeenCalled()

    await clickButton(wrapper, 'Retry')
    await flushPromises()
    expect(wrapper.find('.error-container').exists()).toBe(false)
    await clickButton(wrapper, 'Start Chat')
    await flushPromises()

    expect(api.createAgentChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentName: 'telepathist', databasePath: 'telemetry/example.db' })
    )
    expect(push).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'chat-detail', params: { sessionId: 'sess-retried' } })
    )
  })

  it('deduplicates the agent registry request across a close and reopen', async () => {
    const pendingAgents = deferred<typeof AGENTS>()
    ;(api.getAgents as any).mockReturnValue(pendingAgents.promise)
    const wrapper = mount(AgentSelectDialog, {
      props: { visible: false, databasePath: 'telemetry/example.db' },
      global: { stubs },
    })

    await wrapper.setProps({ visible: true })
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })

    expect(api.getAgents).toHaveBeenCalledTimes(1)
    pendingAgents.resolve(AGENTS)
    await flushPromises()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    expect(api.getAgents).toHaveBeenCalledTimes(1)
  })

  it('applies only the reopened context after stale player data settles', async () => {
    const stalePlayers = deferred<unknown>()
    const currentPlayers = deferred<unknown>()
    ;(api.getPlayersSummary as any)
      .mockReturnValueOnce(stalePlayers.promise)
      .mockReturnValueOnce(currentPlayers.promise)
    const wrapper = mount(AgentSelectDialog, {
      props: { visible: true, contextId: CONTEXT_ID },
      global: { stubs },
    })
    await flushPromises()

    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true, contextId: SECOND_CONTEXT_ID })
    // In the reopened game, seat 2 is Egypt (voiced) and seat 1 is the human Rome.
    currentPlayers.resolve({
      players: PLAYERS.players,
      assignments: {
        1: { strategist: 'human-strategist', configSlot: 1 },
        2: { strategist: 'simple', diplomat: 'diplomat', configSlot: 2 },
      },
    })
    await flushPromises()
    // The closed context's late reply names different civilizations.
    stalePlayers.resolve({
      players: {
        '1': { Leader: 'Hammurabi', Civilization: 'Babylon' },
        '2': { Leader: 'Piye', Civilization: 'Nubia' },
      },
      assignments: PLAYERS.assignments,
    })
    await flushPromises()

    expect(wrapper.find('h2').text()).toContain('Egypt')
    await startDiplomacy(wrapper)
    expect(api.createAgentChat).toHaveBeenCalledWith(
      expect.objectContaining({
        contextId: SECOND_CONTEXT_ID,
        targetPlayerID: 2,
        targetIdentity: { name: 'Egypt', leader: 'Cleopatra' },
        callerPlayerID: 1,
        callerIdentity: { name: 'Rome', leader: 'Augustus' },
      })
    )
  })
})
