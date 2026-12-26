/**
 * @module strategist/direct/seat-state
 *
 * What the direct strategist remembers about a seat between steps and turns, in memory only: the
 * kind of the current turn, its failed tool calls, and what to drop once the turn is decided.
 */

import type { VoxContext } from "../../agents/runtime/vox-context.js";
import type { StrategistParameters } from "../strategy-parameters.js";

/** How much a turn needs, from the least: nothing special, or something to act on. */
export const turnKinds = ["quiet", "eventful"] as const;
export type TurnKind = typeof turnKinds[number];

/** A tool call that the game or the tool refused. */
export interface FailedCall {
  turn: number;
  tool: string;
  input: unknown;
  reason: string;
}

/** One seat's memory. */
export interface DirectSeatState {
  kind: TurnKind;
  /** When the current turn's first step started. */
  startedAt: number;
  /** The tools that the budget closed for the rest of the turn. */
  closedTools: string[];
  failures: FailedCall[];
  /** Steps that drop what the current turn's supplement showed. */
  settle: (() => void)[];
}

const seats = new WeakMap<VoxContext<StrategistParameters>, DirectSeatState>();

/** Return the seat's memory, created on first use. */
export function seatState(context: VoxContext<StrategistParameters>): DirectSeatState {
  let state = seats.get(context);
  if (!state) {
    state = { kind: "quiet", startedAt: Date.now(), closedTools: [], failures: [], settle: [] };
    seats.set(context, state);
  }
  return state;
}
