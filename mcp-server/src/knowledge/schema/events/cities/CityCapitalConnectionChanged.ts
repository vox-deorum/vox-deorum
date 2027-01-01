import { z } from 'zod';

/** A city's link to the capital. Industrial includes Connected. */
const link = z.enum(['Disconnected', 'Connected', 'Industrial']);

/**
 * Fired when a city's ordinary or industrial link to the capital changes between two of its owner's turns.
 * Only the owner is told.
 */
export const CityCapitalConnectionChanged = z.object({
  /** The player ID of the city's owner */
  PlayerID: z.number().int(),
  /** The city ID */
  CityID: z.number().int(),
  /** The city's X coordinate */
  CityX: z.number().int(),
  /** The city's Y coordinate */
  CityY: z.number().int(),
  /** The link before the change */
  OldLink: link,
  /** The link after the change */
  NewLink: link
});
