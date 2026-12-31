import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import ChatDetailView from '@/views/ChatDetailView.vue';
import ChatMessages from '@/components/chat/ChatMessages.vue';
import DealScreen from '@/components/deal/DealScreen.vue';

const { api, push, streaming, sendMessage } = vi.hoisted(() => ({
  api: { getAgentChat: vi.fn() },
  push: vi.fn(),
  /** The page's own streaming flag, which the replaced composable would drive. */
  streaming: {} as { isStreaming: { value: boolean } },
  sendMessage: vi.fn(),
}));

vi.mock('@/api/client', () => ({ api }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { sessionId: 'dipl:g:0:3' } }),
  useRouter: () => ({ push }),
}));
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: vi.fn() }) }));
vi.mock('@/composables/useThreadMessages', () => ({
  useThreadMessages: (options: typeof streaming) => {
    streaming.isStreaming = options.isStreaming;
    return { sendMessage, requestGreeting: vi.fn(), proposeDeal: vi.fn() };
  },
}));

/** A live diplomacy thread with one diplomat message on the current turn. */
const thread = {
  id: 'dipl:g:0:3', agent: 3, title: 'Diplomacy with Germany', gameID: 'g',
  player1ID: 0, player2ID: 3, player1Role: 'the leader', player2Role: 'diplomat',
  diplomacy: true, contextType: 'live', contextId: 'g-player-0',
  messages: [{ message: { role: 'assistant', content: 'Rome is welcome in Berlin.' }, metadata: { datetime: new Date(), turn: 87 } }],
  metadata: { createdAt: new Date(), updatedAt: new Date(), turn: 87 },
  currentTurn: 87, voicedCiv: 'Bismarck of Germany', audienceCiv: 'Augustus Caesar of Rome',
};

/** Mount the chat page with the real message box and the other children stubbed. */
function mountView() {
  return mount(ChatDetailView, {
    attachTo: document.body,
    global: {
      plugins: [PrimeVue],
      stubs: { ChatMessages: true, DealScreen: true, Dialog: { template: '<div><slot /></div>' } },
      directives: { tooltip: () => undefined },
    },
  });
}

/** Dispatch an Enter keydown on the message box and report whether the page cancelled it. */
function pressEnter(box: HTMLTextAreaElement, shiftKey: boolean) {
  const event = new KeyboardEvent('keydown', { key: 'Enter', shiftKey, bubbles: true, cancelable: true });
  box.dispatchEvent(event);
  return event.defaultPrevented;
}

describe('ChatDetailView', () => {
  let wrapper: ReturnType<typeof mountView>;

  beforeEach(() => {
    vi.clearAllMocks();
    // The real PrimeVue Textarea auto-resizes with ResizeObserver, which jsdom lacks.
    vi.stubGlobal('ResizeObserver', class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    });
    api.getAgentChat.mockResolvedValue(thread);
    sendMessage.mockResolvedValue(undefined);
  });

  afterEach(() => {
    wrapper.unmount();
    vi.unstubAllGlobals();
  });

  it('keeps Shift+Enter as a newline and sends the multi-line draft once on Enter', async () => {
    wrapper = mountView();
    await flushPromises();
    const box = wrapper.get('textarea');
    const element = box.element as HTMLTextAreaElement;
    await box.setValue('Offer: 2 Iron');

    expect(pressEnter(element, true)).toBe(false);
    await flushPromises();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(element.value).toBe('Offer: 2 Iron');

    await box.setValue('Offer: 2 Iron\nfor 30 Gold');
    expect(pressEnter(element, false)).toBe(true);
    await flushPromises();
    expect(sendMessage.mock.calls).toEqual([['Offer: 2 Iron\nfor 30 Gold']]);
    expect(element.value).toBe('');
  });

  it('enables Send only for a typed draft and sends it once', async () => {
    wrapper = mountView();
    await flushPromises();
    const box = wrapper.get('textarea');
    expect(box.attributes('disabled')).toBeUndefined();
    expect(button('Send')!.attributes('disabled')).toBeDefined();

    await box.setValue('Offer: 2 Iron');
    expect(button('Send')!.attributes('disabled')).toBeUndefined();
    (button('Send')!.element as HTMLButtonElement).click();
    await flushPromises();
    expect(sendMessage.mock.calls).toEqual([['Offer: 2 Iron']]);
    expect((box.element as HTMLTextAreaElement).value).toBe('');
  });

  it('takes the message box and new deals away on a chat closed this turn', async () => {
    api.getAgentChat.mockResolvedValue({ ...thread, closeTurn: 87 });
    wrapper = mountView();
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(button('Send')).toBeUndefined();
    expect(button('Propose Deal')!.attributes('disabled')).toBeDefined();
  });

  it('waits for the reply without a message box, then gives the focus back to it', async () => {
    wrapper = mountView();
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('textarea').element);

    streaming.isStreaming.value = true;
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(wrapper.find('[role=status]').exists()).toBe(true);

    streaming.isStreaming.value = false;
    await flushPromises();
    expect(document.activeElement).toBe(wrapper.get('textarea').element);
  });

  it('locks the chat when the diplomat closes it in the reply', async () => {
    wrapper = mountView();
    await flushPromises();
    streaming.isStreaming.value = true;
    await flushPromises();
    api.getAgentChat.mockResolvedValue({ ...thread, closeTurn: 87 });
    streaming.isStreaming.value = false;
    await flushPromises();
    expect(wrapper.find('textarea').exists()).toBe(false);
    expect(button('Propose Deal')!.attributes('disabled')).toBeDefined();
  });

  it('leaves the deal editor usable after a deal was answered', async () => {
    wrapper = mountView();
    await flushPromises();
    await button('Propose Deal')!.trigger('click');
    const screen = wrapper.getComponent(DealScreen);
    screen.vm.$emit('update:busy', true);
    screen.vm.$emit('changed', thread);
    await flushPromises();
    expect(wrapper.findComponent(DealScreen).exists()).toBe(false);

    await button('Propose Deal')!.trigger('click');
    expect(wrapper.getComponent(DealScreen).props('busy')).toBe(false);
  });

  it("keeps the AI's working out of the player's own chat only", async () => {
    api.getAgentChat.mockResolvedValue({ ...thread, ownChat: true });
    wrapper = mountView();
    await flushPromises();
    expect(wrapper.getComponent(ChatMessages).props('spokenOnly')).toBe(true);
    wrapper.unmount();

    api.getAgentChat.mockResolvedValue(thread);
    wrapper = mountView();
    await flushPromises();
    expect(wrapper.getComponent(ChatMessages).props('spokenOnly')).toBe(false);
  });

  it('offers deals only between two civilizations, and Goodbye always', async () => {
    api.getAgentChat.mockResolvedValue({ ...thread, diplomacy: false, player1ID: -1, player1Role: 'an observer' });
    wrapper = mountView();
    await flushPromises();
    expect(button('Propose Deal')).toBeUndefined();
    await button('Goodbye')!.trigger('click');
    expect(push).toHaveBeenCalledWith('/chat');
  });

  it('says when a chat cannot be loaded and tries again', async () => {
    api.getAgentChat.mockRejectedValueOnce(new Error('No such chat'));
    wrapper = mountView();
    await flushPromises();
    expect(wrapper.get('[role=alert]').text()).toContain('No such chat');

    await button('Try Again')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('[role=alert]').exists()).toBe(false);
    expect(wrapper.get('h1').text()).toBe('Bismarck of Germany');
  });

  /** A button by its label. */
  function button(label: string) {
    return wrapper.findAll('button').find(b => b.text() === label);
  }
});
