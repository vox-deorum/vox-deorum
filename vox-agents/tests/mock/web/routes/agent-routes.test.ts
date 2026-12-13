/**
 * @module tests/mock/web/agent-routes
 *
 * Supertest coverage for the agent route module, focused on the listing endpoints and the
 * request guards that don't require a live VoxContext/session. The registries it reads are
 * spied per-test so no real agents or game contexts are needed.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import request from 'supertest';
import express from 'express';
import fs from 'fs/promises';
import { installMockMcpClient, structuredResult } from '../../../helpers/mock-mcp-client.js';
import { transcriptRow } from '../../../helpers/diplomacy-fixtures.js';
import type { TranscriptMessage } from '../../../../src/diplomacy/transcript/transcript-utils.js';

const telepathistMocks = vi.hoisted(() => ({
  createParameters: vi.fn(),
}));

vi.mock('../../../../src/agents/mcp/mcp-client.js', async () => {
  const helper = await import('../../../helpers/mock-mcp-client.js');
  return helper.mockMcpClientModule();
});

vi.mock('../../../../src/telepathist/telepathist-parameters.js', async () => {
  const actual = await vi.importActual<typeof import('../../../../src/telepathist/telepathist-parameters.js')>(
    '../../../../src/telepathist/telepathist-parameters.js',
  );
  return { ...actual, createTelepathistParameters: telepathistMocks.createParameters };
});

import { createAgentDiscoveryRoutes } from '../../../../src/web/chat/discovery.js';
import { createAgentMessageRoutes } from '../../../../src/web/chat/message.js';
import { createAgentDealStatusRoutes } from '../../../../src/web/chat/deal.js';
import { appendDealProposal } from '../../../../src/diplomacy/deal/deal.js';
import { withThreadLock } from '../../../../src/diplomacy/turn/chat-turn-commit.js';
import { appendTranscriptMessageRow } from '../../../../src/diplomacy/transcript/transcript.js';
import { retryMessage } from '../../../../src/diplomacy/transcript/transcript-utils.js';
import { sendMessageToolName } from '../../../../src/diplomacy/constants.js';
import { chatThreadStore } from '../../../../src/web/chat/store.js';
import { agentRegistry } from '../../../../src/agents/runtime/agent-registry.js';
import { contextRegistry } from '../../../../src/agents/runtime/context-registry.js';
import { pacingInterruptionRegistry } from '../../../../src/strategist/pacing/registry.js';
import { SimpleStrategist } from '../../../../src/strategist/agents/simple-strategist.js';
import { SimpleStrategistBriefed } from '../../../../src/strategist/agents/simple-strategist-briefed.js';
import { SimpleStrategistLearned } from '../../../../src/strategist/agents/simple-strategist-learned.js';
import { SimpleStrategistStaffed } from '../../../../src/strategist/agents/simple-strategist-staffed.js';
import { VoxSpanExporter } from '../../../../src/agents/telemetry/vox-exporter.js';
import { parseContextIdentifier } from '../../../../src/agents/telemetry/identifier-parser.js';

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api', createAgentDiscoveryRoutes(), createAgentMessageRoutes(), createAgentDealStatusRoutes());
  return app;
}

const app = makeApp();

/**
 * A registry entry for a voice the diplomacy gate accepts: `speaksOnlyViaSendMessage` is the archival
 * contract the chat factory admits on, so every stub that opens a diplomacy (or live) chat needs it.
 */
const agentStub = (name: string) => ({ name, description: name, tags: [], speaksOnlyViaSendMessage: true } as any);
const diplomatAgent = agentStub('diplomat');
/** Point `agentRegistry.get` at that voice for the rest of the test. */
const mockDiplomatAgent = () => vi.spyOn(agentRegistry, 'get').mockReturnValue(diplomatAgent);

/** Append a spoken diplomat row while retaining the raw tool-call shape for cleanup. */
async function recordDiplomatReply(input: any, text: string): Promise<void> {
  const row = await appendTranscriptMessageRow(input, input.agent, text);
  input.messages.push({
    message: {
      role: 'assistant',
      content: [{
        type: 'tool-call', toolCallId: `send-${row.ID}`, toolName: sendMessageToolName, input: { Message: text },
      }],
    },
    metadata: { datetime: new Date(), turn: 5 },
  });
}

/**
 * A fake VoxContext mirroring the run-model API the agent routes now use (Stage 3): base
 * parameters, a composed `currentParameters`, and `withRun()` that overlays overrides on the base
 * and yields a run handle with an observable `abort`. `withRunCalls`/`runHandles` are exposed for
 * assertions, and context-wide `abort` is a spy so tests can assert the route never calls it.
 */
function makeMockContext(opts: {
  baseParameters?: any;
  session?: { getTurn: () => number | undefined };
  execute?: (...args: any[]) => any;
} = {}) {
  let base = opts.baseParameters;
  let current = base;
  const withRunCalls: any[] = [];
  const runHandles: any[] = [];
  const ctx: any = {
    session: opts.session,
    execute: opts.execute ?? vi.fn(),
    abort: vi.fn(),
    getBaseParameters: () => base,
    setBaseParameters: (p: any) => { base = p; current = p; },
    get currentParameters() { return current; },
    withRunCalls,
    runHandles,
    async withRun(options: any, cb: any) {
      withRunCalls.push(options);
      const composed = options?.overrides ? { ...base, ...options.overrides } : base;
      const aborter = new AbortController();
      const handle = {
        id: `run-${runHandles.length}`,
        parameters: composed,
        signal: aborter.signal,
        tokens: { inputTokens: 0, reasoningTokens: 0, outputTokens: 0 },
        abort: vi.fn(() => aborter.abort()),
      };
      runHandles.push(handle);
      const prev = current;
      current = composed;
      try {
        return await cb(handle);
      } finally {
        current = prev;
      }
    },
  };
  return ctx;
}

/** Return the configured span exporter, installing a no-op test exporter when instrumentation is absent. */
function getTestSpanExporter(): VoxSpanExporter {
  try {
    return VoxSpanExporter.getInstance();
  } catch {
    const exporter = {
      createContext: vi.fn(async () => {}),
      closeContext: vi.fn(async () => {}),
    };
    VoxSpanExporter.setInstance(exporter as unknown as VoxSpanExporter);
    return exporter as unknown as VoxSpanExporter;
  }
}

