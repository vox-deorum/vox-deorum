/**
 * @module strategist/session/loop
 *
 * Shared repetition loop for `StrategistSession`. Owns the `SeatingStateManager`
 * for the whole loop (so cycle state writes are serialized) and reuses it
 * across iterations — each iteration claims the next cell, hands it to a
 * fresh session, then shuts the session down before the next claim.
 *
 * `claimNextCell` returns `null` when the cycle is finished (every cell
 * terminal, can't auto-reset); the loop exits cleanly on that signal. Wait
 * cases (peers still mid-game) are handled inside `claimNextCell` itself, so
 * the loop body stays trivial. The dashboard sets `waitForSeats: false`, and
 * the loop then fails instead of waiting.
 *
 * Only `start` mode claims a cell up front. `load`/`wait` bind to a game
 * launched outside our control (a resumed controlled save), so the cell is
 * matched and re-owned by the session on GameSwitched instead — the loop passes
 * a `null` claim for those modes. After the first iteration the loop rolls the
 * mode to `start`, so subsequent iterations claim normally.
 *
 * Used by both the console entry point and the web `/api/session/start` route.
 */

import { processManager } from '../../agents/runtime/process-manager.js';
import { basename, resolve } from 'node:path';
import { SeatingStateManager } from '../../game/seating/state.js';
import { createLogger } from '../../utils/logger.js';
import type { StrategistSessionConfig } from '../../types/config.js';
import type { SeatingClaim } from '../../game/seating/types.js';
import { buildSeatingManagerOptions } from './seating-options.js';
import { StrategistSession } from './strategist-session.js';
import { errorMessage } from '../../utils/errors.js';
import type { SetupLibrary } from './setups.js';

const logger = createLogger('strategist-loop');

export interface StrategistLoopOptions {
  config: StrategistSessionConfig;
  /** Launch each repetition with the standalone server instead of desktop Civ V. */
  headless?: boolean;
  /** Shared results directory for a named headless fresh-start worker. */
  experimentDir?: string;
  /** Caps iterations; pass `Number.POSITIVE_INFINITY` for auto-repetition. */
  maxRepetitions: number;
  /** The saved setups, for a desktop session that follows the games the player opens in Civ V. */
  setups?: SetupLibrary;
  /** Stop when the current seating x seed cycle is complete instead of rolling over. */
  stopAfterCurrentCycle?: boolean;
  /**
   * Whether to wait while other processes play every remaining game of a seating × seed cycle.
   * Defaults to true. With false the loop fails at once, so a player at the dashboard learns why.
   */
  waitForSeats?: boolean;
  /**
   * Optional hook so the embedding layer (console or web) can track the
   * currently-active session — e.g. so SIGINT or `/api/session/stop` can call
   * `shutdown()` on the in-flight session. Receives `null` between iterations.
   */
  onSession?: (session: StrategistSession | null) => void;
  /**
   * Optional predicate consulted between iterations to allow embedders to
   * stop the loop without killing the process — e.g. the console's Ctrl+A
   * "stop after current session" flag. The loop also stops unconditionally
   * when `processManager.isShuttingDown` flips.
   */
  shouldStop?: () => boolean;
}

/** Run successive games with the same host selection and seating cycle. */
export async function runStrategistLoop(opts: StrategistLoopOptions): Promise<void> {
  const experiment = opts.headless && opts.config.gameMode === 'start' && opts.experimentDir ? {
    dir: resolve(opts.experimentDir),
    flat: process.env.VD_AUTOPLAY_FLAT === '1',
    repetition: opts.config.repetition === 'auto' ? 'auto' as const : opts.maxRepetitions,
  } : undefined;
  const seatingManager = new SeatingStateManager({
    ...buildSeatingManagerOptions(opts.config, experiment !== undefined),
    resetCompletedCycles: !opts.stopAfterCurrentCycle,
    experiment,
  });

  /** Log shared progress, including places that other workers currently hold. */
  const logProgress = async () => {
    if (!experiment) return;
    const counts = await seatingManager.getCellStatusCounts();
    const total = counts.pending + counts.completed + counts.inProgress + counts.failed;
    logger.info(`Experiment "${basename(experiment.dir)}": ${counts.completed}/${total} completed, ${counts.inProgress} in play, ${counts.failed} given up`);
  };

  await logProgress();
  try {
    for (let i = 0; experiment || i < opts.maxRepetitions; i++) {
      if (processManager.isShuttingDown || opts.shouldStop?.()) break;

      // `start` mode creates a fresh game, so claim the next cell up front.
      // `load`/`wait` bind to a game launched outside our control (a resumed
      // controlled save), whose cell can only be matched once it's launched — the
      // session recovers it from the launched game on GameSwitched, so the claim
      // stays null here.
      let claim: SeatingClaim | null = null;
      if (opts.config.gameMode === 'start') {
        claim = await seatingManager.claimNextCell(opts.waitForSeats);
        if (!claim) {
          if (!experiment) logger.info(`Seating × seed cycle finished after ${i} session(s); exiting loop`);
          // A player who just pressed Start would otherwise see nothing happen.
          if (i === 0 && opts.waitForSeats === false && !processManager.isShuttingDown && !opts.shouldStop?.()) {
            throw new Error('Every game of this setup has been played or has failed too often. Duplicate the setup to play it again.');
          }
          break;
        }
        // A stop during the claim must not launch another game.
        if (!experiment && opts.shouldStop?.()) {
          await seatingManager.cancelClaim(claim);
          break;
        }
      }

      let session: StrategistSession;
      try {
        session = new StrategistSession(opts.config, seatingManager, claim, opts.headless, opts.setups);
      } catch (error) {
        if (experiment && claim) await seatingManager.releaseCell(claim, false);
        throw error;
      }
      opts.onSession?.(session);
      try {
        await session.start();
      } catch (error) {
        // Configuration/seed validation and unsafe shutdown still stop the worker.
        if (!experiment || !session.retryableFailure) throw error;
        logger.warn(`Place ${claim!.place} failed: ${errorMessage(error)}`);
      } finally {
        try {
          await session.shutdown();
        } finally {
          opts.onSession?.(null);
        }
      }
      // A named or retained game counts only after publishing the requested files.
      if ((!experiment && !opts.config.retention) || session.succeeded) logger.info(`Session ${i} completed successfully`);
      else logger.warn(`Session ${i} ended without a published game; its seating slot did not complete`);

      // The next game would open the Civ V that the player just closed.
      if (processManager.isShuttingDown || opts.shouldStop?.() || session.playerQuit) break;
      // Subsequent iterations always start a fresh game (the first iteration may
      // have been `load`/`wait`); mirrors the inline-loop behavior in console.ts.
      opts.config.gameMode = 'start';
    }
  } finally {
    await logProgress();
  }
}
