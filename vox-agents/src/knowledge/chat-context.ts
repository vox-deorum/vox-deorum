import type { VoxContext } from "../agents/runtime/vox-context.js";
import { isReportError } from "../agents/tools/mcp-tools.js";
import { noPictureErrorCode } from "../../../mcp-server/dist/tools/knowledge/report-wire.js";
import {
  ensureGameMetadata, ensureGameState, resolveReportContext, turnEventWindow,
  type StrategistParameters, type GameState
} from "../strategist/strategy-parameters.js";

interface ChatPicture {
  gameID: string;
  timeline: string;
  asOf: number;
  states: Record<number, GameState>;
}

const pictures = new WeakMap<VoxContext<StrategistParameters>, ChatPicture>();

/** Forget cached chat reports and briefings when a seat's connection changes. */
export function invalidateChatPicture(context: VoxContext<StrategistParameters>): void {
  pictures.delete(context);
}

/**
 * Resolve a new message's bound and load an isolated report map for it. A file-enabled chat reads
 * the records as they were before the bound was resolved, so every recorded turn it can see is at
 * or before its picture; without a picture it sees no recorded turn at all.
 */
export async function prepareChatPicture(
  context: VoxContext<StrategistParameters>, parameters: StrategistParameters
): Promise<void> {
  const signal = context.currentSignal();
  const records = context.store?.head();
  if (records !== undefined) parameters.recordsView = { commit: records, maxTurn: -1 };
  let recorded;
  try {
    recorded = await resolveReportContext(context, parameters);
  } catch (error) {
    signal.throwIfAborted();
    if (!isReportError(error, noPictureErrorCode)) throw error;
    // Even without a picture, keep the seat identity and game situation.
    await ensureGameMetadata(context, parameters);
    return;
  }
  signal.throwIfAborted();
  parameters.asOf = recorded.CheckpointID;
  parameters.timeline = recorded.Timeline;
  if (context.session && !context.session.acceptReportTimeline(recorded.Timeline)) {
    throw new Error("Report context belongs to a retired timeline.");
  }
  parameters.turn = recorded.CheckpointID < 0 ? -1 : Math.floor(recorded.CheckpointID / 1_000_000);
  parameters.after = turnEventWindow(parameters.turn).after;
  parameters.before = recorded.CheckpointID;
  context.abortStaleReportRuns(recorded.Timeline);
  let picture = pictures.get(context);
  if (!picture || picture.gameID !== recorded.GameID || picture.timeline !== recorded.Timeline ||
      picture.asOf !== recorded.CheckpointID) {
    const next = { gameID: recorded.GameID, timeline: recorded.Timeline, asOf: recorded.CheckpointID, states: {} };
    // A late message may finish with an older bound, but cannot replace a newer cache.
    if (!picture || picture.timeline !== recorded.Timeline || picture.asOf < next.asOf) pictures.set(context, next);
    picture = next;
  }
  parameters.gameStates = picture.states;
  if (recorded.CheckpointID < 0) {
    await ensureGameMetadata(context, parameters);
    return;
  }
  try {
    await ensureGameState(context, parameters);
  } catch (error) {
    signal.throwIfAborted();
    if (!isReportError(error, noPictureErrorCode)) throw error;
    await ensureGameMetadata(context, parameters);
    // Keep this message's map empty on failure, including when a different message fills the cache.
    parameters.gameStates = {};
    return;
  }
  if (records !== undefined) parameters.recordsView = { commit: records, maxTurn: parameters.turn };
}
