/**
 * @module strategist/seats/seat-setup
 *
 * Seats a saved setup on the players of a game it did not launch, such as a loaded save or a game
 * started from Civ V's own menu.
 */

import type { PlayerConfig, StrategistSessionConfig } from '../../types/config.js';

/** A setup's seats in one game: the seats that have a player, and the player ID each one has. */
export interface SeatedSetup {
  llmPlayers: Record<number, PlayerConfig>;
  seatingMap: Record<string, number>;
}

/**
 * Place a setup's seats on the major players a game has. A seat keeps the player the game recorded
 * for it, then takes the player with its own number, then the first player without a seat, so the
 * first seats get the first computer players. Seats without a player are left out, and computer
 * players without a seat get a built-in AI seat, whose diplomat can still talk. A setup without
 * seats stays empty.
 *
 * @param setup - The setup to seat; it is not changed
 * @param majors - Every major player ID in the game
 * @param recorded - The seating map stored with the game, when it was last played with this setup
 */
export function seatSetup(
  setup: Pick<StrategistSessionConfig, 'autoPlay' | 'llmPlayers'>,
  majors: readonly number[],
  recorded: Readonly<Record<string, unknown>> = {},
): SeatedSetup {
  const configured = Object.keys(setup.llmPlayers).map(Number).sort((a, b) => a - b);
  const seated: SeatedSetup = { llmPlayers: {}, seatingMap: {} };
  if (configured.length === 0) return seated;

  const free = new Set([...majors].sort((a, b) => a - b));
  // Without autoplay a person plays seat 0, unless they direct it through the human strategist.
  const personPlays = !setup.autoPlay && setup.llmPlayers[0]?.strategist !== 'human-strategist';
  if (personPlays) free.delete(0);
  const slots = personPlays ? configured.filter(slot => slot !== 0) : configured;

  /** Give a player to a seat. */
  const seat = (slot: number, playerID: number, player: PlayerConfig): void => {
    free.delete(playerID);
    seated.llmPlayers[slot] = player;
    seated.seatingMap[String(slot)] = playerID;
  };

  // Recorded players first, so no other seat takes one of them.
  for (const slot of slots) {
    const playerID = recorded[String(slot)];
    if (typeof playerID === 'number' && free.has(playerID)) seat(slot, playerID, setup.llmPlayers[slot]);
  }
  for (const slot of slots) {
    if (seated.llmPlayers[slot]) continue;
    const playerID = free.has(slot) ? slot : [...free][0];
    if (playerID === undefined) break;
    seat(slot, playerID, setup.llmPlayers[slot]);
  }
  let extra = Math.max(...configured) + 1;
  for (const playerID of [...free]) seat(extra++, playerID, { strategist: 'none-strategist' });
  return seated;
}
