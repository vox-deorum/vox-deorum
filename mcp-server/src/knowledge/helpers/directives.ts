/**
 * A player's own instructions, kept apart from observations. Actions record the latest setting per
 * field on their DLL connection; each options capture freezes them over the player's last
 * retained snapshot, so a later action never changes an earlier picture.
 */

import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../schema/base.js';
import type { DirectiveContext } from '../schema/timed.js';

/** The latest instructions recorded on one connection, by player ID. */
export type DirectiveUpdates = Map<number, DirectiveContext>;

/**
 * Apply newer instructions over older ones: the latest setting per field, and per target for
 * relationships. An update's field replaces the older field whole, including a clear.
 */
export function mergeDirectives(base: DirectiveContext | null | undefined, update: DirectiveContext | null | undefined): DirectiveContext {
  const merged: DirectiveContext = { ...(base ?? {}) };
  for (const [field, value] of Object.entries(update ?? {}) as Array<[keyof DirectiveContext, any]>) {
    if (field === 'Relationships') merged.Relationships = { ...(merged.Relationships ?? {}), ...value };
    else (merged as any)[field] = value;
  }
  return merged;
}

/** Add one action's setting to a connection's latest instructions. */
export function recordDirectiveUpdate(updates: DirectiveUpdates, playerID: number, update: DirectiveContext): void {
  updates.set(playerID, mergeDirectives(updates.get(playerID), update));
}

/**
 * The player's instructions frozen by its newest options capture before an event that is still
 * linked, or undefined when none is retained, as on a save recorded before instructions were
 * frozen. Rows unlinked by a resync never seed.
 */
export async function readDirectiveSnapshot(
  db: Kysely<KnowledgeDatabase>, playerID: number, beforeEventId: number
): Promise<DirectiveContext | undefined> {
  const row = await db.selectFrom('PlayerOptions').select('Directives')
    .where('PlayerID', '=', playerID)
    .where('CheckpointEventID', 'is not', null)
    .where('CheckpointEventID', '<', beforeEventId)
    .where('Directives', 'is not', null)
    .orderBy('CheckpointEventID', 'desc').orderBy('ID', 'desc')
    .limit(1).executeTakeFirst();
  return (row?.Directives as DirectiveContext | null | undefined) ?? undefined;
}

/** Freeze a player's instructions for one capture, or null when none are known. */
export async function freezeDirectives(
  db: Kysely<KnowledgeDatabase>, playerID: number, eventId: number, updates?: DirectiveUpdates
): Promise<DirectiveContext | null> {
  const merged = mergeDirectives(await readDirectiveSnapshot(db, playerID, eventId), updates?.get(playerID));
  return Object.keys(merged).length > 0 ? merged : null;
}
