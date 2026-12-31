import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { testServer } from '../../../../../scripts/tests/loopback-server.js';
import express from 'express';
import { installMockMcpClient, structuredResult } from '../../../helpers/mock-mcp-client.js';
import { emptySideRange, transcriptRow } from '../../../helpers/diplomacy-fixtures.js';
import { clearChatThreads, echoAppends, echoRejections, makeMockContext, mockDiplomatAgent, openDiplomacyChat, recordDiplomatReply } from '../../../helpers/web-chat.js';

vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

import { createAgentDiscoveryRoutes } from '../../../../src/web/chat/discovery.js';
import { createAgentMessageRoutes } from '../../../../src/web/chat/message.js';
import { createAgentDealStatusRoutes } from '../../../../src/web/chat/deal.js';
import { withThreadLock } from '../../../../src/diplomacy/turn/chat-turn-commit.js';
import { chatThreadStore } from '../../../../src/web/chat/store.js';
import { contextRegistry } from '../../../../src/agents/runtime/context-registry.js';

const app = express();
app.use(express.json());
app.use('/api', createAgentDiscoveryRoutes(), createAgentMessageRoutes(), createAgentDealStatusRoutes());
const server = testServer(app);

let mcp: ReturnType<typeof installMockMcpClient>;

beforeEach(() => {
  mcp = installMockMcpClient();
});

afterEach(async () => {
  try {
    await clearChatThreads();
  } finally {
    vi.restoreAllMocks();
  }
});

