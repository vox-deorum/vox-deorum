import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { testServer } from '../../../../../scripts/tests/loopback-server.js';
import express from 'express';
import fs from 'fs/promises';
import { installMockMcpClient, structuredResult } from '../../../helpers/mock-mcp-client.js';
import { transcriptRow } from '../../../helpers/diplomacy-fixtures.js';
import { agentStub, clearChatThreads, makeMockContext, mockDiplomatAgent } from '../../../helpers/web-chat.js';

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
import { agentRegistry } from '../../../../src/agents/runtime/agent-registry.js';
import { contextRegistry } from '../../../../src/agents/runtime/context-registry.js';
import { pacingInterruptionRegistry } from '../../../../src/strategist/pacing/registry.js';
import { SimpleStrategist } from '../../../../src/strategist/agents/simple-strategist.js';
import { SimpleStrategistBriefed } from '../../../../src/strategist/agents/simple-strategist-briefed.js';
import { SimpleStrategistLearned } from '../../../../src/strategist/agents/simple-strategist-learned.js';
import { SimpleStrategistStaffed } from '../../../../src/strategist/agents/simple-strategist-staffed.js';
import { VoxSpanExporter } from '../../../../src/agents/telemetry/vox-exporter.js';
import { parseContextIdentifier } from '../../../../src/agents/telemetry/identifier-parser.js';

const app = express();
app.use(express.json());
app.use('/api', createAgentDiscoveryRoutes());
const server = testServer(app);

let mcp: ReturnType<typeof installMockMcpClient>;

beforeEach(() => {
  mcp = installMockMcpClient();
  telepathistMocks.createParameters.mockReset();
});

afterEach(async () => {
  try {
    await clearChatThreads();
  } finally {
    vi.restoreAllMocks();
  }
});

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

