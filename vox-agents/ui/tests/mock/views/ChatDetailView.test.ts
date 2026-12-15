import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import PrimeVue from 'primevue/config';
import ChatDetailView from '@/views/ChatDetailView.vue';

const { api, sendMessage } = vi.hoisted(() => ({
  api: { getAgentChat: vi.fn() },
  sendMessage: vi.fn(),
}));

vi.mock('@/api/client', () => ({ api }));
vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { sessionId: 'dipl:g:0:3' } }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('primevue/usetoast', () => ({ useToast: () => ({ add: vi.fn() }) }));
vi.mock('@/composables/useThreadMessages', () => ({
  useThreadMessages: () => ({ sendMessage, requestGreeting: vi.fn(), proposeDeal: vi.fn() }),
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
      stubs: { ChatMessages: true, DeleteSessionDialog: true, DealScreen: true, Dialog: true },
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

describe('ChatDetailView message box', () => {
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
    expect(sendButton().attributes('disabled')).toBeDefined();

    await box.setValue('Offer: 2 Iron');
    expect(sendButton().attributes('disabled')).toBeUndefined();
    await sendButton().trigger('click');
    await flushPromises();
    expect(sendMessage.mock.calls).toEqual([['Offer: 2 Iron']]);
    expect((box.element as HTMLTextAreaElement).value).toBe('');
  });

  it('locks the box and Send button on a chat closed this turn', async () => {
    api.getAgentChat.mockResolvedValue({ ...thread, closeTurn: 87 });
    wrapper = mountView();
    await flushPromises();
    expect(wrapper.get('textarea').attributes('disabled')).toBeDefined();
    expect(sendButton().attributes('disabled')).toBeDefined();
  });

  /** The input area's Send button. */
  function sendButton() {
    return wrapper.findAll('.input-area button').find(b => b.text().includes('Send'))!;
  }
});
