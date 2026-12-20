import type { VoxContext } from "../agents/runtime/vox-context.js";
import { isReportError } from "../agents/tools/mcp-tools.js";
import { noPictureErrorCode } from "../../../mcp-server/dist/tools/knowledge/report-wire.js";
import {
  ensureGameMetadata, ensureGameState, resolveReportContext, turnEventWindow,
  type StrategistParameters
} from "../strategist/strategy-parameters.js";

/**
 * Resolve a new message's starting recorded turn and load its isolated latest report map.
 * A file-enabled chat reads records as they were before the context lookup, capped at the
 * starting recorded turn; without a picture it sees no recorded turn at all.
 */
export async function prepareChatPicture(
  context: VoxContext<StrategistParameters>, parameters: StrategistParameters
): Promise<void> {
  const signal = context.currentSignal();
  parameters.gameStates = {};
  parameters.checkpointID = undefined;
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
  parameters.timeline = recorded.Timeline;
  if (context.session && !context.session.acceptReportTimeline(recorded.Timeline)) {
    throw new Error("Report context belongs to a retired timeline.");
  }
  parameters.turn = recorded.CheckpointID < 0 ? -1 : Math.floor(recorded.CheckpointID / 1_000_000);
  parameters.after = turnEventWindow(parameters.turn).after;
  parameters.before = undefined;
  context.abortStaleReportRuns(recorded.Timeline);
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
    // Keep this message's map empty on failure.
    parameters.gameStates = {};
    return;
  }
  if (records !== undefined) parameters.recordsView = { commit: records, maxTurn: parameters.turn };
}
