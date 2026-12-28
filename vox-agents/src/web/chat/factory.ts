/**
 * @module web/chat/factory
 *
 * Builds ordinary and diplomacy chat threads without depending on Express.
 */

import fs from 'fs/promises';
import { v4 as uuidv4 } from 'uuid';
import { agentRegistry } from '../../agents/runtime/agent-registry.js';
import { contextRegistry } from '../../agents/runtime/context-registry.js';
import { sessionRegistry } from '../../agents/runtime/session-registry.js';
import { VoxContext } from '../../agents/runtime/vox-context.js';
import { defaultDiplomat } from '../../strategist/seats/seat-config.js';
import type { StrategistParameters } from '../../strategist/strategy-parameters.js';
import {
  createTelepathistParameters,
  type TelepathistParameters,
} from '../../telepathist/telepathist-parameters.js';
import type {
  CreateChatRequest,
  EnvoyThread,
  ModelSize,
  ParticipantIdentity,
  PlayerAssignment,
} from '../../types/index.js';
import { isThreadBusy } from '../../diplomacy/turn/chat-turn-commit.js';
import { autoCompact, diplomacyThreadId, identityOf } from '../../diplomacy/transcript/transcript.js';
import {
  parseContextIdentifier,
  parseDatabaseIdentifier,
} from '../../agents/telemetry/identifier-parser.js';
import { VoxSpanExporter } from '../../agents/telemetry/vox-exporter.js';
import { resolveTelemetry } from '../../agents/telemetry/roots.js';
import { createLogger } from '../../utils/logger.js';
import { errorMessage } from '../../utils/errors.js';
import { ensureModelsResolved, selectModelReference } from '../../agents/models/resolution.js';
import {
  civIdentity,
  displayIdentity,
  resolveHumanSeat,
} from './enrichment.js';
import { chatThreadStore } from './store.js';

const logger = createLogger('webui:chat-factory');

/** The observer endpoint sentinel shared with the diplomacy transcript store. */
const observerID = -1;

/** A context created for a database-backed ordinary chat. */
interface TelepathistChatContext {
  contextId: string;
  gameID: string;
  playerID: number;
  identity: ParticipantIdentity;
}

/** A participant before it is projected onto the canonical ordered pair. */
interface OrderedParticipant {
  id: number;
  role: string;
  identity?: ParticipantIdentity;
}

/** Dependencies used by the Express-independent thread factory. */
export interface ChatThreadFactoryDependencies<TContext = unknown> {
  getContext: (contextId: string) => TContext | undefined;
  getAgent: (agentName: string) => { diplomacyOnly?: boolean; speaksOnlyViaSendMessage?: boolean; modelSize?: ModelSize } | undefined;
  getAssignments: () => Record<number, PlayerAssignment> | undefined;
  getThread: (threadId: string) => EnvoyThread | undefined;
  setThread: (thread: EnvoyThread) => void;
  /** Whether a chat turn or exclusive thread action currently owns the thread's cache. */
  isThreadBusy: (threadId: string) => boolean;
  compactThread: (thread: EnvoyThread) => Promise<void>;
  createOrdinaryThreadId: () => string;
  createDiplomacyThreadId: (gameID: string, player1ID: number, player2ID: number) => string;
  createTelepathistContext: (
    databasePath: string,
    threadId: string,
  ) => Promise<TelepathistChatContext>;
}

/** A validation failure that the Express adapter can map to the existing HTTP response. */
export class ChatOpenError extends Error {
  /** Create a typed chat-open error with its HTTP status. */
  constructor(
    public readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
    this.name = 'ChatOpenError';
  }
}

