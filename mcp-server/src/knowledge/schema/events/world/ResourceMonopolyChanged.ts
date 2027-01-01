import { z } from 'zod';

/**
 * Fired when the highest monopoly bonus a player holds for a resource changes.
 * Only that player is told.
 */
export const ResourceMonopolyChanged = z.object({
  /** The player ID holding the bonus */
  PlayerID: z.number().int(),
  /** The resource, sent as the game's ID and stored as its name */
  ResourceType: z.number().int(),
  /** The highest bonus the game has awarded now */
  Status: z.enum(['NoMonopoly', 'Strategic', 'Global']),
  /** Copies the game counted for the player */
  ControlledCopies: z.number().int(),
  /** Copies on the map */
  TotalCopies: z.number().int()
});
