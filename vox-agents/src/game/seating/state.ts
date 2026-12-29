/**
 * @module game/seating/state
 *
 * Persistent, distributed-safe scheduler for the seating × seed cycle used by
 * the strategist session.
 *
 * # Why this exists
 *
 * The strategist session can be run with `randomizeSeating: true` to scatter
 * configured LLM players across the game's player slots, and with a multi-entry
 * `randomSeeds` array to vary Civ V map/sync seeds across runs. Pure
 * `Math.random()` shuffling gives no coverage guarantees — across 8 games an
 * LLM player could land in seat 7 every time. This module fixes that by
 * scheduling a deterministic, randomized cycle:
 *
 *   - **N seat rotations** — circular shifts of a random base permutation
 *     `basePerm` of `[0..N-1]`. For rotation `r`, the i-th configured slot is
 *     placed at `basePerm[(r + i) mod N]`. After N successful runs each
 *     configured slot has visited each seat exactly once (Latin-square property
 *     of circular shifts).
 *
 *   - **M seed sets** — entries of `randomSeeds`, or a single virtual entry
 *     when no array is configured.
 *
 * A "cycle" is the cartesian product: `N × M` cells, each consumed by exactly
 * one successful game before the cycle resets with a fresh `basePerm`.
 *
 * # Failure handling
 *
 * Cells track per-cell status (`pending`, `in-progress`, `completed`, `failed`)
 * plus a `failureCount`. A crashed game / missing-archive game releases its
 * cell back to `pending` so it can be retried — but only up to
 * `maxCellFailures` total tries; past that the cell is marked `failed` and
 * excluded from future picks (terminal until a human edits the JSON). The
 * stale-steal path also bumps `failureCount`, so silent crashes (where the
 * runner died without releasing) count toward the budget.
 *
 * Completion is gated on archive success: `releaseCell` only marks a cell
 * `completed` when both `success` (victory observed) and `archived` (archive
 * notification was successful) are true.
 *
 * # Distributed cooperation
 *
 * State lives in `<CONFIGS_DIR>/<configName>.seating.json`. Multiple processes
 * pointed at the same shared `CONFIGS_DIR` cooperate via an exclusive-create
 * lock file (`*.seating.json.lock`). All read-modify-write is atomic under the
 * lock. Stale-lock recovery and stale-claim reclaim handle dead processes. A
 * caller that does not wait also takes over what a dead process on this computer
 * left behind (see {@link SeatingStateManager.claimNextCell}).
 *
 * # Named experiments
 *
 * With `experiment` set, every worker of one experiment shares
 * `<experiment>/seating.json` instead. Each game issued is a numbered *place*
 * (0, 1, 2, ...) up to the total, across as many cycles as it takes: place `n`
 * plays the cell at offset `n mod cycleSize` of cycle `floor(n / cycleSize)`,
 * generated exactly as the unnamed manager generates that cycle. Workers renew
 * their claims; a place left unrenewed for {@link claimExpiryMs} is
 * reclaimed and started fresh. A place completes only through
 * {@link SeatingStateManager.publishGame}, which moves the staged files under
 * the lock. The summary or game database goes last and proves publication if
 * a worker is lost before the final state write.
 *
 * # Code layout
 *
 * The public manager uses helpers in four sibling modules:
 *   - [`./cycle.js`](cycle.ts): pure cycle math (shuffles, fresh-state, reset).
 *   - [`./cells.js`](cells.ts): pure cell ops (pickCell, get/setCell, status checks).
 *   - [`./places.js`](places.ts): pure place ops for named experiments (expiry, ownership, counts).
 *   - [`./io.js`](io.ts): file lock, atomic state read/write and load/init.
 */

import fs from 'fs';
import { rm } from 'fs/promises';
import os from 'os';
import path from 'path';
import { randomUUID } from 'crypto';
import { setTimeout } from 'node:timers/promises';
import { createLogger } from '../../utils/logger.js';
import { errorMessage } from '../../utils/errors.js';
import { getConfigsDir } from '../../agents/config/load.js';
import { processManager } from '../../agents/runtime/process-manager.js';
import { buildFreshState, resetCycleInPlace } from './cycle.js';
import {
  allCompleted,
  buildSeatingMap,
  getCell,
  getCellStatusCounts as countsHelper,
  isCycleFinished as cycleFinishedHelper,
  pickCell,
  seatingMapsEqual,
  setCell,
  type CellStatusCounts,
} from './cells.js';
import {
  loadOrInit,
  readExperimentUnlocked,
  readStateUnlocked,
  withLock,
  writeStateUnlocked,
} from './io.js';
import { claimExpiryMs, countPlaces, isClaimExpired, ownsPlace } from './places.js';
import type {
  CellEntry,
  CellStatus,
  ExperimentOptions,
  ObservedSeating,
  PlaceEntry,
  SeatingClaim,
  SeatingCycleCell,
  SeatingState,
  SeatingStateManagerOptions,
} from './types.js';
import type { RandomSeedsConfig } from '../../types/config.js';

const logger = createLogger('SeatingState');

/** Default per-cell failure budget when `maxCellFailures` isn't configured. */
const DEFAULT_MAX_CELL_FAILURES = 5;

/**
 * How long `claimNextCell` sleeps between attempts when no cell is claimable
 * right now (peers are still mid-game; nothing pending, nothing stale enough
 * to steal). The wait ends sooner if `processManager.isShuttingDown` flips.
 */
const SEATING_WAIT_RETRY_MS = 60_000;

/** Identifier embedded in `claimedBy` so we can distinguish our own crashes from others'. */
function runnerId(): string {
  return `${os.hostname()}#${process.pid}`;
}

/**
 * Whether a claim belongs to a process on this computer that no longer exists, such as a Vox Deorum
 * that crashed. A reused process number counts as alive, so that claim is only kept longer.
 */