describe('agent discovery routes', () => {
  describe('GET /api/agents', () => {
    it('should list agent information and default omitted tags to an empty array', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockReturnValue([
        {
          name: 'diplomat', description: 'speaks for a civ', tags: ['diplomacy'],
          diplomacyOnly: true, displayName: 'Diplomat', offeredInSetup: false, modelSize: 'small',
        },
        { name: 'observer', description: 'watches' },
      ] as never);

      const res = await request(server).get('/api/agents');

      expect(res.status).toBe(200);
      expect(res.body.agents).toEqual([
        {
          name: 'diplomat', description: 'speaks for a civ', tags: ['diplomacy'],
          diplomacyOnly: true, displayName: 'Diplomat', offeredInSetup: false, modelSize: 'small',
        },
        { name: 'observer', description: 'watches', tags: [] },
      ]);
    });

    it('offers exactly the supported built-in strategist styles in game setup', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockReturnValue([
        new SimpleStrategist(),
        new SimpleStrategistBriefed(),
        new SimpleStrategistStaffed(),
        new SimpleStrategistLearned(),
      ] as never);

      const res = await request(server).get('/api/agents');

      expect(res.status).toBe(200);
      expect(res.body.agents.filter((agent: { offeredInSetup: boolean }) => agent.offeredInSetup)
        .map((agent: { name: string }) => agent.name))
        .toEqual(['simple-strategist', 'simple-strategist-staffed']);
    });

    it('returns 500 when the registry throws', async () => {
      vi.spyOn(agentRegistry, 'getAll').mockImplementation(() => {
        throw new Error('boom');
      });
      const res = await request(server).get('/api/agents');
      expect(res.status).toBe(500);
      expect(res.body).toHaveProperty('error');
    });
  });

  describe('GET /api/agents/pacing-interruptions', () => {
    it('returns the registered interruption strategies', async () => {
      vi.spyOn(pacingInterruptionRegistry, 'getAll').mockReturnValue([
        { name: 'on-war', label: 'On War', description: 'pause on war' },
      ] as never);

      const res = await request(server).get('/api/agents/pacing-interruptions');
      expect(res.status).toBe(200);
      expect(res.body.interruptions).toEqual([
        { name: 'on-war', label: 'On War', description: 'pause on war' },
      ]);
    });
  });

  describe('POST /api/agents/chat guards', () => {
    it('rejects an ordinary chat with no agent name', async () => {
      const res = await request(server).post('/api/agents/chat').send({});
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/agent name/i);
    });

    it('returns 404 when the requested agent is unknown', async () => {
      vi.spyOn(agentRegistry, 'get').mockReturnValue(undefined);
      const res = await request(server)
        .post('/api/agents/chat')
        .send({ agentName: 'ghost' });
      expect(res.status).toBe(404);
      expect(res.body.error).toMatch(/not found/i);
    });

    it('rejects an ordinary chat with a diplomacy-only agent (400) — must use diplomacy mode', async () => {
      vi.spyOn(agentRegistry, 'get').mockReturnValue(
        { name: 'diplomat', description: 'Diplomat', tags: [], diplomacyOnly: true } as any,
      );
      const res = await request(server)
        .post('/api/agents/chat')
        .send({ agentName: 'diplomat', contextId: 'g-player-3' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/diplomacy mode/i);
    });

    it('rejects a diplomacy chat with no contextId', async () => {
      const res = await request(server)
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
    /** Mock an active seat without visible civilization identities. */
    function mockLiveContext() {
      vi.spyOn(contextRegistry, 'get').mockReturnValue(
        makeMockContext({
          baseParameters: { turn: 5, gameID: 'g', playerID: 3, gameStates: { 5: { options: {}, players: {} } } },
        }) as any,
      );
      mockDiplomatAgent();
    }

    it('stores the dialog-sent target and initiator identities on a diplomacy thread', async () => {
      mcp.respondWith('read-transcript', structuredResult({ messages: [] }));
      mockLiveContext();

      const res = await request(server).post('/api/agents/chat').send({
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
      expect(res.body.currentTurn).toBe(5);
    });

    it('stores the dialog-sent observer identity on an ordinary chat', async () => {
      mockLiveContext();

      const res = await request(server).post('/api/agents/chat').send({
        agentName: 'diplomat',
        contextId: 'g-player-3',
        callerPlayerID: -1,
        callerRole: 'Observer',
        callerIdentity: { name: 'an observer', leader: '' },
      });

      expect(res.status).toBe(200);
      // orderPair(3, -1): player1 is the observer/audience seat.
      expect(res.body).toMatchObject({
        contextType: 'live', contextId: 'g-player-3', player1ID: -1, player1Role: 'Observer',
        player1Identity: { name: 'an observer', leader: '' },
      });
      expect(res.body.audienceCiv).toBe('an observer');
    });
  });

  describe('POST /api/agents/chat - diplomacy reopen', () => {
    it('should reuse the pair thread while reversing direction and replacing its voice', async () => {
      const gameID = 'stage2-reopen';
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

      const first = await request(server).post('/api/agents/chat').send({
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
      const reopened = await request(server).post('/api/agents/chat').send({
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
        voicedCiv: 'Caesar of Rome',
        audienceCiv: 'Pacal of Maya',
        pastMessageID: 41,
      });
      expect(reopened.body.metadata.createdAt).toBe(first.body.metadata.createdAt);

      const deleted = await request(server).delete(`/api/agents/chat/${first.body.id}`);
      expect(deleted.status).toBe(200);
    });
  });

  describe('POST /api/agents/chat - database-backed ordinary chat', () => {
    const databasePath = path.resolve('telemetry', 'stage2-database-player-6.db');

    beforeEach(() => {
      vi.spyOn(fs, 'access').mockResolvedValue(undefined);
      vi.spyOn(getTestSpanExporter(), 'createContext').mockResolvedValue(undefined);
      telepathistMocks.createParameters.mockImplementation(async () => ({
        playerID: 6,
        gameID: 'stage2-database',
        turn: 42,
        databasePath,
        db: {},
        telepathistDb: {},
        civilizationName: 'Maya',
        leaderName: 'Pacal',
        availableTurns: [42],
        close: vi.fn(async () => {}),
      }));
      vi.spyOn(agentRegistry, 'get').mockReturnValue(agentStub('talkative-telepathist'));
    });

    /** Open a database chat and stub its owned context's shutdown for deletion or teardown. */
    async function postDatabaseChat() {
      const response = await request(server).post('/api/agents/chat').send({
        agentName: 'talkative-telepathist',
        databasePath,
        callerRole: 'Observer',
        callerIdentity: { name: 'an observer', leader: '' },
      });
      expect(response.status).toBe(200);
      const context = contextRegistry.get(response.body.contextId)!;
      const shutdown = vi.spyOn(context, 'shutdown').mockImplementation(async () => {
        contextRegistry.unregister(context.id);
      });
      return { chat: response.body, shutdown };
    }

    it('should expose the telepathist context and preserve its database identity', async () => {
      const { chat } = await postDatabaseChat();

      expect(chat).toMatchObject({
        agent: 6,
        gameID: 'stage2-database',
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
        currentTurn: 42,
      });
      expect(parseContextIdentifier(chat.contextId)).toEqual({ gameID: 'stage2-database', playerID: 6 });
    });

    it('should isolate contexts for two chats over the same database', async () => {
      const first = await postDatabaseChat();
      const second = await postDatabaseChat();
      expect(first.chat.contextId).not.toBe(second.chat.contextId);
      expect(parseContextIdentifier(first.chat.contextId)).toEqual({ gameID: 'stage2-database', playerID: 6 });
      expect(parseContextIdentifier(second.chat.contextId)).toEqual({ gameID: 'stage2-database', playerID: 6 });

      const before = await request(server).get('/api/agents/chats');
      expect(before.status).toBe(200);
      expect(before.body.chats.map((chat: { id: string }) => chat.id)).toHaveLength(2);
      expect(before.body.chats.map((chat: { id: string }) => chat.id))
        .toEqual(expect.arrayContaining([first.chat.id, second.chat.id]));

      const deleted = await request(server).delete(`/api/agents/chat/${first.chat.id}`);
      expect(deleted.status).toBe(200);
      expect(deleted.body).toEqual({ success: true });
      expect(first.shutdown).toHaveBeenCalledTimes(1);
      expect(second.shutdown).not.toHaveBeenCalled();

      const missing = await request(server).get(`/api/agents/chat/${first.chat.id}`);
      expect(missing.status).toBe(404);
      const after = await request(server).get('/api/agents/chats');
      expect(after.status).toBe(200);
      expect(after.body.chats.map((chat: { id: string }) => chat.id)).toEqual([second.chat.id]);
    });
  });

  it.each([
    ['GET', () => request(server).get('/api/agents/chat/missing')],
    ['DELETE', () => request(server).delete('/api/agents/chat/missing')],
  ])('should return 404 on %s for an unknown thread', async (_method, call) => {
    const res = await call();
    expect(res.status).toBe(404);
  });
});