/** Project two participants onto the store's canonical ascending player order. */
export function orderParticipants(
  a: OrderedParticipant,
  b: OrderedParticipant,
): Pick<EnvoyThread, 'player1ID' | 'player2ID' | 'player1Role' | 'player2Role' | 'player1Identity' | 'player2Identity'> {
  const [player1, player2] = a.id <= b.id ? [a, b] : [b, a];
  return {
    player1ID: player1.id,
    player2ID: player2.id,
    player1Role: player1.role,
    player2Role: player2.role,
    player1Identity: player1.identity,
    player2Identity: player2.identity,
  };
}

/** Build chat-open operations around explicit lookup, persistence, and context seams. */
export function createChatThreadFactory(
  dependencies: ChatThreadFactoryDependencies<VoxContext<StrategistParameters>>,
) {
  /** Open or reopen the deterministic diplomacy thread for a player pair. */
  async function openDiplomacyChat(request: CreateChatRequest): Promise<EnvoyThread> {
    const {
      contextId,
      targetPlayerID,
      targetIdentity: sentTargetIdentity,
      callerPlayerID,
      callerIdentity: sentCallerIdentity,
      callerRole,
      agentName: agentOverride,
      turn,
    } = request;

    if (!contextId) {
      throw new ChatOpenError(400, 'contextId is required to resolve the game for a diplomacy conversation');
    }
    if (targetPlayerID === undefined) {
      throw new ChatOpenError(400, 'targetPlayerID (the LLM-voiced seat) is required');
    }

    const { gameID } = parseContextIdentifier(contextId);
    const assignments = dependencies.getAssignments();
    const initiatorID = callerPlayerID ?? resolveHumanSeat(assignments);
    if (initiatorID === undefined) {
      throw new ChatOpenError(400, 'callerPlayerID is required (no human-control seat to default to)');
    }
    if (initiatorID === targetPlayerID) {
      throw new ChatOpenError(400, 'A civilization cannot hold a conversation with itself');
    }

    const targetContextId = `${gameID}-player-${targetPlayerID}`;
    const targetContext = dependencies.getContext(targetContextId);
    if (!targetContext) {
      throw new ChatOpenError(400, `Target seat context not active: ${targetContextId}`);
    }

    const voice = agentOverride ?? assignments?.[targetPlayerID]?.diplomat ?? defaultDiplomat;
    const voiceAgent = dependencies.getAgent(voice);
    if (!voiceAgent) {
      throw new ChatOpenError(404, `Agent ${voice} not found`);
    }
    // The archival invariant every diplomacy turn downstream relies on: a voice that can answer as
    // raw free text would produce replies the transcript never sees, so it is refused here rather
    // than handled as a per-turn special case (see VoxAgent.speaksOnlyViaSendMessage).
    if (!voiceAgent.speaksOnlyViaSendMessage) {
      throw new ChatOpenError(
        400,
        `Agent ${voice} cannot voice diplomacy because it does not require the send-message tool.`,
      );
    }

    const audienceRole = callerRole?.trim() || 'the leader';
    const id = dependencies.createDiplomacyThreadId(gameID, initiatorID, targetPlayerID);
    const existing = dependencies.getThread(id);
    // A reopen must never erase a known identity: live resolution fails whenever the seat context
    // has no cached game state yet (fresh launch, load, crash recovery), so fall back to what the
    // existing thread already holds (the deterministic ID guarantees it is the same ordered pair).
    const targetIdentity = sentTargetIdentity
      ?? civIdentity(targetContext, targetPlayerID)
      ?? (existing && identityOf(existing, targetPlayerID));
    const initiatorIdentity = sentCallerIdentity
      ?? civIdentity(targetContext, initiatorID)
      ?? (existing && identityOf(existing, initiatorID));
    const targetCiv = displayIdentity(targetIdentity);
    const initiatorCiv = displayIdentity(initiatorIdentity);
    const title = `${initiatorCiv ?? `Player ${initiatorID}`} ↔ ${targetCiv ?? `Player ${targetPlayerID}`}`;
    const ordered = orderParticipants(
      { id: targetPlayerID, role: voice, identity: targetIdentity },
      { id: initiatorID, role: audienceRole, identity: initiatorIdentity },
    );

    if (existing) {
      // A live turn owns this thread's message cache: it committed the caller row, captured the index
      // the reply begins at, and will splice that slice on completion. Reassigning the voice or
      // compacting here would replace `thread.messages` wholesale underneath it, invalidating that
      // index and dropping rows the turn is about to normalize. So a reopen during a live turn hands
      // back the existing thread untouched — no participant metadata, agent/context assignment, title,
      // timestamp, message, or compaction change. Both clients benefit: a Web reopen can no longer
      // corrupt an in-flight turn, and the in-game bridge sees the same live thread its `Begin.busy`
      // reports. Whatever the reopen wanted to change is applied by the next reopen, once the turn ends.
      if (dependencies.isThreadBusy(existing.id)) return existing;

      existing.agent = targetPlayerID;
      existing.contextId = targetContextId;
      existing.title = title;
      Object.assign(existing, ordered);
      await dependencies.compactThread(existing);
      existing.metadata!.updatedAt = new Date();
      return existing;
    }

    const thread: EnvoyThread = {
      id,
      agent: targetPlayerID,
      title,
      gameID,
      ...ordered,
      diplomacy: true,
      contextType: 'live',
      contextId: targetContextId,
      messages: [],
      metadata: {
        createdAt: new Date(),
        updatedAt: new Date(),
        turn,
      },
    };

    await dependencies.compactThread(thread);
    dependencies.setThread(thread);
    return thread;
  }

  /** Open a new in-memory observer or database-backed telepathist thread. */
  async function openOrdinaryChat(request: CreateChatRequest): Promise<EnvoyThread> {
    const {
      agentName: requestedAgentName,
      contextId,
      databasePath,
      turn,
      callerRole,
      callerPlayerID,
      callerIdentity: sentCallerIdentity,
    } = request;

    if (!requestedAgentName) {
      throw new ChatOpenError(400, 'Agent name is required');
    }

    const agent = dependencies.getAgent(requestedAgentName);
    if (!agent) {
      throw new ChatOpenError(404, `Agent ${requestedAgentName} not found`);
    }
    if (agent.diplomacyOnly) {
      throw new ChatOpenError(
        400,
        `Agent ${requestedAgentName} only supports diplomacy mode; open it with mode: 'diplomacy'.`,
      );
    }

    if (Boolean(contextId) === Boolean(databasePath)) {
      throw new ChatOpenError(
        400,
        'Exactly one of contextId or databasePath is required for an ordinary conversation',
      );
    }
    const callerID = callerPlayerID !== undefined && callerPlayerID >= 0
      ? callerPlayerID
      : observerID;
    const id = dependencies.createOrdinaryThreadId();
    let gameID: string;
    let voicedID: number;
    let effectiveContextId: string;
    let voicedIdentity: ParticipantIdentity | undefined;

    if (contextId) {
      const existingContext = dependencies.getContext(contextId);
      if (!existingContext) {
        throw new ChatOpenError(400, `Connection not found: ${contextId}`);
      }

      effectiveContextId = contextId;
      logger.info(`Using existing VoxContext: ${contextId}`);
      const identifier = parseContextIdentifier(contextId);
      gameID = identifier.gameID;
      voicedID = identifier.playerID;
      // Both endpoints on one seat collapse the pair: the audience would resolve to the voiced civ
      // itself, so the agent would be told it is speaking to its own spokesperson.
      if (callerID === voicedID) {
        throw new ChatOpenError(400, 'A civilization cannot hold a conversation with itself; choose another player or Observer');
      }
      voicedIdentity = civIdentity(existingContext, voicedID);
    } else {
      const path = databasePath!;
      // Preflight failures are model-configuration errors (alias cycles, dangling aliases,
      // unknown models), not database failures: surface their actionable message instead of
      // the database-initialization label below.
      try {
        await ensureModelsResolved([selectModelReference(requestedAgentName, agent.modelSize)]);
      } catch (error) {
        throw new ChatOpenError(400, errorMessage(error));
      }
      try {
        const telepathist = await dependencies.createTelepathistContext(path, id);
        effectiveContextId = telepathist.contextId;
        gameID = telepathist.gameID;
        voicedID = telepathist.playerID;
        voicedIdentity = telepathist.identity;
        logger.info(`Created new VoxContext for telepathist mode: ${effectiveContextId}`);
      } catch (error) {
        logger.error('Failed to create telepathist context', { error });
        throw new ChatOpenError(400, `Failed to initialize database: ${path}`);
      }
    }

    const audienceRole = callerRole?.trim() || 'Observer';
    const callerIdentity = sentCallerIdentity
      ?? (callerID >= 0
        ? civIdentity(dependencies.getContext(effectiveContextId), callerID)
        : undefined);
    const ordered = orderParticipants(
      { id: voicedID, role: requestedAgentName, identity: voicedIdentity },
      { id: callerID, role: audienceRole, identity: callerIdentity },
    );
    const thread: EnvoyThread = {
      id,
      agent: voicedID,
      title: `${requestedAgentName} - ${new Date().toLocaleString()}`,
      gameID,
      ...ordered,
      diplomacy: false,
      contextType: contextId ? 'live' : 'database',
      contextId: effectiveContextId,
      databasePath: databasePath || undefined,
      messages: [],
      metadata: {
        createdAt: new Date(),
        updatedAt: new Date(),
        turn,
      },
    };

    dependencies.setThread(thread);
    return thread;
  }

  return { openDiplomacyChat, openOrdinaryChat };
}

