/**
 * Tool for queuing a player's next policy or first ideology tenet in Civilization V
 */

import { ActionTool, sourceTurnField } from "../abstract/action.js";
import * as z from "zod";
import { MaxMajorCivs } from "../../knowledge/schema/base.js";
import { retrieveEnumValue, retrieveEnumName } from "../../knowledge/helpers/enum.js";

/**
 * Schema for the result returned by the Lua script
 */
const SetPolicyResultSchema = z.object({
  PreviousPolicy: z.number().optional(),
  PreviousBranch: z.number().optional(),
  PreviousFirstTenet: z.number().optional().describe("Previous first-tenet ID when queuing a first tenet (-1 if empty)"),
  Next: z.number().optional(), // Used for validation failures
  // These properties are added by the execute method
  Previous: z.string().optional(),
  IsBranch: z.boolean().optional()
});

type SetPolicyResultType = z.infer<typeof SetPolicyResultSchema>;

/**
 * Tool that sets a player's next policy selection using a Lua function
 * Can accept either a PolicyBranchType or PolicyID
 */
class SetPolicyTool extends ActionTool<SetPolicyResultType> {
  /**
   * Unique identifier for the set-policy tool
   */
  readonly name = "set-policy";

  /**
   * Human-readable description of the tool
   */
  readonly description = "Queue the player's next policy, branch, or ideology tenet by name.";

  /**
   * Input schema for the set-policy tool
   */
  inputSchema = z.object({
    PlayerID: z.number().min(0).max(MaxMajorCivs - 1).describe("ID of the player"),
    Policy: z.string().describe("Policy, branch, or tenet name from get-options (None to clear the next policy)"),
    Rationale: z.string().describe("Briefly explain your rationale for selecting this policy")
  }).extend(sourceTurnField);

  /**
   * Result schema - returns the previous policy selection
   */
  protected resultSchema = SetPolicyResultSchema;

  /**
   * The Lua function arguments
   */
  protected arguments = ["playerID", "policyID", "branchID", "isFirstTenetOption"];

  /**
   * The Lua script to execute
   */
  protected script = `
    local activePlayer = Players[playerID]
    local hasIdeology = activePlayer:GetLateGamePolicyTree() ~= -1

    if isFirstTenetOption and hasIdeology then return { Next = -3 } end

    -- Before adoption, first tenets use their own queue and available choices.
    if policyID ~= -1 and not hasIdeology then
      for _, id in ipairs(activePlayer:GetPossibleFirstTenets()) do
        if id == policyID then
          local previous = activePlayer:GetFirstTenet()
          activePlayer:SetFirstTenet(policyID)
          return { PreviousFirstTenet = previous }
        end
      end
    end
    if isFirstTenetOption then return { Next = -1 } end

    -- Validate that the policy/branch is available if not clearing
    if not (policyID == -1 and branchID == -1) then
      -- Check if already adopted
      if policyID ~= -1 then
        if activePlayer:HasPolicy(policyID) then return { Next = -2 } end
      end
      if branchID ~= -1 then
        if activePlayer:IsPolicyBranchUnlocked(branchID) then return { Next = -2 } end
      end

      local possiblePolicies, possibleBranches = activePlayer:GetPossiblePolicies(true)
      local isValid = false

      -- Check if it's a valid policy
      if policyID ~= -1 then
        for _, id in ipairs(possiblePolicies) do
          if id == policyID then isValid = true break end
        end
      end

      -- Check if it's a valid branch
      if branchID ~= -1 then
        for _, id in ipairs(possibleBranches) do
          if id == branchID then isValid = true break end
        end
      end

      if not isValid then return { Next = -1 } end
    end

    -- Get the previous forced policy (if any)
    -- GetNextPolicy returns (policyID, branchID)
    local prevPolicy, prevBranch = activePlayer:GetNextPolicy()

    -- Set the new policy selection
    -- SetNextPolicy takes (policyID, branchID)
    activePlayer:SetNextPolicy(policyID, branchID)

    -- Return the previous selections
    return {
      PreviousPolicy = prevPolicy,
      PreviousBranch = prevBranch
    }
  `;

