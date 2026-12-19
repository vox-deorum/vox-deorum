/**
 * A live chat message keeps the recorded picture it resolved at its start (src/knowledge/chat-context.ts),
 * even when a round end is recorded while its reports are being read. Every later read of the
 * message, the diplomacy background, a briefing, the detached diplomatic analyst and the model's own
 * report tools, goes through the real MCP tool wrapper with the message's bound. The MCP client is the
 * shared mock, so each request's AsOf and Timeline are visible.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { errorResult, installMockMcpClient, structuredResult } from "../../helpers/mock-mcp-client.js";

vi.mock("../../../src/agents/mcp/mcp-client.js", async () => {
  const helper = await import("../../helpers/mock-mcp-client.js");
  return helper.mockMcpClientModule();
});

import { VoxContext } from "../../../src/agents/runtime/vox-context.js";
import { wrapMCPTool } from "../../../src/agents/tools/mcp-tools.js";
import { prepareChatPicture } from "../../../src/knowledge/chat-context.js";
import { createBriefingTool } from "../../../src/briefer/briefing-utils.js";
import { buildDiplomacyBackgroundMessage } from "../../../src/envoy/context/diplomacy-context.js";
import { DiplomaticAnalyst } from "../../../src/analyst/diplomatic-analyst.js";
import type { StrategistParameters } from "../../../src/strategist/strategy-parameters.js";
import type { EnvoyThread } from "../../../src/types/index.js";
import { makeStrategistParameters } from "../../helpers/fake-vox-context.js";
import { deferred } from "../../helpers/deferred.js";

const bound = ["PlayerID", "AsOf", "Timeline"];
/** The report tools with the autocompleted fields MCP declares for them. */
const toolFields: Record<string, string[]> = {
  "get-report-context": [],
  "get-players": bound,
  "get-cities": [...bound, "Owner"],
  "get-options": [...bound, "Mode"],
  "get-victory-progress": bound,
  "get-military-report": bound,
  "get-events": ["PlayerID", "Before", "After", "Original", "AsOf", "Timeline"],
  "get-diplomatic-events": ["PlayerID", "OtherPlayerID", "Formatted", "AsOf", "Timeline"],
};

/** An MCP tool definition whose input schema lists its autocompleted fields. */
function definition(name: string): Tool {
  const fields = toolFields[name];
  return {
    name,
    inputSchema: { type: "object", properties: Object.fromEntries(fields.map(field => [field, {}])) },
    _meta: { autoComplete: fields },
  } as Tool;
}

/** A conversation between Rome (1) and the seat, Germany (3). */
const thread = {
  id: "dipl:g:1:3", agent: 3, gameID: "g", player1ID: 1, player2ID: 3,
  player1Role: "the leader", player2Role: "negotiator",
  player1Identity: { name: "Rome", leader: "Augustus Caesar" },
  player2Identity: { name: "Germany", leader: "Bismarck" },
  diplomacy: true, contextType: "live", contextId: "g-player-3", messages: [],
} as unknown as EnvoyThread;

/** The isolated parameters of a live message at live turn 100. */
const chatOverrides = (): Partial<StrategistParameters> => ({
  turn: -1, liveTurn: 100, after: -1, before: -1, asOf: -1, timeline: undefined, gameStates: {},
});

let mcp: ReturnType<typeof installMockMcpClient>;
let heads: { GameID: string; Timeline: string; CheckpointID: number; EventID: number };
/** Runs once, at the first state report read of the next message. */
let duringReads: (() => void) | undefined;

/** A passive seat still passing turn 81, with real wrapped report tools and a stub briefer. */
function seat() {
  const context = new VoxContext<StrategistParameters>({}, `chat-round-end-${Math.random()}`);
  context.setBaseParameters(makeStrategistParameters({ gameID: "g", playerID: 3, turn: 81, gameStates: {} }));
  for (const name of Object.keys(toolFields)) context.tools[name] = wrapMCPTool(definition(name), context as never);
  context.tools["get-briefing"] = createBriefingTool(context);
  const briefed: Array<{ asOf?: number; turn: number }> = [];
  vi.spyOn(context, "callAgent").mockImplementation(async () => {
    const parameters = context.currentParameters!;
    briefed.push({ asOf: parameters.asOf, turn: parameters.turn });
    return "Military briefing" as never;
  });
  return { context, briefed };
}

/** Bound arguments MCP received for a tool, in order. */
const boundsOf = (name: string) => mcp.calls(name).map(call => [call.args.AsOf, call.args.Timeline]);

