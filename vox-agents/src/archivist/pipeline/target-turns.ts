/**
 * @module archivist/pipeline/target-turns
 *
 * Computes the set of turns that need telepathist summaries: landmark turns
 * plus their consequence turns at future horizons used by the reader pipeline.
 */

import { horizons, horizonTolerance } from '../types.js';

/** Per-worker statistics, merged at the end. */
export interface WorkerStats {
  processed: number;
  skipped: number;
  errors: number;
  gamesProcessed: number;
}

/** Closest turn in the set within tolerance: exact, then earlier before later. */
function closestTurn(turns: Set<number>, ideal: number): number | undefined {
  if (turns.has(ideal)) return ideal;
  for (let d = 1; d <= horizonTolerance; d++) {
    if (turns.has(ideal - d)) return ideal - d;
    if (turns.has(ideal + d)) return ideal + d;
  }
  return undefined;
}

/**
 * Compute the set of turns that need summaries: landmark turns plus their
 * consequence turns (at +5/+10/+20/+30 horizons used by the reader's outcome pipeline).
 * Snaps consequence turns to nearby existing summaries within {@link horizonTolerance}
 * to avoid redundant LLM calls when a close-enough summary already exists.
 */
export function computeTargetTurns(
  landmarkTurns: number[],
  allTurns: Set<number>,
): { targetTurns: number[]; landmarkSet: Set<number> } {
  const landmarkSet = new Set(landmarkTurns);
  const targetSet = new Set(landmarkTurns);

  for (const lt of landmarkTurns) {
    for (const h of horizons) {
      const ideal = lt + h;

      // Skip if already covered by a nearby target
      if (closestTurn(targetSet, ideal) !== undefined) continue;

      // Add the closest game turn within the tolerance window
      const closest = closestTurn(allTurns, ideal);
      if (closest !== undefined) targetSet.add(closest);
    }
  }

  return {
    targetTurns: [...targetSet].sort((a, b) => a - b),
    landmarkSet,
  };
}