  /**
   * Execute the set-policy command
   */
  async execute(args: z.infer<typeof this.inputSchema>): Promise<z.infer<typeof this.outputSchema>> {
    // Extract the arguments and trim rationale
    const { PlayerID, Rationale: rawRationale, Turn: _sourceTurn } = args;
    const Rationale = this.trimRationale(rawRationale);
    const turn = this.resolveSourceTurn(args);

    // Keep the label's intent so a stale first-tenet option cannot become a normal pick.
    const firstTenetSuffix = /\s*\(First Tenet of Ideology .+\)\s*$/i;
    const isFirstTenetOption = firstTenetSuffix.test(args.Policy);
    // Remove parenthetical content for better matching (e.g., "Authority (New Branch)" -> "Authority")
    const Policy = args.Policy.replace(isFirstTenetOption ? firstTenetSuffix : /\s*\([^)]*\)/g, '').trim();

    // Convert policy name to ID - first try as a branch, then as a policy
    let policyID = -1;
    let branchID = -1;
    let isBranch = false;

    if (Policy.toLowerCase() !== "none" || isFirstTenetOption) {
      // A labeled first tenet is always a policy. Otherwise try as a branch first.
      if (!isFirstTenetOption) branchID = retrieveEnumValue("BranchType", Policy);
      if (branchID !== -1) {
        isBranch = true;
      } else {
        // Try as an individual policy
        policyID = retrieveEnumValue("PolicyID", Policy);
        if (policyID === -1)
          throw new Error(`Policy or branch "${Policy}" not found.`);
      }
    }

    const recordDirective = this.directiveRecorder();
    const result = await super.call(PlayerID, policyID, branchID, isFirstTenetOption);

    if (result.Success) {
      // Check for validation failures
      if (result.Result?.Next === -1)
        throw new Error(`The policy "${Policy}" is not currently available for this player. Please check available options using get-options.`);
      if (result.Result?.Next === -2)
        throw new Error(`Policy "${Policy}" has already been adopted. Please check your availability list.`);
      if (result.Result?.Next === -3)
        throw new Error(`Cannot queue "${Policy}" as a first tenet because the player already has an ideology.`);

      const previousFirstTenet = result.Result?.PreviousFirstTenet;
      if (previousFirstTenet !== undefined) {
        const previous = retrieveEnumName("PolicyID", previousFirstTenet) ?? "None";
        recordDirective(PlayerID, { Tenet: { Tenet: retrieveEnumName("PolicyID", policyID) ?? Policy, Rationale, Turn: turn } });
        await this.getStore().storeMutableKnowledge('IdeologyChanges', PlayerID, {
          Tenet: Policy,
          Rationale
        }, undefined, undefined, turn);
        if (previous !== Policy) {
          await this.pushAction(PlayerID, "policy", `${previous} → ${Policy}`, Rationale, "Changed first tenet", turn);
        }
        return { Success: true };
      }

      // Convert the previous policy/branch IDs back to names
      if (result.Result) {
        if (result.Result.PreviousPolicy !== -1) {
          const policyName = retrieveEnumName("PolicyID", result.Result.PreviousPolicy);
          result.Result.Previous = policyName || "None";
          result.Result.IsBranch = false;
        } else if (result.Result.PreviousBranch !== -1) {
          const branchName = retrieveEnumName("BranchType", result.Result.PreviousBranch);
          result.Result.Previous = branchName || "None";
          result.Result.IsBranch = true;
        } else {
          result.Result.Previous = "None";
          result.Result.IsBranch = false;
        }
        delete result.Result.PreviousPolicy;
        delete result.Result.PreviousBranch;
      }

      // The game's own name and kind, so a captured selection can match it
      const queued = isBranch ? retrieveEnumName("BranchType", branchID)
        : policyID === -1 ? "None" : retrieveEnumName("PolicyID", policyID);
      recordDirective(PlayerID, { Policy: { Policy: queued ?? Policy, IsBranch: isBranch, Rationale, Turn: turn } });
      // Store the policy decision in the knowledge database
      const store = this.getStore();
      await store.storeMutableKnowledge(
        'PolicyChanges',
        PlayerID,
        {
          Policy: Policy,
          IsBranch: isBranch ? 1 : 0,
          Rationale: Rationale
        },
        undefined,
        undefined,
        turn
      );

      // Send action event and replay message if the policy actually changed
      const previousPolicy = result.Result?.Previous;
      if (Policy !== previousPolicy && !(Policy === "None" && previousPolicy === "Unknown")) {
        const summary = `${previousPolicy || "None"} → ${Policy}`;
        const typeDesc = isBranch ? "policy branch" : "policy";
        await this.pushAction(PlayerID, "policy", summary, Rationale, `Changed next ${typeDesc}`, turn);
      }
    }

    delete result.Result;
    return result;
  }
}

/**
 * Creates a new instance of the set policy tool
 */
export default function createSetPolicyTool() {
  return new SetPolicyTool();
}