describe('agent deal and close routes', () => {
  describe('close and streaming turns', () => {
    it('serializes the blocking deal/close routes against a streaming turn (409 while in flight)', async () => {
      // A streaming turn holds the per-thread lock for its whole lifecycle. A human-initiated status
      // write (deal reject, conversation close) that arrives mid-stream must 409 rather than interleave
      // with the reply — or the rows the diplomat's own tools write inside that turn. (The Close button
      // is also disabled client-side while streaming; this is the authoritative server backstop.)
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const slow = vi.fn(async (_n: string, input: any) => {
        await gate;
        await recordDiplomatReply(input, 'A reply.');
        return input;
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: slow });
      echoAppends(mcp, 200);

      // Park the first turn inside the gated execute, holding the thread lock (the same lock used by other message requests).
      const first = request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'First message' }).then((r) => r);
      await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));

      // Both a reject and a close are locked out while the turn streams — neither writes anything.
      const reject = await request(server).post(`/api/agents/chat/${chatId}/deal/reject`).send({ proposalMessageID: 1 });
      expect(reject.status).toBe(409);
      expect(reject.body.error).toMatch(/already being generated/i);

      const close = await request(server).post(`/api/agents/chat/${chatId}/close`).send({});
      expect(close.status).toBe(409);

      // Only the streaming turn's own rows ever reached the store (the locked-out writes committed nothing).
      release();
      const firstRes = await first;
      expect(firstRes.status).toBe(200);
      expect(mcp.calls('append-message').map((c) => c.args.MessageType)).toEqual(['text', 'text']);
    });

    it('retracts the open proposal when the conversation is closed', async () => {
      const proposal = transcriptRow({
        ID: 7, SpeakerID: 3, MessageType: 'deal-proposal', Content: 'Offer',
        Payload: { Deal: { version: 1, items: [], promises: [] } }, Turn: 5,
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, transcript: [proposal] });
      echoRejections(mcp, 60);
      echoAppends(mcp, 61);

      const res = await request(server).post(`/api/agents/chat/${chatId}/close`).send({});
      expect(res.status).toBe(200);

      // The open proposal is retracted (a deal-reject referencing it) BEFORE the close is written, so
      // nothing is left enactable on the closed conversation. The retraction now goes through the
      // transactional reject action; append-message writes only the close.
      const rejections = mcp.calls('reject-agent-deal');
      expect(rejections).toHaveLength(1);
      expect(rejections[0]!.args.ProposalMessageID).toBe(7);
      expect(mcp.calls('append-message').map((c) => c.args.MessageType)).toEqual(['close']);
      // Both committed rows are hydrated straight into the live cache, in durable order, after the
      // proposal the open had hydrated — no transcript reread.
      expect(res.body.messages.map((m: { metadata: { id?: number } }) => m.metadata.id)).toEqual([7, 60, 61]);
    });

    it('writes only the close when there is no open proposal to retract', async () => {
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5 });
      echoAppends(mcp, 70);

      const res = await request(server).post(`/api/agents/chat/${chatId}/close`).send({});
      expect(res.status).toBe(200);
      expect(mcp.calls('append-message').map((c) => c.args.MessageType)).toEqual(['close']);
    });
  });

  describe('endpoints on unknown threads', () => {
    it.each([
      ['close', () => request(server).post('/api/agents/chat/missing/close').send({})],
      ['deal/inspect', () => request(server).post('/api/agents/chat/missing/deal/inspect').send({})],
      ['deal/reject', () => request(server).post('/api/agents/chat/missing/deal/reject').send({ proposalMessageID: 1 })],
      ['deal/accept', () => request(server).post('/api/agents/chat/missing/deal/accept').send({ proposalMessageID: 1 })],
      ['GET deals', () => request(server).get('/api/agents/chat/missing/deals')],
    ] as Array<[string, () => Promise<any>]>)('%s returns 404 on an unknown thread', async (_label, call) => {
      const res = await call();
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/agents/chat/:chatId/deal/accept', () => {
    it('rejects an ID that is not the chat current open proposal', async () => {
      const transcript = [transcriptRow({
        ID: 7,
        SpeakerID: 3,
        MessageType: 'deal-proposal',
        Content: 'Offer',
        Payload: { Deal: { version: 1, items: [], promises: [] } },
        Turn: 5,
      })];
      const { chatId } = await openDiplomacyChat(server, mcp, { transcript, liveTurn: 5 });

      const response = await request(server)
        .post(`/api/agents/chat/${chatId}/deal/accept`)
        .send({ proposalMessageID: 99 });

      expect(response.status).toBe(409);
      expect(mcp.calls('enact-agent-deal')).toHaveLength(0);
    });

    it('accepts only as the human audience endpoint', async () => {
      const transcript = [transcriptRow({
        ID: 8,
        SpeakerID: 3,
        MessageType: 'deal-proposal',
        Content: 'Offer',
        Payload: { Deal: { version: 1, items: [], promises: [] } },
        Turn: 5,
      })];
      const { chatId } = await openDiplomacyChat(server, mcp, { transcript, liveTurn: 5 });
      mcp.respondWith('enact-agent-deal', structuredResult({
        ProposalMessageID: 8,
        AcceptMessageID: 9,
        EnactedMessageID: 10,
        AlreadyEnacted: false,
        Enacted: false,
        Turn: 5,
      }));

      const response = await request(server)
        .post(`/api/agents/chat/${chatId}/deal/accept`)
        .send({ proposalMessageID: 8 });

      expect(response.status).toBe(200);
      expect(mcp.calls('enact-agent-deal')[0]!.args).toMatchObject({
        ProposalMessageID: 8,
        AccepterID: 1,
      });
    });
  });

  describe('deal-action status classes', () => {
    /** An open proposal authored by the diplomat seat, awaiting the human audience's answer. */
    const openProposal = transcriptRow({
      ID: 8, SpeakerID: 3, MessageType: 'deal-proposal', Content: 'Offer',
      Payload: { Deal: { version: 1, items: [], promises: [] } }, Turn: 5,
    });
    /** A close row, used to put the conversation into the closed-this-turn state. */
    const closeRow = (turn: number) => transcriptRow({
      ID: 4, SpeakerID: 3, MessageType: 'close', Content: 'Enough.', Turn: turn,
    });

    /** Open a fresh thread for a status check, reporting turn 5 unless the game turn is unavailable. */
    async function openThread(transcript: unknown[] = [], liveTurn: number | null = 5) {
      return openDiplomacyChat(server, mcp, { transcript, liveTurn: liveTurn ?? undefined });
    }

    /** Send an accept or reject move to the given conversation. */
    const post = (chatId: string, action: 'accept' | 'reject', body: object) =>
      request(server).post(`/api/agents/chat/${chatId}/deal/${action}`).send(body);

    it('maps a proposal conflict raised AFTER the accept precheck to 409, not 502', async () => {
      // The proposal was open when the precheck read it and answered by the time the enactment ran.
      const { chatId } = await openThread([openProposal]);
      mcp.respondWith('enact-agent-deal', structuredResult({
        ProposalMessageID: 8,
        Conflict: { Reason: 'answered', Message: 'Proposal message 8 is not open; it was answered by deal-reject' },
      }));

      const res = await post(chatId, 'accept', { proposalMessageID: 8 });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/not open/i);
    });

    it('maps a genuine enactment failure to 502', async () => {
      const { chatId } = await openThread([openProposal]);
      mcp.failWith('enact-agent-deal', 'the game bridge is unavailable');

      const res = await post(chatId, 'accept', { proposalMessageID: 8 });

      expect(res.status).toBe(502);
    });

    it.each([
      ['accept', 'accept' as const],
      ['reject', 'reject' as const],
    ])('maps a conversation closed this turn to 409 for %s', async (_label, action) => {
      const { chatId } = await openThread([openProposal, closeRow(5)]);

      const res = await post(chatId, action, { proposalMessageID: 8 });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/closed this turn/i);
    });

    it.each([
      ['accept', 'accept' as const],
      ['reject', 'reject' as const],
    ])('maps an unavailable live turn to 503 for %s (never a turn-zero fallback)', async (_label, action) => {
      // The consolidated guard's whole point: a live conversation with no reported game turn is
      // unavailable. The old routes fell back to the thread's cached turn, which silently treated a
      // conversation closed this turn as open.
      const { chatId } = await openThread([openProposal, closeRow(5)], null);

      const res = await post(chatId, action, { proposalMessageID: 8 });

      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/live game turn is not available/i);
      expect(mcp.calls('enact-agent-deal')).toHaveLength(0);
      expect(mcp.calls('reject-agent-deal')).toHaveLength(0);
    });

    it.each([
      ['accept', 'accept' as const],
      ['reject', 'reject' as const],
    ])('maps a busy thread to 409 for %s', async (_label, action) => {
      const { chatId } = await openThread([openProposal]);
      const thread = chatThreadStore.get(chatId)!;
      let release!: () => void;
      const held = withThreadLock(thread, () => new Promise<void>((resolve) => { release = resolve; }));

      const res = await post(chatId, action, { proposalMessageID: 8 });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/already being generated/i);
      release();
      await held;
    });

    it.each([
      ['accept', 'accept' as const],
      ['reject', 'reject' as const],
    ])('requires a numeric proposalMessageID (400) for %s', async (_label, action) => {
      const { chatId } = await openThread([openProposal]);
      const res = await post(chatId, action, {});
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/proposalMessageID/);
    });

    it('maps a rejection conflict to 409 and a repeated rejection to a clean 200', async () => {
      const { chatId } = await openThread([openProposal]);
      mcp.respondWith('reject-agent-deal', structuredResult({
        Result: 'conflict', ProposalMessageID: 8, AlreadyRejected: false,
        ConflictReason: 'superseded', ConflictMessage: 'Proposal message 8 is not the current active proposal',
      }));

      const conflicted = await post(chatId, 'reject', { proposalMessageID: 8 });
      expect(conflicted.status).toBe(409);

      // The idempotent path is a normal success for the Web client: same conversation, one row.
      mcp.respondWith('reject-agent-deal', structuredResult({
        Result: 'already-rejected', ProposalMessageID: 8, AlreadyRejected: true,
        Row: transcriptRow({
          ID: 12, MessageType: 'deal-reject', Content: 'The deal was rejected.',
          Payload: { ProposalMessageID: 8 }, Turn: 5,
        }),
      }));
      const repeated = await post(chatId, 'reject', { proposalMessageID: 8 });
      expect(repeated.status).toBe(200);
      expect(repeated.body.messages.filter((m: { deal?: { ID: number } }) => m.deal?.ID === 12)).toHaveLength(1);
    });

    it.each([
      ['already closed', [closeRow(5)], 5, 409],
      ['without a live turn', [], null, 503],
    ] as const)('should reject closing a conversation %s', async (_state, transcript, liveTurn, status) => {
      const { chatId } = await openThread([...transcript], liveTurn);
      const res = await request(server).post(`/api/agents/chat/${chatId}/close`).send({});
      expect(res.status).toBe(status);
      expect(res.body).toHaveProperty('error');
      if (status === 409) expect(res.body.error).toMatch(/already closed this turn/i);
    });

    it('keeps the close failure class at 500 when the store refuses the write', async () => {
      const { chatId } = await openThread([]);
      mcp.failWith('append-message', 'store down');

      const res = await request(server).post(`/api/agents/chat/${chatId}/close`).send({});

      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error', expect.any(String));
    });
  });

  it('should inspect the tradable range, evaluate a deal, and map bad input and game failures', async () => {
    const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5 });
    const path = `/api/agents/chat/${chatId}/deal/inspect`;
    const term = { fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 };
    const deal = { version: 1, items: [term], promises: [] };
    const tradableRange = {
      1: { ...emptySideRange(), gold: { available: true, max: 100, reasons: [] } },
      3: { ...emptySideRange(), gold: { available: true, max: 200, reasons: [] } },
    };
    mcp.respondWith('inspect-deal', structuredResult({
      items: [], promises: [], tradableRange,
    }));

    const range = await request(server).post(path).send({});
    expect(range.status).toBe(200);
    expect(range.body.tradableRange).toMatchObject({
      1: { gold: { available: true, max: 100, reasons: [] } },
      3: { gold: { available: true, max: 200, reasons: [] } },
    });
    expect(mcp.calls('inspect-deal')[0]!.args).toEqual({ PlayerAID: 1, PlayerBID: 3 });

    mcp.respondWith('inspect-deal', structuredResult({
      items: [{
        fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD',
        legality: true, reasons: [], valueIfIGive: 50, valueIfIReceive: 45,
      }],
      promises: [], tradableRange,
    }));
    const evaluation = await request(server).post(path).send({ deal });
    expect(evaluation.status).toBe(200);
    expect(evaluation.body.items).toEqual([
      {
        fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD',
        legality: true, reasons: [], valueIfIGive: 50, valueIfIReceive: 45,
      },
    ]);
    expect(mcp.calls('inspect-deal')[1]!.args).toEqual({ PlayerAID: 1, PlayerBID: 3, ProposedDeal: deal });

    const invalid = await request(server).post(path).send({ deal: { version: 1, items: [null] } });
    expect(invalid.status).toBe(400);
    expect(invalid.body).toHaveProperty('error');
    expect(mcp.calls('inspect-deal')).toHaveLength(2);

    mcp.failWith('inspect-deal', 'game unavailable');
    const failed = await request(server).post(path).send({ deal });
    expect(failed.status).toBe(502);
    expect(failed.body).toHaveProperty('error');
  });

  it("should list the conversation's deal messages in append order and report a store failure", async () => {
    const transcript = [
      transcriptRow({
        ID: 7, SpeakerID: 3, MessageType: 'deal-proposal', Content: 'An offer.',
        Payload: { Deal: { version: 1, items: [], promises: [] } },
      }),
      transcriptRow({ ID: 8, SpeakerID: 1, MessageType: 'text', Content: 'Let me think.' }),
      transcriptRow({
        ID: 9, SpeakerID: 1, MessageType: 'deal-reject', Content: 'No, thank you.',
        Payload: { ProposalMessageID: 7 },
      }),
    ];
    const { chatId } = await openDiplomacyChat(server, mcp, { transcript, liveTurn: 5 });
    const path = `/api/agents/chat/${chatId}/deals`;

    const listed = await request(server).get(path);
    expect(listed.status).toBe(200);
    expect(listed.body.messages).toEqual([
      expect.objectContaining({ ID: 7, MessageType: 'deal-proposal', Content: 'An offer.' }),
      expect.objectContaining({ ID: 9, MessageType: 'deal-reject', Content: 'No, thank you.' }),
    ]);

    mcp.failWith('read-transcript', 'store unavailable');
    const failed = await request(server).get(path);
    expect(failed.status).toBe(502);
    expect(failed.body).toHaveProperty('error');
  });

  it('should reject close and deal routes on a non-diplomacy chat', async () => {
    vi.spyOn(contextRegistry, 'get').mockReturnValue(makeMockContext({
      baseParameters: { turn: 5, gameID: 'g', playerID: 3 },
    }));
    mockDiplomatAgent();
    const opened = await request(server).post('/api/agents/chat').send({
      agentName: 'diplomat', contextId: 'g-player-3',
    });
    expect(opened.status).toBe(200);
    const path = `/api/agents/chat/${opened.body.id}`;

    await request(server).post(`${path}/close`).send({}).expect(400).expect(({ body }) => {
      expect(body).toHaveProperty('error');
    });
    for (const action of ['inspect', 'reject', 'accept']) {
      const res = await request(server).post(`${path}/deal/${action}`).send({ proposalMessageID: 7 });
      expect(res.status, action).toBe(400);
      expect(res.body).toHaveProperty('error');
    }
    const listed = await request(server).get(`${path}/deals`);
    expect(listed.status).toBe(400);
    expect(listed.body).toHaveProperty('error');
  });
});
