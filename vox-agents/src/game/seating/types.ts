/**
 * @module game/seating/types
 *
 * Shared types for the persistent seating × seed cycle scheduler.
 * See {@link ./state.ts} for the manager that operates on these.
 */

import type { RandomSeedsConfig } from '../../types/config.js';

export type CellStatus = 'pending' | 'in-progress' | 'completed' | 'failed';

/**
 * Persistent record of a single (rotation, seedIndex) cell.
 *
 * The optional fields below carry per-cell history that lets operators trace
 * archive mismatches and lets the manager enforce a bounded retry budget. A
 * cell only ever completes with one gameID (the one that was successfully
 * archived); the field is overwritten on each new GameSwitched so re-claims
 * and crash-recoveries simply replace it.
 */
export interface CellEntry {
  status: CellStatus;
  /** ISO timestamp when the cell was claimed. Present only for `in-progress`. */
  claimedAt?: string;
  /**
   * `${hostname}#${pid}` of the claiming runner, or the worker UUID in a named
   * experiment. Present only for `in-progress`.
   */
  claimedBy?: string;
  /**
   * Civ V gameID associated with this cell:
   *   - `in-progress`: the current attempt's gameID (set via `attachGameID` on GameSwitched).
   *   - `completed`:   the gameID whose archive succeeded.
   *   - `failed`/`pending`: the last attempted gameID (for forensics).
   */
  gameID?: string;
  /**
   * Total crashes / archive-misses observed on this cell since the cycle began.
   * Reaching `maxCellFailures` flips the cell to terminal `failed`.
   */
  failureCount?: number;
  /** ISO timestamp of the successful archive notification. Set together with `status='completed'`. */
  archivedAt?: string;
  /**
   * `${hostname}#${pid}` of the runner that completed the game on this cell,
   * or the worker UUID that published a place in a named experiment.
   * Set whenever the underlying game reached `PlayerVictory` (regardless of
   * archive outcome — both the `completed` branch and the archive-but-missing
   * failure branch record it). Lets operators attribute games across machines
   * in a shared cycle, and preserves attribution when an otherwise-successful
   * game gets retried due to a missed archive notification.
   */
  completedBy?: string;
}

/**
 * One numbered game ("place") of a named experiment. Places are numbered from 0
 * across cycles; place `n` plays the cell at offset `n mod cycleSize` of cycle
 * `floor(n / cycleSize)`. The statuses, failure budget and attribution are the
 * same as for a cycle cell.
 */
export interface PlaceEntry extends CellEntry {
  /** ISO timestamp of the holder's last renewal. Present only for `in-progress`. */
  renewedAt?: string;
  /** Last file published, relative to the experiment: the summary or, without retention, the game DB. */
  gameFile?: string;
  /** Earlier workers published a directory per game instead. */
  gameFolder?: string;
}

/** On-disk progress record of a named experiment, `<experiment>/seating.json`. */
export interface ExperimentState {
  /** `places[String(n)]` for every place issued so far. */
  places: Record<string, PlaceEntry>;
}

/** Shared progress settings for a named experiment. */
export interface ExperimentOptions {
  /** The experiment's shared directory, e.g. `/results/hard-ai`. */
  dir: string;
  /** Put game files beside seating.json when the experiment already names the archive group. */
  flat?: boolean;
  /** Total game count, or `auto` for one seating × seed cycle. */
  repetition: number | 'auto';
}

/** Coordinate of one scheduled seating rotation and seed set pairing. */
export interface SeatingCycleCell {
  rotation: number;
  seedIndex: number;
}

/** On-disk schema for a config's seating cycle state. */
export interface SeatingState {
  /** Number of seats that rotate. Seat 0 is not one of them when a person plays it. */
  totalSeats: number;
  /** Sorted ascending. The configured `llmPlayers` keys. */
  configSlots: number[];
  /** Total number of seeds. */
  seedCount: number;
  /**
   * Seed used to derive `basePerm` and `consumeOrder` deterministically.
   * On every cycle reset the effective seed is `seatingSeed + completedCycles`,
   * so cycles vary while remaining reproducible from the original config seed.
   */
  seatingSeed: number;
  /** Random permutation of `[0..totalSeats-1]`. */
  basePerm: number[];
  /** Shuffled order of all cycle cells; consumed front-to-back. */
  consumeOrder: SeatingCycleCell[];
  /** Two-level map: `cells[String(rotation)][String(seedIndex)] = entry`. Missing keys = pending. */
  cells: Record<string, Record<string, CellEntry>>;
  /** How many cycles have fully completed (each = N*M successful games). */
  completedCycles: number;
}