/**
 * Make `append-message` behave like the real store: echo the canonical committed row (a fresh ID, the
 * request's speaker / type / content / payload, and the server-stamped turn). Every writer now mirrors
 * that row's ID and turn into the live cache and reports it to the running turn's row capture, so a
 * bare `{ ID, Turn }` stub is no longer a valid store echo.
 */
function echoAppends(mcp: ReturnType<typeof installMockMcpClient>, startID: number): void {
  let nextID = startID;
  mcp.onTool('append-message', (args) => structuredResult(transcriptRow({
    ID: nextID++,
    SpeakerID: args.SpeakerID as number,
    MessageType: args.MessageType as TranscriptMessage['MessageType'],
    Content: args.Content as string,
    Payload: (args.Payload ?? {}) as Record<string, any>,
    Turn: 5,
  })));
}

/** Make `reject-agent-deal` behave like the transactional action: commit and echo the deal-reject row. */
function echoRejections(mcp: ReturnType<typeof installMockMcpClient>, startID: number): void {
  let nextID = startID;
  mcp.onTool('reject-agent-deal', (args) => structuredResult({
    Result: 'rejected',
    ProposalMessageID: args.ProposalMessageID,
    AlreadyRejected: false,
    Row: transcriptRow({
      ID: nextID++,
      SpeakerID: args.SpeakerID as number,
      MessageType: 'deal-reject',
      Content: args.Content as string,
      Payload: { ProposalMessageID: args.ProposalMessageID },
      Turn: 5,
    }),
  }));
}

beforeEach(() => {
  vi.restoreAllMocks();
  telepathistMocks.createParameters.mockReset();
  installMockMcpClient();
});

