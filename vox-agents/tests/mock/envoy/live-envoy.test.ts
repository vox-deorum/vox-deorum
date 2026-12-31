/**
 * Tests for the LiveEnvoy base behavior — exercised through the concrete Spokesperson
 * agent resolved from the registry (the canonical load entry, avoiding the circular-import
 * hazard of importing the abstract module directly). LiveEnvoy's lifecycle hooks are public
 * or protected; we reach them through a loosely-typed handle (as in diplomat-prompts.test.ts).
 *
 * Covered: getInitialMessages (shared game context, hint placement, file-mode records directions),
 * getRunTools (full tool list, plus bash with files on), and getExtraTools (exposes get-briefing).
 */

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { agentRegistry } from '../../../src/agents/runtime/agent-registry.js';
import type { EnvoyThread, MessageWithMetadata } from '../../../src/types/index.js';
import { speakerLabel } from '../../../src/diplomacy/transcript/transcript-utils.js';
import { buildGameContextMessages } from '../../../src/strategist/strategy-parameters.js';
import { recordsDirections } from '../../../src/knowledge/directions.js';
import { createFakeVoxContext } from '../../helpers/fake-vox-context.js';
import { cacheBreakpoint, countCacheBreakpoints, MAX_CACHE_BREAKPOINTS } from '../../../src/agents/models/cache-breakpoint.js';
import { bashToolName } from '../../../src/agents/tools/tool-names.js';
import { enableFileMode, openTempRecords, recordableState, recordParameters, type TempRecords } from '../knowledge/directions-fixtures.js';

const spokesperson = agentRegistry.get('spokesperson') as any;

/** Germany(3) ↔ leader(1) thread; the agent voices seat 3. */
function thread(partial: Partial<EnvoyThread> = {}): EnvoyThread {
  return {
    id: 'dipl:g:1:3',
    agent: 3,
    gameID: 'g',
    player1ID: 1,
    player2ID: 3,
    player1Role: 'the leader',
    player2Role: 'spokesperson',
    player1Identity: { name: 'Rome', leader: 'Caesar' },
    player2Identity: { name: 'Germany', leader: 'Bismarck' },
    contextType: 'live',
    contextId: 'g-player-3',
    messages: [],
    ...partial,
  };
}

/** A normal text message from the audience. */
function textMessage(content: string): MessageWithMetadata {
  return { message: { role: 'user', content }, metadata: { datetime: new Date(0), turn: 5 } };
}

/** Supply a recorded state at turn 5 unless the test overrides it. */
function liveParams(overrides: Record<string, unknown> = {}) {
  return {
    playerID: 3,
    turn: 5,
    metadata: { YouAre: { Name: 'Germany', Leader: 'Bismarck', PlayerID: 3 } },
    gameStates: {
      5: {
        turn: 5,
        reports: {},
        players: { '1': { Civilization: 'France', Leader: 'Napoleon' } },
        options: {},
      },
    },
    ...overrides,
  };
}

describe('LiveEnvoy.getInitialMessages', () => {
  it('keeps the spokesperson hint ahead of the game state and chat', async () => {
    const params = liveParams();
    const input = thread({ messages: [textMessage('What are your intentions?')] });
    const ctx = createFakeVoxContext().asContext();

    const messages = await spokesperson.getInitialMessages(params, input, ctx);

    // The shared game context message is the same one buildGameContextMessages produces.
    const expectedContext = buildGameContextMessages(params as any)[0];
    expect(messages[0]).toEqual(expectedContext);

    expect(messages.map((m: any) => m.role)).toEqual(['system', 'system', 'user', 'user']);
    expect(messages[1].content).toContain(spokesperson.getHint(params, input));
    expect(messages[1].content).toContain(spokesperson.getDefaultAddon(params, input));
    expect(messages.at(-1).content).toContain('What are your intentions?');
  });
});

