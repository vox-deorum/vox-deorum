import { beforeEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTelemetryDb } from "../../helpers/telemetry-db.js";
import { requestEpisodesFromTelemetry } from "../../../src/knowledge/episodes/retrieval.js";
import { buildLiveGameStateVector } from "../../../src/archivist/pipeline/game-state-vector.js";
import { findEpisodes } from "../../../src/archivist/index.js";
import { openSqliteKysely } from "../../../src/agents/telemetry/sqlite-helpers.js";
import { setupKnowledgeDatabase } from "../../../../mcp-server/dist/knowledge/schema/setup.js";
import type { KnowledgeDatabase } from "../../../../mcp-server/dist/knowledge/schema/base.js";

vi.mock("../../../src/archivist/pipeline/game-state-vector.js", () => ({
  buildLiveGameStateVector: vi.fn(() => ({ gameStateVector: [], neighborVector: [] })),
}));
vi.mock("../../../src/archivist/index.js", () => ({
  parseDiplomatics: () => ({}),
  findEpisodes: vi.fn(async () => [{ civilization: "Rome" }]),
}));

/** Create a finished game archive with one checkpoint containing players, cities and victory progress. */
async function createArchive(folder: string): Promise<string> {
  const path = join(folder, "game.db");
  const { db, sqlite } = openSqliteKysely<KnowledgeDatabase>(path);
  try {
    await setupKnowledgeDatabase(db);
    sqlite.exec(`
      INSERT INTO GameMetadata (Key, Value) VALUES ('gameId', 'g');
      INSERT INTO TurnCheckpoints (EventID, Turn, PlayerID, Kind) VALUES (5000010, 5, 1, 'steered');
      INSERT INTO CheckpointSections (EventID, Section, Subject) VALUES
        (5000010, 'PlayerSummaries', -1), (5000010, 'CityInformations', -1),
        (5000010, 'VictoryProgress', -1), (5000010, 'MilitaryReport', 1),
        (5000010, 'PlayerOptions', 1);
      INSERT INTO PlayerInformations (Key, Civilization, Leader, IsMajor, IsHuman, TeamID, Data)
        VALUES (1, 'Rome', 'Augustus Caesar', 1, 0, 1, '{}');
      INSERT INTO PlayerSummaries (CheckpointEventID, Turn, Key, Payload, Player1, Cities, Population,
        Gold, GoldPerTurn, Technologies, Era, Score)
        VALUES (5000010, 5, 1, '{}', 2, 1, 4, 0, 0, 0, 'Ancient Era', 10);
      INSERT INTO CityInformations (CheckpointEventID, Turn, Key, Payload, Player1, Owner, Name, X, Y,
        Population, DefenseStrength, HitPoints, MaxHitPoints, IsCapital, IsPuppet, IsOccupied, IsCoastal,
        FoodStored, FoodPerTurn, ProductionStored, ProductionPerTurn, GoldPerTurn, SciencePerTurn,
        CulturePerTurn, FaithPerTurn, TourismPerTurn, HappinessDelta, RazingTurns, ResistanceTurns,
        BuildingCount, Wonders, ImportantBuildings, GreatWorkCount, ProductionTurnsLeft)
        VALUES (5000010, 5, 1, '{}', 2, 'Rome', 'Rome', 0, 0, 4, 1, 100, 100, 1, 0, 0, 0,
          0, 2, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, '[]', '[]', 0, 0);
      INSERT INTO VictoryProgress (CheckpointEventID, Turn, Key, Payload, DominationVictory,
        ScienceVictory, CulturalVictory, DiplomaticVictory)
        VALUES (5000010, 5, 0, '{}', '{}', '{"Rome":2}', '{}', '{}');
      INSERT INTO PlayerOptions (CheckpointEventID, Turn, PlayerID, Payload, Technologies, Policies,
        PolicyBranches, EconomicStrategies, MilitaryStrategies)
        VALUES (5000010, 5, 1, '{}', '[]', '[]', '[]', '[]', '[]');
    `);
  } finally {
    await db.destroy();
  }
  return path;
}

beforeEach(() => {
  vi.clearAllMocks();
});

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

it("expands trimmed decision reports from the matching archive", async ({ onTestFinished }) => {
  const folder = mkdtempSync(join(tmpdir(), "recorded-episodes-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const archivePath = await createArchive(folder);
  const { db } = createTelemetryDb([{
    contextId: "g-player-1", traceId: "trace", spanId: "1", turn: 5,
    name: "mcp-tool.get-decision-reports",
    attributes: {
      "tool.input": JSON.stringify({ PlayerID: 1, Mode: "Flavor", After: 0 }),
      "tool.output": JSON.stringify({ GameID: "g", Timeline: "A", CheckpointID: 5_000_010 }),
    },
  }]);
  try {
    const seat = { gameID: "g", playerID: 1, gameDbPath: archivePath };
    expect(await requestEpisodesFromTelemetry(db, null, 5, 1, seat)).toEqual([{ civilization: "Rome" }]);
    expect(buildLiveGameStateVector).toHaveBeenCalledWith({
      turn: 5,
      players: expect.objectContaining({
        "1": expect.objectContaining({ Civilization: "Rome", IsMajor: true, Era: "Ancient Era" }),
      }),
      cities: expect.objectContaining({
        Rome: expect.objectContaining({ Rome: expect.objectContaining({ Population: 4, ProductionPerTurn: 3 }) }),
      }),
      victory: expect.objectContaining({ ScienceVictory: { Rome: 2 } }),
      reports: {},
    }, 1, "telemetry");

    expect(await requestEpisodesFromTelemetry(db, null, 5, 1, {
      ...seat,
      gameDbPath: join(folder, "missing.db"),
    })).toBeNull();
  } finally {
    await db.destroy();
  }
});

it("distinguishes missing source reports from a zero-match search", async () => {
  const players = { "1": { Civilization: "Rome", IsMajor: true, Era: "Ancient Era" } };
  const reported = createTelemetryDb([{
    contextId: "g-player-1", traceId: "trace", spanId: "1", turn: 5,
    name: "mcp-tool.get-players",
    attributes: { "tool.output": players },
  }]);
  try {
    vi.mocked(findEpisodes).mockResolvedValueOnce([]);
    expect(await requestEpisodesFromTelemetry(reported.db, null, 5, 1)).toEqual([]);
  } finally {
    await reported.db.destroy();
  }

  const empty = createTelemetryDb();
  try {
    expect(await requestEpisodesFromTelemetry(empty.db, null, 5, 1)).toBeNull();
  } finally {
    await empty.db.destroy();
  }
});

it("lets archivist search failures propagate after valid reports", async () => {
  const players = { "1": { Civilization: "Rome", IsMajor: true, Era: "Ancient Era" } };
  const { db } = createTelemetryDb([{
    contextId: "g-player-1", traceId: "trace", spanId: "1", turn: 5,
    name: "mcp-tool.get-players",
    attributes: { "tool.output": players },
  }]);
  try {
    vi.mocked(findEpisodes).mockRejectedValueOnce(new Error("Archivist unavailable"));
    await expect(requestEpisodesFromTelemetry(db, null, 5, 1)).rejects.toThrow("Archivist unavailable");
  } finally {
    await db.destroy();
  }
});
