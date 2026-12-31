import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { testServer } from '../../../../../scripts/tests/loopback-server.js';
import express from 'express';
import type { EnvoyThread } from '../../../../src/types/index.js';
import { installMockMcpClient, structuredResult } from '../../../helpers/mock-mcp-client.js';
import { transcriptRow } from '../../../helpers/diplomacy-fixtures.js';
import { clearChatThreads, echoAppends, makeMockContext, mockDiplomatAgent, openDiplomacyChat, recordDiplomatReply } from '../../../helpers/web-chat.js';

vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

import { createAgentDiscoveryRoutes } from '../../../../src/web/chat/discovery.js';
import { createAgentMessageRoutes } from '../../../../src/web/chat/message.js';
import { appendDealProposal } from '../../../../src/diplomacy/deal/deal.js';
import { contextRegistry } from '../../../../src/agents/runtime/context-registry.js';

const retryRequest = /could you say that again\?/i;
const app = express();
app.use(express.json());
app.use('/api', createAgentDiscoveryRoutes(), createAgentMessageRoutes());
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

describe('agent message routes', () => {
  describe('POST /api/agents/message guards', () => {
    it('requires a chatId', async () => {
      const res = await request(server).post('/api/agents/message').send({ kind: 'text', message: 'hi' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/chat id/i);
    });

    it('rejects a text-shaped request without a discriminator', async () => {
      const res = await request(server)
        .post('/api/agents/message')
        .send({ chatId: 'nope', message: 'hi' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/kind/i);
    });

    it('rejects an unknown discriminator', async () => {
      const res = await request(server)
        .post('/api/agents/message')
        .send({ kind: 'unknown', chatId: 'nope', message: 'hi' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/kind/i);
    });

    it('requires a non-empty message for text requests', async () => {
      const res = await request(server)
        .post('/api/agents/message')
        .send({ kind: 'text', chatId: 'nope', message: '   ' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/message/i);
    });

    it('requires a valid deal payload for deal requests', async () => {
      const res = await request(server)
        .post('/api/agents/message')
        .send({ kind: 'deal', chatId: 'nope' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/deal payload/i);
    });

    it('returns 404 for an unknown thread', async () => {
      const res = await request(server)
        .post('/api/agents/message')
        .send({ kind: 'text', chatId: 'nope', message: 'hi', ignored: true });
      expect(res.status).toBe(404);
    });

    it('rejects up front (503) and never writes the message when a live context has no available turn', async () => {
      vi.spyOn(contextRegistry, 'get').mockReturnValue(
        // Session present but its live turn is unknown, with the base turn seeded to -1 the way
        // production does — the guard must reject on the undefined session turn, NOT fall back to -1.
        makeMockContext({
          session: { getTurn: () => undefined },
          baseParameters: { turn: -1, gameID: 'g', playerID: 3, gameStates: { 5: { options: {}, players: {} } } },
        }) as any,
      );
      mockDiplomatAgent();

      const opened = await request(server).post('/api/agents/chat').send({
        agentName: 'diplomat',
        contextId: 'g-player-3',
      });
      expect(opened.status).toBe(200);

      const response = await request(server).post('/api/agents/message').send({
        kind: 'text',
        chatId: opened.body.id,
        message: 'Do not retain this',
      });
      // Fail fast with a plain JSON error BEFORE any append/push (no phantom row, nothing in memory).
      expect(response.status).toBe(503);
      expect(response.body.error).toMatch(/live game turn is not available/i);

      const thread = await request(server).get(`/api/agents/chat/${opened.body.id}`);
      expect(thread.body.messages).toEqual([]);
    });
  });

  describe('POST /api/agents/message - run isolation', () => {
    /** Build seat parameters whose turn still needs to be resolved from the live session. */
    function liveBase(turn: number) {
      return {
        turn: -1, before: 0, after: 0,
        gameID: 'g', playerID: 3, mode: 'Flavor', workingMemory: {},
        gameStates: { [turn]: { options: {}, players: {} } },
      };
    }

    /** Open an ordinary live chat over the given mock context and return its thread id. */
    async function openLiveChat(ctx: ReturnType<typeof makeMockContext>) {
      vi.spyOn(contextRegistry, 'get').mockReturnValue(ctx as any);
      mockDiplomatAgent();
      const opened = await request(server).post('/api/agents/chat').send({ agentName: 'diplomat', contextId: 'g-player-3' });
      expect(opened.status).toBe(200);
      return opened.body.id as string;
    }

    it('should run at the live turn and finish without aborting the run or context', async () => {
      const ctx = makeMockContext({ session: { getTurn: () => 7 }, baseParameters: liveBase(7) });
      ctx.execute = vi.fn(async (_name: string, input: EnvoyThread) => {
        expect(ctx.currentParameters.turn).toBe(7);
        return input;
      });
      const chatId = await openLiveChat(ctx);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'hi' });
      expect(res.status).toBe(200);
      expect(res.text.trim().split('\n\n').at(-1)).toMatch(/^event: done\r?\n/);
      expect(ctx.runHandles[0].abort).not.toHaveBeenCalled();
      expect(ctx.abort).not.toHaveBeenCalled();
    });

    it('streams and keeps the retry line when an ordinary chat run speaks nothing', async () => {
      const ctx = makeMockContext({ session: { getTurn: () => 7 }, baseParameters: liveBase(7) });
      // The run only wrote raw free text, which a send-message-only voice never shows.
      ctx.execute = vi.fn(async (_n: string, input: any) => {
        input.messages.push({ message: { role: 'assistant', content: [{ type: 'text', text: 'musing' }] }, metadata: { datetime: new Date(), turn: 7 } });
        return input;
      });
      const chatId = await openLiveChat(ctx);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'hi' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(retryRequest);

      const thread = await request(server).get(`/api/agents/chat/${chatId}`);
      const reply = thread.body.messages.at(-1).message;
      expect(reply).toEqual({ role: 'assistant', content: expect.stringMatching(retryRequest) });
      expect(res.text).toContain(reply.content);
    });

    it('should abort only the request run when the client disconnects mid-generation', async () => {
      const ctx = makeMockContext({ session: { getTurn: () => 7 }, baseParameters: liveBase(7) });
      const execute = vi.fn(() => new Promise<void>((resolve) => {
        const { signal } = ctx.runHandles[0];
        signal.addEventListener('abort', () => resolve(), { once: true });
      }));
      ctx.execute = execute;
      const chatId = await openLiveChat(ctx);

      /** Send a message on the same thread. */
      const post = () => request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'hi' });
      const pending = post();
      // Superagent dispatches lazily; attach handlers before waiting for the server.
      const settled = pending.then(() => {}, () => {});
      try {
        await vi.waitFor(() => expect(execute).toHaveBeenCalled(), { interval: 5 });
      } finally {
        pending.abort();
        await settled;
      }
      await vi.waitFor(() => expect(ctx.runHandles[0].abort).toHaveBeenCalled(), { interval: 5 });
      await execute.mock.results[0]!.value;
      expect(ctx.abort).not.toHaveBeenCalled();

      // A new request can claim the same thread only after the aborted turn releases it.
      ctx.execute = vi.fn(async (_name: string, input: EnvoyThread) => input);
      await vi.waitFor(async () => {
        expect((await post()).status).toBe(200);
      }, { interval: 5 });
    });
  });

  describe('POST /api/agents/message - diplomacy', () => {
    /** A diplomat execute that voices a fixed reply into the thread. */
    const replyWith = (text: string) =>
      vi.fn(async (_n: string, input: any) => {
        await recordDiplomatReply(input, text);
        return input;
      });

    it('marks pastMessageID at open and keeps it across a GET re-sync (refresh)', async () => {
      /** Build a durable row for the settled or newly refreshed conversation history. */
      const textRow = (id: number, speaker: number, content: string, turn = 4) => transcriptRow({
        ID: id, SpeakerID: speaker, Content: content, Turn: turn,
      });
      const { chatId } = await openDiplomacyChat(server, mcp, {
        liveTurn: 5,
        transcript: [textRow(7, 1, 'old question'), textRow(9, 3, 'old answer')],
      });

      // The open marked the settled past at the last hydrated row.
      const opened = await request(server).get(`/api/agents/chat/${chatId}`);
      expect(opened.status).toBe(200);
      expect(opened.body.pastMessageID).toBe(9);

      // A mid-conversation refresh re-hydrates with rows persisted since (ID 12 written store-side,
      // e.g. by a deal endpoint); the mark must NOT move — the new row stays in the ongoing exchange.
      mcp.respondWith('read-transcript', structuredResult({
        messages: [textRow(7, 1, 'old question'), textRow(9, 3, 'old answer'), textRow(12, 1, 'new question', 5)],
      }));
      const refreshed = await request(server).get(`/api/agents/chat/${chatId}`);
      expect(refreshed.body.pastMessageID).toBe(9);
      expect(refreshed.body.messages.map((message: { metadata: { id: number } }) => message.metadata.id))
        .toEqual([7, 9, 12]);
    });

    it('archives the caller text then the diplomat reply, in order (both text)', async () => {
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: replyWith('A measured reply.') });
      echoAppends(mcp, 30);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);

      const appends = mcp.calls('append-message');
      expect(appends.map((c) => c.args.MessageType)).toEqual(['text', 'text']);
      expect(appends[0]!.args.Content).toBe('Will you trade?');   // caller text archived first
      expect(appends[1]!.args.Content).toBe('A measured reply.');  // diplomat reply archived after
    });

    it('archives and streams the shared retry line when the turn produces no spoken reply', async () => {
      // A stuck turn (e.g. the step ceiling was hit) leaves nothing spoken. The route streams the
      // shared retry line and the commit path archives the SAME line, so the user sees a polite request
      // to repeat both live and on reload rather than dead air. (The mock execute pushes no reply.)
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: vi.fn(async (_n: string, input: any) => input) });
      echoAppends(mcp, 70);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: done/);

      const appends = mcp.calls('append-message');
      expect(appends.map((c) => c.args.MessageType)).toEqual(['text', 'text']);
      expect(appends[0]!.args.Content).toBe('Will you trade?');
      const reply = appends[1]!.args.Content;
      expect(reply).toMatch(retryRequest);
      expect(res.text).toContain(reply);
    });

    it('does NOT stream or archive the retry line when the turn handed the deal to the negotiator', async () => {
      // A deal handoff is a deliberate, visible outcome (the deal move, archived by the negotiator's
      // own tool), so a turn that calls call-negotiator without speaking is NOT stuck. The misleading
      // "lost my train of thought" line must not stand in for it — no retry row archived, none streamed.
      const handoff = vi.fn(async (_n: string, input: any) => {
        input.messages.push({
          message: { role: 'assistant', content: [{ type: 'tool-call', toolCallId: 'h1', toolName: 'call-negotiator', input: { Briefing: 'x' } }] },
          metadata: { datetime: new Date(), turn: 5 },
        });
        return input;
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: handoff });
      echoAppends(mcp, 80);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: done/);

      const appends = mcp.calls('append-message');
      // Only the caller's text is archived; no retry reply row stands in for the handoff.
      expect(appends.map((c) => c.args.MessageType)).toEqual(['text']);
      expect(appends[0]!.args.Content).toBe('Will you trade?');
      expect(res.text).not.toMatch(retryRequest);
    });

    it('never archives a {{{Greeting}}} trigger as a caller message', async () => {
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: replyWith('Greetings, neighbor.') });
      echoAppends(mcp, 40);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: '{{{Greeting}}}' });
      expect(res.status).toBe(200);

      // Only the diplomat's reply is archived; the special trigger is not a real utterance.
      expect(mcp.calls('append-message').map((c) => c.args.Content)).toEqual(['Greetings, neighbor.']);
    });

    it('never archives a phantom transcript row when the live turn is unavailable (rejects 503 first)', async () => {
      // No liveTurn → the up-front guard must reject BEFORE the durable caller-text append, so the
      // store gets nothing (the prior bug left a phantom row, rolling back only the in-memory copy).
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: undefined });

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/live game turn is not available/i);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('rejects with 409 when the conversation was closed THIS turn (not a stale turn-unavailable reason)', async () => {
      const closeRow = transcriptRow({ SpeakerID: 3, MessageType: 'close', Turn: 5 });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, transcript: [closeRow] });

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'still there?' });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/closed this turn/i);
      expect(mcp.calls('append-message')).toHaveLength(0); // a locked conversation is never archived or run
    });

    it('allows a message when the conversation was closed on an EARLIER turn', async () => {
      const closeRow = transcriptRow({ SpeakerID: 3, MessageType: 'close', Turn: 4 });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, transcript: [closeRow], execute: replyWith('Back to talks.') });
      echoAppends(mcp, 50);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'back again' });
      expect(res.status).toBe(200);
      expect(mcp.calls('append-message').map((c) => c.args.Content)).toEqual(['back again', 'Back to talks.']);
    });

    it.each([
      ['text', { kind: 'text', message: 'Will you trade?' }, 'text', 'Will you trade?'],
      ['deal', {
        kind: 'deal',
        deal: {
          version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }],
          promises: [], message: 'An offer.',
        },
      }, 'deal-proposal', 'An offer.'],
    ])('should keep only the committed caller row when a %s turn fails', async (_kind, move, type, content) => {
      const execute = vi.fn(async () => { throw new Error('LLM exploded'); });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 80);

      const res = await request(server).post('/api/agents/message').send({ ...move, chatId });

      expect(res.status).toBe(200);
      expect(res.text.match(/^event: (?:done|error)$/gm)).toEqual(['event: error']);
      expect(mcp.calls('append-message').map(({ args }) => [args.MessageType, args.Content]))
        .toEqual([[type, content]]);
    });

    it('commits a deal proposal as the turn, then streams the diplomat reply', async () => {
      // A deal turn reuses this route: the proposal is the durable commit point (archived FIRST, so any
      // tool-written row follows it), then the diplomat streams its reply exactly like a chat message.
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: replyWith('We will weigh your offer.') });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }], promises: [] },
        // No expectedProposalID — nothing is open, so this opens a fresh proposal (the server derives the type).
      });

      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: done/);
      expect(res.text).not.toMatch(/event: error/);
      // The post-commit `connected` event carries the authoritative committed row (real ID 60), so the
      // UI inserts it without a reread/refresh.
      expect(res.text).toMatch(/event: connected/);
      expect(res.text).toMatch(/"deal":\{"ID":60/);

      const appends = mcp.calls('append-message');
      expect(appends.map((c) => c.args.MessageType)).toEqual(['deal-proposal', 'text']);
      expect(appends[1]!.args.Content).toBe('We will weigh your offer.');
    });

    it('commits a counter bound to the reviewed proposal, then streams the reply', async () => {
      // Proposing and countering are one action. The audience answers the agent's open proposal (ID 7) by
      // submitting a deal with expectedProposalID 7; beginChatTurn reconciles it against the live state
      // under the lock — 7 is still the active open offer — so it archives a deal-counter and the diplomat
      // streams its reply. (The server derives the deal-counter type from the open offer; no wire flag.)
      const proposal = transcriptRow({
        ID: 7, SpeakerID: 3, MessageType: 'deal-proposal', Content: 'Offer',
        Payload: { Deal: { version: 1, items: [], promises: [] } }, Turn: 5,
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, transcript: [proposal], execute: replyWith('Considering your counter.') });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 25 }], promises: [] },
        expectedProposalID: 7,
      });

      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: done/);
      expect(mcp.calls('append-message').map((c) => c.args.MessageType)).toEqual(['deal-counter', 'text']);
    });

    it('409s a submission whose answered offer is no longer the active one (without archiving or streaming)', async () => {
      // The human reviewed proposal 7, but 9 is the active offer now (a concurrent change slipped in). The
      // submission carries expectedProposalID 7, so the under-lock reconcile rejects it as a conflict BEFORE
      // any archival — a stale submission must never revive a dead negotiation as the new active offer.
      const newer = transcriptRow({
        ID: 9, SpeakerID: 3, MessageType: 'deal-proposal', Content: 'Newer offer',
        Payload: { Deal: { version: 1, items: [], promises: [] } }, Turn: 5,
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, transcript: [newer] });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [], promises: [] },
        expectedProposalID: 7,
      });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/no longer the active proposal/i);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('409s a fresh proposal submitted while an offer is already open (no silent supersede)', async () => {
      // Proposing and countering are one action, validated identically: a fresh submission (no
      // expectedProposalID) while an offer is open is NOT allowed to silently supersede it. beginChatTurn
      // reconciles the submitter's "none open" view against the live open offer (ID 7) — a mismatch — and
      // 409s BEFORE any archival. The submitter must answer the open offer instead.
      const open = transcriptRow({
        ID: 7, SpeakerID: 3, MessageType: 'deal-proposal', Content: 'Open offer',
        Payload: { Deal: { version: 1, items: [], promises: [] } }, Turn: 5,
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, transcript: [open] });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }], promises: [] },
        // expectedProposalID omitted — submitter believes nothing is open, but offer 7 is.
      });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/must be answered/i);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('rejects a structurally malformed deal pre-stream (400, not 502) without archiving', async () => {
      // A term directed outside the conversation pair fails validateDealForThread, which now throws
      // IllegalDealError (a client error) — the route maps it to 400, never a generic 502. inspect-deal
      // is never reached because the structural guard runs first.
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5 });

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 9, itemType: 'GOLD', amount: 50 }], promises: [] },
      });

      expect(res.status).toBe(400);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('rejects an illegal deal pre-stream (400) without archiving or streaming', async () => {
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5 });
      // The legality guard in appendDealProposal throws IllegalDealError BEFORE the SSE opens, so the
      // route maps it to a 400 JSON body and nothing is committed (the optimistic UI card rolls back).
      mcp.respondWith('inspect-deal', structuredResult({
        items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', legality: false, reasons: ['No gold to give'] }],
        promises: [], tradableRange: {},
      }));
      echoAppends(mcp, 99);

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }], promises: [] },
      });

      expect(res.status).toBe(400);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('rejects a Web-authored deal whose promise is already impossible (400) without archiving', async () => {
      // Promises are gated at the same chokepoint as trade items now: a schema-valid but
      // dead-on-arrival commitment is refused BEFORE the SSE opens, so no proposal row is stored and
      // the optimistic UI card rolls back.
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5 });
      mcp.respondWith('inspect-deal', structuredResult({
        items: [],
        promises: [{
          promiserID: 1, recipientID: 3, promiseType: 'COOP_WAR', targetPlayerID: 9,
          legality: false, reasons: ['A cooperative war against this civilization is already being prepared.'],
          agreeabilityFactors: { recentDiplomaticEvents: {}, note: '' },
        }],
        tradableRange: {},
      }));
      echoAppends(mcp, 99);

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: {
          version: 1,
          items: [],
          promises: [{ promiserID: 1, recipientID: 3, promiseType: 'COOP_WAR', targetPlayerID: 9 }],
        },
      });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain('already being prepared');
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it.each([
      ['not a number', 'not-a-number'],
      ['zero', 0],
      ['negative', -1],
      ['fractional', 1.5],
      ['outside the safe integer range', Number.MAX_SAFE_INTEGER + 1],
    ])('rejects an expectedProposalID that is %s before committing anything', async (_label, expectedProposalID) => {
      // Proposal IDs are positive integer transcript row identities. Reject invalid identities before
      // the under-lock reconcile can misclassify them as conflicts with a real active proposal.
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5 });
      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [], promises: [] },
        expectedProposalID,
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/expectedProposalID/i);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('surfaces a context-length overflow as an error, never a false done', async () => {
      // execute() never rethrows a context overflow even under throwOnError (it's reserved for
      // compact-and-retry callers). This route has no retry, so the onContextLengthError sink must turn
      // it into an SSE error — NOT a `done` with an archived partial reply.
      const overflow = vi.fn(async (_n: string, _input: any, _cb: any, _tok: any, onContextLengthError?: () => void) => {
        onContextLengthError?.();
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: overflow });
      echoAppends(mcp, 90);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: error/);
      expect(res.text).not.toMatch(/event: done/);

      // Only the caller text was archived — the overflow produced no reply to archive.
      expect(mcp.calls('append-message').map((c) => c.args.MessageType)).toEqual(['text']);
    });

    it('drops a failed {{{Greeting}}} trigger from the cache so the client can re-greet', async () => {
      // The greeting trigger is pushed only so the agent can see it; a failed run must not leave it in
      // the in-memory thread, or the client's greet check would see a phantom row at the current turn
      // and decline a re-greet. (A real caller utterance stays committed; a special trigger does not.)
      const failing = vi.fn(async () => { throw new Error('LLM exploded'); });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: failing });
      echoAppends(mcp, 1);

      const res = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: '{{{Greeting}}}' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: error/);

      // Nothing archived (the trigger is never persisted and the reply failed), and the cached thread is
      // back to empty so a later open/refresh re-greets rather than declining.
      expect(mcp.calls('append-message')).toHaveLength(0);
      const after = await request(server).get(`/api/agents/chat/${chatId}`);
      expect(after.body.messages).toHaveLength(0);
    });

    it('rejects a second concurrent turn on the same thread (409) without corrupting the cache', async () => {
      // The cache is mutated by index (push the caller, slice/splice the reply); two overlapping turns
      // on one thread would interleave those indices and delete each other's rows. A gated execute keeps
      // the first turn in flight while the second is posted, so the second must be locked out — committing
      // nothing — rather than racing the first.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const slow = vi.fn(async (_n: string, input: any) => {
        await gate;
        await recordDiplomatReply(input, 'A reply.');
        return input;
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute: slow });
      echoAppends(mcp, 110);

      // Fire the first turn but don't await its completion — superagent dispatches lazily on .then(), so
      // the trailing .then() kicks it off; it then parks in the gated execute, holding the thread lock.
      const first = request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'First message' }).then((r) => r);
      await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));

      // The second concurrent turn is rejected up front, before committing or streaming anything.
      const second = await request(server).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Second message' });
      expect(second.status).toBe(409);
      expect(second.body.error).toMatch(/already being generated/i);

      // Let the first turn finish; its caller + reply are the only rows that ever reached the store.
      release();
      const firstRes = await first;
      expect(firstRes.status).toBe(200);
      expect(firstRes.text).toMatch(/event: done/);
      expect(mcp.calls('append-message').map((c) => c.args.Content)).toEqual(['First message', 'A reply.']);
    });

  });

  describe('the public Web SSE payload', () => {
    it('should send committed deals on their public events without exposing internal rows', async () => {
      const execute = vi.fn(async (_name: string, thread: EnvoyThread) => {
        await appendDealProposal(thread, 3, 'deal-counter', {
          version: 1, items: [], promises: [], message: 'Consider this instead.',
        });
        await recordDiplomatReply(thread, 'Noted.');
        return thread;
      });
      const { chatId } = await openDiplomacyChat(server, mcp, { liveTurn: 5, execute });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(server).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }], promises: [] },
      });

      expect(res.status).toBe(200);
      expect(res.text).not.toContain('"rows"');
      const connected = JSON.parse(res.text.match(/event: connected\ndata: (.*)\n/)![1]!);
      expect(Object.keys(connected).sort()).toEqual(['deal', 'sessionId']);
      expect(connected.deal.ID).toBe(60);
      const done = JSON.parse(res.text.match(/event: done\ndata: (.*)\n/)![1]!);
      expect(Object.keys(done).sort()).toEqual(['deals', 'messageCount', 'sessionId']);
      expect(done.deals).toEqual([
        expect.objectContaining({ ID: 61, MessageType: 'deal-counter', Content: 'Consider this instead.' }),
      ]);
    });
  });
});