describe('LiveEnvoy.getInitialMessages past/ongoing split (cache-aware record)', () => {
  /** A hydrated row carrying a durable store id. */
  function hydrated(id: number, role: 'user' | 'assistant', content: string, turn: number): MessageWithMetadata {
    return { message: { role, content } as any, metadata: { datetime: new Date(0), turn, id } };
  }

  it('compiles rows at or before the open mark into one labeled block and keeps later rows native', async () => {
    const params = liveParams();
    const input = thread({
      pastMessageID: 2,
      messages: [
        hydrated(1, 'user', 'What are your borders?', 3),
        hydrated(2, 'assistant', 'They are settled.', 3),
        hydrated(4, 'user', 'Let us talk again.', 5),
        { message: { role: 'assistant', content: 'Gladly.' }, metadata: { datetime: new Date(0), turn: 5 } },
      ],
    });
    const ctx = createFakeVoxContext().asContext();

    const messages = await spokesperson.getInitialMessages(params, input, ctx);

    // ONE stable user message compiles the settled past: turn-aware, speaker-aware, breakpointed.
    const past = messages.find((m: any) => typeof m.content === 'string' && m.content.startsWith('The conversation so far'));
    expect(past).toBeDefined();
    expect(past.role).toBe('user');
    expect(past.content).toContain('# Turn 3');
    expect(past.content).toContain('> Rome, the leader (the counterpart): What are your borders?');
    expect(past.content).toContain('> Germany, the spokesperson (me): They are settled.');
    expect(past.content).not.toContain('Let us talk again.');
    expect(past.providerOptions?.anthropic?.cacheControl).toEqual(cacheBreakpoint.anthropic.cacheControl);

    // Rows after the mark render as native messages with [Turn N] speaker labels.
    const ongoing = messages.filter((m: any) => typeof m.content === 'string' && m.content.startsWith('[Turn'));
    expect(ongoing.map((m: any) => m.content)).toEqual([
      '[Turn 5] Rome, the leader: Let us talk again.',
      '[Turn 5] Germany, the spokesperson: Gladly.',
    ]);
    // The last static breakpoint rides the LAST ongoing message only.
    expect(ongoing[1].providerOptions?.anthropic?.cacheControl).toEqual(cacheBreakpoint.anthropic.cacheControl);
    expect(ongoing[0].providerOptions?.anthropic?.cacheControl).toBeUndefined();
  });

  it('emits no past block when the thread has no open mark (everything ongoing)', async () => {
    const params = liveParams();
    const input = thread({ messages: [textMessage('hello there')] });
    const ctx = createFakeVoxContext().asContext();

    const messages = await spokesperson.getInitialMessages(params, input, ctx);
    expect(messages.some((m: any) => typeof m.content === 'string' && m.content.startsWith('The conversation so far'))).toBe(false);
    const joined = messages.map((m: any) => (typeof m.content === 'string' ? m.content : '')).join('\n');
    expect(joined).toContain('[Turn 5] Rome, the leader: hello there');
  });
});

describe('LiveEnvoy.getInitialMessages file mode', () => {
  let temp: TempRecords;

  beforeEach(() => {
    temp = openTempRecords();
    temp.records.recordTurn(recordParameters(), recordableState(4));
  });
  afterEach(() => temp.dispose());

  it('keeps the diplomat hint and notes before chat and an open deal without a recorded state', async () => {
    temp.store.commit({ kind: 'notes', turn: 5, author: 'diplomat', changes: [
      { path: 'game/trade.md', type: 'file', content: 'Trade plans' },
    ] });
    const ctx = enableFileMode(createFakeVoxContext(), temp.store, undefined, { game: 'read' }).asContext();
    const diplomat = agentRegistry.get('diplomat') as any;
    const params = liveParams({ gameStates: {}, liveTurn: 6 });
    const input = thread({ messages: [textMessage('Trade?')] });
    const turn = vi.spyOn(diplomat, 'readTurnContext').mockResolvedValue({
      deal: { text: 'Trade proposal', openProposalID: 7 },
    });
    try {
      const messages = await diplomat.getInitialMessages(params, input, ctx);
      expect(messages.map((m: any) => m.role)).toEqual(['system', 'system', 'system', 'system', 'user', 'user']);
      expect(messages[2].content).toContain(diplomat.getHint(params, input));
      expect(messages[3].content).toContain('game/trade.md');
      expect(messages[4].content).toContain('Trade?');
      expect(messages[5].content).toBe('Trade proposal');
    } finally {
      turn.mockRestore();
    }
  });

  /** A thread with one settled past row (store id 1) and one ongoing question. */
  function chat(): EnvoyThread {
    return thread({
      pastMessageID: 1,
      messages: [
        { message: { role: 'user', content: 'What are your borders?' } as any, metadata: { datetime: new Date(0), turn: 3, id: 1 } },
        textMessage('And the river along them?'),
      ],
    });
  }

  /**
   * The same envoy's messages built inline and in file mode over the temp records store, with the
   * directions text the file-mode build should carry. Each build gets its own parameters and thread.
   */
  async function both(): Promise<{ plain: any[]; messages: any[]; directions: string }> {
    const plain = await spokesperson.getInitialMessages(liveParams(), chat(), createFakeVoxContext().asContext());

    const fake = enableFileMode(createFakeVoxContext(), temp.store);
    const parameters = liveParams();
    const messages = await spokesperson.getInitialMessages(parameters, chat(), fake.asContext());
    return { plain, messages, directions: recordsDirections(fake.asContext()) };
  }

  it('adds the directions once, as the first system message ahead of the game context', async () => {
    const { plain, messages, directions } = await both();
    const contextMessages = buildGameContextMessages(liveParams() as any);

    expect(messages.filter((m: any) => m.content === directions)).toHaveLength(1);
    expect(messages[0]).toEqual({ role: 'system', content: directions, providerOptions: cacheBreakpoint });
    expect(messages.slice(1)).toEqual(plain);
    expect(messages[1]).toEqual(contextMessages[0]);
    expect(messages.map(m => m.role)).toEqual(['system', 'system', 'system', 'user', 'user', 'user']);
    // The directions carry a breakpoint of their own, and the request stays within the ceiling.
    expect(countCacheBreakpoints(messages)).toBe(countCacheBreakpoints(plain) + 1);
    expect(countCacheBreakpoints(messages)).toBeLessThanOrEqual(MAX_CACHE_BREAKPOINTS);
  });

  it('adds no directions when files are off', async () => {
    const { plain, messages, directions } = await both();

    expect(plain).toHaveLength(messages.length - 1);
    expect(plain.some((m: any) => m.content === directions)).toBe(false);
    expect(countCacheBreakpoints(plain)).toBe(countCacheBreakpoints(messages) - 1);
  });
});