beforeEach(() => {
  mcp = installMockMcpClient();
  heads = { GameID: "g", Timeline: "A", CheckpointID: 99_000_030, EventID: 99_000_031 };
  duringReads = undefined;
  mcp.onTool("get-report-context", () => structuredResult({ ...heads }));
  const reports: Record<string, unknown> = {
    "get-players": { 1: { Civilization: "Rome", Leader: "Augustus Caesar" }, 3: { Civilization: "Germany", Leader: "Bismarck" } },
    "get-cities": { Germany: { Berlin: { Population: 5 } }, Rome: { Roma: { Population: 3 } } },
    "get-options": {}, "get-victory-progress": {}, "get-military-report": {},
  };
  for (const [name, report] of Object.entries(reports)) {
    mcp.onTool(name, args => {
      const hook = duringReads;
      duringReads = undefined;
      hook?.();
      return structuredResult({ _Turn: Math.floor(Number(args.AsOf) / 1_000_000), ...(report as object) });
    });
  }
  mcp.onTool("get-events", () => structuredResult({}));
  mcp.onTool("get-diplomatic-events", () => structuredResult({}));
});

describe("a round end recorded during a chat message", () => {
  it("keeps the background, briefing, detached analyst and model tools on the message's bound", async () => {
    const { context, briefed } = seat();
    // Round 100 ends while the message is reading its six reports.
    duringReads = () => { heads.CheckpointID = 100_000_050; };

    await context.withRun({ overrides: chatOverrides() }, async run => {
      const parameters = run.parameters;
      await prepareChatPicture(context, parameters);
      expect(heads.CheckpointID).toBe(100_000_050);
      expect(parameters).toMatchObject({ turn: 99, asOf: 99_000_030, timeline: "A", liveTurn: 100 });

      const background = await buildDiplomacyBackgroundMessage(context, parameters, thread);
      expect(background.players).toBeDefined();

      const briefing = await (context.tools["get-briefing"] as any).execute({ Categories: ["Military"] }, { toolCallId: "b1", messages: [] });
      expect(briefing).toContain("Military briefing");

      const analyzed = deferred();
      context.forkRun(async fork => {
        await new DiplomaticAnalyst().getInitialMessages(fork.parameters, {
          Content: "Rome plans an attack.", Context: "A rumor", Memo: "Watch the border.",
          FromPlayerID: 1, AboutPlayerIDs: [5],
        }, context);
        analyzed.resolve();
      });
      await analyzed.promise;

      const cities = await (context.tools["get-cities"] as any).execute({}, { toolCallId: "model-1", messages: [] });
      expect(cities).not.toHaveProperty("_Turn");
    });

    // Every read after the first one stayed on the message's checkpoint.
    const first = [99_000_030, "A"];
    for (const name of ["get-players", "get-cities", "get-options", "get-victory-progress", "get-military-report", "get-events"]) {
      expect(boundsOf(name).every(([asOf, timeline]) => asOf === first[0] && timeline === first[1])).toBe(true);
    }
    // Background once, then the analyst once per player in the report.
    expect(boundsOf("get-diplomatic-events")).toEqual([first, first, first]);
    expect(mcp.calls("get-cities")).toHaveLength(2);
    expect(briefed).toEqual([{ asOf: 99_000_030, turn: 99 }]);

    // The next message sees the round end.
    await context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      expect(run.parameters).toMatchObject({ turn: 100, asOf: 100_000_050 });
    });
    expect(boundsOf("get-players").at(-1)).toEqual([100_000_050, "A"]);
  });

  it("reads reports and briefings again once a picture is recorded after a message without one", async () => {
    const { context, briefed } = seat();
    mcp.onTool("get-report-context", () => errorResult("NO_PICTURE: nothing has been recorded yet"));
    /** One message: its briefing answer and the model's cities read. */
    const message = () => context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      const briefing = await (context.tools["get-briefing"] as any).execute({ Categories: ["Military"] }, { toolCallId: "b", messages: [] });
      const cities = await (context.tools["get-cities"] as any).execute({}, { toolCallId: "m", messages: [] });
      return { briefing, cities };
    });

    const blind = await message();
    expect(blind.briefing).toContain("No recorded picture");
    expect(blind.cities).toMatchObject({ isError: true });
    expect(mcp.calls("get-cities")).toEqual([]);
    expect(briefed).toEqual([]);

    mcp.onTool("get-report-context", () => structuredResult({ ...heads }));
    const seen = await message();
    expect(seen.briefing).toContain("Military briefing");
    expect(seen.cities).toHaveProperty("Germany");
    expect(briefed).toEqual([{ asOf: 99_000_030, turn: 99 }]);
    expect(boundsOf("get-cities").at(-1)).toEqual([99_000_030, "A"]);
  });
});
