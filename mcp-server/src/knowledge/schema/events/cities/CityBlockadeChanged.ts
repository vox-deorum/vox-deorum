import { z } from 'zod';

/**
 * Fired when a city becomes fully blockaded, by land and sea together, or that blockade ends.
 * Only the owner is told.
 */
export const CityBlockadeChanged = z.object({
  /** The player ID of the city's owner */
  PlayerID: z.number().int(),
  /** The city ID */
  CityID: z.number().int(),
  /** The city's X coordinate */
  CityX: z.number().int(),
  /** The city's Y coordinate */
  CityY: z.number().int(),
  /** True when the city is now fully blockaded, false when the full blockade has ended */
  Status: z.boolean()
});
