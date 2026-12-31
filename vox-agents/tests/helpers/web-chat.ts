import { expect, vi } from 'vitest';
import request from 'supertest';
import type { Server } from 'node:http';
import { type installMockMcpClient, structuredResult } from './mock-mcp-client.js';
import { transcriptRow } from './diplomacy-fixtures.js';
import type { TranscriptMessage } from '../../src/diplomacy/transcript/transcript-utils.js';
import type { EnvoyThread } from '../../src/types/index.js';
import { agentRegistry } from '../../src/agents/runtime/agent-registry.js';
import { contextRegistry } from '../../src/agents/runtime/context-registry.js';
import { appendTranscriptMessageRow } from '../../src/diplomacy/transcript/transcript.js';
import { sendMessageToolName } from '../../src/diplomacy/constants.js';
import { chatThreadStore } from '../../src/web/chat/store.js';

/**
 * A registry entry for a voice the diplomacy gate accepts: `speaksOnlyViaSendMessage` is the archival
 * contract the chat factory admits on, so every stub that opens a diplomacy (or live) chat needs it.
 */
export const agentStub = (name: string) => ({ name, description: name, tags: [], speaksOnlyViaSendMessage: true } as any);
const diplomatAgent = agentStub('diplomat');
/** Point `agentRegistry.get` at that voice for the rest of the test. */
export const mockDiplomatAgent = () => vi.spyOn(agentRegistry, 'get').mockReturnValue(diplomatAgent);

/** Archive a spoken tool result, then leave the raw model output for terminal cleanup. */
export async function recordDiplomatReply(thread: EnvoyThread, text: string): Promise<void> {
  const row = await appendTranscriptMessageRow(thread, thread.agent, text);
  thread.messages.push({
    message: {
      role: 'assistant',
      content: [{
        type: 'tool-call', toolCallId: `send-${row.ID}`, toolName: sendMessageToolName, input: { Message: text },
      }] as never,
    },
    metadata: { datetime: new Date(), turn: 5 },
  });
}

/** Model the base and active run parameters and expose cancellation at both scopes. */
export function makeMockContext(opts: {
  baseParameters?: any;
  session?: { getTurn: () => number | undefined };
  execute?: (...args: any[]) => any;
  callTool?: (name: string, args: Record<string, unknown>, parameters: any) => unknown;
} = {}) {
  let base = opts.baseParameters;
  let current = base;
  const runHandles: { signal: AbortSignal; abort: ReturnType<typeof vi.fn> }[] = [];
  let currentHandle: typeof runHandles[number] | undefined;
  const ctx: any = {
    id: 'g-player-3',
    session: opts.session && { ...opts.session, acceptReportTimeline: () => true },
    execute: opts.execute ?? vi.fn(),
    abort: vi.fn(),
    abortStaleReportRuns: vi.fn(),
    currentSignal: () => currentHandle!.signal,
    callTool: vi.fn(async (name, args, parameters) => {
      if (opts.callTool) return opts.callTool(name, args, parameters);
      const turn = opts.session?.getTurn() ?? base.turn;
      const picture = base.gameStates?.[turn] ?? {};
      switch (name) {
        case 'get-report-context': return { GameID: base.gameID, Timeline: 'test-timeline', CheckpointID: turn * 1_000_000 + 42, EventID: turn * 1_000_000 + 42 };
        case 'get-game-settings': return { YouAre: { PlayerID: base.playerID, Name: 'Germany', Leader: 'Bismarck' } };
        case 'get-players': return { ...picture.players, _Turn: turn };
        case 'get-cities': return { ...picture.cities, _Turn: turn };
        case 'get-options': return { ...picture.options, _Turn: turn };
        case 'get-military-report': return { ...picture.military, _Turn: turn };
        case 'get-victory-progress': return { ...picture.victory, _Turn: turn };
        case 'get-events': return picture.events ?? {};
        default: return {};
      }
    }),
    getBaseParameters: () => base,
    setBaseParameters: (p: any) => { base = p; current = p; },
    get currentParameters() { return current; },
    runHandles,
    async withRun(options: any, cb: any) {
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
      const prevHandle = currentHandle;
      current = composed;
      currentHandle = handle;
      try {
        return await cb(handle);
      } finally {
        current = prev;
        currentHandle = prevHandle;
      }
    },
  };
  return ctx;
}

/**
 * Echo the committed row at the transcript boundary. Refuse the given message type when
 * a test needs a failed write.
 */
export function echoAppends(mcp: ReturnType<typeof installMockMcpClient>, startID: number, failOn?: string): void {
  let nextID = startID;
  mcp.onTool('append-message', (args) => {
    if (args.MessageType === failOn) throw new Error(`store refused the ${failOn}`);
    return structuredResult(transcriptRow({
      ID: nextID++,
      SpeakerID: args.SpeakerID as number,
      MessageType: args.MessageType as TranscriptMessage['MessageType'],
      Content: args.Content as string,
      Payload: (args.Payload ?? {}) as Record<string, any>,
      Turn: 5,
    }));
  });
}

/** Make `reject-agent-deal` behave like the transactional action: commit and echo the deal-reject row. */
export function echoRejections(mcp: ReturnType<typeof installMockMcpClient>, startID: number): void {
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

/** Open a diplomacy chat for caller 1 and target 3 with the supplied live turn and transcript. */
export async function openDiplomacyChat(
  server: Server,
  mcp: ReturnType<typeof installMockMcpClient>,
  { transcript = [], liveTurn, execute }: {
    transcript?: unknown[];
    liveTurn?: number;
    execute?: (...args: any[]) => Promise<unknown>;
  },
) {
  mcp.respondWith('read-transcript', structuredResult({ messages: transcript }));
  const ctx = makeMockContext({
    session: { getTurn: () => liveTurn },
    // An unknown session turn must not fall back to the base turn.
    baseParameters: {
      turn: liveTurn ?? -1,
      gameID: 'g',
      playerID: 3,
      gameStates: { [liveTurn ?? 5]: { options: {}, players: {} } },
    },
    execute: execute ?? vi.fn(async (_name: string, thread: EnvoyThread) => thread),
  });
  vi.spyOn(contextRegistry, 'get').mockReturnValue(ctx);
  mockDiplomatAgent();
  const opened = await request(server).post('/api/agents/chat').send({
    mode: 'diplomacy', contextId: 'g-player-3', callerPlayerID: 1, targetPlayerID: 3,
  });
  expect(opened.status).toBe(200);
  return { ctx, chatId: opened.body.id as string };
}

/** Empty the shared cache while context shutdown stubs are still installed. */
export async function clearChatThreads(): Promise<void> {
  for (const thread of chatThreadStore.list()) {
    await chatThreadStore.delete(thread.id);
  }
}