describe('speakerLabel', () => {
  it('labels civ + role, falls back to civ alone, then to the observer', () => {
    const t = thread();
    expect(speakerLabel(t, 3)).toBe('Germany, the spokesperson');
    expect(speakerLabel(t, 1)).toBe('Rome, the leader'); // role already phrased with "the"
    const bare = thread({ player1Role: undefined });
    expect(speakerLabel(bare, 1)).toBe('Rome');
    // The portal's role suggestions carry their own article.
    expect(speakerLabel(thread({ player1Role: 'a spy' }), 1)).toBe('Rome, a spy');
    // Audience seat with no civ identity: the human caller, labelled like the audience description.
    const anon = thread({ player1Identity: undefined, player1Role: undefined });
    expect(speakerLabel(anon, 1)).toBe('Observer');
    // The voiced seat is a civ by construction, so a gap there stays a bare seat number.
    const voiceless = thread({ player2Identity: undefined, player2Role: undefined });
    expect(speakerLabel(voiceless, 3)).toBe('Player 3');
  });
});

describe('LiveEnvoy.getRunTools', () => {
  it('declares the full tool list', async () => {
    const params = liveParams();
    const input = thread({ messages: [textMessage('hello')] });
    const ctx = createFakeVoxContext().asContext();

    expect(await spokesperson.getRunTools(params, input, ctx)).toEqual(spokesperson.getActiveTools(params));
  });

  it('adds bash to the full tool list when files are on', async () => {
    const params = liveParams();
    const fake = createFakeVoxContext();
    fake.tools[bashToolName] = {} as any;
    const ctx = fake.asContext();

    expect(await spokesperson.getRunTools(params, thread({ messages: [textMessage('hello')] }), ctx))
      .toEqual([...spokesperson.getActiveTools(params), bashToolName]);
  });
});

