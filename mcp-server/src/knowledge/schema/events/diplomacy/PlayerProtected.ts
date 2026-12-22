import { z } from "zod";

/**
 * Triggered when a major civilization pledges to protect a minor civilization (city-state)
 */
export const PlayerProtected = z.object({
  /** The player ID of the major civilization pledging protection */
  MajorPlayerID: z.number(),
  /** The player ID of the minor civilization being protected */
  MinorPlayerID: z.number()
});