import { z } from "zod";

/**
 * Triggered just before the AI player performs unit updates during their turn
 */
export const PlayerPreAIUnitUpdate = z.object({
  /** The unique identifier of the AI player about to perform unit updates */
  PlayerID: z.number(),
});