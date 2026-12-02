/** Access grades as facts, scored by the catalogue's access table. */
import type {
  NewspaperAccess, NewspaperEventAccess, NewspaperSourceReference
} from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { EditorialAccessScores } from '../config/constants.js';
import { fact, type FactField } from './model.js';

/**
 * Rule value that stands for a civilization the receiver has not met. It reads as a generic phrase if printed
 * directly, and the story formatter swaps it for a phrase from the catalogue's pool.
 */
export const anonymousName = '\u2060an unknown power';

/** Score one grade: a diplomat or spy earns points from its network, and every other source has a fixed score. */
export function accessScore(access: NewspaperAccess, scores: EditorialAccessScores): number {
  const { points } = access;
  switch (access.source) {
    case 'diplomat':
      return points === undefined ? 0 : Math.min(scores.diplomatMax, Math.round(points / scores.diplomatPoints));
    case 'spy':
      return scores.spy + (points === undefined ? 0 : Math.min(scores.spyMax, Math.round(points / scores.spyPoints)));
    default:
      return scores[access.source];
  }
}

/** Expose a grade's level, source, points and score, with an event's city and deal terms grades nested. */
export function accessFact(access: NewspaperAccess | NewspaperEventAccess | undefined,
  scores: EditorialAccessScores | undefined, sources: readonly NewspaperSourceReference[]): FactField | undefined {
  if (!access) return undefined;
  const fields: Record<string, FactField> = { level: fact(access.level, sources), source: fact(access.source, sources) };
  if (access.points !== undefined) fields.points = fact(access.points, sources);
  if (scores) fields.score = fact(accessScore(access, scores), sources);
  for (const part of ['city', 'terms'] as const) {
    const nested = accessFact((access as NewspaperEventAccess)[part], scores, sources);
    if (nested) fields[part] = nested;
  }
  return fact(fields, sources);
}
