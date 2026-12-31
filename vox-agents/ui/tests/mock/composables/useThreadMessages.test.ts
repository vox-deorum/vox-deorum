import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';
import { ref, shallowRef, type Ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { deferred } from '../../helpers/async.js';

// Mock the API client so the test drives the streaming callbacks directly.
const api = vi.hoisted(() => ({ streamAgentMessage: vi.fn(), getDealMessages: vi.fn() }));
vi.mock('@/api/client', () => ({ api }));

import { useThreadMessages } from '@/composables/useThreadMessages';
import type { SendCommitState } from '@/api/client';
import type { EnvoyThread } from '@/utils/types';

/** A minimal live diplomacy thread with no messages yet. */
const makeThread = (): EnvoyThread => ({
  id: 'dipl:g:0:1', agent: 1, title: 't', gameID: 'g',
  player1ID: 0, player2ID: 1, player1Role: 'the leader', player2Role: 'diplomat',
  diplomacy: true, contextType: 'live', contextId: 'g-player-1', messages: [],
  metadata: { createdAt: new Date(), updatedAt: new Date(), turn: 5 },
} as any);

describe('useThreadMessages', () => {
  let thread: Ref<EnvoyThread | null>;
  let isStreaming: Ref<boolean>;
  let sessionId: Ref<string>;
  let onSendFailed: Mock<(...args: any[]) => void>;
  let onGreetingFailed: Mock<(...args: any[]) => void>;
  let onDealFailed: Mock<(...args: any[]) => void>;
  // The streaming callbacks the composable handed to api.streamAgentMessage, captured for driving.
  let cb: {
    onMessage: (p: any) => void;
    onError: (m: string, commit: SendCommitState) => void;
    onDone: (data?: any) => void;
    onConnected: (data: any) => void;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // shallowRef avoids deep-unwrapping EnvoyThread's ModelMessage union (TS2589); the composable
    // mutates `.value.messages` in place and the test reads it directly, so no deep reactivity is needed.
    thread = shallowRef(makeThread());
    isStreaming = ref(false);
    sessionId = ref('dipl:g:0:1');
    onSendFailed = vi.fn();
    onGreetingFailed = vi.fn();
    onDealFailed = vi.fn();
    api.streamAgentMessage.mockImplementation((_req: any, onMessage: any, onError: any, onDone: any, onConnected: any) => {
      cb = { onMessage, onError, onDone, onConnected };
      return () => {};
    });
  });

  const setup = () => useThreadMessages({ thread, sessionId, isStreaming, onSendFailed, onGreetingFailed, onDealFailed });

  const emptyDeal = () => ({ version: 1, items: [], promises: [] }) as any;

  /** An authoritative committed deal row as the server emits it on the `connected` event. */
  const dealRow = (over: Record<string, any> = {}) => ({
    ID: 42, Player1ID: 0, Player2ID: 1, Player1Role: 'the leader', Player2Role: 'diplomat',
    SpeakerID: 0, MessageType: 'deal-proposal', Content: 'note',
    Payload: { Deal: emptyDeal(), Value1: {}, Value2: {} },
    Turn: 5, CreatedAt: 1700000000, ...over,
  }) as any;

  it('hands back text rejected before commit but keeps a committed message after a failure', async () => {
    const { sendMessage } = setup();
    await sendMessage('Will you trade?');
    expect(thread.value!.messages[0]!.message).toMatchObject({ role: 'user', content: 'Will you trade?' });

    // Rejected before the server wrote anything: every optimistic row goes and the text is handed back.
    cb.onError('The live game turn is not available yet.', 'uncommitted');
    expect(thread.value!.messages).toHaveLength(0);
    expect(onSendFailed).toHaveBeenLastCalledWith('Will you trade?', 'The live game turn is not available yet.', 'uncommitted');
    expect(isStreaming.value).toBe(false);

    // Failed after the stream opened: the message may be on record, so it stays and only the partial
    // reply is dropped; 'committed' tells the host not to restore the input.
    await sendMessage('Hello');
    cb.onMessage({ type: 'text-delta', text: 'Greetin', id: 'a' });
    cb.onError('Failed to execute agent: boom', 'committed');
    expect(thread.value!.messages.map((m) => m.message)).toEqual([{ role: 'user', content: 'Hello' }]);
    expect(onSendFailed).toHaveBeenLastCalledWith('Hello', 'Failed to execute agent: boom', 'committed');
    expect(isStreaming.value).toBe(false);
  });

  it('keeps progress narration apart from the reply', async () => {
    const { sendMessage } = setup();
    await sendMessage('What happened?');
    cb.onMessage({ type: 'text-delta', text: 'Searching the records...', id: 'progress' });
    cb.onMessage({ type: 'text-delta', text: 'Rome fell.', id: 'a' });
    expect(thread.value!.messages[1]!.message.content).toEqual([
      { type: 'reasoning', text: 'Searching the records...' },
      { type: 'text', text: 'Rome fell.' },
    ]);
  });

  it('keeps the exchange after done and ignores a trailing error', async () => {
    const { sendMessage } = setup();
    await sendMessage('Hi');
    cb.onMessage({ type: 'text-delta', text: 'Hello there', id: 'a' });
    cb.onDone({ sessionId: 'c1', messageCount: 2, deals: [] });

    // A stray error after the terminal done must not roll the now-committed exchange back.
    cb.onError('late error', 'committed');

    expect(thread.value!.messages).toHaveLength(2);
    expect(onSendFailed).not.toHaveBeenCalled();
    expect(isStreaming.value).toBe(false);
  });

  it('replaces each call progress by ID, keeping provenance, until it completes or errors', async () => {
    const { sendMessage } = setup();
    await sendMessage('Inspect the map');
    const host = { providerExecuted: true, dynamic: true };
    // Two invocations of the same tool, so only the call ID can tell their progress apart.
    const call = (toolCallId: string, input: unknown) =>
      cb.onMessage({ type: 'tool-call', toolCallId, toolName: 'command', input, ...host });
    const result = (toolCallId: string, output: unknown) =>
      cb.onMessage({ type: 'tool-result', toolCallId, toolName: 'command', output, ...host });
    const content = () => thread.value!.messages[1]!.message.content;

    call('run-1', { command: 'dir' });
    result('run-1', { status: 'started', progress: 'starting' });
    call('run-2', { command: 'type map.txt' });
    result('run-2', { status: 'in_progress', progress: 'reading' });
    result('run-1', { status: 'in_progress', progress: 'working' });

    // The second update replaced run-1's first in place; run-2's progress is untouched.
    expect(content()).toEqual([
      expect.objectContaining({ type: 'tool-call', toolCallId: 'run-1', ...host }),
      expect.objectContaining({ type: 'tool-result', toolCallId: 'run-1', output: { status: 'in_progress', progress: 'working' }, ...host }),
      expect.objectContaining({ type: 'tool-call', toolCallId: 'run-2', ...host }),
      expect.objectContaining({ type: 'tool-result', toolCallId: 'run-2', output: { status: 'in_progress', progress: 'reading' }, ...host }),
    ]);

    cb.onMessage({ type: 'tool-error', toolCallId: 'run-2', toolName: 'command', error: { message: 'read failed' }, ...host });
    result('run-1', { status: 'completed', exitCode: 0 });

    expect(content()).toEqual([
      expect.objectContaining({ type: 'tool-call', toolCallId: 'run-1', ...host }),
      expect.objectContaining({ type: 'tool-result', toolCallId: 'run-1', output: { status: 'completed', exitCode: 0 }, preliminary: false, ...host }),
      expect.objectContaining({ type: 'tool-call', toolCallId: 'run-2', ...host }),
      expect.objectContaining({ type: 'tool-error', toolCallId: 'run-2', error: { message: 'read failed' }, ...host }),
    ]);
  });

  it('surfaces a greeting failure (not silent) and rolls the placeholder back', async () => {
    const { requestGreeting } = setup();
    await requestGreeting();

    // A greeting has no visible user row — only the assistant placeholder is optimistic.
    expect(thread.value!.messages).toHaveLength(1);

    cb.onError('Could not reach the agent.', 'committed');

    // The empty placeholder is removed and the failure is reported through onGreetingFailed (the host
    // would never know otherwise), with no input to restore. The server drops the trigger so a reload
    // can re-greet.
    expect(thread.value!.messages).toHaveLength(0);
    expect(onGreetingFailed).toHaveBeenCalledWith('Could not reach the agent.');
    expect(onSendFailed).not.toHaveBeenCalled();
    expect(isStreaming.value).toBe(false);
  });

  it('proposeDeal shows the committed card before the reply only once the server confirms it', async () => {
    const { proposeDeal } = setup();
    const deal = { version: 1, items: [{ fromPlayerID: 0, toPlayerID: 1, itemType: 'OPEN_BORDERS' }], promises: [] } as any;
    const onConnected = vi.fn();
    await proposeDeal(deal, onConnected);

    // The deal goes through the chat stream as a deal turn; no card is shown before it commits.
    expect(api.streamAgentMessage.mock.calls[0]![0]).toEqual({ kind: 'deal', chatId: 'dipl:g:0:1', deal });
    expect(thread.value!.messages.filter((m) => m.deal)).toEqual([]);
    expect(onConnected).not.toHaveBeenCalled();

    // `connected` carries the authoritative row: it lands before the reply and the host may close the dialog.
    cb.onConnected({ sessionId: 'dipl:g:0:1', deal: dealRow({ Payload: { Deal: deal } }) });
    expect(onConnected).toHaveBeenCalled();
    expect(thread.value!.messages).toHaveLength(2);
    expect(thread.value!.messages[0]!.deal).toMatchObject({ ID: 42, MessageType: 'deal-proposal', Payload: { Deal: deal } });
    expect(thread.value!.messages[1]!.message.role).toBe('assistant');
  });

  it('proposeDeal keeps the dialog open with no card when rejected before commit', async () => {
    const { proposeDeal } = setup();
    const onConnected = vi.fn();
    await proposeDeal(emptyDeal(), onConnected);

    // Rejected before `connected` (illegal/uninspectable deal, busy, close-lock): nothing committed.
    cb.onError('Could not inspect deal before storing proposal: game down', 'uncommitted');

    expect(thread.value!.messages).toHaveLength(0);
    expect(onConnected).not.toHaveBeenCalled(); // dialog never closed, so the draft stays
    expect(onDealFailed).toHaveBeenCalledWith('Could not inspect deal before storing proposal: game down', 'uncommitted');
    expect(isStreaming.value).toBe(false);
  });

  it('proposeDeal keeps the committed counter and drops only the partial reply on a later failure', async () => {
    const { proposeDeal } = setup();
    // A counter names the open proposal it answers so the server can check it is still current.
    await proposeDeal(emptyDeal(), vi.fn(), 7);
    expect(api.streamAgentMessage.mock.calls[0]![0]).toMatchObject({ kind: 'deal', expectedProposalID: 7 });

    cb.onConnected({ deal: dealRow({ MessageType: 'deal-counter' }) });
    cb.onMessage({ type: 'text-delta', text: 'partial', id: 'a' });
    cb.onError('reply failed', 'committed');

    expect(thread.value!.messages.map((m) => m.deal?.ID)).toEqual([42]);
    expect(thread.value!.messages[0]!.deal!.MessageType).toBe('deal-counter');
    expect(onDealFailed).toHaveBeenCalledWith('reply failed', 'committed');
    expect(isStreaming.value).toBe(false);
  });

  it('places durable records from a reply after it, in the order they happened, without duplicates', async () => {
    const { proposeDeal } = setup();
    await proposeDeal(emptyDeal(), vi.fn());
    cb.onConnected({ deal: dealRow() }); // the caller's proposal card (42)
    // The diplomat reasons and hands off to the negotiator; the handoff is terminal, so no spoken reply follows.
    cb.onMessage({ type: 'reasoning-delta', text: 'Weighing the embassy exchange.', id: 'r' });
    cb.onMessage({ type: 'tool-call', toolCallId: 't1', toolName: 'call-negotiator', input: {} });
    // The negotiator accepted then enacted mid-run; `done` carries those rows and repeats the proposal.
    cb.onDone({ deals: [
      dealRow(),
      dealRow({ ID: 43, MessageType: 'deal-accept' }),
      dealRow({ ID: 44, MessageType: 'deal-enacted' }),
    ] });

    // proposal (42), the reply that produced the outcome, then accept (43) and enacted (44).
    expect(thread.value!.messages.map((m) => m.deal?.MessageType ?? m.message.role)).toEqual([
      'deal-proposal', 'assistant', 'deal-accept', 'deal-enacted',
    ]);
    expect(thread.value!.messages.map((m) => m.deal?.ID)).toEqual([42, undefined, 43, 44]);
    expect(thread.value!.messages[1]!.message.content).toEqual([
      expect.objectContaining({ type: 'reasoning', text: 'Weighing the embassy exchange.' }),
      expect.objectContaining({ type: 'tool-call', toolCallId: 't1', toolName: 'call-negotiator' }),
    ]);
    expect(isStreaming.value).toBe(false);
  });

  it('recovers a committed proposal whose confirmation was lost and lets the dialog close', async () => {
    // The proposal committed but the connection dropped before `connected` delivered its row, so the
    // client re-reads it from the store instead of leaving the human free to re-send a duplicate.
    const stored = deferred<{ messages: unknown[] }>();
    api.getDealMessages.mockReturnValue(stored.promise);
    const { proposeDeal } = setup();
    const onConnected = vi.fn();
    await proposeDeal(emptyDeal(), onConnected);

    cb.onError('The connection to the server was lost.', 'committed');
    expect(onDealFailed).toHaveBeenCalledWith('The connection to the server was lost.', 'committed');
    expect(isStreaming.value).toBe(false);
    expect(api.getDealMessages).toHaveBeenCalledWith('dipl:g:0:1');
    expect(onConnected).not.toHaveBeenCalled();

    stored.resolve({ messages: [dealRow({ ID: 50 })] });
    await flushPromises();
    expect(thread.value!.messages.filter((m) => m.deal).map((m) => m.deal!.ID)).toEqual([50]);
    expect(onConnected).toHaveBeenCalled();
  });

  it("appends a text turn's mid-run counter after the reply (no connected proposal card)", async () => {
    // A plain chat message the diplomat answers with a negotiator handoff: no deal rides on `connected`,
    // the mid-run counter arrives on `done`, and it must follow the reasoning/handoff block — not slot in
    // between the user's message and that block.
    const { sendMessage } = setup();
    await sendMessage('Will you trade?');
    expect(thread.value!.messages).toHaveLength(2);                  // user message + assistant placeholder
    cb.onConnected({});                                              // a text turn carries no deal
    cb.onMessage({ type: 'reasoning-delta', text: 'They want a trade.', id: 'r' });
    cb.onMessage({ type: 'tool-call', toolCallId: 't1', toolName: 'call-negotiator', input: {} });
    cb.onDone({ deals: [dealRow({ ID: 50, MessageType: 'deal-counter', SpeakerID: 1 })] });

    // user message → the reasoning/handoff reply → counter (50).
    expect(thread.value!.messages).toHaveLength(3);
    expect(thread.value!.messages[0]!.message).toMatchObject({ role: 'user', content: 'Will you trade?' });
    expect(thread.value!.messages[1]!.deal).toBeUndefined();
    expect(thread.value!.messages[2]!.deal!.ID).toBe(50);
    expect(thread.value!.messages[2]!.deal!.MessageType).toBe('deal-counter');
    expect(isStreaming.value).toBe(false);
  });
});
