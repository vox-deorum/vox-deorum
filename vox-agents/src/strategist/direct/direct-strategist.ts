/**
 * @module strategist/direct/direct-strategist
 *
 * A strategist that can also look at the game as a human player does. What it can do comes from its
 * modules (`modules.ts`); this class combines them and keeps a turn short.
 * The in-game AI keeps the tactics and follows the strategy, as it does for the other strategists.
 */

import type { ModelMessage, StepResult, Tool } from "ai";
import type { VoxContext } from "../../agents/runtime/vox-context.js";
import { renderSystemPrompt } from "../../agents/prompts/prompt-files.js";
import { fileMode } from "../../knowledge/directions.js";
import { SimpleStrategist } from "../agents/simple-strategist.js";
import type { StrategistParameters } from "../strategy-parameters.js";
import { recordFailedCalls } from "./failed-calls.js";
import { directModules } from "./modules.js";
import { seatState, type TurnKind } from "./seat-state.js";
import { buildTurnSupplement, settleTurnSupplement } from "./turn-supplement.js";

/**
 * The steps a turn may take, and the seconds after which the view tools close. The game waits for
 * the strategist, so a quiet turn is short.
 */
export const turnBudgets: Record<TurnKind, { steps: number; seconds: number }> = {
  quiet: { steps: 4, seconds: 60 },
  eventful: { steps: 6, seconds: 120 },
};

/** Strategist with direct controls. */
export class DirectStrategist extends SimpleStrategist {
  // @ts-expect-error - narrowing parent literal type to a different literal
  override readonly name = "direct-strategist";

  // @ts-expect-error - narrowing parent literal type to a different literal
  override readonly displayName = "Direct Control LLM Strategist";

  // @ts-expect-error - narrowing parent literal type to a different literal
  override readonly description = "Sets the strategy and looks at the map and rivals first";

  /** Get the system prompt. */
  public override async getSystem(parameters: StrategistParameters, _input: unknown, context: VoxContext<StrategistParameters>): Promise<string> {
    return renderSystemPrompt(context, "direct-strategist", {
      flavor: parameters.mode === "Flavor", fileMode: fileMode(context), budgets: turnBudgets,
    });
  }

  /** Add the turn supplement after the reports. It changes every turn, so it stays out of the cached prefix. */
  public override async getInitialMessages(parameters: StrategistParameters, input: unknown, context: VoxContext<StrategistParameters>): Promise<ModelMessage[]> {
    const messages = await super.getInitialMessages(parameters, input, context);
    const supplement = await buildTurnSupplement(context, parameters);
    if (supplement) messages.push({ role: "user", content: supplement });
    Object.assign(seatState(context), { startedAt: Date.now(), closedTools: [] });
    return messages;
  }

  /** Add the tools of the modules to the strategic ones. */
  public override getActiveTools(parameters: StrategistParameters): string[] {
    return [...(super.getActiveTools(parameters) ?? []), ...directModules.flatMap(({ viewTools }) => viewTools ?? [])];
  }

  /** Limit the turn by its kind. The files quota does not raise the limit, because the game waits for the turn. */
  public override stepLimit(context: VoxContext<StrategistParameters>): number {
    return turnBudgets[seatState(context).kind].steps;
  }

  /** Close the view tools on the last step and once the turn's time is up, so a turn ends with a decision. */
  public override async prepareStep(
    parameters: StrategistParameters,
    input: unknown,
    lastStep: StepResult<Record<string, Tool>> | null,
    allSteps: StepResult<Record<string, Tool>>[],
    messages: ModelMessage[],
    context: VoxContext<StrategistParameters>
  ) {
    const config = await super.prepareStep(parameters, input, lastStep, allSteps, messages, context);
    if (lastStep === null) return config;
    const { kind, startedAt } = seatState(context);
    const timeIsUp = Date.now() - startedAt >= turnBudgets[kind].seconds * 1000;
    if (timeIsUp || allSteps.length + 1 >= this.stepLimit(context)) {
      const closedTools = directModules.flatMap((module) => module.viewTools ?? []);
      seatState(context).closedTools = closedTools;
      config.activeTools = (await this.getRunTools(parameters, input, context))?.filter((name) => !closedTools.includes(name));
    }
    return config;
  }

  /** Remember the step's failed calls for the next turn, apply the usual stop rules, and settle a finished turn. */
  public override stopCheck(
    parameters: StrategistParameters,
    input: unknown,
    lastStep: StepResult<Record<string, Tool>>,
    allSteps: StepResult<Record<string, Tool>>[],
    context: VoxContext<StrategistParameters>
  ): boolean {
    recordFailedCalls(context, lastStep, parameters.turn);
    const stop = super.stopCheck(parameters, input, lastStep, allSteps, context);
    if (stop) settleTurnSupplement(context);
    return stop;
  }
}
