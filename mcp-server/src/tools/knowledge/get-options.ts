/**
 * Tool for reading a player's recorded strategic options
 * Returns the technologies, policies and strategies the game ranked for the player at a turn end,
 * the choices the game had queued then, and the player's own instructions frozen with them
 */

import { resolveFlavors } from "../../utils/strategies/flavors.js";
import { ToolBase } from "../base.js";
import * as z from "zod";
import { waitingChoiceKinds } from "../../knowledge/getters/player-options.js";
import { MaxMajorCivs } from "../../knowledge/schema/base.js";
import { stripMutableKnowledgeMetadata, stripTimedKnowledgeMetadata } from "../../knowledge/helpers/strip-metadata.js";
import type { DirectiveContext, PersonaChange, PlayerOptions, StrategyChange } from "../../knowledge/schema/timed.js";
import { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { enumMappings } from "../../knowledge/helpers/enum.js";
import { formatPolicyHelp } from "../../database/helpers/format.js";
import { projectStrategies } from "../databases/ai-strategy-tool.js";
import { loadEconomicStrategies, loadMilitaryStrategies, loadGrandStrategyDescriptions, loadFlavorDescriptions } from "../../utils/strategies/loader.js";
import { readCheckpointRows, readStoredIdentities, selectSection } from "../../knowledge/history.js";
import { confirmReportBound, noPicture, resolveReportBound, type ReportReadBound } from "../../knowledge/report-bound.js";
import { reportTurnSchema, type WireReport } from "./report-wire.js";
import type { Selectable } from "kysely";

/**
 * Input schema for the GetOptions tool
 */
export const GetOptionsInputSchema = z.object({
  PlayerID: z.number().int().min(0).max(MaxMajorCivs - 1).describe("Player ID to retrieve strategic options for"),
  Mode: z.enum(["Flavor", "Strategy"]).optional().default("Strategy").describe("Mode for retrieving options - 'Flavor' for tactical AI preferences, 'Strategy' for high-level strategies"),
});

/**
 * The fields of the options report
 */
const OptionsReportSchema = z.object({
  IsStrategist: z.boolean().optional().describe("For a decision refresh: whether the game captured that turn end with the strategist mark set. Omitted on newest reads"),
  Waiting: z.array(z.enum(waitingChoiceKinds)).optional().describe("Choices the game held for the strategist at that turn end. A pick queued now is used when the player's next turn starts; otherwise the game AI picks then"),
  // Options - available choices
  Options: z.object({
    GrandStrategies: z.any(),
    MilitaryStrategies: z.any().optional(),
    EconomicStrategies: z.any().optional(),
    Flavors: z.record(z.string(), z.record(z.string(), z.string())).optional(),
    Technologies: z.any(),
    Policies: z.any()
  }),
  // Persona fields
  Persona: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  // Strategy - current selections and rationale
  Strategy: z.object({
    Rationale: z.string().optional(),
    GrandStrategy: z.string().optional(),
    // Strategies - only in Strategy mode
    EconomicStrategies: z.array(z.string()).optional(),
    MilitaryStrategies: z.array(z.string()).optional(),
    // Flavors - current custom flavor values (only in Flavor mode)
    Flavors: z.record(z.string(), z.record(z.string(), z.number())).optional(),
  }),
  // Technology - current selection
  Technology: z.object({
    Next: z.string(),
    Rationale: z.string().optional()
  }),
  // Policy - current selection
  Policy: z.object({
    Next: z.string(),
    Rationale: z.string().optional()
  }),
  Ideology: z.object({
    Current: z.string().describe("Adopted ideology, or None"),
    FirstTenet: z.string().optional().describe("Before adoption, the queued first tenet, or None"),
    Rationale: z.string().optional().describe("Rationale for the first tenet currently queued")
  }).optional().describe("Ideology selection once the first tenet window opens, and after adoption"),
  // Relationships - diplomatic relationship modifiers set by the player
  Relationships: z.record(z.string(), z.object({
    Public: z.number().describe("Public relationship modifier - visible diplomatic stance"),
    Private: z.number().describe("Private relationship modifier - hidden feelings/attitudes"),
    Rationale: z.string().describe("Explanation for the relationship change"),
    UpdatedTurn: z.number().describe("Turn when the relationship was last updated")
  })).optional().describe("Diplomatic relationship modifiers by civilization name")
}).passthrough();

/**
 * The clean options report, as consumers read it.
 */
export type OptionsReport = z.infer<typeof OptionsReportSchema>;

/** The options report on the wire, with the turn it describes. */
export type OptionsWireReport = WireReport<OptionsReport>;

/**
 * Output schema for the GetOptions tool
 */
export const GetOptionsOutputSchema = OptionsReportSchema.extend({ _Turn: reportTurnSchema });

/** A captured choice name, or undefined when the game had none queued. */
function chosen(name: string | null | undefined): string | undefined {
  return name && name !== "None" ? name : undefined;
}

/** An instruction's reason, only when it is nonempty. */
function reasonOf(directive: { Rationale?: string } | undefined): string | undefined {
  return directive?.Rationale?.trim() ? directive.Rationale : undefined;
}

/** Whether two strategy lists hold the same names, in any order. */
function sameNames(left: string[] | null | undefined, right: string[] | null | undefined): boolean {
  const a = [...(left ?? [])].sort();
  const b = [...(right ?? [])].sort();
  return a.length === b.length && a.every((name, index) => name === b[index]);
}

/** The strategies a turn end captured for the player. */
interface CapturedStrategy {
  GrandStrategy?: string;
  EconomicStrategies: string[];
  MilitaryStrategies: string[];
}

/**
 * The strategy instruction's reason, only when every value it set is what the turn end captured,
 * so a reason never explains a strategy the in-game AI chose instead.
 */
function strategyReason(directive: DirectiveContext["Strategy"], captured: CapturedStrategy | undefined): string | undefined {
  if (!directive || !captured) return undefined;
  if (directive.GrandStrategy !== undefined && directive.GrandStrategy !== captured.GrandStrategy) return undefined;
  if (directive.EconomicStrategies !== undefined && !sameNames(directive.EconomicStrategies, captured.EconomicStrategies)) return undefined;
  if (directive.MilitaryStrategies !== undefined && !sameNames(directive.MilitaryStrategies, captured.MilitaryStrategies)) return undefined;
  return reasonOf(directive);
}

/** The persona instruction's reason, only when every value it set is what the turn end captured. */
function personaReason(directive: DirectiveContext["Persona"], captured: Record<string, unknown> | undefined): string | undefined {
  if (!directive || !captured) return undefined;
  const matches = Object.entries(directive.Values).every(([field, value]) => captured[field] === value);
  return matches ? reasonOf(directive) : undefined;
}

/**
 * Tool for retrieving player strategic options
 */
class GetOptionsTool extends ToolBase {
  /**
   * Unique identifier for the tool
   */
  readonly name = "get-options";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Retrieves available strategic options (technologies, policies, strategies) for a specific player, as recorded at a turn end";

  /**
   * Input schema for the tool
   */
  readonly inputSchema = GetOptionsInputSchema;

  /**
   * Output schema for the tool
   */
  readonly outputSchema = GetOptionsOutputSchema;

  /**
   * Optional annotations for the tool
   */
  readonly annotations: ToolAnnotations = {
    readOnlyHint: true
  }

  /**
   * Optional metadata for the tool
   */
  readonly metadata = {
    autoComplete: ["PlayerID", "Mode"],
    markdownConfig: ["{key}", "{key}", "{key}"]
  }

  /**
   * Read the player's options at the request's bound, without asking the game for observations
   * or writing.
   */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<z.infer<typeof this.outputSchema>> {
    const bound = await resolveReportBound();
    try {
      return await this.read(args, bound);
    } finally {
      confirmReportBound(bound);
    }
  }

  /** Read the report within an already resolved internal limit. */
  async read(args: z.infer<typeof this.inputSchema>, bound: ReportReadBound): Promise<z.infer<typeof this.outputSchema>> {
    const { PlayerID } = args;
    const isFlavorMode = args.Mode === "Flavor";
    const db = bound.store.getDatabase();

    // Options are required; the strategy and persona sections fall back on their own
    const [optionsAt, strategyAt, personaAt] = await Promise.all([
      selectSection(db, "PlayerOptions", PlayerID, bound.asOf),
      selectSection(db, "PlayerStrategy", PlayerID, bound.asOf),
      selectSection(db, "PlayerPersona", PlayerID, bound.asOf),
    ]);
    if (!optionsAt) throw noPicture(`No options of player ${PlayerID} are recorded at or before event ${bound.asOf}`);
    const byPlayer = { column: "PlayerID", value: PlayerID };
    const byKey = { column: "Key", value: PlayerID };

    // The registry builds decision reports from our schemas, so load it only after initialization.
    const { getTool } = await import("../index.js");

    const [
      optionRows,
      strategyRows,
      personaRows,
      identities,
      technologies,
      policies,
      grandStrategyDescriptions,
      economicStrategies,
      militaryStrategies,
      flavorDescriptions,
    ] = await Promise.all([
      readCheckpointRows(db, "PlayerOptions", optionsAt.eventId, byPlayer),
      strategyAt ? readCheckpointRows(db, "StrategyChanges", strategyAt.eventId, byKey) : Promise.resolve([]),
      personaAt ? readCheckpointRows(db, "PersonaChanges", personaAt.eventId, byKey) : Promise.resolve([]),
      readStoredIdentities(db, optionsAt.eventId),
      bound.archived ? undefined : getTool("getTechnology")?.getSummaries(),
      bound.archived ? undefined : getTool("getPolicy")?.getSummaries(),
      loadGrandStrategyDescriptions(args.Mode, bound.archived),
      isFlavorMode ? null : bound.archived
        ? loadEconomicStrategies(true).then(rows => projectStrategies(rows, false, true))
        : getTool("getEconomicStrategy")?.getSummaries(bound.tacticalFlavors),
      isFlavorMode ? null : bound.archived
        ? loadMilitaryStrategies(true).then(rows => projectStrategies(rows, false, true))
        : getTool("getMilitaryStrategy")?.getSummaries(bound.tacticalFlavors),
      !isFlavorMode ? null : loadFlavorDescriptions(bound.archived),
    ]);

    const playerOptions = optionRows.at(-1) as Selectable<PlayerOptions> | undefined;
    if (!playerOptions) throw noPicture(`The options of player ${PlayerID} at event ${optionsAt.eventId} have no recorded row`);
    const strategyRow = strategyRows.at(-1) as Selectable<StrategyChange> | undefined;
    const personaRow = personaRows.at(-1) as Selectable<PersonaChange> | undefined;
    // The player's own instructions as frozen with these options; none recorded means none known
    const directives: DirectiveContext = (playerOptions.Directives as DirectiveContext | null) ?? {};

    // Strip metadata from the options
    const cleanOptions = stripTimedKnowledgeMetadata<PlayerOptions>(playerOptions);
    const firstTenets = cleanOptions.FirstTenets ?? [];
    // Label a first tenet with its ideology branch, the same way the summary path does.
    const firstTenetLabel = (tenetName: string): string => {
      const tenet = Array.isArray(policies) ? policies.find((s) => s.Name === tenetName) : undefined;
      if (!tenet?.Branch) {
        if (Array.isArray(policies)) throw new Error(`Failed to retrieve the first tenet's ideology: ${tenetName}`);
        // Without policy summaries the branch is unknown; the label still marks a first tenet.
        return `${tenetName} (First Tenet of Ideology ${cleanOptions.Ideology ?? "Unknown"})`;
      }
      return `${tenetName} (First Tenet of Ideology ${tenet.Branch})`;
    };

    // The choices the game had queued at that turn end, never a requested one in their place
    const nextResearch = chosen(playerOptions.NextResearch);
    const nextPolicy = chosen(playerOptions.NextPolicy);
    const nextBranch = chosen(playerOptions.NextBranch);
    const queuedPolicy = nextPolicy ? { name: nextPolicy, isBranch: false }
      : nextBranch ? { name: nextBranch, isBranch: true } : undefined;
    const research = directives.Research;
    const policy = directives.Policy;

    const currentIdeology = chosen(playerOptions.Ideology);
    const firstTenet = chosen(playerOptions.FirstTenet);
    let ideology: OptionsReport["Ideology"];
    if (currentIdeology) {
      ideology = { Current: currentIdeology };
    } else if (playerOptions.FirstTenetWindowOpen === 1 || firstTenet) {
      ideology = { Current: "None", FirstTenet: firstTenet ?? "None" };
      const tenetReason = firstTenet && directives.Tenet?.Tenet === firstTenet ? reasonOf(directives.Tenet) : undefined;
      if (tenetReason) ideology.Rationale = tenetReason;
    }

    // Build Options object based on mode
    // Built incrementally based on mode; fields added in mode-specific branches below
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- incrementally constructed with mode-specific fields
    const optionsObject: any = {
      GrandStrategies: Object.fromEntries(
        (bound.archived ? Object.keys(grandStrategyDescriptions) : Object.values(enumMappings["GrandStrategy"]))
          .filter(s => s !== "None")
          .map(strategyName => [
            strategyName,
            grandStrategyDescriptions?.[strategyName] ?? strategyName
          ])
      ),
      Flavors: undefined,
      Strategies: undefined,
      Technologies: technologies && Array.isArray(technologies) && cleanOptions.Technologies.length > 0 ?
        Object.fromEntries(
          cleanOptions.Technologies.map(techName => {
            const tech = technologies.find((s) => s.Name === techName);
            let help = tech?.Help ?? "";
            if ((tech?.TechsUnlocked?.length ?? 0) > 0)
              help += `\nCompleting it would unlock: ${tech?.TechsUnlocked?.join(", ")}`;
            return [
              techName,
              help.trim()
            ];
          })
        ) : cleanOptions.Technologies,
      Policies: policies && Array.isArray(policies) ?
        Object.fromEntries(
          cleanOptions.Policies.map(policyName => {
            const current = policies.find((s) => s.Name === policyName);
            const Help = formatPolicyHelp(current?.Help ?? "", policyName);
            if (!current?.Branch) throw new Error(`Failed to retrieve the policy branch: ${policyName}`);
            // Add tenet level information for ideology policies
            let displayName = policyName;
            if (current?.Level) {
              displayName += ` (Level ${current.Level} Tenet of Ideology ${current?.Branch})`;
            } else {
              displayName += ` (Continuing ${current?.Branch} Branch)`;
            }
            return [
              displayName,
              Help.length > 1 ? Help : Help[0]
            ];
          }).concat(cleanOptions.PolicyBranches.map(policyName => {
            const current = policies.find((s) => s.Name === policyName);
            const Help = formatPolicyHelp(current?.Help ?? "", policyName);
            return [
              policyName + " (New Branch)",
              Help.length > 1 ? Help : Help[0]
            ];
          }), firstTenets.map(tenetName => {
            const tenet = policies.find(s => s.Name === tenetName);
            const help = formatPolicyHelp(tenet?.Help, tenetName);
            return [
              firstTenetLabel(tenetName),
              help.length > 1 ? help : help[0]
            ];
          }))
        ) : cleanOptions.Policies.concat(cleanOptions.PolicyBranches, firstTenets.map(firstTenetLabel))
    };

    // The strategy and persona the turn ends captured, without their carried-forward reasons
    const capturedStrategy: CapturedStrategy | undefined = strategyRow ? {
      GrandStrategy: strategyRow.GrandStrategy ?? undefined,
      EconomicStrategies: (strategyRow.EconomicStrategies as string[] | null) ?? [],
      MilitaryStrategies: (strategyRow.MilitaryStrategies as string[] | null) ?? [],
    } : undefined;
    let persona: Record<string, string | number> | undefined;
    if (personaRow) {
      const { Rationale: _carried, ...values } = stripMutableKnowledgeMetadata<PersonaChange>(personaRow) as Record<string, unknown>;
      persona = values as Record<string, string | number>;
      const reason = personaReason(directives.Persona, values);
      if (reason) persona.Rationale = reason;
    }

    // Relationship instructions by civilization name, as recorded when these options were captured
    const relationships: NonNullable<OptionsReport["Relationships"]> = {};
    for (const [target, relationship] of Object.entries(directives.Relationships ?? {})) {
      const info = identities.find(identity => identity.Key === Number(target));
      if (!info) continue;
      relationships[info.Civilization] = {
        Public: relationship.Public,
        Private: relationship.Private,
        Rationale: relationship.Rationale,
        UpdatedTurn: relationship.Turn
      };
    }

    // Build result object
    // Built incrementally; Strategy added in mode-specific branches below
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- incrementally constructed with mode-specific fields
    const result: any = {
      Persona: persona,
      Options: optionsObject,
      Technology: {
        Next: nextResearch ?? "None",
        Rationale: nextResearch && research?.Technology === nextResearch ? reasonOf(research) : undefined
      },
      Policy: {
        // "None" is a cleared selection, not a policy name; frame it plainly as no next policy.
        Next: queuedPolicy ? `${queuedPolicy.name} (${queuedPolicy.isBranch ? "New Branch" : "Policy"})` : "None",
        Rationale: queuedPolicy && policy?.Policy === queuedPolicy.name && policy.IsBranch === queuedPolicy.isBranch
          ? reasonOf(policy) : undefined
      },
      Ideology: ideology,
      Relationships: Object.keys(relationships).length > 0 ? relationships : undefined
    };

    // Control is known only for a read bound exactly to the player's own steered turn end
    if (bound.completion) {
      const record = bound.completion;
      result.IsStrategist = record?.Kind === "steered" && record.PlayerID === PlayerID;
      if (result.IsStrategist && optionsAt.eventId === bound.asOf) {
        const held = (playerOptions.Waiting as string[] | null) ?? [];
        const waiting = waitingChoiceKinds.filter(kind => held.includes(kind));
        if (waiting.length > 0) result.Waiting = waiting;
      }
    }

    // Add mode-specific result fields
    if (isFlavorMode) {
      // In Flavor mode: the recorded custom flavors, leaving out the hidden tactical ones. No
      // flavor instruction, or a clear, leaves no custom flavors and no reason.
      const catalog = resolveFlavors(flavorDescriptions!, bound.tacticalFlavors);
      const flavors = directives.Flavors && !directives.Flavors.Cleared ? directives.Flavors : undefined;
      result.Strategy = {
        Rationale: strategyReason(flavors, capturedStrategy),
        GrandStrategy: capturedStrategy?.GrandStrategy,
        Flavors: catalog.grouped(flavors?.Flavors ?? {})
      };
      optionsObject.Flavors = catalog.descriptions;
    } else {
      // In Strategy mode: Add strategy information
      result.Strategy = {
        Rationale: strategyReason(directives.Strategy, capturedStrategy),
        GrandStrategy: capturedStrategy?.GrandStrategy,
        EconomicStrategies: capturedStrategy?.EconomicStrategies,
        MilitaryStrategies: capturedStrategy?.MilitaryStrategies
      };
      optionsObject.EconomicStrategies = Object.fromEntries(
        cleanOptions.EconomicStrategies.map(strategyName => {
          const strategy = economicStrategies!.find((s) => s.Type === strategyName);
          return [
            strategyName,
            strategy?.Description ?? (bound.archived && !strategy ? strategyName : {
              Production: strategy?.Production,
              Overall: strategy?.Overall
            })
          ];
        })
      );
      optionsObject.MilitaryStrategies = Object.fromEntries(
        cleanOptions.MilitaryStrategies.map(strategyName => {
          const strategy = militaryStrategies!.find((s) => s.Type === strategyName);
          return [
            strategyName,
            strategy?.Description ?? (bound.archived && !strategy ? strategyName : {
              Production: strategy?.Production,
              Overall: strategy?.Overall
            })
          ];
        })
      );
    }

    // The oldest contributing section dates the report
    result._Turn = Math.min(
      optionsAt.turn,
      strategyRow && strategyAt ? strategyAt.turn : Infinity,
      personaRow && personaAt ? personaAt.turn : Infinity
    );
    return result as OptionsWireReport;
  }
}

/**
 * Creates a new instance of the get options tool
 */
export default function createGetOptionsTool() {
  return new GetOptionsTool();
}
