import { z } from 'zod';

/**
 * Schema for the PietyRateChange event. The DLL does not forward it.
 * Triggered when a player's Piety generation rate is modified.
 */
export const PietyRateChange = z.object({
  /** The unique identifier of the player whose Piety rate has changed */
  PlayerID: z.number(),
  /** The current Piety generation rate per turn before the change */
  CurrentPietyRate: z.number(),
  /** The amount being set (for SetPietyRate) or the delta amount being applied (for ChangePietyRate) */
  ChangeValue: z.number()
});