import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'

// Shared spy so tests can assert auto-scroll without a real virtual scroller.
// vi.hoisted lets the (hoisted) vi.mock factory below reference it safely.
const scrollToSpy = vi.hoisted(() => vi.fn())

// Stub virtua/vue's VList: render the default slot per data item and expose the scroll
// surface (scrollTo + size getters) the component reads.
vi.mock('virtua/vue', () => ({
  VList: {
    name: 'VList',
    props: ['data', 'overscan'],
    data() {
      return { scrollSize: 1000, scrollOffset: 0, viewportSize: 500 }
    },
    methods: {
      scrollTo: scrollToSpy,
    },
    template: `<div class="vlist">
      <div v-for="(item, index) in data" :key="index" class="vlist-item">
        <slot :item="item" :index="index" />
      </div>
    </div>`,
  },
}))

import ChatMessages from '@/components/chat/ChatMessages.vue'

const ChatMessageStub = {
  name: 'ChatMessage',
  props: ['message', 'metadata', 'userLabel', 'agentLabel'],
  template: '<div class="chat-message-stub">{{ message.content }}</div>',
}

function makeMessage(content: string, turn = 1) {
  return { message: { role: 'assistant' as const, content }, metadata: { datetime: new Date(), turn } }
}

function mountMessages(props: Record<string, unknown>) {
  return mount(ChatMessages, {
    props: {
      userLabel: 'You',
      agentLabel: 'Agent',
      youID: -1,
      themID: 0,
      ...props,
    } as never,
    global: { stubs: { ChatMessage: ChatMessageStub } },
  })
}

describe('ChatMessages', () => {
  beforeEach(() => {
    scrollToSpy.mockClear()
    // Run requestAnimationFrame callbacks synchronously so scrollToBottom resolves
    // without depending on the global fake-timer config.
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(0)
      return 0
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders the empty state when there are no messages', () => {
    const wrapper = mountMessages({ messages: [] })
    expect(wrapper.find('.empty-state').exists()).toBe(true)
    expect(wrapper.find('.vlist').exists()).toBe(false)
  })

  it('follows new messages at the end until the reader scrolls away', async () => {
    const wrapper = mountMessages({ messages: [makeMessage('one')] })
    await flushPromises()
    const list = wrapper.findComponent({ name: 'VList' })
    const scroller = list.vm as unknown as { scrollSize: number; scrollOffset: number; viewportSize: number }
    expect(scrollToSpy).toHaveBeenLastCalledWith(scroller.scrollSize)

    // A new message while the reader is at the end is followed to the new end.
    scroller.scrollSize += 400
    scrollToSpy.mockClear()
    await wrapper.setProps({ messages: [makeMessage('one'), makeMessage('two')] })
    await flushPromises()
    expect(scrollToSpy).toHaveBeenLastCalledWith(scroller.scrollSize)

    // The reader scrolls back to the top: a streamed chunk leaves their position alone.
    scroller.scrollOffset = 0
    list.vm.$emit('scroll', 0)
    scrollToSpy.mockClear()
    await wrapper.setProps({ scrollTrigger: 1 })
    await flushPromises()
    expect(scrollToSpy).not.toHaveBeenCalled()

    // Back at the end, the next chunk is followed again.
    scroller.scrollOffset = scroller.scrollSize - scroller.viewportSize
    list.vm.$emit('scroll', scroller.scrollOffset)
    await wrapper.setProps({ scrollTrigger: 2 })
    await flushPromises()
    expect(scrollToSpy).toHaveBeenLastCalledWith(scroller.scrollSize)
  })
})
