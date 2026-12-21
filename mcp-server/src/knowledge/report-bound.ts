/**
 * One verified connection and one inclusive event ID per ordinary read or decision bundle.
 * Reading never asks the game for observations and never writes.
 */

import { knowledgeManager } from '../server.js';
import { eventTurn } from './store.js';
import type { TurnCheckpoint } from './schema/base.js';
import type { ReportTimeline } from './manager.js';
import { noPictureErrorCode, timelineMismatchErrorCode } from '../tools/knowledge/report-wire.js';

/** A report request that cannot be served, named by a code clients recognize. */
export class ReportError extends Error {
  /** Create an error whose message starts with its code, such as `NO_PICTURE: ...`. */
  constructor(readonly code: string, message: string) {
    super(`${code}: ${message}`);
    this.name = 'ReportError';
  }
}

/** The error for a report with no usable recorded section at its bound. */
export function noPicture(message: string): ReportError {
  return new ReportError(noPictureErrorCode, message);
}

/** One resolved read boundary. */
export interface ReportBound extends ReportTimeline {
  gameId: string;
  /** The inclusive event ID reads stop at, or -1 when nothing may be read. */
  asOf: number;
  /** Decision event reads stop at the selected own completion, including synthetic events. */
  decision: boolean;
  /** Selected completion, present only during a decision refresh. */
  completion?: TurnCheckpoint;
  /** The exclusive ceiling while a reload awaits its resync, otherwise Infinity. */
  ceiling: number;
  /** Detect a lowered cap even when resync completes during a report. */
  ceilingRevision: number;
  /** The newest fully processed turn end and ordinary event at entry, -1 when none. */
  checkpointId: number;
  eventId: number;
}

/** Inputs shared by live and archived report reads. Archives have no connected game catalog. */
export interface ReportReadBound extends Pick<ReportBound, 'asOf' | 'decision' | 'ceiling' | 'completion' | 'tacticalFlavors'> {
  store: Pick<ReportBound['store'], 'getDatabase'>;
  archived?: boolean;
}

/** Resolve the latest safe recorded point on the verified connection. */
export async function resolveReportBound(): Promise<ReportBound> {
  const current = await knowledgeManager.reportTimeline();
  if (!current) throw noPicture('No verified game connection, or its check is still running, so no recorded picture can be read');
  // A tool call reads the store it was admitted to; a switch since then is a different timeline
  if (knowledgeManager.getStore() !== current.store) {
    throw new ReportError(timelineMismatchErrorCode, 'The game changed while the request started; read again on the current timeline');
  }
  const gameId = current.store.getGameId();
  if (gameId === undefined) throw noPicture('The game store is not open, so no recorded picture can be read');
  const ceilingRevision = current.store.readLimitRevision();
  const heads = await current.store.readHeads();
  const newest = Math.max(heads.checkpointId, heads.eventId);
  const bound = {
    ...current, gameId, asOf: newest, decision: false,
    ceiling: heads.ceiling, ceilingRevision, checkpointId: heads.checkpointId, eventId: heads.eventId,
  };
  confirmReportBound(bound);
  return bound;
}

/**
 * Check, just before a report returns, that its timeline and store are still current and its
 * read cap was not lowered meanwhile, so neither a reconnect nor an earlier reloaded turn can
 * splice another history into one result.
 * @throws ReportError TIMELINE_MISMATCH when the connection or the readable history changed during the read
 */
export function confirmReportBound(bound: ReportBound): void {
  if (!knowledgeManager.isCurrentTimeline(bound)) {
    throw new ReportError(timelineMismatchErrorCode, 'The game connection changed during the read; read again on the current timeline');
  }
  if (bound.store.readLimitRevision() !== bound.ceilingRevision) {
    throw new ReportError(timelineMismatchErrorCode, 'An earlier turn was reloaded during the read; read again');
  }
}

/** The turn of a bound's event, which dates deal expiry, or -1 for an empty bound. */
export function boundTurn(bound: Pick<ReportBound, 'asOf'>): number {
  return bound.asOf < 0 ? -1 : eventTurn(bound.asOf);
}
