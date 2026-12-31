/**
 * @module strategist/direct/module
 *
 * What a module of the direct strategist provides. A module is one ability, such as looking at
 * the map. Its instructions are the partial `prompts/direct/<module>.md`. The strategist only
 * combines the modules, so adding or removing one changes no other.
 */

import type { TurnKind } from "./seat-state.js";

/** What is added after the turn's reports. */
export interface ModuleReport {
  text: string;
  /** The kind of turn this report calls for. The highest one sets the turn's budget. */
  kind?: TurnKind;
  /**
   * Drop what the report showed, called once the strategist decided. Until then a run that starts
   * over, for example after the reports did not fit, shows it again.
   */
  settle?: () => void;
}

/** One ability of the direct strategist. */
export interface DirectModule {
  /** Tools that only show the game. They close when a turn must end. */
  viewTools?: string[];
}
