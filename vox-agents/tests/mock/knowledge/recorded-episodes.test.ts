import { expect, it, vi } from "vitest";
import { createTelemetryDb } from "../../helpers/telemetry-db.js";
import { requestEpisodesFromTelemetry } from "../../../src/knowledge/episodes/retrieval.js";
import { buildLiveGameStateVector } from "../../../src/archivist/pipeline/game-state-vector.js";

vi.mock("../../../src/archivist/pipeline/game-state-vector.js", () => ({
  buildLiveGameStateVector: vi.fn(() => ({ gameStateVector: [], neighborVector: [] })),
}));
vi.mock("../../../src/archivist/index.js", () => ({
  parseDiplomatics: () => ({}),
  findEpisodes: vi.fn(async () => [{ civilization: "Rome" }]),
}));

it.each(["legacy", "labeled", "bundle"])("decodes episode reports without treating the optional turn label as content: %s", async format => {
  const players = { "1": { Civilization: "Rome", IsMajor: true, Era: "Ancient Era" } };
  const cities = { Rome: {} };
  const victory = { ScienceVictory: { Rome: 2 } };
  const reports = Object.fromEntries([["get-players", players], ["get-cities", cities], ["get-victory-progress", victory]].map(([name, report]) =>
    [name as string, { ...(format !== "legacy" ? { _Turn: 4 } : {}), ...(report as object) }]));
  const outputs = format === "bundle" ? { "get-decision-reports": { GameID: "g", Timeline: "A", CheckpointID: 5_000_010, Reports: reports } } : reports;
  const { db } = createTelemetryDb(Object.entries(outputs).map(([name, report], index) => ({
    contextId: "g-player-1", traceId: "trace", spanId: String(index), turn: 5,
    name: `mcp-tool.${name}`,
    attributes: { "tool.output": report },
  })));
  try {
    expect(await requestEpisodesFromTelemetry(db, null, 5, 1)).toEqual([{ civilization: "Rome" }]);
    expect(buildLiveGameStateVector).toHaveBeenCalledWith({ turn: 5, players, cities, victory, reports: {} }, 1, "telemetry");
  } finally {
    await db.destroy();
  }
});