/** Create and initialize the production context for a database-backed chat. */
async function createProductionTelepathistContext(
  databasePath: string,
  threadId: string,
): Promise<TelepathistChatContext> {
  let context: VoxContext<TelepathistParameters> | undefined;
  try {
    if (process.env.VD_INSTANCE_DIR) {
      const selected = resolveTelemetry(process.env.VD_INSTANCE_DIR + '/telemetry', databasePath.replace(/^telemetry[\\/]/, ''));
      if (!selected) throw new Error('Unknown telemetry database');
      databasePath = selected;
    }
    await fs.access(databasePath);
    const identifier = parseDatabaseIdentifier(databasePath);
    const instance = threadId.replaceAll('-', '');
    const contextId = `${identifier.gameID}-telepath_${instance}-${identifier.playerID}`;

    void VoxSpanExporter.getInstance().createContext(contextId, 'telepathist');
    context = new VoxContext<TelepathistParameters>({}, contextId);
    context.loadToolCache();
    context.registerAgentTools();

    const parameters = await createTelepathistParameters(databasePath, identifier);
    context.setBaseParameters(parameters);
    return {
      contextId,
      gameID: identifier.gameID,
      playerID: identifier.playerID,
      identity: {
        name: parameters.civilizationName,
        leader: parameters.leaderName,
      },
    };
  } catch (error) {
    if (context) {
      await context.shutdown().catch(() => undefined);
    }
    throw error;
  }
}

/** Production factory wired to the application registries and chat store. */
export const { openDiplomacyChat, openOrdinaryChat } = createChatThreadFactory({
  getContext: (contextId) => contextRegistry.get<StrategistParameters>(contextId),
  getAgent: (agentName) => agentRegistry.get(agentName),
  getAssignments: () => sessionRegistry.getActive()?.getPlayerAssignments(),
  getThread: (threadId) => chatThreadStore.get(threadId),
  setThread: (thread) => chatThreadStore.set(thread),
  isThreadBusy,
  compactThread: autoCompact,
  createOrdinaryThreadId: uuidv4,
  createDiplomacyThreadId: diplomacyThreadId,
  createTelepathistContext: createProductionTelepathistContext,
});