describe('LiveEnvoy prompt-cache reuse between runs at the same turn', () => {
  // A committed (hydrated) row carrying a durable store id — the settled past.
  const stored = (id: number, role: 'user' | 'assistant', content: string, turn = 5): MessageWithMetadata =>
    ({ message: { role, content } as any, metadata: { datetime: new Date(0), turn, id } });
  // A live-pushed row (no store id yet): the counterpart's incoming question, last ongoing row of a run.
  const incoming = (content: string): MessageWithMetadata =>
    ({ message: { role: 'user', content }, metadata: { datetime: new Date(0), turn: 5 } });
  // A committed reply row appended after a run (optionally carrying the run's memory-only native trace).
  const reply = (content: string, trace?: unknown[]): MessageWithMetadata =>
    ({ message: { role: 'assistant', content }, metadata: { datetime: new Date(0), turn: 5, ...(trace ? { trace: trace as any } : {}) } });

  const R1_INCOMING = 'What is your view on the pact?';
  const BOUNDARY = `[Turn 5] Rome, the leader: ${R1_INCOMING}`; // R1's last committed row, rendered
  const bpOf = (m: any) => m?.providerOptions?.anthropic?.cacheControl;
  const byContent = (msgs: any[], content: string) => msgs.find((m: any) => m.content === content);

  /** A thread at turn 5 with a settled past (ids ≤ mark) and the counterpart's incoming question. */
  const openThread = () => thread({
    pastMessageID: 2,
    messages: [
      stored(1, 'user', 'What are your borders?', 3),
      stored(2, 'assistant', 'They are settled.', 3),
      incoming(R1_INCOMING),
    ],
  });

  it("reuses the whole record up to the previous run's last committed row (single-step)", async () => {
    const params = liveParams();
    const ctx = createFakeVoxContext().asContext();
    const input = openThread();

    const r1 = await spokesperson.getInitialMessages(params, input, ctx);
    // Commit R1 (single-step): the run collapses to one archived reply appended after the question.
    input.messages.push(reply('We seek a lasting peace.'));
    // R2 at the SAME turn: a new question arrives; every prior row is untouched.
    input.messages.push(incoming('And the border along the river?'));
    const r2 = await spokesperson.getInitialMessages(params, input, ctx);

    // Everything BEFORE R1's last committed row — game context (+its breakpoint), game state, and the
    // compiled past block (+its breakpoint) — is deep-equal, so those cache anchors R1 wrote still hit.
    const b1 = r1.findIndex((m: any) => m.content === BOUNDARY);
    const b2 = r2.findIndex((m: any) => m.content === BOUNDARY);
    expect(r2.slice(0, b2)).toEqual(r1.slice(0, b1));
    // R1's last committed row itself is byte-identical in content — so the cache R1 wrote up to and
    // including it is reusable by R2.
    expect(r2[b2].content).toEqual(r1[b1].content);

    // The moving anchor is simply "the last committed row of THIS run": R1 breakpoints its incoming
    // question, R2 its own new one. Lookup matches by content, so this relocation costs nothing.
    expect(bpOf(byContent(r1, BOUNDARY))).toEqual(cacheBreakpoint.anthropic.cacheControl);
    expect(bpOf(byContent(r2, BOUNDARY))).toBeUndefined();
    expect(bpOf(byContent(r2, '[Turn 5] Rome, the leader: And the border along the river?'))).toEqual(cacheBreakpoint.anthropic.cacheControl);
  });

  it('keeps the prefix stable when the previous run was multi-step (its reply carries reasoning)', async () => {
    const params = liveParams();
    const ctx = createFakeVoxContext().asContext();
    const input = openThread();

    const r1 = await spokesperson.getInitialMessages(params, input, ctx);
    // R1 was a get-briefing → send-message run: the chat-turn commit collapses the tool traffic to one
    // archived reply and retains the full native trajectory on its (memory-only) metadata.
    const trace = [
      { role: 'assistant', content: [
        { type: 'reasoning', text: 'They sound wary.', providerOptions: { anthropic: { signature: 's1' } } },
        { type: 'tool-call', toolName: 'get-briefing', toolCallId: 'b1', input: {} },
      ] },
      { role: 'tool', content: [
        { type: 'tool-result', toolName: 'get-briefing', toolCallId: 'b1', output: { type: 'text', value: 'Military: strong.' } },
      ] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'Offer reassurance.' }] },
    ];
    input.messages.push(reply('We seek a lasting peace.', trace));
    input.messages.push(incoming('And the border along the river?'));
    const r2 = await spokesperson.getInitialMessages(params, input, ctx);

    // The cacheable prefix up to R1's incoming question is byte-identical despite R1 being multi-step:
    // the retained trace sits AFTER the boundary, so it cannot perturb what R1 already cached.
    const b1 = r1.findIndex((m: any) => m.content === BOUNDARY);
    const b2 = r2.findIndex((m: any) => m.content === BOUNDARY);
    expect(r2.slice(0, b2)).toEqual(r1.slice(0, b1));
    expect(r2[b2].content).toEqual(r1[b1].content);

    // The retained trajectory replays verbatim ahead of the collapsed reply: the signed get-briefing
    // reasoning + call, its PAIRED tool-result, then the turn/speaker-prefixed spoken row. Unprefixed
    // and byte-stable, so a later run caches it consistently too.
    const briefingCall = r2.find((m: any) => Array.isArray(m.content) && m.content.some((p: any) => p.type === 'tool-call' && p.toolName === 'get-briefing'));
    expect(briefingCall.role).toBe('assistant');
    expect(briefingCall.content[0].providerOptions).toEqual({ anthropic: { signature: 's1' } });
    expect(JSON.stringify(briefingCall)).not.toContain('[Turn');
    expect(r2.some((m: any) => m.role === 'tool' && Array.isArray(m.content) && m.content.some((p: any) => p.type === 'tool-result' && p.toolCallId === 'b1'))).toBe(true);
    expect(byContent(r2, '[Turn 5] Germany, the spokesperson: We seek a lasting peace.')).toBeDefined();
    // Expected best-effort gap (see convertToModelMessages): a carryOverTrace miss on re-hydration
    // drops the trace and renders this row as plain [text], costing a one-time cache miss we accept.
  });
});