describe('agent routes', () => {
  describe('GET /api/agents', () => {
    it('returns the registered agents as name/description/tags', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockReturnValue([
        { name: 'diplomat', description: 'speaks for a civ', tags: ['diplomacy'] },
      ] as never);

      const res = await request(app).get('/api/agents');

      expect(res.status).toBe(200);
      expect(res.body.agents).toEqual([
        { name: 'diplomat', description: 'speaks for a civ', tags: ['diplomacy'] },
      ]);
    });

    it('surfaces the diplomacyOnly capability flag', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockReturnValue([
        { name: 'diplomat', description: 'speaks for a civ', tags: ['diplomacy'], diplomacyOnly: true },
      ] as never);

      const res = await request(app).get('/api/agents');
      expect(res.status).toBe(200);
      expect(res.body.agents[0].diplomacyOnly).toBe(true);
    });

    it('surfaces setup display metadata from the agent registry', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockReturnValue([
        {
          name: 'simple-strategist',
          displayName: 'Simple LLM Strategist',
          description: 'makes strategic decisions',
          tags: ['strategist'],
          offeredInSetup: true,
          modelSize: 'small',
        },
      ] as never);

      const res = await request(app).get('/api/agents');

      expect(res.status).toBe(200);
      expect(res.body.agents[0]).toMatchObject({
        displayName: 'Simple LLM Strategist',
        offeredInSetup: true,
        modelSize: 'small',
      });
    });

    it('offers exactly the supported built-in strategist styles in game setup', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockReturnValue([
        new SimpleStrategist(),
        new SimpleStrategistBriefed(),
        new SimpleStrategistStaffed(),
        new SimpleStrategistLearned(),
      ] as never);

      const res = await request(app).get('/api/agents');

      expect(res.status).toBe(200);
      expect(res.body.agents.filter((agent: { offeredInSetup: boolean }) => agent.offeredInSetup)
        .map((agent: { name: string }) => agent.name))
        .toEqual(['simple-strategist', 'simple-strategist-staffed']);
    });

    it('defaults tags to an empty array when an agent omits them', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockReturnValue([
        { name: 'observer', description: 'watches' },
      ] as never);

      const res = await request(app).get('/api/agents');
      expect(res.status).toBe(200);
      expect(res.body.agents[0].tags).toEqual([]);
    });

    it('returns 500 when the registry throws', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockImplementation(() => {
        throw new Error('boom');
      });
      const res = await request(app).get('/api/agents');
      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('GET /api/agents/pacing-interruptions', () => {
    it('returns the registered interruption strategies', async () => {
      vi.spyOn(pacingInterruptionRegistry, 'getAll').mockReturnValue([
        { name: 'on-war', label: 'On War', description: 'pause on war' },
      ] as never);

      const res = await request(app).get('/api/agents/pacing-interruptions');
      expect(res.status).toBe(200);
      expect(res.body.interruptions).toEqual([
        { name: 'on-war', label: 'On War', description: 'pause on war' },
      ]);
    });
  });

  describe('GET /api/agents/chat/:chatId', () => {
    it('returns 404 for an unknown thread', async () => {
      const res = await request(app).get('/api/agents/chat/does-not-exist');
      expect(res.status).toBe(404);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('POST /api/agents/message guards', () => {
    it('requires a chatId', async () => {
      const res = await request(app).post('/api/agents/message').send({ kind: 'text', message: 'hi' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/chat id/i);
    });

    it('rejects a text-shaped request without a discriminator', async () => {
      const res = await request(app)
        .post('/api/agents/message')
        .send({ chatId: 'nope', message: 'hi' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/kind/i);
    });

    it('rejects an unknown discriminator', async () => {
      const res = await request(app)
        .post('/api/agents/message')
        .send({ kind: 'unknown', chatId: 'nope', message: 'hi' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/kind/i);
    });

    it('requires a non-empty message for text requests', async () => {
      const res = await request(app)
        .post('/api/agents/message')
        .send({ kind: 'text', chatId: 'nope', message: '   ' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/message/i);
    });

    it('requires a valid deal payload for deal requests', async () => {
      const res = await request(app)
        .post('/api/agents/message')
        .send({ kind: 'deal', chatId: 'nope' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/deal payload/i);
    });

    it('returns 404 for an unknown thread', async () => {
      const res = await request(app)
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

      const opened = await request(app).post('/api/agents/chat').send({
        agentName: 'diplomat',
        contextId: 'g-player-3',
      });
      expect(opened.status).toBe(200);

      const response = await request(app).post('/api/agents/message').send({
        kind: 'text',
        chatId: opened.body.id,
        message: 'Do not retain this',
      });
      // Fail fast with a plain JSON error BEFORE any append/push (no phantom row, nothing in memory).
      expect(response.status).toBe(503);
      expect(response.body.error).toMatch(/live game turn is not available/i);

      const thread = await request(app).get(`/api/agents/chat/${opened.body.id}`);
      expect(thread.body.messages).toEqual([]);
    });
  });

  describe('POST /api/agents/message - run isolation (Stage 3)', () => {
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
      const opened = await request(app).post('/api/agents/chat').send({ agentName: 'diplomat', contextId: 'g-player-3' });
      expect(opened.status).toBe(200);
      return opened.body.id as string;
    }

    it('opens a run at the live turn with a streamProgress sink and never aborts on normal completion', async () => {
      const ctx = makeMockContext({ session: { getTurn: () => 7 }, baseParameters: liveBase(7) });
      ctx.execute = vi.fn(async (_n: string, input: any) => {
        input.messages.push({ message: { role: 'assistant', content: 'hello' }, metadata: { datetime: new Date(), turn: 7 } });
        return input;
      });
      const chatId = await openLiveChat(ctx);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'hi' });
      expect(res.status).toBe(200);

      // The whole request ran in one root opened at the live turn (7), carrying the SSE progress sink.
      expect(ctx.withRunCalls).toHaveLength(1);
      expect(ctx.withRunCalls[0].overrides.turn).toBe(7);
      expect(typeof ctx.withRunCalls[0].streamProgress).toBe('function');
      // The diplomat executed as a nested call (no parameter argument — it resolves the run's
      // composed live-turn params), receiving the conversation thread and a stream callback, an
      // onContextLengthError sink (so an overflow surfaces as an error, not a false done), and
      // throwOnError so a real agent failure propagates to the SSE error path instead of being swallowed.
      expect(ctx.execute).toHaveBeenCalledWith(
        'diplomat',
        expect.objectContaining({ messages: expect.anything() }),
        expect.anything(),
        undefined,
        expect.any(Function),
        { throwOnError: true },
      );
      // Normal completion must not cancel anything — not the run, not the context.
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

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'hi' });
      expect(res.status).toBe(200);
      expect(res.text).toContain(retryMessage);

      const thread = await request(app).get(`/api/agents/chat/${chatId}`);
      expect(thread.body.messages.at(-1).message).toEqual({ role: 'assistant', content: retryMessage });
    });

    it('aborts only the request run (not the context) when the client disconnects mid-generation', async () => {
      const ctx = makeMockContext({ session: { getTurn: () => 7 }, baseParameters: liveBase(7) });
      // Hang inside the run until the client drops; the route's close listener calls run.abort().
      ctx.execute = vi.fn(() => new Promise(() => {}));
      const chatId = await openLiveChat(ctx);

      const pending = request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'hi' });
      // superagent dispatches lazily — attach a handler so the request is actually sent.
      const settled = pending.then(() => {}, () => {});
      // Let the request reach the hanging execute, then simulate a client disconnect.
      await new Promise((r) => setTimeout(r, 60));
      pending.abort();
      await settled;
      // Give the server's 'close' handler a tick to fire.
      await new Promise((r) => setTimeout(r, 60));

      expect(ctx.runHandles[0].abort).toHaveBeenCalled();
      // The old behavior aborted the whole context (every sibling run); the new path must not.
      expect(ctx.abort).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/agents/message - diplomacy', () => {
    /** Open a diplomacy thread (caller 1 ↔ target 3) over a live, session-bearing context. */
    async function openDiplomacy(opts: { transcript?: unknown[]; liveTurn?: number; execute?: any } = {}) {
      const turn = opts.liveTurn;
      const mcp = installMockMcpClient();
      mcp.respondWith('read-transcript', structuredResult({ messages: opts.transcript ?? [] }));
      const ctx = makeMockContext({
        // currentTurnOf trusts a session-bearing (live) context's getTurn() verbatim, so an omitted
        // liveTurn leaves it undefined — and the base turn is seeded to -1 the way production does, to
        // prove the guard rejects on the undefined session turn rather than masking it with that -1.
        session: { getTurn: () => turn },
        baseParameters: {
          turn: turn ?? -1, gameID: 'g', playerID: 3,
          gameStates: { [turn ?? 5]: { options: {}, players: {} } },
        },
        execute: opts.execute ?? vi.fn(async (_n: string, input: any) => input),
      });
      vi.spyOn(contextRegistry, 'get').mockReturnValue(ctx as any);
      mockDiplomatAgent();
      const opened = await request(app).post('/api/agents/chat').send({
        mode: 'diplomacy', contextId: 'g-player-3', callerPlayerID: 1, targetPlayerID: 3,
      });
      expect(opened.status).toBe(200);
      return { mcp, ctx, chatId: opened.body.id as string };
    }

    /** A diplomat execute that voices a fixed reply into the thread. */
    const replyWith = (text: string) =>
      vi.fn(async (_n: string, input: any) => {
        await recordDiplomatReply(input, text);
        return input;
      });

    it('marks pastMessageID at open and keeps it across a GET re-sync (refresh)', async () => {
      const textRow = (id: number, speaker: number, content: string, turn = 4) => transcriptRow({
        ID: id, SpeakerID: speaker, Content: content, Turn: turn,
      });
      const { mcp, chatId } = await openDiplomacy({
        liveTurn: 5,
        transcript: [textRow(7, 1, 'old question'), textRow(9, 3, 'old answer')],
      });

      // The open marked the settled past at the last hydrated row.
      const opened = await request(app).get(`/api/agents/chat/${chatId}`);
      expect(opened.body.pastMessageID).toBe(9);

      // A mid-conversation refresh re-hydrates with rows persisted since (ID 12 written store-side,
      // e.g. by a deal endpoint); the mark must NOT move — the new row stays in the ongoing exchange.
      mcp.respondWith('read-transcript', structuredResult({
        messages: [textRow(7, 1, 'old question'), textRow(9, 3, 'old answer'), textRow(12, 1, 'new question', 5)],
      }));
      const refreshed = await request(app).get(`/api/agents/chat/${chatId}`);
      expect(refreshed.body.pastMessageID).toBe(9);
      expect(refreshed.body.messages).toHaveLength(3);
    });

    it('archives the caller text then the diplomat reply, in order (both text)', async () => {
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: replyWith('A measured reply.') });
      echoAppends(mcp, 30);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: vi.fn(async (_n: string, input: any) => input) });
      echoAppends(mcp, 70);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: done/);

      const appends = mcp.calls('append-message');
      expect(appends.map((c) => c.args.MessageType)).toEqual(['text', 'text']);
      expect(appends[0]!.args.Content).toBe('Will you trade?');
      expect(appends[1]!.args.Content).toBe(retryMessage); // the stuck turn archived the retry line
      expect(res.text).toContain(retryMessage);             // and streamed it to the client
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: handoff });
      echoAppends(mcp, 80);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: done/);

      const appends = mcp.calls('append-message');
      // Only the caller's text is archived; no retry reply row stands in for the handoff.
      expect(appends.map((c) => c.args.MessageType)).toEqual(['text']);
      expect(appends[0]!.args.Content).toBe('Will you trade?');
      expect(res.text).not.toContain(retryMessage);
    });

    it('never archives a {{{Greeting}}} trigger as a caller message', async () => {
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: replyWith('Greetings, neighbor.') });
      echoAppends(mcp, 40);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: '{{{Greeting}}}' });
      expect(res.status).toBe(200);

      // Only the diplomat's reply is archived; the special trigger is not a real utterance.
      expect(mcp.calls('append-message').map((c) => c.args.Content)).toEqual(['Greetings, neighbor.']);
    });

    it('never archives a phantom transcript row when the live turn is unavailable (rejects 503 first)', async () => {
      // No liveTurn → the up-front guard must reject BEFORE the durable caller-text append, so the
      // store gets nothing (the prior bug left a phantom row, rolling back only the in-memory copy).
      const { mcp, chatId } = await openDiplomacy({ liveTurn: undefined });

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/live game turn is not available/i);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('rejects with 409 when the conversation was closed THIS turn (not a stale turn-unavailable reason)', async () => {
      const closeRow = transcriptRow({ SpeakerID: 3, MessageType: 'close', Turn: 5 });
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, transcript: [closeRow] });

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'still there?' });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/closed this turn/i);
      expect(mcp.calls('append-message')).toHaveLength(0); // a locked conversation is never archived or run
    });

    it('allows a message when the conversation was closed on an EARLIER turn', async () => {
      const closeRow = transcriptRow({ SpeakerID: 3, MessageType: 'close', Turn: 4 });
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, transcript: [closeRow], execute: replyWith('Back to talks.') });
      echoAppends(mcp, 50);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'back again' });
      expect(res.status).toBe(200);
      expect(mcp.calls('append-message').map((c) => c.args.Content)).toEqual(['back again', 'Back to talks.']);
    });

    it('commits the caller utterance up front and keeps it (no reply) when the agent run fails', async () => {
      // The caller's message is durably committed BEFORE the run (so it precedes any tool-written rows),
      // then the diplomat fails. The route passes throwOnError, so the failure propagates and surfaces
      // as an SSE error event rather than being swallowed into a false `done`; the committed caller row
      // stays put (an append-only store can't unwrite it) and only the unwritten reply is skipped.
      const failing = vi.fn(async () => { throw new Error('LLM exploded'); });
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: failing });
      echoAppends(mcp, 80);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: error/);
      expect(res.text).not.toMatch(/event: done/);

      // Only the caller text was archived — the reply never was. And the route passed throwOnError so
      // the agent error actually propagated (without it, execute() swallows it and `done` fires).
      const appends = mcp.calls('append-message');
      expect(appends.map((c) => c.args.MessageType)).toEqual(['text']);
      expect(appends[0]!.args.Content).toBe('Will you trade?');
      expect(failing.mock.calls[0]![5]).toEqual({ throwOnError: true });
    });

    it('commits a deal proposal as the turn, then streams the diplomat reply', async () => {
      // A deal turn reuses this route: the proposal is the durable commit point (archived FIRST, so any
      // tool-written row follows it), then the diplomat streams its reply exactly like a chat message.
      const { mcp, ctx, chatId } = await openDiplomacy({ liveTurn: 5, execute: replyWith('We will weigh your offer.') });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(app).post('/api/agents/message').send({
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
      // One root run at the live turn carries the diplomat — the same lifecycle as a chat turn.
      expect(ctx.withRunCalls.some((c: any) => c.overrides?.turn === 5)).toBe(true);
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, transcript: [proposal], execute: replyWith('Considering your counter.') });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(app).post('/api/agents/message').send({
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, transcript: [newer] });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(app).post('/api/agents/message').send({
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, transcript: [open] });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(app).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }], promises: [] },
        // expectedProposalID omitted — submitter believes nothing is open, but offer 7 is.
      });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/must be answered/i);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it("streams the diplomat's mid-run deal rows on `done` so the board updates without a reload", async () => {
      // The diplomat's negotiator tools write deal rows (counter/accept/reject/enacted) straight to the
      // durable store DURING the streamed reply — they never ride the text stream. Each write reports
      // the exact committed row into the running turn's capture, so `done` ships them with no second
      // transcript read (which would also flatten the streamed reasoning/tool traces).
      const execute = vi.fn(async (_n: string, input: any) => {
        // The real shared chokepoint the negotiator's propose-deal tool calls, mid-run.
        await appendDealProposal(input, input.agent, 'deal-counter', {
          version: 1, items: [], promises: [], message: 'Consider this instead.',
        });
        await recordDiplomatReply(input, 'A measured reply.');
        return input;
      });
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 60);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: done/);
      // Caller text = 60 (the `connected` phase), the mid-run counter = 61, the archived reply = 62.
      // Only the counter is a deal row, and it rides `done.deals` — the unchanged public Web view.
      expect(res.text).toMatch(/"deals":\[\{"ID":61/);
      expect(res.text).toContain('Consider this instead.');
      // No post-run transcript reread: the only read is the one the open performed.
      expect(mcp.calls('read-transcript')).toHaveLength(1);
    });

    it('rejects a structurally malformed deal pre-stream (400, not 502) without archiving', async () => {
      // A term directed outside the conversation pair fails validateDealForThread, which now throws
      // IllegalDealError (a client error) — the route maps it to 400, never a generic 502. inspect-deal
      // is never reached because the structural guard runs first.
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5 });

      const res = await request(app).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 9, itemType: 'GOLD', amount: 50 }], promises: [] },
      });

      expect(res.status).toBe(400);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('rejects an illegal deal pre-stream (400) without archiving or streaming', async () => {
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5 });
      // The legality guard in appendDealProposal throws IllegalDealError BEFORE the SSE opens, so the
      // route maps it to a 400 JSON body and nothing is committed (the optimistic UI card rolls back).
      mcp.respondWith('inspect-deal', structuredResult({
        items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', legality: false, reasons: ['No gold to give'] }],
        promises: [], tradableRange: {},
      }));
      echoAppends(mcp, 99);

      const res = await request(app).post('/api/agents/message').send({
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5 });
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

      const res = await request(app).post('/api/agents/message').send({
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5 });
      const res = await request(app).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [], promises: [] },
        expectedProposalID,
      });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/expectedProposalID/i);
      expect(mcp.calls('append-message')).toHaveLength(0);
    });

    it('keeps a committed deal proposal but skips the reply when the diplomat run fails', async () => {
      // The proposal is durably committed BEFORE the run, then the diplomat fails. throwOnError surfaces
      // it as an SSE error (not a false `done`); the append-only proposal stays and only the reply is
      // skipped — the streaming counterpart of the human's preliminary card staying on a 'committed' fail.
      const failing = vi.fn(async () => { throw new Error('LLM exploded'); });
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: failing });
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      echoAppends(mcp, 80);

      const res = await request(app).post('/api/agents/message').send({
        kind: 'deal',
        chatId,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }], promises: [] },
      });

      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: error/);
      expect(res.text).not.toMatch(/event: done/);
      expect(mcp.calls('append-message').map((c) => c.args.MessageType)).toEqual(['deal-proposal']);
    });

    it('surfaces a context-length overflow as an error, never a false done', async () => {
      // execute() never rethrows a context overflow even under throwOnError (it's reserved for
      // compact-and-retry callers). This route has no retry, so the onContextLengthError sink must turn
      // it into an SSE error — NOT a `done` with an archived partial reply.
      const overflow = vi.fn(async (_n: string, _input: any, _cb: any, _tok: any, onContextLengthError?: () => void) => {
        onContextLengthError?.();
      });
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: overflow });
      echoAppends(mcp, 90);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Will you trade?' });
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: failing });
      echoAppends(mcp, 1);

      const res = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: '{{{Greeting}}}' });
      expect(res.status).toBe(200);
      expect(res.text).toMatch(/event: error/);

      // Nothing archived (the trigger is never persisted and the reply failed), and the cached thread is
      // back to empty so a later open/refresh re-greets rather than declining.
      expect(mcp.calls('append-message')).toHaveLength(0);
      const after = await request(app).get(`/api/agents/chat/${chatId}`);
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: slow });
      echoAppends(mcp, 110);

      // Fire the first turn but don't await its completion — superagent dispatches lazily on .then(), so
      // the trailing .then() kicks it off; it then parks in the gated execute, holding the thread lock.
      const first = request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'First message' }).then((r) => r);
      await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));

      // The second concurrent turn is rejected up front, before committing or streaming anything.
      const second = await request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'Second message' });
      expect(second.status).toBe(409);
      expect(second.body.error).toMatch(/already being generated/i);

      // Let the first turn finish; its caller + reply are the only rows that ever reached the store.
      release();
      const firstRes = await first;
      expect(firstRes.status).toBe(200);
      expect(firstRes.text).toMatch(/event: done/);
      expect(mcp.calls('append-message').map((c) => c.args.Content)).toEqual(['First message', 'A reply.']);
    });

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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, execute: slow });
      echoAppends(mcp, 200);

      // Park the first turn inside the gated execute, holding the thread lock (see the concurrent-turn test).
      const first = request(app).post('/api/agents/message').send({ kind: 'text', chatId, message: 'First message' }).then((r) => r);
      await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));

      // Both a reject and a close are locked out while the turn streams — neither writes anything.
      const reject = await request(app).post(`/api/agents/chat/${chatId}/deal/reject`).send({ proposalMessageID: 1 });
      expect(reject.status).toBe(409);
      expect(reject.body.error).toMatch(/already being generated/i);

      const close = await request(app).post(`/api/agents/chat/${chatId}/close`).send({});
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5, transcript: [proposal] });
      echoRejections(mcp, 60);
      echoAppends(mcp, 61);

      const res = await request(app).post(`/api/agents/chat/${chatId}/close`).send({});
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
      const { mcp, chatId } = await openDiplomacy({ liveTurn: 5 });
      echoAppends(mcp, 70);

      const res = await request(app).post(`/api/agents/chat/${chatId}/close`).send({});
      expect(res.status).toBe(200);
      expect(mcp.calls('append-message').map((c) => c.args.MessageType)).toEqual(['close']);
    });
  });

  describe('POST /api/agents/chat guards', () => {
    it('rejects an ordinary chat with no agent name', async () => {
      const res = await request(app).post('/api/agents/chat').send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/agent name/i);
    });

    it('returns 404 when the requested agent is unknown', async () => {
      vi.spyOn(agentRegistry, 'get').mockReturnValue(undefined);
      const res = await request(app)
        .post('/api/agents/chat')
        .send({ agentName: 'ghost' });
      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it('rejects an ordinary chat with a diplomacy-only agent (400) — must use diplomacy mode', async () => {
      vi.spyOn(agentRegistry, 'get').mockReturnValue(
        { name: 'diplomat', description: 'Diplomat', tags: [], diplomacyOnly: true } as any,
      );
      const res = await request(app)
        .post('/api/agents/chat')
        .send({ agentName: 'diplomat', contextId: 'g-player-3' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/diplomacy mode/i);
    });

    it('rejects a diplomacy chat with no contextId', async () => {
      const res = await request(app)
        .post('/api/agents/chat')
        .send({ mode: 'diplomacy', targetPlayerID: 1 });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/contextId/i);
    });
  });

  describe('POST /api/agents/chat - audience identity (dialog-sourced)', () => {
    // The live context's game state has an empty players map — the fog-of-war condition that
    // makes server-side civIdentity() return undefined for the audience. The dialog-sent
    // identity must flow onto the thread regardless, so the diplomat never opens with a
    // missing audience civ (the production throw).
    function mockLiveContext() {
      vi.spyOn(contextRegistry, 'get').mockReturnValue(
        makeMockContext({
          baseParameters: { turn: 5, gameID: 'g', playerID: 3, gameStates: { 5: { options: {}, players: {} } } },
        }) as any,
      );
      mockDiplomatAgent();
    }

    it('stores the dialog-sent target and initiator identities on a diplomacy thread', async () => {
      const mcp = installMockMcpClient();
      mcp.respondWith('read-transcript', structuredResult({ messages: [] }));
      mockLiveContext();

      const res = await request(app).post('/api/agents/chat').send({
        mode: 'diplomacy',
        contextId: 'g-player-3',
        callerPlayerID: 1,
        targetPlayerID: 3,
        targetIdentity: { name: 'Germany', leader: 'Bismarck' },
        callerIdentity: { name: 'Rome', leader: 'Caesar' },
      });

      expect(res.status).toBe(200);
      // orderPair(1, 3): player1 is the initiator/audience seat, player2 the voiced target.
      // With the empty (FOW) players map neither civ could be re-resolved server-side, so both
      // must come from the dialog — otherwise the title/self-identity falls back to a bare seat.
      expect(res.body.player1Identity).toEqual({ name: 'Rome', leader: 'Caesar' });
      expect(res.body.player2Identity).toEqual({ name: 'Germany', leader: 'Bismarck' });
      expect(res.body.audienceCiv).toBe('Caesar of Rome');
      expect(res.body.voicedCiv).toBe('Bismarck of Germany');
    });

    it('stores the dialog-sent observer identity on an ordinary chat', async () => {
      mockLiveContext();

      const res = await request(app).post('/api/agents/chat').send({
        agentName: 'diplomat',
        contextId: 'g-player-3',
        callerPlayerID: -1,
        callerRole: 'Observer',
        callerIdentity: { name: 'an observer', leader: '' },
      });

      expect(res.status).toBe(200);
      // orderPair(3, -1): player1 is the observer/audience seat.
      expect(res.body.player1Identity).toEqual({ name: 'an observer', leader: '' });
      expect(res.body.audienceCiv).toBe('an observer');
    });
  });

  describe('POST /api/agents/chat - diplomacy reopen', () => {
    it('should reuse the pair thread while reversing direction and replacing its voice', async () => {
      const gameID = 'stage2-reopen';
      const mcp = installMockMcpClient();
      let transcript: unknown[] = [];
      mcp.onTool('read-transcript', () => structuredResult({ messages: transcript }));

      const contexts = new Map([
        [`${gameID}-player-1`, makeMockContext({
          baseParameters: { turn: 12, gameID, playerID: 1, gameStates: { 12: { options: {}, players: {} } } },
        })],
        [`${gameID}-player-3`, makeMockContext({
          baseParameters: { turn: 12, gameID, playerID: 3, gameStates: { 12: { options: {}, players: {} } } },
        })],
      ]);
      vi.spyOn(contextRegistry, 'get').mockImplementation((id: string) => contexts.get(id) as any);
      vi.spyOn(agentRegistry, 'get').mockImplementation((name: string) => (
        name === 'diplomat' || name === 'spokesperson' ? agentStub(name) : undefined
      ));

      const first = await request(app).post('/api/agents/chat').send({
        mode: 'diplomacy',
        contextId: `${gameID}-player-3`,
        callerPlayerID: 1,
        callerRole: 'Roman ruler',
        callerIdentity: { name: 'Rome', leader: 'Caesar' },
        targetPlayerID: 3,
        targetIdentity: { name: 'Maya', leader: 'Pacal' },
        agentName: 'diplomat',
      });
      expect(first.status).toBe(200);
      expect(first.body).toMatchObject({
        id: `dipl:${gameID}:1:3`,
        agent: 3,
        contextId: `${gameID}-player-3`,
        player1Role: 'Roman ruler',
        player2Role: 'diplomat',
        title: 'Caesar of Rome ↔ Pacal of Maya',
      });

      transcript = [transcriptRow({
        ID: 41,
        Player1Role: 'Roman ruler',
        SpeakerID: 3,
        Content: 'An earlier answer.',
        Turn: 12,
      })];
      const reopened = await request(app).post('/api/agents/chat').send({
        mode: 'diplomacy',
        contextId: `${gameID}-player-1`,
        callerPlayerID: 3,
        callerRole: 'Mayan ruler',
        callerIdentity: { name: 'Maya', leader: 'Pacal' },
        targetPlayerID: 1,
        targetIdentity: { name: 'Rome', leader: 'Caesar' },
        agentName: 'spokesperson',
      });

      expect(reopened.status).toBe(200);
      expect(reopened.body).toMatchObject({
        id: first.body.id,
        agent: 1,
        contextId: `${gameID}-player-1`,
        player1ID: 1,
        player1Role: 'spokesperson',
        player1Identity: { name: 'Rome', leader: 'Caesar' },
        player2ID: 3,
        player2Role: 'Mayan ruler',
        player2Identity: { name: 'Maya', leader: 'Pacal' },
        title: 'Pacal of Maya ↔ Caesar of Rome',
        voicedID: 1,
        voicedCiv: 'Caesar of Rome',
        audienceCiv: 'Pacal of Maya',
        pastMessageID: 41,
      });
      expect(reopened.body.metadata.createdAt).toBe(first.body.metadata.createdAt);
      expect(mcp.calls('read-transcript')).toHaveLength(2);

      const deleted = await request(app).delete(`/api/agents/chat/${first.body.id}`);
      expect(deleted.status).toBe(200);
    });
  });

  describe('POST /api/agents/chat - database-backed ordinary chat', () => {
    /** Send one database-backed ordinary-chat request. */
    async function postDatabaseChat(databasePath: string) {
      return request(app).post('/api/agents/chat').send({
        agentName: 'talkative-telepathist',
        databasePath,
        callerRole: 'Observer',
        callerIdentity: { name: 'an observer', leader: '' },
      });
    }

    /** Open an ordinary telepathist chat without touching a real database. */
    async function openDatabaseChat() {
      const databasePath = 'C:\\telemetry\\stage2-database-player-6.db';
      const close = vi.fn(async () => {});
      const parameters = {
        playerID: 6,
        gameID: 'stage2-database',
        turn: 42,
        databasePath,
        db: {},
        telepathistDb: {},
        civilizationName: 'Maya',
        leaderName: 'Pacal',
        availableTurns: [42],
        close,
      };

      vi.spyOn(fs, 'access').mockResolvedValue(undefined);
      vi.spyOn(getTestSpanExporter(), 'createContext').mockResolvedValue(undefined);
      telepathistMocks.createParameters.mockResolvedValue(parameters);
      vi.spyOn(agentRegistry, 'get').mockReturnValue({
        name: 'talkative-telepathist',
        description: 'Post-game analyst',
        tags: [],
      } as any);

      const response = await postDatabaseChat(databasePath);

      expect(response.status).toBe(200);
      return { response, databasePath, parameters };
    }

    /** Delete a test database chat while making shutdown unregister the context like production. */
    async function deleteDatabaseChat(chatId: string, contextId: string) {
      const context = contextRegistry.get(contextId)!;
      const shutdown = vi.spyOn(context, 'shutdown').mockImplementation(async () => {
        contextRegistry.unregister(context.id);
      });
      const response = await request(app).delete(`/api/agents/chat/${chatId}`);
      return { response, shutdown };
    }

    it('should initialize the telepathist context and preserve its database identity', async () => {
      const { response, databasePath, parameters } = await openDatabaseChat();

      expect(fs.access).toHaveBeenCalledWith(databasePath);
      expect(telepathistMocks.createParameters).toHaveBeenCalledWith(
        databasePath,
        expect.objectContaining({ gameID: 'stage2-database', playerID: 6 }),
      );
      expect(response.body).toMatchObject({
        agent: 6,
        gameID: 'stage2-database',
        contextId: `stage2-database-telepath_${response.body.id.replaceAll('-', '')}-6`,
        contextType: 'database',
        databasePath,
        diplomacy: false,
        player1ID: -1,
        player1Role: 'Observer',
        player1Identity: { name: 'an observer', leader: '' },
        player2ID: 6,
        player2Role: 'talkative-telepathist',
        player2Identity: { name: 'Maya', leader: 'Pacal' },
        voicedCiv: 'Pacal of Maya',
        audienceCiv: 'an observer',
      });
      expect(contextRegistry.get(response.body.contextId)?.getBaseParameters()).toBe(parameters);

      await deleteDatabaseChat(response.body.id, response.body.contextId);
    });

    it('should shut down and remove a database-backed chat when deleted', async () => {
      const { response: opened } = await openDatabaseChat();
      const { response: deleted, shutdown } = await deleteDatabaseChat(opened.body.id, opened.body.contextId);

      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({ success: true });
      expect(shutdown).toHaveBeenCalledTimes(1);
      expect(contextRegistry.get(opened.body.contextId)).toBeUndefined();

      const missing = await request(app).get(`/api/agents/chat/${opened.body.id}`);
      expect(missing.status).toBe(404);
    });

    it('should isolate contexts for two chats over the same database', async () => {
      const databasePath = 'C:\\telemetry\\stage2-isolated-player-6.db';
      vi.spyOn(fs, 'access').mockResolvedValue(undefined);
      vi.spyOn(getTestSpanExporter(), 'createContext').mockResolvedValue(undefined);
      telepathistMocks.createParameters.mockImplementation(async () => ({
        playerID: 6,
        gameID: 'stage2-isolated',
        turn: 42,
        databasePath,
        db: {},
        telepathistDb: {},
        civilizationName: 'Maya',
        leaderName: 'Pacal',
        availableTurns: [42],
        close: vi.fn(async () => {}),
      }));
      vi.spyOn(agentRegistry, 'get').mockReturnValue({
        name: 'talkative-telepathist',
        description: 'Post-game analyst',
        tags: [],
      } as any);

      const first = await postDatabaseChat(databasePath);
      const second = await postDatabaseChat(databasePath);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(first.body.contextId).not.toBe(second.body.contextId);
      expect(parseContextIdentifier(first.body.contextId)).toEqual({
        gameID: 'stage2-isolated',
        playerID: 6,
      });
      expect(parseContextIdentifier(second.body.contextId)).toEqual({
        gameID: 'stage2-isolated',
        playerID: 6,
      });
      expect(contextRegistry.get(first.body.contextId)).toBeDefined();
      expect(contextRegistry.get(second.body.contextId)).toBeDefined();

      await deleteDatabaseChat(first.body.id, first.body.contextId);
      expect(contextRegistry.get(first.body.contextId)).toBeUndefined();
      expect(contextRegistry.get(second.body.contextId)).toBeDefined();

      await deleteDatabaseChat(second.body.id, second.body.contextId);
      expect(contextRegistry.get(second.body.contextId)).toBeUndefined();
    });
  });

  describe('endpoints on unknown threads', () => {
    // Propose/counter are no longer typed routes — they commit through POST /api/agents/message with a
    // `deal` body (the streaming chat path), covered in the diplomacy block below.
    it.each([
      ['DELETE chat', () => request(app).delete('/api/agents/chat/missing')],
      ['close', () => request(app).post('/api/agents/chat/missing/close').send({})],
      ['deal/inspect', () => request(app).post('/api/agents/chat/missing/deal/inspect').send({})],
      ['deal/reject', () => request(app).post('/api/agents/chat/missing/deal/reject').send({ proposalMessageID: 1 })],
      ['deal/accept', () => request(app).post('/api/agents/chat/missing/deal/accept').send({ proposalMessageID: 1 })],
      ['GET deals', () => request(app).get('/api/agents/chat/missing/deals')],
    ] as Array<[string, () => Promise<any>]>)('%s returns 404 on an unknown thread', async (_label, call) => {
      const res = await call();
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/agents/chat/:chatId/deal/accept', () => {
    /** Open a diplomacy thread backed by the supplied transcript. */
    async function openDiplomacyThread(transcript: unknown[], execute = vi.fn()) {
      const mcp = installMockMcpClient();
      mcp.respondWith('read-transcript', structuredResult({ messages: transcript }));
      const ctx = makeMockContext({
        baseParameters: {
          turn: 5,
          gameID: 'g',
          playerID: 3,
          gameStates: { 5: { options: {}, players: {} } },
        },
        execute,
      });
      vi.spyOn(contextRegistry, 'get').mockReturnValue(ctx as any);
      mockDiplomatAgent();

      const response = await request(app).post('/api/agents/chat').send({
        mode: 'diplomacy',
        contextId: 'g-player-3',
        callerPlayerID: 1,
        targetPlayerID: 3,
      });
      expect(response.status).toBe(200);
      return { mcp, ctx };
    }

    it('rejects an ID that is not the chat current open proposal', async () => {
      const transcript = [transcriptRow({
        ID: 7,
        SpeakerID: 3,
        MessageType: 'deal-proposal',
        Content: 'Offer',
        Payload: { Deal: { version: 1, items: [], promises: [] } },
        Turn: 5,
      })];
      const { mcp } = await openDiplomacyThread(transcript);

      const response = await request(app)
        .post('/api/agents/chat/dipl:g:1:3/deal/accept')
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
      const { mcp } = await openDiplomacyThread(transcript);
      mcp.respondWith('enact-agent-deal', structuredResult({
        ProposalMessageID: 8,
        AcceptMessageID: 9,
        EnactedMessageID: 10,
        AlreadyEnacted: false,
        Enacted: false,
        Turn: 5,
      }));

      const response = await request(app)
        .post('/api/agents/chat/dipl:g:1:3/deal/accept')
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

    /** Open the pair over a live context reporting `liveTurn`; pass `null` for "the game has no turn". */
    async function openThread(transcript: unknown[] = [], liveTurn: number | null = 5) {
      const turn = liveTurn ?? undefined;
      const mcp = installMockMcpClient();
      mcp.respondWith('read-transcript', structuredResult({ messages: transcript }));
      const ctx = makeMockContext({
        session: { getTurn: () => turn },
        baseParameters: {
          // Seeded the way production does, to prove the guard never falls back to it.
          turn: turn ?? -1, gameID: 'g', playerID: 3,
          gameStates: { [turn ?? 5]: { options: {}, players: {} } },
        },
      });
      vi.spyOn(contextRegistry, 'get').mockReturnValue(ctx as any);
      mockDiplomatAgent();
      const opened = await request(app).post('/api/agents/chat').send({
        mode: 'diplomacy', contextId: 'g-player-3', callerPlayerID: 1, targetPlayerID: 3,
      });
      expect(opened.status).toBe(200);
      return { mcp, chatId: opened.body.id as string };
    }

    const post = (chatId: string, action: 'accept' | 'reject', body: object) =>
      request(app).post(`/api/agents/chat/${chatId}/deal/${action}`).send(body);

    it('maps a proposal conflict raised AFTER the accept precheck to 409, not 502', async () => {
      // The proposal was open when the precheck read it and answered by the time the enactment ran.
      // The structured conflict keeps this a lost race, not an infrastructure failure — and there is
      // no catch-time re-probe, so the transcript is read exactly once.
      const { mcp, chatId } = await openThread([openProposal]);
      mcp.respondWith('enact-agent-deal', structuredResult({
        ProposalMessageID: 8,
        Conflict: { Reason: 'answered', Message: 'Proposal message 8 is not open; it was answered by deal-reject' },
      }));

      const res = await post(chatId, 'accept', { proposalMessageID: 8 });

      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/not open/i);
      // Two reads total: the thread open's hydration and the accept precheck. The route's old
      // catch-time re-probe would have made a third — and could have reported a stale verdict.
      expect(mcp.calls('read-transcript')).toHaveLength(2);
    });

    it('maps a genuine enactment failure to 502', async () => {
      const { mcp, chatId } = await openThread([openProposal]);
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
      const { mcp, chatId } = await openThread([openProposal, closeRow(5)], null);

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
      const { mcp, chatId } = await openThread([openProposal]);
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

    it('maps an already-closed conversation to 409 and an unavailable turn to 503 on close', async () => {
      const closedThisTurn = await openThread([closeRow(5)]);
      const closed = await request(app).post(`/api/agents/chat/${closedThisTurn.chatId}/close`).send({});
      expect(closed.status).toBe(409);
      expect(closed.body.error).toMatch(/already closed this turn/i);

      const noTurn = await openThread([], null);
      const unavailable = await request(app).post(`/api/agents/chat/${noTurn.chatId}/close`).send({});
      expect(unavailable.status).toBe(503);
    });

    it('keeps the close failure class at 500 when the store refuses the write', async () => {
      const { mcp, chatId } = await openThread([]);
      mcp.failWith('append-message', 'store down');

      const res = await request(app).post(`/api/agents/chat/${chatId}/close`).send({});

      expect(res.status).toBe(500);
      expect(res.body.error).toBe('Failed to close conversation');
    });
  });

  describe('the public Web SSE payload', () => {
    it('omits the internal `rows` contract while keeping `deal` and `deals` unchanged', async () => {
      // `connected.rows` / `done.rows` / `error.rows` are for the in-game panel. The Web adapter must
      // strip them, so the public event contract stays byte-for-byte what the browser client parses.
      const mcp = installMockMcpClient();
      mcp.respondWith('read-transcript', structuredResult({ messages: [] }));
      mcp.respondWith('inspect-deal', structuredResult({ items: [], promises: [], tradableRange: {} }));
      const ctx = makeMockContext({
        session: { getTurn: () => 5 },
        baseParameters: { turn: 5, gameID: 'g', playerID: 3, gameStates: { 5: { options: {}, players: {} } } },
        execute: vi.fn(async (_n: string, input: any) => {
          await recordDiplomatReply(input, 'Noted.');
          return input;
        }),
      });
      vi.spyOn(contextRegistry, 'get').mockReturnValue(ctx as any);
      mockDiplomatAgent();
      const opened = await request(app).post('/api/agents/chat').send({
        mode: 'diplomacy', contextId: 'g-player-3', callerPlayerID: 1, targetPlayerID: 3,
      });
      echoAppends(mcp, 60);

      const res = await request(app).post('/api/agents/message').send({
        kind: 'deal',
        chatId: opened.body.id,
        deal: { version: 1, items: [{ fromPlayerID: 1, toPlayerID: 3, itemType: 'GOLD', amount: 50 }], promises: [] },
      });

      expect(res.status).toBe(200);
      expect(res.text).not.toContain('"rows"');
      const connected = JSON.parse(res.text.match(/event: connected\ndata: (.*)\n/)![1]!);
      expect(Object.keys(connected).sort()).toEqual(['deal', 'sessionId']);
      expect(connected.deal.ID).toBe(60);
      const done = JSON.parse(res.text.match(/event: done\ndata: (.*)\n/)![1]!);
      expect(Object.keys(done).sort()).toEqual(['deals', 'messageCount', 'sessionId']);
      expect(done.deals).toEqual([]);
    });
  });
});
