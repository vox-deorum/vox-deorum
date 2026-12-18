/**
 * @module strategist/strategist
 *
 * Base strategist agent implementation. All strategists inherit from this class.
 */

import { VoxAgent } from "../agents/runtime/vox-agent.js";
import { StrategistParameters } from "./strategy-parameters.js";

/**
 * Base strategist agent that analyzes the game state and sets an appropriate strategy.
 *
 * @abstract
 * @class
 */
export abstract class Strategist extends VoxAgent<StrategistParameters> {
  abstract readonly displayName: string;
  /** Whether this strategist controls strategy for its seat. Passive strategists opt out. */
  readonly controlsStrategy: boolean = true;
  /** Strategists run at the default reasoning tier. */
  protected reasoningTier = "default" as const;
}
