/**
 * @module web/chat/enrichment
 *
 * Resolves live session details and stable participant identities for Web chat responses.
 */

import { contextRegistry } from '../../agents/runtime/context-registry.js';
import { sessionRegistry } from '../../agents/runtime/session-registry.js';
import type { VoxContext } from '../../agents/runtime/vox-context.js';
import {
  getRecentGameState,
  type StrategistParameters,
} from '../../strategist/strategy-parameters.js';
import type {
  ChatResponseEnrichment,
  EnvoyThread,
  ParticipantIdentity,
  PlayerAssignment,
} from '../../types/index.js';
import { currentTurnOf } from '../../diplomacy/turn/live-turn.js';
import { audienceID, identityOf } from '../../diplomacy/transcript/transcript.js';

/** Resolve the seat assigned to the human strategist, if one exists. */
export function resolveHumanSeat(assignments?: Record<number, PlayerAssignment>): number | undefined {
  const seat = Object.entries(assignments ?? {}).find(([, a]) => a.strategist === 'human-strategist');
  return seat && parseInt(seat[0]);
}

/** Resolve a player's civilization and leader from the latest eligible live game state. */
export function civIdentity(
  context: VoxContext<StrategistParameters> | undefined,
  playerID: number,
  runParameters?: StrategistParameters,
): ParticipantIdentity | undefined {
  const parameters = runParameters ?? context?.getBaseParameters();
  if (!parameters || playerID < 0 || !parameters.gameStates) return undefined;

  const ceiling = runParameters?.turn ?? currentTurnOf(context) ?? Number.MAX_SAFE_INTEGER;
  const data = getRecentGameState(parameters, ceiling)?.players?.[playerID.toString()];
  if (typeof data !== 'object' || data === null) {
    const identity = parameters.metadata?.YouAre;
    return identity?.PlayerID === playerID ? { name: identity.Name, leader: identity.Leader } : undefined;
  }

  const civilization = (data as Record<string, unknown>).Civilization;
  const leader = (data as Record<string, unknown>).Leader;
  if (typeof civilization !== 'string') return undefined;

  return {
    name: civilization,
    leader: typeof leader === 'string' ? leader : '',
  };
}

/**
 * Fill any missing seat identity on a diplomacy thread from the seat context's cached game state.
 *
 * Identities are snapshotted onto the thread at open time, but a thread opened before the voiced
 * seat's first `ensureGameState` (fresh launch, load, crash recovery) freezes `undefined` for both
 * seats. The chat turn runner calls this right after it has ensured the game state, so the same
 * turn that would otherwise run without identities repairs the thread with a pure cache read.
 * Already-present identities are never overwritten.
 */
export function backfillThreadIdentities(
  thread: EnvoyThread,
  context: VoxContext<StrategistParameters> | undefined,
  parameters?: StrategistParameters,
): void {
  if (!thread.player1Identity) thread.player1Identity = civIdentity(context, thread.player1ID, parameters);
  if (!thread.player2Identity) thread.player2Identity = civIdentity(context, thread.player2ID, parameters);
}

/** Format a participant identity for display. */
export function displayIdentity(identity: ParticipantIdentity | undefined): string | undefined {
  if (!identity) return undefined;
  return identity.leader ? `${identity.leader} of ${identity.name}` : identity.name;
}

/** Whether the person plays the audience seat of this thread in the running game. */
function isOwnChat(thread: EnvoyThread): boolean {
  if (!thread.diplomacy) return false;
  const session = sessionRegistry.getActive();
  return session?.getStatus().gameID === thread.gameID && session.getPersonSeat() === audienceID(thread);
}

/** Build current-turn and participant display enrichment for a chat response. */
export function enrichChat(thread: EnvoyThread): ChatResponseEnrichment {
  const context = contextRegistry.get<StrategistParameters>(thread.contextId);
  return {
    currentTurn: currentTurnOf(context),
    voicedCiv: displayIdentity(identityOf(thread, thread.agent)),
    audienceCiv: displayIdentity(identityOf(thread, audienceID(thread))),
    ownChat: isOwnChat(thread),
  };
}
