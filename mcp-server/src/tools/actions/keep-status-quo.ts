/**
 * Tool for recording the decision to maintain current strategic direction
 */

import { convertToFlavorFormat, flavorKeys, resolveFlavors, toCanonicalFlavorValues } from "../../utils/strategies/flavors.js";
import { ActionTool, sourceTurnField } from "../abstract/action.js";
import * as z from "zod";
import { MaxMajorCivs } from "../../knowledge/schema/base.js";
import { readPlayerFlavorsRaw } from "../../knowledge/getters/player-flavors.js";
import { loadFlavorDescriptions } from "../../utils/strategies/loader.js";
import { convertStrategyToNames, retrieveEnumName } from "../../knowledge/helpers/enum.js";
import type { DirectiveRecorder } from "../../knowledge/manager.js";

/**
 * Mode enum for keep-status-quo tool
 */
const ModeEnum = z.enum(["Flavor", "Strategy"]).default("Strategy");

/**
 * Sentinel rationale used by paced/automatic skips: re-applies the in-game AI
 * settings without recording a strategic decision. Kept in sync with the value
 * passed by the strategist pacing skip path in vox-agents (VoxPlayer).
 */
export const SKIPPED_RATIONALE = "[skipped]";

/**
 * Tool that refreshes the current strategies/flavors and records the decision to keep the status quo
 */
class KeepStatusQuoTool extends ActionTool<boolean> {
  /**
   * Unique identifier for the keep-status-quo tool
   */
  readonly name = "keep-status-quo";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Maintain the current in-game strategy and document the rationale";

  /**
   * Input schema for the keep-status-quo tool
   */
  readonly inputSchema = z.object({
    PlayerID: z.number().min(0).max(MaxMajorCivs - 1).describe("ID of the player"),
    Mode: ModeEnum.describe("'Flavor' to reapply custom flavors, 'Strategy' to reapply strategies (default)"),
    Rationale: z.string().describe("Briefly explain why the current strategic direction should be maintained.")
  }).extend(sourceTurnField);

  /**
   * Result schema - always true unless execution failed. The game call returns the values it
   * reapplied, which become the player's instruction and are replaced by true before returning.
   */
  protected resultSchema = z.boolean();

  /**
   * The Lua function arguments
   */
  protected arguments = ["playerID", "mode", "flavors"];

  /**
   * Optional metadata
   */
  readonly metadata = {
    autoComplete: ["PlayerID", "Turn", "Mode"]
  }

  /**
   * The Lua script to execute - refreshes current strategies or flavors by reading and re-applying them
   */
  protected script = `
    local activePlayer = Players[playerID]

    local currentGrand = activePlayer:GetGrandStrategy()
    activePlayer:SetGrandStrategy(currentGrand)

    if mode == "Flavor" then
      -- Use the prepared flavors when given, otherwise get the current custom flavors
      local currentFlavors = flavors or activePlayer:GetCustomFlavors()

      -- Re-apply the custom flavors to refresh them
      activePlayer:SetCustomFlavors(currentFlavors)
      return { GrandStrategy = currentGrand, Flavors = currentFlavors }
    else
      -- Get current strategies
      local currentEconomic = activePlayer:GetEconomicStrategies()
      local currentMilitary = activePlayer:GetMilitaryStrategies()

      -- Re-apply the same strategies to refresh them
      activePlayer:SetEconomicStrategies(currentEconomic)
      activePlayer:SetMilitaryStrategies(currentMilitary)
      return { GrandStrategy = currentGrand, EconomicStrategies = currentEconomic, MilitaryStrategies = currentMilitary }
    end
  `;