function isAbandoned({ status, claimedBy }: CellEntry): boolean {
  const thisHost = `${os.hostname()}#`;
  if (status !== 'in-progress' || !claimedBy?.startsWith(thisHost)) return false;
  try {
    process.kill(Number(claimedBy.slice(thisHost.length)), 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** Return a claimed cell to `pending` with its other fields unchanged. */
function freeCell(state: SeatingState, { rotation, seedIndex }: SeatingCycleCell, cell: CellEntry): void {
  const { claimedAt: _claimedAt, claimedBy: _claimedBy, ...rest } = cell;
  setCell(state, rotation, seedIndex, { ...rest, status: 'pending' });
}

/** Ensure a folder name selects a single directory within its parent. */
function checkDirectoryName(name: string): void {
  if (!name || name === '.' || name === '..' || path.posix.basename(name) !== name || path.win32.basename(name) !== name) {
    throw new Error(`Invalid directory name: ${name}`);
  }
}

/**
 * Whether a configured seed set is consistent with a loaded game's observed
 * seeds. Only fixed (`!== undefined`) configured fields are checked — an unfixed
 * field means Civ chose the value, so any observed value is acceptable.
 */
function seedsMatchObserved(
  configured: RandomSeedsConfig | undefined,
  observed: RandomSeedsConfig | undefined,
): boolean {
  if (!configured) return true; // "Civ chose" — matches whatever the game has
  if (configured.sync !== undefined && configured.sync !== observed?.sync) return false;
  if (configured.map !== undefined && configured.map !== observed?.map) return false;
  return true;
}

/**
 * Manages the persistent seating × seed cycle for one strategist config.
 *
 * Construction is cheap and side-effect-free: it only stores parameters and
 * pre-computes paths. The disk is touched the first time a public method is
 * called.
 *
 * One manager corresponds to one config name — instances are not interchangeable.
 * Distinct configs (or distinct `(N, K, M)` shapes for the same name) use
 * separate state files automatically. In a named experiment one manager is one
 * worker: it gets a fresh {@link workerId} and shares the experiment's record
 * with every other worker.
 */
export class SeatingStateManager {
  private readonly configName: string;
  /** Named experiment settings, or undefined for the per-config cycle. */
  private readonly experiment?: ExperimentOptions;
  /** Places a named experiment issues in total; `auto` resolves to one cycle. */
  private readonly total: number;
  /** Name used in log and lock messages: the experiment folder's name, or the config name. */
  private readonly label: string;
  /**
   * This worker's identity on its claims: a fresh UUID in a named experiment, so
   * workers that share a host name and process numbering never mix, or
   * `${hostname}#${pid}` otherwise.
   */
  readonly workerId: string;
  /** Slots that take part in the cycle, sorted ascending. Fixes the "i-th configured slot" ordering used by `buildSeatingMap`. */
  private readonly configSlotsSorted: number[];
  /** Seats that take part in the cycle. */
  private readonly totalSeats: number;
  /** Whether seat 0 is the person's own. It and its slot then take no part in the cycle. */
  private readonly personPlays: boolean;
  /** Whether the person's seat has a config slot, which always keeps seat 0. */
  private readonly personSlot: boolean;
  private readonly seedCount: number;
  private readonly seedSets: SeatingStateManagerOptions['seedSets'];
  private readonly maxCellFailures: number;
  private readonly resetCompletedCycles: boolean;
  /**
   * Deterministic seed for `basePerm` / `consumeOrder`. Normalized to `0` for
   * `randomizeSeating: true` (and for the trivial/falsy path, where it's
   * never read). Validated as a non-negative uint32 in the constructor.
   */
  private readonly seatingSeed: number;
  private readonly statePath: string;
  private readonly lockPath: string;
  /**
   * True when the cycle has nothing to schedule — neither seat randomization
   * is requested nor multiple seed sets are configured. In this mode the
   * manager produces an in-memory identity claim per `claimNextCell()` call
   * and never touches the filesystem unless this is a named experiment.
   */
  private readonly trivial: boolean;

  /**
   * Validate options and pre-compute paths + the trivial-mode flag. No disk
   * I/O — the state file is only touched on the first non-trivial public
   * call (`claimNextCell` / `releaseCell` / ...).
   */
  constructor(opts: SeatingStateManagerOptions) {
    if (opts.totalSeats <= 0) {
      throw new Error(`SeatingStateManager: totalSeats must be > 0, got ${opts.totalSeats}`);
    }
    // Without a cycle there is nothing to seat, and a game without seats is valid.
    const seatingDisabled = opts.randomizeSeating === undefined || opts.randomizeSeating === false;
    if (opts.configSlots.length === 0 && (!seatingDisabled || opts.seedCount > 1 || opts.experiment)) {
      throw new Error('SeatingStateManager: configSlots must contain at least one entry');
    }
    if (opts.configSlots.length > opts.totalSeats) {
      throw new Error(
        `SeatingStateManager: configSlots (${opts.configSlots.length}) exceeds totalSeats (${opts.totalSeats})`
      );
    }
    for (const slot of opts.configSlots) {
      if (!Number.isInteger(slot) || slot < 0 || slot >= opts.totalSeats) {
        throw new Error(
          `SeatingStateManager: configSlot ${slot} is out of range [0, ${opts.totalSeats})`
        );
      }
    }
    if (opts.seedCount < 1) {
      throw new Error(`SeatingStateManager: seedCount must be >= 1, got ${opts.seedCount}`);
    }
    if (opts.seedSets.length !== opts.seedCount) {
      throw new Error(
        `SeatingStateManager: seedSets.length (${opts.seedSets.length}) must equal seedCount (${opts.seedCount})`
      );
    }
    if (opts.maxCellFailures !== undefined && opts.maxCellFailures < 1) {
      throw new Error(
        `SeatingStateManager: maxCellFailures must be >= 1, got ${opts.maxCellFailures}`
      );
    }
    if (typeof opts.randomizeSeating === 'number') {
      const s = opts.randomizeSeating;
      if (!Number.isInteger(s) || s < 0 || s > 0xffffffff) {
        throw new Error(`SeatingStateManager: randomizeSeating must be a uint32 integer, got ${s}`);
      }
    }

    this.configName = opts.configName;
    this.personPlays = opts.personPlays ?? false;
    this.personSlot = this.personPlays && opts.configSlots.includes(0);
    this.configSlotsSorted = opts.configSlots.filter(slot => slot !== 0 || !this.personPlays).sort((a, b) => a - b);
    this.totalSeats = this.personPlays ? Math.max(1, opts.totalSeats - 1) : opts.totalSeats;
    this.seedCount = opts.seedCount;
    this.seedSets = opts.seedSets;
    this.maxCellFailures = opts.maxCellFailures ?? DEFAULT_MAX_CELL_FAILURES;
    this.resetCompletedCycles = opts.resetCompletedCycles ?? true;
    // `true` is an alias for seed 0. When seating is disabled (`false` /
    // `undefined`) the manager may still run a cycle for multi-seed configs;
    // in that case seatingSeed defaults to 0 and is never observed by callers.
    this.seatingSeed = typeof opts.randomizeSeating === 'number' ? opts.randomizeSeating : 0;
    // Only literal `false`/`undefined` disable the cycle; `0` is a valid seed
    // that engages the cycle, same as any other number.
    this.trivial = seatingDisabled && opts.seedCount === 1;

    this.experiment = opts.experiment;
    if (opts.experiment) {
      checkDirectoryName(this.configName);
      this.statePath = path.join(opts.experiment.dir, 'seating.json');
      this.workerId = randomUUID();
      this.label = path.basename(opts.experiment.dir);
      // A trivial setup is one identity place per cycle.
      const cycleSize = this.trivial ? 1 : this.totalSeats * this.seedCount;
      this.total = opts.experiment.repetition === 'auto' ? cycleSize : opts.experiment.repetition;
    } else {
      this.statePath = path.join(getConfigsDir(), `${this.configName}.seating.json`);
      this.workerId = runnerId();
      this.label = this.configName;
      this.total = 0;
    }
    this.lockPath = `${this.statePath}.lock`;
  }

  /** Whether games are scheduled over seat rotations or several seed sets. */
  get hasCycle(): boolean {
    return !this.trivial;
  }

  /**
   * Sentinel `claimedAt` returned for trivial-mode claims. Distinct from any
   * real ISO timestamp so a stray `releaseCell` against a trivial claim would
   * be detectable in logs if persistence were ever turned on later.
   */
  private static readonly TRIVIAL_CLAIMED_AT = 'trivial';

  /**
   * Synthesize the identity claim used in trivial mode. configSlot N is
   * placed at seat N (no permutation), and the single configured seed set is
   * returned as-is.
   */
  private buildTrivialClaim(): SeatingClaim {
    const seatingMap: Record<string, number> = this.personSlot ? { 0: 0 } : {};
    for (const slot of this.configSlotsSorted) {
      seatingMap[String(slot)] = slot;
    }
    return {
      rotation: 0,
      seedIndex: 0,
      seatingMap,
      seeds: this.seedSets[0],
      claimedAt: SeatingStateManager.TRIVIAL_CLAIMED_AT,
    };
  }

  /** The seat of every configured slot in one rotation, including the person's own. */
  private seatingMapFor(basePerm: number[], rotation: number): Record<string, number> {
    return { ...(this.personSlot ? { 0: 0 } : {}), ...buildSeatingMap(basePerm, rotation, this.configSlotsSorted, this.personPlays) };
  }

  /**
   * Atomically pick the next cell to run and mark it `in-progress`.
   *
   * Selection priority (under file lock):
   *   1. Own in-progress cell — i.e. we crashed before releasing; resume on the same cell.
   *   2. Next pending cell in the shuffled `consumeOrder`.
   *   3. Stale in-progress cell from someone else (last-resort steal). Stealing
   *      counts as a silent crash: `failureCount` is incremented, and if it
   *      crosses `maxCellFailures` the cell is marked `failed` (skipped) instead.
   *   4. If every cell is strictly `completed`, either reset the cycle
   *      (regenerate `basePerm` and `consumeOrder`, increment
   *      `completedCycles`) and pick the first cell of the new cycle, or
   *      return `null` when `resetCompletedCycles` is disabled.
   *
   * Returns `null` when the cycle is *finished* — either every cell is
   * terminal and at least one is `failed`, or every cell completed while
   * `resetCompletedCycles` is disabled. Callers treat `null` as "stop calling
   * me; we're done".
   *
   * When no cell is pickable *right now* but the cycle isn't finished (peers
   * are still mid-game), this method sleeps for {@link SEATING_WAIT_RETRY_MS}
   * and retries — peers' releases will eventually surface a `pending` cell.
   * The wait short-circuits when `processManager.isShuttingDown` flips, in
   * which case we also return `null` so the caller exits cleanly.
   *
   * With `wait` false, a player is at the dashboard and must not wait for days.
   * Instead of sleeping, cells left by a dead process on this computer go back
   * to `pending` and one is claimed. They come last, so a crashed game keeps its
   * cell while others are free, and they cost no failure: the player starts each
   * game, and a spent budget would close the setup to them for good. Loading the
   * crashed game's save still re-owns its cell through {@link claimMatchingCell}.
   *
   * In a named experiment the claim is a numbered place instead (see
   * {@link claimPlace}), and `null` means no place is free to start right now.
   *
   * @returns A {@link SeatingClaim} carrying everything the session needs to
   *   start the game, or `null` if the cycle is finished / we're shutting down.
   * @throws if `wait` is false and live peers hold every remaining cell.
   */
  async claimNextCell(wait = true): Promise<SeatingClaim | null> {
    if (this.experiment) return processManager.isShuttingDown ? null : this.claimPlace();
    if (this.trivial) {
      // No persistent state in trivial mode — every call returns the same
      // identity claim. Callers can still `releaseCell`/`attachGameID` on it;
      // those are no-ops below.
      return this.buildTrivialClaim();
    }
    const ourId = runnerId();
    let loggedWait = false;

    while (!processManager.isShuttingDown) {
      const outcome = await withLock(this.lockPath, ourId, this.configName, () => {
        const state = loadOrInit({
          statePath: this.statePath,
          configName: this.configName,
          totalSeats: this.totalSeats,
          seedCount: this.seedCount,
          configSlotsSorted: this.configSlotsSorted,
          seatingSeed: this.seatingSeed,
        });
        const now = Date.now();
        if (!wait) {
          // Free a dead process's cells before one could be taken over as stale, which counts as a failure.
          const next = pickCell(state, ourId, now);
          const cell = next && getCell(state, next.rotation, next.seedIndex);
          if (!cell || (cell.status === 'in-progress' && cell.claimedBy !== ourId)) this.releaseAbandoned(state);
        }
        const selected = this.selectClaimable(state, ourId, now);

        if (!selected) {
          return cycleFinishedHelper(state)
            ? { kind: 'finished' as const }
            : { kind: 'wait' as const };
        }

        const { pick, before, failureCount } = selected;
        const { rotation, seedIndex } = pick;
        const claimedAt = new Date(now).toISOString();
        setCell(state, rotation, seedIndex, {
          status: 'in-progress',
          claimedAt,
          claimedBy: ourId,
          // Preserve last gameID until GameSwitched calls attachGameID with the
          // relaunched game's id; useful audit data if we crash before then.
          gameID: before.gameID,
          // Preserve `completedBy` from a prior victory-but-no-archive attempt
          // so the attribution survives the retry; cleared once the new attempt
          // releases (either with success or with a non-victory failure).
          completedBy: before.completedBy,
          failureCount,
        });
        writeStateUnlocked(this.statePath, state);

        const seatingMap = this.seatingMapFor(state.basePerm, rotation);
        const seeds = this.seedSets[seedIndex];

        logger.info(
          `Claimed seating cell rotation=${rotation} seedIndex=${seedIndex} for "${this.configName}" ` +
          `(seatingMap=${JSON.stringify(seatingMap)}, completedCycles=${state.completedCycles}, ` +
          `failureCount=${failureCount ?? 0}/${this.maxCellFailures})`
        );

        const claim: SeatingClaim = { rotation, seedIndex, seatingMap, seeds, claimedAt };
        return { kind: 'claimed' as const, claim };
      });

      if (outcome.kind === 'claimed') return outcome.claim;
      if (outcome.kind === 'finished') {
        logger.info(`Seating cycle "${this.configName}" is finished — no more cells to claim`);
        return null;
      }
      // outcome.kind === 'wait'
      if (!wait) throw new Error('Another Vox Deorum is playing the remaining games of this setup. Start it again when one of them ends.');
      if (!loggedWait) {
        logger.info(
          `No claimable seating cell for "${this.configName}" yet (peers active); ` +
          `retrying every ${SEATING_WAIT_RETRY_MS / 1000}s`
        );
        loggedWait = true;
      }
      await setTimeout(SEATING_WAIT_RETRY_MS);
    }

    // Shutting down — treat as finished so the caller exits its loop.
    return null;
  }

  /**
   * Claim the specific cell that reproduces an already-running (loaded) game,
   * instead of picking the next pending cell.
   *
   * Load/wait mode binds to a save that already has its seeds + seating baked
   * in. Picking a fresh cell (via {@link claimNextCell}) would assign a
   * different seating/seed that fails the session's seed verification, so
   * instead we find the cycle cell whose generated `seatingMap` and seed set
   * match what the game actually has — using the original run's recorded cycle
   * coordinates only as candidates, validated by content — re-own it under our
   * runnerId, and return the claim.
   *
   * Re-owning is deliberate (operator-driven resume), so it does NOT charge the
   * failure budget the way a stale-steal does; `failureCount` is preserved. The
   * returned claim carries the **configured** seed set (`seedSets[seedIndex]`),
   * never the observed seeds — an unfixed index stays `undefined` so the session
   * doesn't verify a value the cycle never fixed.
   *
   * @throws if no cell in the current cycle reproduces the observed setup —
   *   an unknown / non-controlled save, a fresh game, or a cycle whose
   *   `basePerm` drifted since this game started. Callers must surface this
   *   rather than silently fall back to a new cell.
   */
  async claimMatchingCell(observed: ObservedSeating): Promise<SeatingClaim> {
    if (this.experiment) {
      // The cycle-state writer below would replace the experiment's record.
      throw new Error(`Experiment "${this.label}" only starts fresh games; it cannot resume a loaded game`);
    }
    if (this.trivial) {
      // Single identity cell — there is nothing to match; behaves like claimNextCell.
      return this.buildTrivialClaim();
    }
    const observedMap = observed.seatingMap;
    if (!observedMap || Object.keys(observedMap).length === 0) {
      throw new Error(
        `Cannot resume "${this.configName}": the launched game has no seating metadata to ` +
        `match against the cycle (unknown or non-controlled save, or a fresh game).`
      );
    }
    const ourId = runnerId();

    return withLock(this.lockPath, ourId, this.configName, () => {
      const state = loadOrInit({
        statePath: this.statePath,
        configName: this.configName,
        totalSeats: this.totalSeats,
        seedCount: this.seedCount,
        configSlotsSorted: this.configSlotsSorted,
        seatingSeed: this.seatingSeed,
      });

      // Both resolvers throw with a descriptive message when the launched game
      // can't be matched to a cell (drift / unknown game); the throw propagates
      // out of withLock and is surfaced as a session error by the caller.
      const rotation = this.resolveRotation(state, observedMap, observed.rotation);
      const seedIndex = this.resolveSeedIndex(observed.seeds, observed.seedIndex);

      const before = getCell(state, rotation, seedIndex);
      if (before.status === 'in-progress' && before.claimedBy !== ourId) {
        logger.warn(
          `Re-owning seating cell rotation=${rotation} seedIndex=${seedIndex} for "${this.configName}" ` +
          `held in-progress by ${before.claimedBy} to resume the launched game`
        );
      } else if (before.status === 'completed') {
        logger.warn(
          `Re-owning already-completed seating cell rotation=${rotation} seedIndex=${seedIndex} for ` +
          `"${this.configName}" to resume the launched game`
        );
      }

      const now = Date.now();
      const claimedAt = new Date(now).toISOString();
      setCell(state, rotation, seedIndex, {
        status: 'in-progress',
        claimedAt,
        claimedBy: ourId,
        gameID: before.gameID,
        // Deliberate operator resume — preserve the failure budget rather than
        // charging it like a stale-steal/crash.
        failureCount: before.failureCount,
        completedBy: before.completedBy,
      });
      writeStateUnlocked(this.statePath, state);

      const seatingMap = this.seatingMapFor(state.basePerm, rotation);
      const seeds = this.seedSets[seedIndex];
      logger.info(
        `Re-claimed seating cell rotation=${rotation} seedIndex=${seedIndex} for "${this.configName}" ` +
        `to resume launched game (prior status=${before.status}, seatingMap=${JSON.stringify(seatingMap)}, ` +
        `failureCount=${before.failureCount ?? 0}/${this.maxCellFailures})`
      );
      return { rotation, seedIndex, seatingMap, seeds, claimedAt };
    });
  }

  /**
   * Atomically release a claim.
   *
   * The cell becomes `completed` only when both `success` (a `PlayerVictory`
   * was observed) and `archived` (the MCP archive succeeded) are true. Any
   * other combination is treated as a failed attempt: `failureCount` is
   * incremented and the cell goes back to `pending`, or to terminal `failed`
   * once the count reaches `maxCellFailures`.
   *
   * If the on-disk cell has been overwritten since we claimed it (claimedAt
   * mismatch) the release is a no-op — another runner has already taken the
   * slot, and trampling them would corrupt the cycle. Safe to call even if
   * the state file has been deleted between claim and release.
   *
   * In a named experiment only {@link publishGame} completes a place, so a
   * release returns the place for retry (one failed attempt) whatever the
   * flags say, unless its attached game is already published.
   *
   * @param archived  Whether the MCP `GameArchived` notification reported
   *   success. When omitted, defaults to `success` for backward compatibility
   *   with call sites that pre-date the archive-gating change.
   */
  async releaseCell(claim: SeatingClaim, success: boolean, archived?: boolean): Promise<void> {
    if (this.experiment) return this.releasePlace(claim, success);
    if (this.trivial) return;
    const ourId = runnerId();
    const isArchived = archived ?? success;

    return withLock(this.lockPath, ourId, this.configName, () => {
      const existing = readStateUnlocked(this.statePath);
      if (!existing) {
        logger.warn(`State file for "${this.configName}" missing on release; ignoring`);
        return;
      }
      const cell = getCell(existing, claim.rotation, claim.seedIndex);
      if (cell.status !== 'in-progress' || cell.claimedAt !== claim.claimedAt) {
        logger.warn(
          `Skipping release for "${this.configName}" cell rotation=${claim.rotation} seedIndex=${claim.seedIndex}: ` +
          `state has status=${cell.status} claimedAt=${cell.claimedAt} ` +
          `(expected in-progress @ ${claim.claimedAt})`
        );
        return;
      }

      if (success && isArchived) {
        setCell(existing, claim.rotation, claim.seedIndex, {
          status: 'completed',
          gameID: cell.gameID,
          // failureCount is preserved as audit history — resetting would hide
          // chronic offenders that ultimately succeeded.
          failureCount: cell.failureCount,
          archivedAt: new Date().toISOString(),
          completedBy: ourId,
        });
        writeStateUnlocked(this.statePath, existing);
        logger.info(
          `Released cell rotation=${claim.rotation} seedIndex=${claim.seedIndex} for "${this.configName}" ` +
          `as completed (gameID=${cell.gameID ?? 'unknown'}, completedBy=${ourId}, failureCount=${cell.failureCount ?? 0})`
        );
        return;
      }

      // Failure branch (also covers victory-but-archive-missing).
      const archiveMiss = success && !isArchived;
      if (archiveMiss) {
        logger.warn(
          `Cell rotation=${claim.rotation} seedIndex=${claim.seedIndex} for "${this.configName}": ` +
          `victory observed but archive missing; treating as failure for retry`
        );
      }

      const newFailureCount = (cell.failureCount ?? 0) + 1;
      const newStatus: CellStatus = newFailureCount >= this.maxCellFailures ? 'failed' : 'pending';
      setCell(existing, claim.rotation, claim.seedIndex, {
        status: newStatus,
        gameID: cell.gameID, // preserve last attempted gameID for forensics
        failureCount: newFailureCount,
        // Record the runner on the archive-miss path so we keep attribution
        // for the next retry; clear it on non-victory failures (the cell will
        // be re-attempted from scratch and there's no completion to attribute).
        completedBy: archiveMiss ? ourId : cell.completedBy,
      });
      writeStateUnlocked(this.statePath, existing);
      logger.info(
        `Released cell rotation=${claim.rotation} seedIndex=${claim.seedIndex} for "${this.configName}" ` +
        `as ${newStatus} (failureCount=${newFailureCount}/${this.maxCellFailures})`
      );
    });
  }

  /** Give back a claim whose game was never launched, without counting a failed attempt. */
  async cancelClaim(claim: SeatingClaim): Promise<void> {
    if (this.experiment || this.trivial) return;
    return withLock(this.lockPath, runnerId(), this.configName, () => {
      const state = readStateUnlocked(this.statePath);
      if (!state) return;
      const cell = getCell(state, claim.rotation, claim.seedIndex);
      if (cell.status !== 'in-progress' || cell.claimedAt !== claim.claimedAt) return;
      freeCell(state, claim, cell);
      writeStateUnlocked(this.statePath, state);
    });
  }

  /**
   * Bind the gameID reported by Civ's `GameSwitched` to the in-progress cell
   * holding the supplied claim. Idempotent (re-setting the same gameID is a
   * no-op); crash-recovery within the same claim simply overwrites with the
   * relaunched game's id.
   *
   * No-ops with a warning if the cell has been stolen since the claim
   * (claimedAt mismatch) or if the state file has gone missing.
   */
  async attachGameID(claim: SeatingClaim, gameID: string): Promise<void> {
    if (this.experiment) return this.attachPlace(claim, gameID);
    if (this.trivial) return;
    const ourId = runnerId();
    return withLock(this.lockPath, ourId, this.configName, () => {
      const state = readStateUnlocked(this.statePath);
      if (!state) {
        logger.warn(`State file for "${this.configName}" missing on attachGameID; ignoring`);
        return;
      }
      const cell = getCell(state, claim.rotation, claim.seedIndex);
      if (cell.status !== 'in-progress' || cell.claimedAt !== claim.claimedAt) {
        logger.warn(
          `Skipping attachGameID for "${this.configName}" cell rotation=${claim.rotation} seedIndex=${claim.seedIndex}: ` +
          `state has status=${cell.status} claimedAt=${cell.claimedAt} ` +
          `(expected in-progress @ ${claim.claimedAt})`
        );
        return;
      }
      if (cell.gameID === gameID) return; // idempotent — skip the write
      setCell(state, claim.rotation, claim.seedIndex, { ...cell, gameID });
      writeStateUnlocked(this.statePath, state);
      logger.info(
        `Attached gameID=${gameID} to seating cell rotation=${claim.rotation} seedIndex=${claim.seedIndex} for "${this.configName}"`
      );
    });
  }

  /**
   * Returns true iff every cell of the current cycle is in a terminal state
   * (`completed` or `failed`). Used by the auto-repetition loop to exit cleanly
   * when failed cells block strict completion. Read-only but still goes through
   * the lock to avoid observing a torn state mid-write.
   */
  async isCycleFinished(): Promise<boolean> {
    if (this.experiment) {
      const counts = await this.getCellStatusCounts();
      return counts.completed + counts.failed === this.total;
    }
    if (this.trivial) return false;
    const ourId = runnerId();
    return withLock(this.lockPath, ourId, this.configName, () => {
      const state = loadOrInit({
        statePath: this.statePath,
        configName: this.configName,
        totalSeats: this.totalSeats,
        seedCount: this.seedCount,
        configSlotsSorted: this.configSlotsSorted,
        seatingSeed: this.seatingSeed,
      });
      return cycleFinishedHelper(state);
    });
  }

  /**
   * Returns true iff every cell of the current cycle is strictly `completed`.
   * Retained for the auto-repetition loop in `console.ts` until it's switched
   * to the more permissive {@link isCycleFinished}.
   */
  async isCycleComplete(): Promise<boolean> {
    if (this.experiment) return (await this.getCellStatusCounts()).completed === this.total;
    if (this.trivial) return false;
    const ourId = runnerId();
    return withLock(this.lockPath, ourId, this.configName, () => {
      const state = loadOrInit({
        statePath: this.statePath,
        configName: this.configName,
        totalSeats: this.totalSeats,
        seedCount: this.seedCount,
        configSlotsSorted: this.configSlotsSorted,
        seatingSeed: this.seatingSeed,
      });
      return allCompleted(state);
    });
  }

  /**
   * Aggregate cell counts by status across the current cycle — used for
   * operator summaries. In a named experiment the counts cover the places up to
   * the total (unissued places count as pending), so they add up to the total.
   */
  async getCellStatusCounts(): Promise<CellStatusCounts> {
    if (this.experiment) {
      return this.withExperimentLock(() => countPlaces(readExperimentUnlocked(this.statePath), this.total));
    }
    if (this.trivial) {
      // No persistent cells in trivial mode — report a single perpetually-pending
      // cell so operator summaries don't surface a zero state.
      return { completed: 0, failed: 0, pending: 1, inProgress: 0 };
    }
    const ourId = runnerId();
    return withLock(this.lockPath, ourId, this.configName, () => {
      const state = loadOrInit({
        statePath: this.statePath,
        configName: this.configName,
        totalSeats: this.totalSeats,
        seedCount: this.seedCount,
        configSlotsSorted: this.configSlotsSorted,
        seatingSeed: this.seatingSeed,
      });
      return countsHelper(state);
    });
  }

  /**
   * Record that this worker is still playing `claim`'s place. Call it about
   * once a minute until the place is published or released; a place left
   * unrenewed for {@link claimExpiryMs} goes to the next worker that looks
   * for work. Always true outside a named experiment.
   *
   * @returns false when this worker no longer holds the place, so its game
   *   can no longer be published or released.
   */
  async renewClaim(claim: SeatingClaim): Promise<boolean> {
    if (!this.experiment) return true;
    return this.withExperimentLock(() => {
      const state = readExperimentUnlocked(this.statePath);
      const entry = state?.places[String(claim.place)];
      if (!state || !ownsPlace(entry, this.workerId, claim)) {
        logger.warn(`Cannot renew place ${claim.place} of "${this.label}": this worker no longer holds it`);
        return false;
      }
      entry.renewedAt = new Date().toISOString();
      writeStateUnlocked(this.statePath, state);
      return true;
    });
  }

  /**
   * The folder where this worker stages `claim`'s publication before
   * {@link publishGame}. It sits on the experiment's filesystem outside the
   * archive tree, so each file can be renamed, and it is named after the
   * place and worker, so a worker that reclaims an abandoned place can discard
   * the old copy. Staged files never count. The caller creates the folder and
   * removes it after publishing, whatever the result.
   */
  stagingDir(claim: SeatingClaim): string {
    if (!this.experiment || claim.place === undefined || claim.attempt === undefined) {
      throw new Error('stagingDir needs a named experiment claim');
    }
    return this.stagingPath(claim.place, this.workerId, claim.attempt);
  }

  /**
   * Publish the staged files under the claim lock. Record the last filename
   * before moving anything so release or expiry can recognize a finished game
   * even if the worker stops before updating seating.json.
   *
   * @returns false if the worker no longer owns this place and game.
   */
  async publishGame(claim: SeatingClaim, gameID: string, last: string): Promise<boolean> {
    const experiment = this.experiment;
    if (!experiment) throw new Error('publishGame needs a named experiment');
    return this.withExperimentLock(() => {
      const state = readExperimentUnlocked(this.statePath);
      const key = String(claim.place);
      const entry = state?.places[key];
      if (!state || !ownsPlace(entry, this.workerId, claim) || entry.gameID !== gameID) {
        logger.warn(
          `Not publishing game ${gameID} as place ${claim.place} of "${this.label}": ` +
          `this worker no longer holds the place with that game`
        );
        return false;
      }
      if (!this.isPublished(entry)) {
        const stage = this.stagingDir(claim);
        const group = experiment.flat ? '.' : path.posix.join('mcp-server', 'archive', this.configName);
        const destination = path.join(experiment.dir, group);
        const files = fs.readdirSync(stage);
        if (!files.includes(last)) throw new Error(`Missing staged file ${last}`);
        fs.mkdirSync(destination, { recursive: true });
        for (const name of files) {
          const target = path.join(destination, name);
          if (fs.existsSync(target)) throw new Error(`${target} already exists`);
        }
        entry.gameFile = path.posix.join(group, last);
        writeStateUnlocked(this.statePath, state);
        for (const name of files) {
          if (name !== last) fs.renameSync(path.join(stage, name), path.join(destination, name));
        }
        fs.renameSync(path.join(stage, last), path.join(destination, last));
      }
      state.places[key] = this.completedEntry(entry, this.workerId);
      writeStateUnlocked(this.statePath, state);
      logger.info(`Published game ${gameID} as place ${claim.place} of ${this.total} in "${this.label}"`);
      return true;
    });
  }

  /**
   * Claim the lowest-numbered place that is free: never issued, released for
   * retry, or held by a worker that stopped renewing. An unrenewed place is
   * settled first. If its game is already published it is recorded as
   * completed; otherwise it costs one attempt and is reclaimed, or given up
   * once the attempt budget is spent. Returns null at once when every place
   * up to the total is completed, given up or held by a live worker.
   */
  private async claimPlace(): Promise<SeatingClaim | null> {
    const abandoned: string[] = [];
    const claim = await this.withExperimentLock(() => {
      const state = readExperimentUnlocked(this.statePath) ?? { places: {} };
      const now = Date.now();
      let changed = false;
      for (let place = 0; place < this.total; place++) {
        const key = String(place);
        let entry: PlaceEntry | undefined = state.places[key];
        if (entry?.status === 'in-progress') {
          if (!isClaimExpired(entry, now)) continue;
          const holder = entry.claimedBy ?? 'unknown';
          abandoned.push(this.stagingPath(place, holder, entry.failureCount ?? 0));
          changed = true;
          if (this.isPublished(entry)) {
            state.places[key] = this.completedEntry(entry, holder);
            logger.warn(
              `Place ${place} of "${this.label}": ${holder} stopped renewing after publishing game ` +
              `${entry.gameID}; recorded it as completed`
            );
            continue;
          }
          entry = this.chargeFailure(entry);
          state.places[key] = entry;
          logger.warn(
            `Place ${place} of "${this.label}": ${holder} stopped renewing; ` +
            `${entry.status === 'failed' ? 'giving it up' : 'reclaiming it'} ` +
            `(failureCount=${entry.failureCount}/${this.maxCellFailures})`
          );
          if (entry.status === 'failed') continue;
        } else if (entry && entry.status !== 'pending') {
          continue;
        }

        const claimedAt = new Date(now).toISOString();
        state.places[key] = {
          status: 'in-progress',
          claimedAt,
          claimedBy: this.workerId,
          renewedAt: claimedAt,
          // A new attempt must attach its own game before it can publish.
          failureCount: entry?.failureCount,
        };
        const claim = this.dealPlace(place, claimedAt, entry?.failureCount ?? 0);
        writeStateUnlocked(this.statePath, state);
        logger.info(
          `Claimed place ${place} of ${this.total} in "${this.label}" as worker ${this.workerId} ` +
          `(rotation=${claim.rotation}, seedIndex=${claim.seedIndex}, seatingMap=${JSON.stringify(claim.seatingMap)}, ` +
          `failureCount=${entry?.failureCount ?? 0}/${this.maxCellFailures})`
        );
        return claim;
      }
      if (changed) writeStateUnlocked(this.statePath, state);
      return null;
    });

    // Abandoned staging copies never count; discard them outside the lock.
    for (const dir of abandoned) {
      try {
        await rm(dir, { recursive: true, force: true });
      } catch (err) {
        logger.warn(`Failed to remove abandoned staging folder ${dir}: ${errorMessage(err)}`);
      }
    }
    if (!claim) logger.info(`No place left to start in "${this.label}"`);
    return claim;
  }

  /** Named-experiment release: see {@link releaseCell}. */
  private async releasePlace(claim: SeatingClaim, success: boolean): Promise<void> {
    await this.withExperimentLock(() => {
      const state = readExperimentUnlocked(this.statePath);
      const key = String(claim.place);
      const entry = state?.places[key];
      if (!state || !ownsPlace(entry, this.workerId, claim)) {
        logger.warn(`Skipping release of place ${claim.place} in "${this.label}": this worker no longer holds it`);
        return;
      }
      if (this.isPublished(entry)) {
        state.places[key] = this.completedEntry(entry, this.workerId);
        writeStateUnlocked(this.statePath, state);
        logger.info(`Place ${claim.place} of "${this.label}": game ${entry.gameID} is already published; recorded as completed`);
        return;
      }
      if (success) {
        logger.warn(`Place ${claim.place} of "${this.label}" has no published game; releasing it for retry`);
      }
      const released = this.chargeFailure(entry);
      state.places[key] = released;
      writeStateUnlocked(this.statePath, state);
      logger.info(
        `Released place ${claim.place} of "${this.label}" as ${released.status} ` +
        `(failureCount=${released.failureCount}/${this.maxCellFailures})`
      );
    });
  }

  /** Named-experiment attach: see {@link attachGameID}. */
  private async attachPlace(claim: SeatingClaim, gameID: string): Promise<void> {
    await this.withExperimentLock(() => {
      const state = readExperimentUnlocked(this.statePath);
      const entry = state?.places[String(claim.place)];
      if (!state || !ownsPlace(entry, this.workerId, claim)) {
        logger.warn(`Skipping attachGameID for place ${claim.place} in "${this.label}": this worker no longer holds it`);
        return;
      }
      checkDirectoryName(gameID);
      if (entry.gameID === gameID) return;
      entry.gameID = gameID;
      delete entry.gameFile;
      delete entry.gameFolder;
      writeStateUnlocked(this.statePath, state);
      logger.info(`Attached gameID=${gameID} to place ${claim.place} of "${this.label}"`);
    });
  }

  /**
   * Deal place `place`: generate its cycle exactly as the unnamed manager
   * generates cycle number `floor(place / cycleSize)` and take the cell at the
   * place's offset in that cycle's consume order. A trivial setup deals the
   * identity seating with the single seed set.
   */
  private dealPlace(place: number, claimedAt: string, attempt: number): SeatingClaim {
    if (this.trivial) return { ...this.buildTrivialClaim(), place, claimedAt, attempt };
    const cycleSize = this.totalSeats * this.seedCount;
    const cycle = buildFreshState({
      totalSeats: this.totalSeats,
      seedCount: this.seedCount,
      configSlotsSorted: this.configSlotsSorted,
      completedCycles: Math.floor(place / cycleSize),
      seatingSeed: this.seatingSeed,
    });
    const { rotation, seedIndex } = cycle.consumeOrder[place % cycleSize];
    return {
      place,
      attempt,
      rotation,
      seedIndex,
      seatingMap: this.seatingMapFor(cycle.basePerm, rotation),
      seeds: this.seedSets[seedIndex],
      claimedAt,
    };
  }

  /** Charge one failed attempt: back to pending, or given up once the budget is spent. */
  private chargeFailure(entry: PlaceEntry): PlaceEntry {
    const failureCount = (entry.failureCount ?? 0) + 1;
    return {
      status: failureCount >= this.maxCellFailures ? 'failed' : 'pending',
      gameID: entry.gameID,
      gameFile: entry.gameFile,
      gameFolder: entry.gameFolder,
      failureCount,
    };
  }

  /** The completed form of a published place. */
  private completedEntry(entry: PlaceEntry, completedBy: string): PlaceEntry {
    return {
      status: 'completed',
      gameID: entry.gameID,
      gameFile: entry.gameFile,
      gameFolder: entry.gameFolder,
      failureCount: entry.failureCount,
      archivedAt: new Date().toISOString(),
      completedBy,
    };
  }

  /** A shared archive directory can contain other games or a partial publication. */
  private isPublished(entry: PlaceEntry): boolean {
    const target = entry.gameFile ?? entry.gameFolder;
    if (!target) return false;
    const stat = fs.statSync(path.join(this.experiment!.dir, target), { throwIfNoEntry: false });
    return entry.gameFile ? !!stat?.isFile() : !!stat?.isDirectory();
  }

  /** Staging folder of `workerId`'s attempt at `place`; see {@link stagingDir}. */
  private stagingPath(place: number, workerId: string, attempt: number): string {
    const name = `${place}-${workerId}-${attempt}`;
    checkDirectoryName(name);
    return path.join(this.experiment!.dir, 'staging', name);
  }

  /** Run `fn` under the experiment's lock, creating the experiment folder on first use. */
  private withExperimentLock<T>(fn: () => T): Promise<T> {
    fs.mkdirSync(this.experiment!.dir, { recursive: true });
    return withLock(this.lockPath, this.workerId, this.label, fn);
  }

  /** Return cells left by a dead process on this computer to `pending`, uncharged. */
  private releaseAbandoned(state: SeatingState): void {
    for (const { rotation, seedIndex } of state.consumeOrder) {
      const cell = getCell(state, rotation, seedIndex);
      if (!isAbandoned(cell)) continue;
      logger.warn(
        `Taking back seating cell rotation=${rotation} seedIndex=${seedIndex} for "${this.configName}": ` +
        `${cell.claimedBy} no longer runs`
      );
      freeCell(state, { rotation, seedIndex }, cell);
    }
  }

  /**
   * Walks the pick priorities and returns the cell to claim plus the previous
   * `CellEntry` (so the caller can preserve `gameID` / `failureCount`) and the
   * `failureCount` value to record on the new in-progress claim.
   *
   * Returns `null` when no cell is currently pickable (caller decides whether
   * to treat that as `finished` or `wait` based on `isCycleFinished`).
   *
   * Stale steals from other runners count toward the failure budget: if a
   * steal would push the count to `maxCellFailures`, the cell is marked
   * `failed` instead and the next candidate is picked. Mutations to `state`
   * during stale-steal resolution stay in memory until the caller's final
   * `writeStateUnlocked`.
   */
  private selectClaimable(
    state: SeatingState,
    ourId: string,
    now: number,
  ): { pick: SeatingCycleCell; before: CellEntry; failureCount: number | undefined } | null {
    for (;;) {
      let pick = pickCell(state, ourId, now);
      if (!pick && allCompleted(state)) {
        if (!this.resetCompletedCycles) return null;
        resetCycleInPlace(state);
        logger.warn(
          `Seating cycle "${this.configName}" completed (cycle #${state.completedCycles}); regenerated for next cycle`
        );
        pick = pickCell(state, ourId, now);
      }
      if (!pick) return null;

      const before = getCell(state, pick.rotation, pick.seedIndex);
      const isStaleSteal = before.status === 'in-progress' && before.claimedBy !== ourId;

      if (!isStaleSteal) {
        return { pick, before, failureCount: before.failureCount };
      }

      const incremented = (before.failureCount ?? 0) + 1;
      if (incremented >= this.maxCellFailures) {
        setCell(state, pick.rotation, pick.seedIndex, {
          status: 'failed',
          gameID: before.gameID,
          failureCount: incremented,
          // Preserve attribution from a prior victory-but-no-archive attempt;
          // we don't have a completion of our own to record on a stale-steal.
          completedBy: before.completedBy,
        });
        logger.warn(
          `Marking seating cell rotation=${pick.rotation} seedIndex=${pick.seedIndex} for "${this.configName}" ` +
          `as failed (silent-crash budget exhausted at ${incremented}/${this.maxCellFailures})`
        );
        continue;
      }
      return { pick, before, failureCount: incremented };
    }
  }

  /**
   * Resolve the rotation of the cycle cell that reproduces a loaded game's
   * seating map, for {@link claimMatchingCell}.
   *
   * A recorded `seatingRotation` hint (written by the original run) is
   * authoritative: it must still reproduce `observedMap` under the current
   * `basePerm`. If it doesn't — out of range, or the map no longer matches — the
   * cycle drifted (config edited or reset) since this game started, so we throw
   * rather than silently rebind to whichever rotation happens to match now. With
   * a single config slot every seat is reachable in any `basePerm`, so a blind
   * scan would always "match" the wrong cell and corrupt cycle accounting.
   *
   * Only a *missing* hint (legacy save) falls back to a best-effort content
   * scan. Throws when nothing reproduces the map.
   */
  private resolveRotation(
    state: SeatingState,
    observedMap: Record<string, number>,
    hint: number | undefined,
  ): number {
    const matches = (rotation: number): boolean =>
      seatingMapsEqual(this.seatingMapFor(state.basePerm, rotation), observedMap);
    if (hint !== undefined) {
      if (Number.isInteger(hint) && hint >= 0 && hint < state.totalSeats && matches(hint)) {
        return hint;
      }
      throw new Error(
        `Recorded seatingRotation=${hint} for "${this.configName}" no longer reproduces the launched ` +
        `game's seating map (${JSON.stringify(observedMap)}); the cycle drifted since this game started ` +
        `(config shape changed or the cycle was reset). Refusing to assign a different cell.`
      );
    }
    for (let rotation = 0; rotation < state.totalSeats; rotation++) {
      if (matches(rotation)) return rotation;
    }
    throw new Error(
      `No seating rotation for "${this.configName}" reproduces the launched game's seating map ` +
      `(${JSON.stringify(observedMap)}); refusing to assign a new cell.`
    );
  }

  /**
   * Resolve the seedIndex of the cycle cell for a loaded game, for
   * {@link claimMatchingCell}. A single seed set leaves only one choice.
   * Otherwise a recorded `seatingSeedIndex` hint is authoritative: it must be in
   * range and its seed set must still match the observed seeds, else the
   * `randomSeeds` config drifted (reordered / changed) and we throw rather than
   * rebind to a different seed cell. Only a *missing* hint (legacy save) falls
   * back to matching by observed seeds. Throws when nothing matches.
   */
  private resolveSeedIndex(
    observedSeeds: RandomSeedsConfig | undefined,
    hint: number | undefined,
  ): number {
    if (this.seedCount === 1) return 0;
    if (hint !== undefined) {
      if (
        Number.isInteger(hint) && hint >= 0 && hint < this.seedCount &&
        seedsMatchObserved(this.seedSets[hint], observedSeeds)
      ) {
        return hint;
      }
      throw new Error(
        `Recorded seatingSeedIndex=${hint} for "${this.configName}" is out of range or its seed set no ` +
        `longer matches the launched game's seeds (${JSON.stringify(observedSeeds ?? {})}); the randomSeeds ` +
        `config drifted since this game started. Refusing to assign a different cell.`
      );
    }
    for (let seedIndex = 0; seedIndex < this.seedCount; seedIndex++) {
      if (seedsMatchObserved(this.seedSets[seedIndex], observedSeeds)) return seedIndex;
    }
    throw new Error(
      `No seed set for "${this.configName}" matches the launched game's seeds ` +
      `(${JSON.stringify(observedSeeds ?? {})}); refusing to assign a new cell.`
    );
  }
}
