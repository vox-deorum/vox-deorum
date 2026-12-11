/** MCP transcript reads for observer threads and combined speaker-role and message-type filters. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import createAppendMessageTool from '../../../../src/tools/actions/append-message.js';
import createReadTranscriptTool from '../../../../src/tools/knowledge/read-transcript.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';
import { seedPlayer, setupStore } from '../../helpers.js';
import { connectToolClient, type ToolClient } from '../../tool-client.js';

let store: KnowledgeStore;
let client: ToolClient;

beforeEach(async () => {
  store = await setupStore(10);
  client = await connectToolClient(createReadTranscriptTool(), createAppendMessageTool());
});

afterEach(async () => {
  await client?.close();
  vi.restoreAllMocks();
  await store?.close();
});

describe('read-transcript', () => {
  it('reads a persisted observer thread in either direction and leaves unrelated pairs empty', async () => {
    await seedPlayer(store, 5);
    await client.call({
      PlayerAID: 5, PlayerBID: -1, PlayerARole: 'diplomat', SpeakerID: -1,
      MessageType: 'text', Content: 'What terms did Rome offer?',
    }, 'append-message');
    await client.call({
      PlayerAID: 5, PlayerBID: -1, PlayerARole: 'diplomat', SpeakerID: 5,
      MessageType: 'text', Content: 'Open borders.',
    }, 'append-message');

    const forward = await client.call({ PlayerAID: 5, PlayerBID: -1 });
    const reverse = await client.call({ PlayerAID: -1, PlayerBID: 5 });
    expect(forward.messages.map((message: { SpeakerID: number; Content: string }) =>
      [message.SpeakerID, message.Content])).toEqual([
      [-1, 'What terms did Rome offer?'],
      [5, 'Open borders.'],
    ]);
    expect(reverse.messages).toEqual(forward.messages);
    expect(await client.call({ PlayerAID: 4, PlayerBID: 5 })).toMatchObject({ messages: [], hasMore: false });
  });

  it('matches both the message type and the role of the speaker on a mixed thread', async () => {
    await seedPlayer(store, 1);
    await seedPlayer(store, 3);
    const endpoints = { PlayerAID: 1, PlayerBID: 3, PlayerARole: 'the leader', PlayerBRole: 'diplomat' };
    const proposal = { MessageType: 'deal-proposal', Payload: { Deal: { items: [] } } };
    for (const message of [
      { ...proposal, SpeakerID: 1, Content: 'Leader proposal' },
      { ...proposal, SpeakerID: 3, Content: 'Diplomat proposal' },
      { MessageType: 'text', SpeakerID: 1, Content: 'Leader note' },
    ]) {
      await client.call({ ...endpoints, ...message }, 'append-message');
    }

    const result = await client.call({ PlayerAID: 1, PlayerBID: 3, MessageType: 'deal-proposal', Role: 'the leader' });
    expect(result.messages).toMatchObject([{ SpeakerID: 1, Content: 'Leader proposal' }]);
  });
});
