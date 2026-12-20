/**
 * @module strategist/simple-strategist-base
 *
 * Base class for simple strategist agent implementations.
 * Provides common functionality for high-level strategic decision-making in Civilization V.
 */

import { Strategist } from "../strategist.js";
import { ModelMessage } from "ai";
import { VoxContext } from "../../agents/runtime/vox-context.js";
import { getDecisionTurnContext, getRecentGameState, strategistMessages, strategistSections, StrategistParameters } from "../strategy-parameters.js";
import { fileMode, insertRecordsDirections } from "../../knowledge/directions.js";
import { renderSection, strategistInlineSections } from "../../knowledge/sections.js";
import { getStrategicPlayersReport } from "../../knowledge/reports/report-filters.js";

/**
 * Base class for simple strategist agents.
 * Provides common tools and stop condition logic for strategic decision-making.
 * System prompt prose lives in `prompts/simple-strategist*.md` and their shared fragments.
 *
 * @abstract
 * @class
 */
export abstract class SimpleStrategistBase extends Strategist {
  public completionTools = ["set-strategy", "set-flavors", "keep-status-quo"];
  public maxSteps = 5;

  /** Assemble the shared system and report messages after a subclass prepares briefing text. */
  protected buildBriefingMessages(
    parameters: StrategistParameters,
    state: NonNullable<ReturnType<typeof getRecentGameState>>,
    context: VoxContext<StrategistParameters>,
    briefingsContent: string,
    additionalReports = ""
  ): ModelMessage[] {
    const { YouAre, ...SituationData } = parameters.metadata || {};
    const { overview, flavors, choices, strategy } = strategistSections(state);
    let reportsContent = `
${choices}

${renderSection("strategies", strategy)}

${renderSection("players", getStrategicPlayersReport(state.players!))}

${renderSection("victory", state.victory)}

${renderSection("briefings", briefingsContent, { rendered: true })}

${getDecisionTurnContext(parameters, fileMode(context))}
`.trim();
    if (additionalReports) {
      reportsContent += `\n\n${additionalReports}`;
    }

    const messages = strategistMessages([`
You are ${parameters.metadata?.YouAre!.Leader}, leader of ${parameters.metadata?.YouAre!.Name} (Player ${parameters.playerID ?? 0}).

${renderSection("situation", SituationData)}

${renderSection("civilization", YouAre)}

${renderSection("options", overview)}`.trim(), flavors, reportsContent], fileMode(context));
    insertRecordsDirections(messages, context, strategistInlineSections);
    return messages;
  }

  /**
   * Gets the list of active tools for this agent
   */
  public getActiveTools(parameters: StrategistParameters): string[] | undefined {
    // Return specific tools the strategist needs
    return [
      parameters.mode === "Strategy" ? "set-strategy" : "set-flavors",
      "set-persona",
      "set-research",
      "set-policy",
      "set-relationship",
      "keep-status-quo"
    ];
  }

}
