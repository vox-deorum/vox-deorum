import { describe, it, expect } from 'vitest'
import { mount, type VueWrapper } from '@vue/test-utils'
import ToolCallMessage from '@/components/chat/ToolCallMessage.vue'

// The real overlay is covered in DetailDialog.test.ts; this lighter stand-in shows the entries
// the row hands to its detail dialog once the user opens it.
const DetailDialogStub = {
  name: 'DetailDialog',
  props: ['visible', 'header', 'entries'],
  template: `<div v-if="visible" class="details">
    <div v-for="e in entries" :key="e.label" class="entry">{{ e.label }}: {{ JSON.stringify(e.value) }}</div>
  </div>`,
}

function mountCall(props: Record<string, unknown>) {
  return mount(ToolCallMessage, {
    props: props as never,
    global: { stubs: { DetailDialog: DetailDialogStub } },
  })
}

/** The row's state, which only its status icon shows. */
function statusOf(wrapper: VueWrapper) {
  if (wrapper.find('.pi-spinner').exists()) return 'pending'
  if (wrapper.find('.pi-times-circle').exists()) return 'failed'
  if (wrapper.find('.pi-check-circle').exists()) return 'done'
  return 'unknown'
}

/** Open the detail view through the row and return each entry's text. */
async function openDetails(wrapper: VueWrapper) {
  await wrapper.find('.tool-status').trigger('click')
  return wrapper.findAll('.details .entry').map(entry => entry.text())
}

describe('ToolCallMessage', () => {
  it('distinguishes a pending, successful and failed call', async () => {
    const wrapper = mountCall({ toolName: 'get-players', completed: false })
    expect(wrapper.find('.tool-status').text()).toContain('get-players')
    expect(statusOf(wrapper)).toBe('pending')

    await wrapper.setProps({ completed: true })
    expect(statusOf(wrapper)).toBe('done')

    await wrapper.setProps({ failed: true })
    expect(statusOf(wrapper)).toBe('failed')
  })

  it('opens the input and output on click and omits a missing input', async () => {
    const wrapper = mountCall({ toolName: 'get-players', args: { playerId: 1 }, result: { name: 'Rome' }, completed: true })
    expect(wrapper.find('.details').exists()).toBe(false)

    const entries = await openDetails(wrapper)
    expect(entries).toEqual(['Input: {"playerId":1}', 'Output: {"name":"Rome"}'])

    await wrapper.setProps({ args: undefined })
    expect(wrapper.findAll('.details .entry').map(entry => entry.text())).toEqual(['Output: {"name":"Rome"}'])
  })

  it('keeps provider attribution and failure details available', async () => {
    const wrapper = mountCall({
      toolName: 'command',
      result: { status: 'failed', reason: 'quota exceeded' },
      completed: true,
      failed: true,
      providerExecuted: true,
      dynamic: true,
      preliminary: false,
    })
    expect(wrapper.find('.tool-status').text()).toContain('Provider tool')

    const entries = await openDetails(wrapper)
    expect(entries).toEqual([
      'Error: {"status":"failed","reason":"quota exceeded"}',
      'Execution: {"providerExecuted":true,"dynamic":true,"preliminary":false}',
    ])
  })
})
