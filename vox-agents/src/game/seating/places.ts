/**
 * @module game/seating/places
 *
 * Pure helpers over a named experiment's numbered places. Like `cells.ts`, they
 * never touch the filesystem; the manager in `state.ts` applies them under the
 * experiment's file lock.
 */

import type { CellStatusCounts } from './cells.js';
import type { ExperimentState, PlaceEntry, SeatingClaim } from './types.js';

/** How long a place's holder may go without renewing before another worker reclaims it. */
export const claimExpiryMs = 5 * 60 * 1000;

/** Whether an in-progress place has gone unrenewed for {@link claimExpiryMs}. */
export function isClaimExpired(entry: PlaceEntry, now: number): boolean {
  if (entry.status !== 'in-progress') return false;
  const last = entry.renewedAt ?? entry.claimedAt;
  return !last || now - Date.parse(last) >= claimExpiryMs;
}

/** Whether `workerId` still holds this attempt, even if a retry began in the same millisecond. */
export function ownsPlace(
  entry: PlaceEntry | undefined,
  workerId: string,
  claim: SeatingClaim,
): entry is PlaceEntry {
  return entry?.status === 'in-progress' && entry.claimedBy === workerId &&
    entry.claimedAt === claim.claimedAt && (entry.failureCount ?? 0) === claim.attempt;
}

/**
 * Count places `0..total-1` by status. Places not yet issued count as pending,
 * so the four counts always add up to `total`.
 */
export function countPlaces(state: ExperimentState | null, total: number): CellStatusCounts {
  const counts: CellStatusCounts = { completed: 0, failed: 0, pending: 0, inProgress: 0 };
  for (let place = 0; place < total; place++) {
    const status = state?.places[String(place)]?.status;
    if (status === 'completed') counts.completed++;
    else if (status === 'failed') counts.failed++;
    else if (status === 'in-progress') counts.inProgress++;
    else counts.pending++;
  }
  return counts;
}
