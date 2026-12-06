import { describe, expect, it } from "vitest";
import { agentRegistry } from "../../../src/agents/runtime/agent-registry.js";
import type { GameState } from "../../../src/strategist/strategy-parameters.js";
import { createFakeVoxContext, makeGameState, makeStrategistParameters } from "../../helpers/fake-vox-context.js";

const policy = "Sovereignty (Continuing Tradition Branch)";
const firstTenet = "Hero of the People (First Tenet of Ideology Order)";

describe("NullStrategist", () => {
  describe("policy and first tenet slots", () => {
    it.each([
      { next: "None", stored: "None", expected: [policy, firstTenet] },
      { next: "Sovereignty (Policy)", stored: undefined, expected: [firstTenet] },
      { next: "None", stored: "Hero of the People", expected: [policy] },
      { next: "Sovereignty (Policy)", stored: "Hero of the People", expected: [] },
    ])("should fill each empty slot independently with next=$next and stored=$stored", async ({ next, stored, expected }) => {
      const fake = createFakeVoxContext();
      const turn = 5;
      const options: GameState["options"] = {
        Options: {
          GrandStrategies: {},
          Technologies: {},
          Policies: { [policy]: "Policy help", [firstTenet]: "Tenet help" },
        },
        Technology: { Next: "Pottery" },
        Policy: { Next: next },
        Ideology: { Current: "None", FirstTenet: stored },
      };
      const parameters = makeStrategistParameters({
        turn,
        syncSeed: 1,
        gameStates: { [turn]: makeGameState(turn, { options }) },
      });

      await agentRegistry.get("null-strategist")!.getSystem(parameters, undefined, fake.asContext());

      expect(fake.calls("set-policy").map(call => call.args.Policy)).toEqual(expected);
    });
  });
});
