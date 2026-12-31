import { describe, it, expect, vi, beforeEach } from 'vitest'
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { deferred } from '../../../../helpers/async.js'
import { ButtonStub, TagStub } from '../../../../helpers/stubs.js'

let AgentSelectDialog: typeof import('@/components/chat/launch/AgentSelectDialog.vue').default

const push = vi.fn()
vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))
vi.mock('@/api/client', () => ({ api: { getAgents: vi.fn(), createAgentChat: vi.fn() } }))

import { api } from '@/api/client'

const stubs = {
  Dialog: { props: ['visible'], template: '<div><slot name="header" /><slot /><slot name="footer" /></div>' },
  Tag: TagStub,
  Button: ButtonStub,
  ProgressSpinner: true,
}

const agents = {
  agents: [
    { name: 'spokesperson', description: 'spokesperson', tags: ['active-game'], modelSize: 'default' as const },
    { name: 'telepathist', description: 'database analyst', tags: ['telepathist'], modelSize: 'default' as const },
  ],
}

/** Open the dialog about one stored database. */
async function openDialog(span?: object) {
  const wrapper = mount(AgentSelectDialog, {
    props: { visible: true, databasePath: 'telemetry/example.db', span } as never,
    global: { stubs },
  })
  await flushPromises()
  return wrapper
}

/** Click the button with this label. */
async function clickButton(wrapper: VueWrapper, label: string) {
  await wrapper.findAll('.p-btn').find(button => button.text() === label)!.trigger('click')
  await flushPromises()
}

describe('AgentSelectDialog', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    // Reload the component so each case gets a fresh catalogue cache.
    vi.resetModules()
    AgentSelectDialog = (await import('@/components/chat/launch/AgentSelectDialog.vue')).default
    vi.mocked(api.getAgents).mockResolvedValue(agents)
    vi.mocked(api.createAgentChat).mockResolvedValue({ id: 'sess-1' } as never)
  })

  it('offers only the agents that read stored games', async () => {
    const wrapper = await openDialog()
    expect(wrapper.findAll('.table-row').map(row => row.get('.agent-name').text())).toEqual(['telepathist'])
  })

  it('submits a stored span turn of zero and leaves out a missing one', async () => {
    let wrapper = await openDialog({ name: 'conflicting-turns', turn: 12, attributes: { turn: 0 } })
    await wrapper.get('input[type=radio]').setValue()
    await clickButton(wrapper, 'Start Chat')
    expect(api.createAgentChat).toHaveBeenLastCalledWith(expect.objectContaining({ turn: 0 }))

    wrapper = await openDialog({ name: 'unturned-span', turn: null, attributes: {} })
    await wrapper.get('input[type=radio]').setValue()
    await clickButton(wrapper, 'Start Chat')
    expect(vi.mocked(api.createAgentChat).mock.lastCall![0]).not.toHaveProperty('turn')
  })

  it('opens the requested chat when a failed launch is retried', async () => {
    vi.mocked(api.createAgentChat).mockRejectedValueOnce(new Error('Chat creation failed'))
    const wrapper = await openDialog()

    await wrapper.get('input[type=radio]').setValue()
    await clickButton(wrapper, 'Start Chat')
    expect(wrapper.find('.error-container').text()).toContain('Chat creation failed')
    expect(push).not.toHaveBeenCalled()

    await clickButton(wrapper, 'Retry')
    expect(wrapper.find('.error-container').exists()).toBe(false)
    await clickButton(wrapper, 'Start Chat')

    expect(api.createAgentChat).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentName: 'telepathist', databasePath: 'telemetry/example.db', callerPlayerID: -1 })
    )
    expect(push).toHaveBeenCalledWith({ name: 'chat-detail', params: { sessionId: 'sess-1' } })
  })

  it('deduplicates the agent registry request across a close and reopen', async () => {
    const pendingAgents = deferred<typeof agents>()
    vi.mocked(api.getAgents).mockReturnValue(pendingAgents.promise)
    const wrapper = await openDialog()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    expect(api.getAgents).toHaveBeenCalledTimes(1)

    pendingAgents.resolve(agents)
    await flushPromises()
    await wrapper.setProps({ visible: false })
    await wrapper.setProps({ visible: true })
    expect(api.getAgents).toHaveBeenCalledTimes(1)
  })
})
