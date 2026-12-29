/**
 * @module strategist/session/seating-options
 *
 * Pure helpers for the seats of a `StrategistSessionConfig`: the seating manager's options, shared
 * by the strategist loop and by any caller that needs to inspect the cycle without owning a
 * session, and the seats that run a leader.
 */

import type { StrategistSessionConfig } from '../../types/config.js';
import { majorSeats } from '../../game/game-settings.js';
import { validateRandomSeedsList } from '../../game/random-seeds.js';
import type { SeatingStateManagerOptions } from '../../game/seating/types.js';

/**
 * Describe a config's seating and seed cycle for the seating manager. A named experiment numbers its
 * games by cycle size, so it keeps rotating only up to the highest configured slot: a larger cycle
 * would renumber the experiments already in progress.
 */
export function buildSeatingManagerOptions(config: StrategistSessionConfig, namedExperiment = false): SeatingStateManagerOptions {
  const configSlots = Object.keys(config.llmPlayers).map(Number);
  const seedSets = validateRandomSeedsList(config.randomSeeds);
  return {
    configName: config.name,
    configSlots,
    // Every player a new game gets, including the one that makes the count even.
    totalSeats: namedExperiment && configSlots.length ? Math.max(...configSlots) + 1 : majorSeats(config),
    personPlays: !config.autoPlay,
    seedCount: seedSets.length,
    seedSets,
    randomizeSeating: config.randomizeSeating,
  };
}

/**
 * Leave out the entry for seat 0 when a person plays it, as seating a loaded game does. Returns the
 * config itself when there is nothing to leave out.
 */
export function withoutPersonSeat(config: StrategistSessionConfig): StrategistSessionConfig {
  if (config.autoPlay || !config.llmPlayers[0] || config.llmPlayers[0].strategist === 'human-strategist') return config;
  const { 0: _person, ...llmPlayers } = config.llmPlayers;
  return { ...config, llmPlayers };
}
