/** Exercise the Vox Agents report and background readers against the actual MCP store fixtures. */
import { expect, it, vi } from "vitest";
import { setupStore, seedPlayer, recordTurnEnd, testTimeline } from "../../../../mcp-server/tests/mock/helpers.js";
import { connectToolClient } from "../../../../mcp-server/tests/mock/tool-client.js";
import { LuaFunction } from "../../../../mcp-server/src/bridge/lua-function.js";
import { gameDatabase } from "../../../../mcp-server/src/server.js";
import { checkpointTables } from "../../../../mcp-server/src/knowledge/schema/base.js";
import { enumMappings } from "../../../../mcp-server/src/knowledge/helpers/enum.js";
import { getTool } from "../../../../mcp-server/src/tools/index.js";
import * as strategyLoader from "../../../../mcp-server/src/utils/strategies/loader.js";
import createGetPlayersTool from "../../../../mcp-server/src/tools/knowledge/get-players.js";
import createGetCitiesTool from "../../../../mcp-server/src/tools/knowledge/get-cities.js";
import createGetOptionsTool from "../../../../mcp-server/src/tools/knowledge/get-options.js";
import createGetMilitaryReportTool from "../../../../mcp-server/src/tools/knowledge/get-military-report.js";
import createGetVictoryProgressTool from "../../../../mcp-server/src/tools/knowledge/get-victory-progress.js";
import createGetEventsTool from "../../../../mcp-server/src/tools/knowledge/get-events.js";
import createGetDiplomaticEventsTool from "../../../../mcp-server/src/tools/knowledge/get-diplomatic-events.js";
import createGetReportContextTool from "../../../../mcp-server/src/tools/knowledge/get-report-context.js";
import createGetDecisionReportsTool from "../../../../mcp-server/src/tools/knowledge/get-decision-reports.js";
import "../../../src/agents/runtime/agent-registry.js";
import { refreshGameState, type StrategistParameters } from "../../../src/strategist/strategy-parameters.js";
import { buildDiplomacyBackgroundMessage } from "../../../src/envoy/context/diplomacy-context.js";
import { makeStrategistParameters } from "../../helpers/fake-vox-context.js";
import type { VoxContext } from "../../../src/agents/runtime/vox-context.js";
import type { EnvoyThread } from "../../../src/types/index.js";

/** A captured world with one viewer's choices and military section. */
function picture(gold: number) {
  return {
    Steered: true,
    PlayerSummaries: [
      { Key: 0, Era: "ERA_ANCIENT", Cities: 1, Population: 5, Gold: gold, GoldPerTurn: 3, Technologies: 4, Player0: 2, Player1: 1 },
      { Key: 1, Era: "ERA_ANCIENT", Cities: 1, Population: 4, Gold: 40, GoldPerTurn: 2, Technologies: 3, Player0: 1, Player1: 2 },
    ],
    CityInformations: [],
    VictoryProgress: [{ DominationVictory: {}, ScienceVictory: { Rome: gold }, CulturalVictory: {}, DiplomaticVictory: {} }],
    PlayerOptions: [{ PlayerID: 0, EconomicStrategies: [], MilitaryStrategies: [], Technologies: [100],
      NextResearch: 100, Policies: {}, PolicyBranches: [], NextPolicy: null, NextBranch: null, FirstTenets: {},
      FirstTenet: -1, Ideology: -1, Waiting: ["Research"], FirstTenetWindowOpen: false }],
    MilitaryReport: [{}, {}],
  };
}