  /**
   * Execute the keep-status-quo command
   */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<z.infer<typeof this.outputSchema>> {
    // Trim rationale
    const { Rationale: rawRationale, Turn: _sourceTurn, ...otherArgs } = args;
    const turn = this.resolveSourceTurn(args);

    // Hidden flavors need the current game values before the refresh can apply their rules.
    let validFlavors: Awaited<ReturnType<typeof loadFlavorDescriptions>> | undefined;
    let hasHiddenFlavors = false;
    let flavorTable: Record<string, number> | undefined;
    if (otherArgs.Mode === "Flavor") {
      validFlavors = await loadFlavorDescriptions();
      // Hidden rules do not depend on the tactical flavor switch.
      const catalog = resolveFlavors(validFlavors, true);
      if (catalog.hidden.size > 0) {
        hasHiddenFlavors = true;
        const current = await readPlayerFlavorsRaw(otherArgs.PlayerID);
        if (!current) {
          return { Success: false, Error: { Code: "FLAVOR_READ_FAILED", Message: "Failed to read current flavors" } };
        }
        const rawFlavors = current.Flavors ?? {};
        const hiddenValues = catalog.hiddenValues(toCanonicalFlavorValues(rawFlavors));
        flavorTable = { ...rawFlavors };
        for (const [key, value] of Object.entries(hiddenValues)) {
          flavorTable[convertToFlavorFormat(key)] = value;
        }
      }
    }

    // Call the Lua function to refresh strategies or flavors
    const recordDirective = this.directiveRecorder();
    const result = flavorTable
      ? await super.call(otherArgs.PlayerID, otherArgs.Mode, flavorTable)
      : await super.call(otherArgs.PlayerID, otherArgs.Mode);
    const reapplied = result.Result as unknown as ReappliedSettings | undefined;
    if (result.Success) result.Result = true;

    if (result.Success) {
      // Paced skips pass the "[skipped]" sentinel: refresh the in-game AI
      // settings, but do not create a recorded strategic decision.
      if (rawRationale === SKIPPED_RATIONALE) return result;

      const Rationale = this.trimRationale(rawRationale);
      const store = this.getStore();
      const reappliedFlavors = otherArgs.Mode === "Flavor"
        ? toCanonicalFlavorValues(Array.isArray(reapplied?.Flavors) ? {} : reapplied?.Flavors ?? {})
        : undefined;
      recordReappliedDirective(recordDirective, otherArgs.PlayerID, otherArgs.Mode, reapplied, Rationale, turn, reappliedFlavors);

      if (otherArgs.Mode === "Flavor") {
        // Get the current flavors from the knowledge store
        const previous = await store.getMutableKnowledge("FlavorChanges", otherArgs.PlayerID);

        if (previous) {
          // Load valid flavor keys
          const validFlavorKeys = flavorKeys(validFlavors ?? await loadFlavorDescriptions());

          // Extract only flavor columns and metadata
          const flavorData: Record<string, any> = {
            GrandStrategy: previous.GrandStrategy,
            Rationale: Rationale
          };

          // Copy only the flavor columns, replacing hidden values with the values the game received
          for (const key of validFlavorKeys) {
            if (hasHiddenFlavors) {
              flavorData[key] = reappliedFlavors?.[key] ?? 50;
            } else if (key in previous) {
              flavorData[key] = previous[key as keyof typeof previous];
            }
          }

          // Store the flavors with the rationale
          await store.storeMutableKnowledge(
            'FlavorChanges',
            otherArgs.PlayerID,
            flavorData,
            undefined,
            undefined,
            turn
          );
        }
      } else {
        // Get the current strategies from the knowledge store
        const previous = await store.getMutableKnowledge("StrategyChanges", otherArgs.PlayerID);

        // Store the strategy (always) with the rationale
        await store.storeMutableKnowledge(
          'StrategyChanges',
          otherArgs.PlayerID,
          {
            GrandStrategy: previous?.GrandStrategy,
            MilitaryStrategies: previous?.MilitaryStrategies ?? [],
            EconomicStrategies: previous?.EconomicStrategies ?? [],
            Rationale: Rationale
          },
          undefined,
          undefined,
          turn
        );
      }

      // Fire action event (no replay message for status-quo)
      await this.pushAction(otherArgs.PlayerID, "status-quo", `Maintaining ${otherArgs.Mode}`, Rationale, undefined, turn);
    }

    return result;
  }
}

/** What the game reapplied: the grand strategy, and the strategies or custom flavors by mode. */
interface ReappliedSettings {
  GrandStrategy?: number;
  EconomicStrategies?: number[] | Record<string, number>;
  MilitaryStrategies?: number[] | Record<string, number>;
  Flavors?: Record<string, number> | unknown[];
}

/** A Lua list, which arrives as an object when empty or sparse. */
const luaList = (value: number[] | Record<string, number> | undefined): number[] =>
  Array.isArray(value) ? value : Object.values(value ?? {});

/**
 * Record the reason to keep the reapplied settings as the player's instruction, with the values
 * it endorses. Without custom flavors, Flavor mode endorses nothing to record.
 */
function recordReappliedDirective(
  record: DirectiveRecorder, playerID: number, mode: "Flavor" | "Strategy",
  reapplied: ReappliedSettings | undefined, rationale: string, turn: number,
  reappliedFlavors?: Record<string, number>
): void {
  if (!reapplied || typeof reapplied !== "object") return;
  if (mode === "Strategy") {
    const strategy = convertStrategyToNames({
      GrandStrategy: reapplied.GrandStrategy,
      EconomicStrategies: luaList(reapplied.EconomicStrategies),
      MilitaryStrategies: luaList(reapplied.MilitaryStrategies),
    });
    record(playerID, { Strategy: { ...strategy, Rationale: rationale, Turn: turn } });
    return;
  }
  if (!reappliedFlavors || Object.keys(reappliedFlavors).length === 0) return;
  const grandStrategy = reapplied.GrandStrategy === undefined ? undefined : retrieveEnumName("GrandStrategy", reapplied.GrandStrategy);
  record(playerID, { Flavors: { Flavors: reappliedFlavors, GrandStrategy: grandStrategy, Rationale: rationale, Turn: turn } });
}

/**
 * Creates a new instance of the keep status quo tool
 */
export default function createKeepStatusQuoTool() {
  return new KeepStatusQuoTool();
}
