import { z } from 'zod';

/** A unit finished building an embassy in a city-state. */
export const CityStateEmbassyEstablished = z.object({
  /** The major civilization that built the embassy. */
  PlayerID: z.number(),
  /** The city-state hosting the embassy. */
  MinorPlayerID: z.number(),
  /** The unit that finished the embassy. */
  UnitID: z.number(),
  /** The unit's entry in the Units table. */
  UnitType: z.number(),
});
