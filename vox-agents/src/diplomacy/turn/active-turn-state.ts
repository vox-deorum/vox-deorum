/**
 * @module diplomacy/turn/active-turn-state
 *
 * Per-thread coordination state for one active chat turn: `beginChatTurn` registers it after taking
 * the thread lock and `finish()` releases both; `freeze()` unregisters it. It collects the durable
 * rows the turn committed, the row its spoken reply landed on for the retained trace, and any
 * diplomat close deferred until terminal reconciliation; reports with no active turn are no-ops.
 */

import type { EnvoyThread } from "../../types/index.js";
import type { TranscriptPushMessage } from "../transcript/transcript-utils.js";

/** A close requested by the diplomat while a streamed chat turn is still executing. */
interface StagedThreadClose {
  /** The agent seat that authored the closing line. */
  speakerID: number;
  /** The visible farewell to store in the close row. */
  content: string;
}

/**
 * One active chat turn's coordination state: the durable rows it commits, the row its spoken reply
 * landed on, and any close it staged. Obtained through {@link beginTurnState}.
 */
interface ActiveTurnState {
  /** The thread this record accepts rows for; rows for any other thread are ignored. */
  readonly threadId: string;
  /** Rows captured so far, deduplicated by transcript ID and in ascending ID order. */
  rows(): TranscriptPushMessage[];
  /**
   * The transcript ID of the turn's spoken reply, reported by the `send-message` tool that committed
   * it. Undefined unless the turn spoke exactly once: a whole-turn trace has one home or none, so an
   * ambiguous turn attaches nothing rather than picking a row.
   */
  soleSpokenRowID(): number | undefined;
  /** Take the staged close, so the terminal coordinator can commit it after every other write. */
  takeStagedClose(): StagedThreadClose | undefined;
  /**
   * Freeze the capture, unregister it, and return the final ordered snapshot. Idempotent: later
   * calls return that same snapshot, and any row reported after this point is dropped — so detached
   * work cannot extend a turn's terminal row set after it has been reported to the client.
   */
  freeze(): TranscriptPushMessage[];
}

/** The mutable half of the record, kept off the public interface so only writers can record. */
interface RegisteredTurnState extends ActiveTurnState {
  record(row: TranscriptPushMessage): void;
  recordSpokenRow(row: TranscriptPushMessage): void;
  stageClose(close: StagedThreadClose): boolean;
}

/**
 * The at-most-one-per-thread registry. Keyed by `thread.id` because that is exactly the granularity
 * the chat lock serializes on.
 */
const activeTurns = new Map<string, RegisteredTurnState>();

/**
 * Register the active chat turn's coordination state for `thread`. `beginChatTurn` is the only
 * production caller.
 *
 * @param thread   The thread whose writes should be captured.
 * @param options.ignoreIDs Transcript IDs this capture must never record — the turn's own caller row,
 *                 which is reported to the client in the `connected` phase. Enforcing the phase
 *                 boundary here (rather than trusting that no writer re-reports it) is what makes
 *                 "no ID appears in both phases" an invariant instead of an intention.
 */
export function beginTurnState(
  thread: EnvoyThread,
  options: { ignoreIDs?: Iterable<number> } = {}
): ActiveTurnState {
  const threadId = thread.id;
  const ignored = new Set(options.ignoreIDs ?? []);
  const captured = new Map<number, TranscriptPushMessage>();
  const spokenRowIDs: number[] = [];
  let frozen = false;
  let snapshot: TranscriptPushMessage[] | undefined;
  let stagedClose: StagedThreadClose | undefined;

  /** The captured rows in ascending store-ID order — the durable append order. */
  const ordered = (): TranscriptPushMessage[] =>
    [...captured.values()].sort((left, right) => left.ID - right.ID);

  const state: RegisteredTurnState = {
    threadId,
    record(row) {
      if (frozen || ignored.has(row.ID) || captured.has(row.ID)) return;
      captured.set(row.ID, row);
    },
    recordSpokenRow(row) {
      if (frozen || spokenRowIDs.includes(row.ID)) return;
      spokenRowIDs.push(row.ID);
    },
    soleSpokenRowID: () => (spokenRowIDs.length === 1 ? spokenRowIDs[0] : undefined),
    stageClose(close) {
      if (frozen) return false;
      stagedClose ??= close;
      return true;
    },
    takeStagedClose() {
      const close = stagedClose;
      stagedClose = undefined;
      return close;
    },
    rows: ordered,
    freeze() {
      if (frozen) return snapshot!;
      frozen = true;
      stagedClose = undefined;
      // Only clear the slot if it is still ours: an overlapping turn (which the thread lock should
      // make impossible) must not have its registration torn down by a predecessor's cleanup.
      if (activeTurns.get(threadId) === state) activeTurns.delete(threadId);
      return (snapshot = ordered());
    },
  };

  activeTurns.set(threadId, state);
  return state;
}

/**
 * Report a durable row the current operation just created for `thread`. A no-op when no turn is in
 * flight for that thread, when the row belongs to the active turn's pre-run phase, or when the row was
 * already captured — so a writer may report unconditionally without knowing whether a turn is listening.
 *
 * Call this only AFTER the backing store confirms the write: an optimistic report would put a row the
 * store never accepted into the turn's terminal set.
 */
export function reportThreadRow(
  thread: EnvoyThread | undefined,
  row: TranscriptPushMessage | undefined
): void {
  if (!thread || !row) return;
  activeTurns.get(thread.id)?.record(row);
}

/** Report several durable rows created by the current operation, in the order they were committed. */
export function reportThreadRows(
  thread: EnvoyThread | undefined,
  rows: readonly (TranscriptPushMessage | undefined)[]
): void {
  for (const row of rows) reportThreadRow(thread, row);
}

/**
 * Report the durable row a `send-message` call just committed as this turn's spoken reply. The tool
 * is the only writer that knows which row is the spoken one, so it names it here instead of leaving
 * terminal reconciliation to rediscover it by scanning the captured rows.
 *
 * Reporting the row for capture is a separate concern that {@link reportThreadRow} already covers
 * from inside the append helper, so this only records the identity.
 */
export function reportSpokenRow(thread: EnvoyThread | undefined, row: TranscriptPushMessage): void {
  if (!thread) return;
  activeTurns.get(thread.id)?.recordSpokenRow(row);
}

/**
 * Stage a diplomat close until the active chat turn reaches terminal reconciliation.
 *
 * Repeated requests are idempotent and preserve the first farewell. Returns false when no chat turn
 * is in flight for the thread, since only that lifecycle can guarantee close-last ordering.
 */
export function stageThreadClose(thread: EnvoyThread | undefined, close: StagedThreadClose): boolean {
  if (!thread) return false;
  return activeTurns.get(thread.id)?.stageClose(close) ?? false;
}
