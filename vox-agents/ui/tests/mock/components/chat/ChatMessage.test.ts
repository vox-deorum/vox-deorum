import { describe, it, expect } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import ChatMessage from '@/components/chat/ChatMessage.vue'

// The real text, reasoning and tool rows render; only the tool detail overlay is replaced
// with a slot-free stand-in that lists its entries once the row is opened.
const DetailDialogStub = {
  name: 'DetailDialog',
  props: ['visible', 'header', 'entries'],
  template: `<div v-if="visible" class="details">
    <div v-for="e in entries" :key="e.label">{{ e.label }}: {{ JSON.stringify(e.value) }}</div>
  </div>`,
}

function mountMessage(content: unknown, spokenOnly = false) {
  return mount(ChatMessage, {
    props: { message: { role: 'assistant', content }, spokenOnly } as never,
    global: { stubs: { DetailDialog: DetailDialogStub } },
  })
}

/** The visible state of one tool row, read from its status icon. */
function statusOf(row: VueWrapper | ReturnType<VueWrapper['find']>) {
  if (row.find('.pi-spinner').exists()) return 'pending'
  if (row.find('.pi-times-circle').exists()) return 'failed'
  if (row.find('.pi-check-circle').exists()) return 'done'
  return 'unknown'
}

/** Open a tool row's details and return what they show. */
async function detailsOf(wrapper: VueWrapper, index: number) {
  await wrapper.findAll('.tool-status')[index]!.trigger('click')
  return wrapper.findAll('.details')[index]!.text()
}

describe('ChatMessage', () => {
  it('shows plain and cleaned text and suppresses a part that is only tool artifacts', async () => {
    const wrapper = mountMessage('Rome greets Egypt.')
    expect(wrapper.findAll('.msg').map(m => m.find('.message-content').text())).toEqual(['Rome greets Egypt.'])

    await wrapper.setProps({ message: { role: 'assistant', content: '[TOOL_CALL]{"name":"get-players"}[/TOOL_CALL]' } } as never)
    expect(wrapper.findAll('.chat-message > *')).toHaveLength(0)

    await wrapper.setProps({
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Trade agreed.<|tool_call_begin|>{"name":"x"}<|tool_call_end|>' },
          { type: 'text', text: '[TOOL_CALL]{"name":"get-players"}[/TOOL_CALL]' },
        ],
      },
    } as never)
    expect(wrapper.findAll('.msg').map(m => m.find('.message-content').text())).toEqual(['Trade agreed.'])
  })

  it('shows only the spoken words when the working is left out', () => {
    const wrapper = mountMessage([
      { type: 'reasoning', text: 'Weighing the iron offer' },
      { type: 'text', text: 'We accept the iron.' },
      { type: 'tool-call', toolName: 'get-players', input: {}, toolCallId: 'c1' },
    ], true)
    expect(wrapper.text()).toBe('We accept the iron.')
  })

  it('shows reasoning, text and a tool call in conversation order', async () => {
    const wrapper = mountMessage([
      { type: 'reasoning', text: 'Weighing the iron offer' },
      { type: 'text', text: 'We accept the iron.' },
      { type: 'tool-call', toolName: 'get-players', input: { x: 1 }, toolCallId: 'c1' },
    ])
    await wrapper.get('.collapsible button').trigger('click')
    const blocks = wrapper.findAll('.chat-message > *').map(block => block.text())
    expect(blocks[0]).toContain('Weighing the iron offer')
    expect(blocks).toHaveLength(3)
    expect(blocks[1]).toContain('We accept the iron.')
    expect(blocks[2]).toContain('get-players')
  })

  it('keeps progress pending, then updates the same row with its own result and provenance', async () => {
    const call = (id: string, toolName: string) =>
      ({ type: 'tool-call', toolName, input: { id }, toolCallId: id, providerExecuted: true, dynamic: true })
    const progress = { type: 'tool-result', toolCallId: 'run-1', output: { status: 'in_progress', step: 'listing' } }
    const wrapper = mountMessage([call('run-1', 'run-command'), progress, call('map-2', 'read-map')])

    let rows = wrapper.findAll('.tool-status')
    expect(rows.map(r => r.text())).toEqual([
      expect.stringContaining('run-command'),
      expect.stringContaining('read-map'),
    ])
    expect(rows.map(statusOf)).toEqual(['pending', 'pending'])
    expect(rows[0]!.text()).toContain('Provider tool')
    // A reader who opens the running call sees its own progress and provenance.
    const running = await detailsOf(wrapper, 0)
    expect(running).toContain('"step":"listing"')
    expect(running).toContain('"providerExecuted":true')
    expect(running).toContain('"preliminary":true')

    await wrapper.setProps({
      message: {
        role: 'assistant',
        content: [
          call('run-1', 'run-command'),
          progress,
          call('map-2', 'read-map'),
          { type: 'tool-result', toolCallId: 'run-1', output: { status: 'completed', exitCode: 7 } },
        ],
      },
    } as never)

    rows = wrapper.findAll('.tool-status')
    expect(rows).toHaveLength(2)
    expect(rows.map(statusOf)).toEqual(['done', 'pending'])
    const details = await detailsOf(wrapper, 0)
    expect(details).toContain('"exitCode":7')
    expect(details).toContain('"providerExecuted":true')
    expect(details).not.toContain('listing')
  })

  it('pairs a provider failure and a tool error with their own calls as terminal failures', async () => {
    const wrapper = mountMessage([
      { type: 'tool-call', toolName: 'run-command', input: {}, toolCallId: 'c1' },
      { type: 'tool-call', toolName: 'web-search', input: {}, toolCallId: 'c2' },
      { type: 'tool-error', toolName: 'web-search', toolCallId: 'c2', error: 'search timed out' },
      { type: 'tool-result', toolName: 'run-command', toolCallId: 'c1', output: { status: 'failed', error: { message: 'sandbox denied' } } },
    ])

    expect(wrapper.findAll('.chat-message > *')).toHaveLength(2)
    expect(wrapper.findAll('.tool-status').map(statusOf)).toEqual(['failed', 'failed'])
    const commandDetails = await detailsOf(wrapper, 0)
    expect(commandDetails).toContain('sandbox denied')
    expect(commandDetails).not.toContain('search timed out')
    const searchDetails = await detailsOf(wrapper, 1)
    expect(searchDetails).toContain('search timed out')
    expect(searchDetails).not.toContain('sandbox denied')
  })
})
