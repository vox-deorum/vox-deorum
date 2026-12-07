import { z } from 'zod';

/** A diplomatic unit completed its influence mission in a city-state. */
export const DiplomaticMissionCompleted = z.object({
  /** The major civilization that sent the unit. */
  PlayerID: z.number(),
  /** The city-state that received the mission. */
  MinorPlayerID: z.number(),
  /** The unit that completed the mission. */
  UnitID: z.number(),
  /** The unit's entry in the Units table. */
  UnitType: z.number(),
  /** True for the Great Diplomat version of the mission. */
  IsGreatDiplomat: z.boolean(),
  /** Influence awarded by the mission after modifiers. */
  Influence: z.number(),
});
