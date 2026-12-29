/**
 * @module strategist/simple-strategist
 *
 * Simple strategist agent implementation.
 * Provides high-level strategic decision-making for Civilization V gameplay,
 * including diplomatic persona, technology research, policy adoption, and grand strategy selection.
 */

import { ModelMessage } from "ai";
import { SimpleStrategistBase } from "./simple-strategist-base.js";
import { VoxContext } from "../../agents/runtime/vox-context.js";
import { getRecentGameState, strategistMessages, renderStrategistReports, StrategistParameters } from "../strategy-parameters.js";
import { insertRecordsDirections, fileMode } from "../../knowledge/directions.js";
import { simpleStrategistInlineSections } from "../../knowledge/sections.js";
import { renderSystemPrompt } from "../../agents/prompts/prompt-files.js";

/**
 * A simple strategist agent that analyzes the game state and sets an appropriate strategy.
 * Makes high-level decisions and delegates tactical execution to the in-game AI.
 *
 * @class
 */
export class SimpleStrategist extends SimpleStrategistBase {
  /**
   * The name identifier for this agent
   */
  readonly name = "simple-strategist";

  readonly displayName = "Simple LLM Strategist";

  /** Offer this direct strategist style when starting a game. */
  public offeredInSetup = true;

  /**
   * Human-readable description of what this agent does
   */
  readonly description = "One AI reads the state of the game and sets the whole strategy.";
  
  /**
   * Gets the system prompt for the strategist
   */
  public async getSystem(parameters: StrategistParameters, _input: unknown, context: VoxContext<StrategistParameters>): Promise<string> {
    return renderSystemPrompt(context, 'simple-strategist', { flavor: parameters.mode === "Flavor", fileMode: fileMode(context) });
  }
  
  /**
   * Gets the initial messages for the conversation. In file mode the reports keep only our own
   * cities and leave out events, which the records directions point to, except relayed reports
   * from diplomats and analysts, which stay inline when there are any; otherwise everything is
   * inline.
   */
  public async getInitialMessages(parameters: StrategistParameters, _input: unknown, context: VoxContext<StrategistParameters>): Promise<ModelMessage[]> {
    const files = fileMode(context);
    const sections = renderStrategistReports(parameters, getRecentGameState(parameters)!, { fileMode: files });
    const messages = strategistMessages(sections, files);
    insertRecordsDirections(messages, context, simpleStrategistInlineSections);
    return messages;
  }
}