describe('LiveEnvoy.stopCheck (shared completion logic via Spokesperson)', () => {
  const parameters = { turn: 5 } as any;

  /** Minimal AI SDK step shape consumed by Envoy + LiveEnvoy stop checks. */
  function step(text = '', toolNames: string[] = []) {
    return {
      text,
      toolCalls: toolNames.map(toolName => ({ toolName })),
      toolResults: [],
      response: { messages: [{ role: 'assistant', content: text }] },
    } as any;
  }

  it('stops once the spokesperson speaks through send-message', () => {
    const ctx = createFakeVoxContext().asContext();
    const spoke = step('', ['send-message']);
    expect(spokesperson.stopCheck(parameters, thread(), spoke, [spoke], ctx)).toBe(true);
  });

  it('keeps working while a support tool is pending, below the ceiling', () => {
    const ctx = createFakeVoxContext().asContext();
    const briefing = step('', ['get-briefing']);
    expect(spokesperson.stopCheck(parameters, thread(), briefing, [briefing], ctx)).toBe(false);
  });

  it('stops at the shared hard step ceiling (maxSteps = 10)', () => {
    const ctx = createFakeVoxContext().asContext();
    const steps = Array.from({ length: 10 }, () => step('', ['get-briefing']));
    expect(spokesperson.stopCheck(parameters, thread(), steps[9], steps, ctx)).toBe(true);
  });

  it('strips echoed turn markers and self labels from spoken output before recording it', () => {
    const ctx = createFakeVoxContext().asContext();
    const input = thread();
    const echoStep = {
      text: '', toolCalls: [{ toolName: 'send-message' }], toolResults: [],
      response: { messages: [{
        role: 'assistant',
        content: [
          { type: 'text', text: '[Turn 5] Germany, the spokesperson: narration' },
          { type: 'tool-call', toolCallId: 't1', toolName: 'send-message', input: { Message: '[Turn 5] Germany, the spokesperson: We accept.' } },
        ],
      }] },
    } as any;

    spokesperson.stopCheck({ turn: 5 } as any, input, echoStep, [echoStep], ctx);

    // Both the text part and the delivered/archived Message argument lose the scaffolding echo.
    const recorded = input.messages[0].message.content as any[];
    expect(recorded[0].text).toBe('narration');
    expect(recorded[1].input.Message).toBe('We accept.');
  });

  it('does not stop on raw free text: a live envoy speaks only through send-message', () => {
    const ctx = createFakeVoxContext().asContext();
    const spoken = step('We share your hope for peace.');
    // Tools are forced (toolChoice="required"), so raw free text is never an authoritative reply
    // (see LiveEnvoy.speaksOnlyViaSendMessage) and does not end the turn; only a completion tool does.
    expect(spokesperson.stopCheck(parameters, thread(), spoken, [spoken], ctx)).toBe(false);
  });
});