it("repeatedly reads the same decision and diplomacy picture without observation Lua or any stored row changes", async () => {
  const lua = vi.spyOn(LuaFunction.prototype, "execute").mockResolvedValue({ success: false });
  vi.spyOn(gameDatabase, "localizeObject").mockImplementation(async value => value);
  const store = await setupStore(100);
  const client = await connectToolClient(createGetPlayersTool(), createGetCitiesTool(), createGetOptionsTool(),
    createGetMilitaryReportTool(), createGetVictoryProgressTool(), createGetEventsTool(), createGetDiplomaticEventsTool(),
    createGetReportContextTool(), createGetDecisionReportsTool());
  const oldMappings = { ...enumMappings };
  try {
    Object.assign(enumMappings, { TechID: { 100: "Pottery" }, GrandStrategy: {}, EconomicStrategy: {}, MilitaryStrategy: {},
      PolicyID: {}, BranchType: {}, UnitType: {}, AIType: {} });
    for (const name of ["getTechnology", "getPolicy", "getEconomicStrategy", "getMilitaryStrategy"] as const) {
      vi.spyOn(getTool(name)!, "getSummaries").mockResolvedValue([] as never);
    }
    vi.spyOn(strategyLoader, "loadGrandStrategyDescriptions").mockResolvedValue({});
    await seedPlayer(store, 0, { civilization: "Rome", leader: "Augustus" });
    await seedPlayer(store, 1, { civilization: "Greece", leader: "Alexander" });
    const checkpointID = 100_000_010;
    await recordTurnEnd(store, checkpointID, 0, picture(60));
    // A later picture changes the world during the decision.
    await recordTurnEnd(store, 100_000_050, 63, picture(70));
    lua.mockClear();
    const callTool = vi.fn((name: string, args: Record<string, unknown>, params: StrategistParameters) =>
      client.call({ PlayerID: params.playerID, ...args }, name));
    const context = {
      mcpToolMap: new Map(),
      callTool,
    } as unknown as VoxContext<StrategistParameters>;
    const params = makeStrategistParameters({
      gameID: "test", playerID: 0, turn: 100, after: 99_000_050, before: checkpointID,
      checkpointID, timeline: testTimeline, mode: "Strategy",
      metadata: { YouAre: { Name: "Rome", Leader: "Augustus", PlayerID: 0 } } as StrategistParameters["metadata"],
    });
    const thread = { player1ID: 0, player2ID: 1, agent: 0,
      player1Identity: { name: "Rome", leader: "Augustus" }, player2Identity: { name: "Greece", leader: "Alexander" } } as EnvoyThread;
    /** Read every table that a report could affect, including completions, versions and links. */
    const rows = () => Promise.all([...checkpointTables, "TurnCheckpoints", "CheckpointSections", "GameEvents", "PlayerInformations"].map(
      table => store.getDatabase().selectFrom(table as never).selectAll().execute()
    ));
    const before = await rows();
    const first = await refreshGameState(context, params);
    expect(first.players?.["0"]).toMatchObject({ Gold: 60 });
    const original = structuredClone(first);
    const background = await buildDiplomacyBackgroundMessage(context, params, thread);
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(await refreshGameState(context, params)).toEqual(original);
      expect(await buildDiplomacyBackgroundMessage(context, params, thread)).toEqual(background);
    }
    expect(first.waiting).toEqual(["Research"]);
    expect(first.cities).not.toHaveProperty("_Turn");
    const chat = await refreshGameState(context, { ...params, checkpointID: undefined, before: undefined, gameStates: {} });
    expect(chat.players?.["0"]).toMatchObject({ Gold: 70 });
    expect(first.players?.["0"]).toMatchObject({ Gold: 60 });
    expect(callTool.mock.calls.every(([, args]) => !("AsOf" in args) && !("Timeline" in args))).toBe(true);
    expect(lua).not.toHaveBeenCalled();
    expect(await rows()).toEqual(before);
    await recordTurnEnd(store, 100_000_060, 0, picture(80));
    await expect(refreshGameState(context, params)).rejects.toThrow(/Expected own completion/);
    expect(params.gameStates[100]).toBe(first);
  } finally {
    for (const key of Object.keys(enumMappings)) delete (enumMappings as Record<string, unknown>)[key];
    Object.assign(enumMappings, oldMappings);
    await client.close();
    await store.close();
    vi.restoreAllMocks();
  }
});