/**
 * What a loaded game reports about its own seating + seeds, used by
 * `claimMatchingCell` to recover the cycle cell the save belongs to (load/wait
 * mode). `seatingMap` is the authoritative content match; `rotation`/`seedIndex`
 * are the original run's recorded coordinates, used only as validated hints.
 */
export interface ObservedSeating {
  /** configSlot (string) → actual player ID, from the original run's `seatingMap` metadata. */
  seatingMap?: Record<string, number>;
  /** Civ's observed pregame seeds for the loaded game (`syncRandSeed`/`mapRandSeed`). */
  seeds?: RandomSeedsConfig;
  /** Recorded `seatingRotation` (audit hint; validated against `seatingMap` content). */
  rotation?: number;
  /** Recorded `seatingSeedIndex` (audit hint; validated against observed seeds). */
  seedIndex?: number;
}

/** Result of a successful claim — pass to `releaseCell` when the game ends. */
export interface SeatingClaim {
  /** Place number in a named experiment; absent for unnamed runs. */
  place?: number;
  /** Attempt number (zero-based), distinguishing retries of the same place. */
  attempt?: number;
  rotation: number;
  seedIndex: number;
  /** Mapping configSlot (string) → actual game player ID for this game. */
  seatingMap: Record<string, number>;
  /** Seed set for this game; undefined if no fixed seeds were configured for this index. */
  seeds?: RandomSeedsConfig;
  /** ISO timestamp recorded on the cell at claim time; used to detect drift on release. */
  claimedAt: string;
}

/** Constructor parameters for `SeatingStateManager`. */
export interface SeatingStateManagerOptions {
  configName: string;
  /** The `Object.keys(llmPlayers).map(Number)` set — order-insensitive. */
  configSlots: number[];
  /** N — total game player slots (typically `max(configSlot) + 1`). */
  totalSeats: number;
  /** Whether a person plays seat 0 themselves, so only the other seats rotate. Defaults to `false`. */
  personPlays?: boolean;
  /** M — number of seed sets to cycle through (always equal to `seedSets.length`). */
  seedCount: number;
  /**
   * The seed sets to associate with each seedIndex. `undefined` entries mean
   * "let Civ choose" for that index. Length must equal `seedCount`.
   */
  seedSets: Array<RandomSeedsConfig | undefined>;
  /**
   * Total crashes / archive-misses tolerated per cell before it becomes
   * terminal `failed` (and is excluded from `pickCell`). Defaults to 5.
   */
  maxCellFailures?: number;
  /**
   * Whether a strictly completed cycle should be regenerated on the next
   * claim. Defaults to true so explicit numeric repetitions can continue into
   * a fresh cycle; auto-repetition disables this to stop after one cycle.
   */
  resetCompletedCycles?: boolean;
  /**
   * Whether the configured slots should be randomized across seats.
   *
   * - `false` / `undefined` AND `seedSets.length === 1`: cycle is trivial —
   *   the manager returns an identity claim. Unnamed runs skip all filesystem
   *   persistence (no `*.seating.json`, no lock); named runs persist each place.
   * - `true`: alias for `0` — engages the cycle with seed `0`.
   * - `<uint32>`: engages the cycle with that seed. Both `basePerm` and
   *   `consumeOrder` are derived from `seedrandom(seed + completedCycles)`,
   *   so the cycle is reproducible across machines and advances across
   *   cycle resets.
   *
   * Defaults to `false`.
   */
  randomizeSeating?: boolean | number;
  /**
   * Share numbered places with every worker of a named experiment through
   * `<dir>/seating.json`. Unset keeps the per-config cycle file.
   */
  experiment?: ExperimentOptions;
}
