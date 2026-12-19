/**
 * The wire format shared by the state report tools and their clients: the `_Turn` label each
 * successful report carries, the bound inputs, and the error codes a client can recognize. A leaf
 * module, so clients can import it without starting any server singleton.
 */

import * as z from "zod";

/** A report with no usable recorded section for the requested bound. */
export const noPictureErrorCode = "NO_PICTURE";

/** A request whose timeline is not the current verified game connection's, or that changed during the read. */
export const timelineMismatchErrorCode = "TIMELINE_MISMATCH";

/** Whether a tool error's text names one of the report error codes. */
export function hasReportErrorCode(text: string | undefined, code: string): boolean {
  return typeof text === "string" && new RegExp(`\\b${code}\\b`).test(text);
}

/** The reserved field naming the turn a state report describes: the oldest contributing section's turn. */
export const reportTurnField = "_Turn";

/** Zod field for the report turn, added to every successful state report. */
export const reportTurnSchema = z.number().int()
  .describe("The turn this report describes: the oldest turn among the recorded sections it used");

/** A state report as sent on the wire, with its turn label. */
export type WireReport<T> = T & { _Turn: number };

/**
 * Split the turn label off a report before iterating its keys, so the label never becomes a
 * player, city, unit or prompt entry. Older recordings without the label give no turn.
 */
export function splitReportTurn<T extends object>(wire: T | WireReport<T>): { report: T; turn?: number } {
  const { _Turn: turn, ...report } = wire as T & { _Turn?: unknown };
  return { report: report as T, turn: typeof turn === "number" ? turn : undefined };
}

/** Inputs that bind a report to one moment of one game connection. */
export const reportBoundFields = {
  AsOf: z.number().int().min(-1).optional()
    .describe("Inclusive event ID the report describes, from get-report-context or a turn notice; -1 for nothing recorded yet. Omit for the newest recorded"),
  Timeline: z.string().optional()
    .describe("Timeline from get-report-context or a notice. A different timeline is rejected"),
};
