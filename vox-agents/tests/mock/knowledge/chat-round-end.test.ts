/**
 * A live chat reads the latest report on each call, even when a round end arrives mid-message.
 * Background, briefing, detached analyst and model tools use the real MCP wrapper.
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

const viewer = ["PlayerID"];
/** The report tools with the autocompleted fields MCP declares for them. */
const toolFields: Record<string, string[]> = {
  "get-report-context": [],
  "get-players": viewer,
  "get-cities": [...viewer, "Owner"],
  "get-options": [...viewer, "Mode"],
  "get-victory-progress": viewer,
  "get-military-report": viewer,
  "get-events": ["PlayerID", "Before", "After", "Original"],
  "get-diplomatic-events": ["PlayerID", "OtherPlayerID", "Formatted"],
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
  turn: -1, liveTurn: 100, after: -1, before: undefined, checkpointID: undefined, timeline: undefined, gameStates: {},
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
  const briefed: number[] = [];
  vi.spyOn(context, "callAgent").mockImplementation(async () => {
    const parameters = context.currentParameters!;
    briefed.push(parameters.turn);
    return "Military briefing" as never;
  });
  return { context, briefed };
}

/** Verify that ordinary calls use no checkpoint or connection selector. */
const latestCalls = (name: string) => mcp.calls(name).every(call =>
  !("AsOf" in call.args) && !("Timeline" in call.args));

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
      return structuredResult({ _Turn: Math.floor(heads.CheckpointID / 1_000_000), ...(report as object),
        ...(name === "get-cities" ? { Germany: { Berlin: { Population: heads.CheckpointID % 1_000_000 } } } : {}) });
    });
  }
  mcp.onTool("get-events", () => structuredResult({}));
  mcp.onTool("get-diplomatic-events", () => structuredResult({}));
});

describe("a round end recorded during a chat message", () => {
  it("uses latest reports for background, briefing, detached analyst and model tools", async () => {
    const { context, briefed } = seat();
    // Round 100 ends while the message is reading its six reports.
    duringReads = () => { heads.CheckpointID = 100_000_050; };

    await context.withRun({ overrides: chatOverrides() }, async run => {
      const parameters = run.parameters;
      await prepareChatPicture(context, parameters);
      expect(heads.CheckpointID).toBe(100_000_050);
      expect(parameters).toMatchObject({ turn: 99, timeline: "A", liveTurn: 100 });

      const background = await buildDiplomacyBackgroundMessage(context, parameters, thread);
      expect(background.players).toBeDefined();

      const briefing = await (context.tools["get-briefing"] as any).execute({ Categories: ["Military"] }, { toolCallId: "b1", messages: [] });
      expect(briefing).toContain("Military briefing");
      expect(await (context.tools["get-briefing"] as any).execute({ Categories: ["Military"] }, { toolCallId: "b2", messages: [] })).toContain("Military briefing");

      const analyzed = deferred();
      context.forkRun(async fork => {
        await new DiplomaticAnalyst().getInitialMessages(fork.parameters, {
          Content: "Rome plans an attack.", Context: "A rumor", Memo: "Watch the border.",
          FromPlayerID: 1, AboutPlayerIDs: [5],
        }, context);
        analyzed.resolve();
      });
      await analyzed.promise;

      heads.CheckpointID = 100_000_080;
      const cities = await (context.tools["get-cities"] as any).execute({}, { toolCallId: "model-1", messages: [] });
      expect(cities).not.toHaveProperty("_Turn");
      expect(cities.Germany.Berlin.Population).toBe(80);
      expect(parameters.gameStates[99].cities?.Germany.Berlin.Population).toBe(50);
    });

    for (const name of Object.keys(toolFields)) {
      expect(latestCalls(name)).toBe(true);
    }
    // Background once, then the analyst once per player in the report.
    expect(mcp.calls("get-diplomatic-events")).toHaveLength(3);
    expect(mcp.calls("get-cities")).toHaveLength(2);
    expect(briefed).toEqual([99]);

    // The next message sees the round end.
    await context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      expect(run.parameters).toMatchObject({ turn: 100 });
      await (context.tools["get-briefing"] as any).execute({ Categories: ["Military"] }, { toolCallId: "b3", messages: [] });
    });
    await context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      await (context.tools["get-briefing"] as any).execute({ Categories: ["Military"] }, { toolCallId: "b4", messages: [] });
    });
    expect(briefed).toEqual([99, 100, 100]);
  });

  it("reads reports and briefings again once a picture is recorded after a message without one", async () => {
    const { context, briefed } = seat();
    mcp.onTool("get-report-context", () => errorResult("NO_PICTURE: nothing has been recorded yet"));
    mcp.onTool("get-cities", () => errorResult("NO_PICTURE: nothing has been recorded yet"));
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
    expect(mcp.calls("get-cities")).toHaveLength(1);
    expect(briefed).toEqual([]);

    mcp.onTool("get-report-context", () => structuredResult({ ...heads }));
    mcp.onTool("get-cities", () => structuredResult({ _Turn: 99, Germany: {} }));
    const seen = await message();
    expect(seen.briefing).toContain("Military briefing");
    expect(seen.cities).toHaveProperty("Germany");
    expect(briefed).toEqual([99]);
    expect(latestCalls("get-cities")).toBe(true);
  });
});