describe('Envoy.convertToModelMessages (send-message archival → context)', () => {
  /** An assistant message-with-metadata carrying the given content. */
  function assistant(content: unknown, turn = 4): MessageWithMetadata {
    return { message: { role: 'assistant', content } as any, metadata: { datetime: new Date(0), turn } };
  }

  /** A tool message-with-metadata carrying the given tool-result parts. */
  function toolMessage(content: unknown, turn = 4): MessageWithMetadata {
    return { message: { role: 'tool', content } as any, metadata: { datetime: new Date(0), turn } };
  }

  it('keeps the send-message tool-call part but drops its "Message delivered." tool-result', () => {
    const messages: MessageWithMetadata[] = [
      assistant([
        { type: 'text', text: 'I will respond.' },
        { type: 'tool-call', toolCallId: 't1', toolName: 'send-message', input: { Message: 'We accept.' } },
      ]),
      toolMessage([
        { type: 'tool-result', toolCallId: 't1', toolName: 'send-message', output: { type: 'text', value: 'Message delivered.' } },
      ]),
    ];

    const result = spokesperson.convertToModelMessages(messages);

    // The tool message is dropped entirely (its only result was the send-message confirmation).
    expect(result).toHaveLength(1);
    expect(result[0].role).toBe('assistant');
    const parts = result[0].content as any[];
    // The send-message tool-call part survives so the model's history shows it spoke by calling it.
    expect(parts.some(p => p.type === 'tool-call' && p.toolName === 'send-message')).toBe(true);
    expect(parts.some(p => p.type === 'text')).toBe(true);
    // The confirmation never resurfaces as a user line.
    const joined = JSON.stringify(result);
    expect(joined).not.toContain('Message delivered.');
  });

  it('replays the memory-only native trace verbatim ahead of a normalized reply row', () => {
    const trace = [
      { role: 'assistant', content: [
        { type: 'reasoning', text: 'They seem worried.', providerOptions: { anthropic: { signature: 's1' } } },
        { type: 'tool-call', toolName: 'get-briefing', toolCallId: 'b1', input: {} },
      ] },
      { role: 'tool', content: [
        { type: 'tool-result', toolName: 'get-briefing', toolCallId: 'b1', output: { type: 'text', value: 'Military: strong.' } },
      ] },
      { role: 'assistant', content: [{ type: 'reasoning', text: 'Press the advantage.' }] },
    ];
    const messages: MessageWithMetadata[] = [{
      message: { role: 'assistant', content: 'We accept your terms.' },
      metadata: { datetime: new Date(0), turn: 4, trace: trace as never },
    }];

    const result = spokesperson.convertToModelMessages(messages);

    // The trace rows replay verbatim (UNprefixed, signatures + tool_use/tool_result pairing intact),
    // then the collapsed spoken row with its [Turn N] prefix appended last.
    expect(result.map((m: any) => m.role)).toEqual(['assistant', 'tool', 'assistant', 'assistant']);
    expect((result[0].content as any)[0].providerOptions).toEqual({ anthropic: { signature: 's1' } });
    expect((result[0].content as any)[1]).toMatchObject({ type: 'tool-call', toolName: 'get-briefing', toolCallId: 'b1' });
    expect((result[1].content as any)[0]).toMatchObject({ type: 'tool-result', toolCallId: 'b1' });
    expect(JSON.stringify(result[0])).not.toContain('[Turn');
    const spokenRow = result[result.length - 1];
    expect(spokenRow.content).toBe('[Turn 4] We accept your terms.');
    // The cached row and its trace are never mutated by rendering.
    expect(messages[0].message.content).toBe('We accept your terms.');
    expect((messages[0].metadata.trace as any)[0].content[0].text).toBe('They seem worried.');
  });

  it('keeps native reasoning parts of raw assistant rows (observer threads)', () => {
    const messages: MessageWithMetadata[] = [
      assistant([
        { type: 'reasoning', text: 'thinking...' },
        { type: 'text', text: 'Spoken aloud.' },
      ]),
    ];

    const result = spokesperson.convertToModelMessages(messages);

    const parts = result[0].content as any[];
    expect(parts.some((p: any) => p.type === 'reasoning' && p.text === 'thinking...')).toBe(true);
    expect(parts.some((p: any) => p.type === 'text')).toBe(true);
  });

  it('still summarizes a non-send-message tool-result, dropping only the send-message one', () => {
    const messages: MessageWithMetadata[] = [
      toolMessage([
        { type: 'tool-result', toolCallId: 't1', toolName: 'send-message', output: { type: 'text', value: 'Message delivered.' } },
        { type: 'tool-result', toolCallId: 't2', toolName: 'get-briefing', output: { type: 'text', value: 'Military: strong.' } },
      ]),
    ];

    const result = spokesperson.convertToModelMessages(messages);

    expect(result).toHaveLength(1);
    expect(result[0].role).toBe('user');
    expect(result[0].content).toContain('Military: strong.');
    expect(result[0].content).not.toContain('Message delivered.');
  });
});

describe('LiveEnvoy.getExtraTools', () => {
  it('exposes the get-briefing internal tool', () => {
    const ctx = createFakeVoxContext().asContext();
    const tools = spokesperson.getExtraTools(ctx);
    expect(tools).toHaveProperty('get-briefing');
  });
});
