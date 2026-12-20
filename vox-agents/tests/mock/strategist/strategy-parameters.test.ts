/**
 * Mock-tier unit tests for `src/strategist/strategy-parameters.ts`.
 *
 * Covers the game-state lifecycle helpers: `refreshGameState` (tool fan-out,
 * error handling, culling), `ensureGameState` (cache hit + concurrent dedupe),
 * `getGameState` (exact/closest/out-of-range lookup), and `buildGameContextMessages`
 * (metadata projection + dynamic sections). `mergeCachedEvents`/decision windows are
 * intentionally not retested here — see pacing.test.ts.
 */

import { describe, expect, it, beforeEach, vi } from "vitest";
import { VoxContext } from "../../../src/agents/runtime/vox-context.js";
import type { StrategistParameters } from "../../../src/strategist/strategy-parameters.js";
import {
  refreshGameState,
  ensureGameMetadata,
  ensureGameState,
  getGameState,
  getRecentGameState,
  buildGameContextMessages,
  turnEventWindow,
} from "../../../src/strategist/strategy-parameters.js";
import {
  createFakeVoxContext,
  makeStrategistParameters,
  makeGameState,
  type FakeVoxContext,
} from "../../helpers/fake-vox-context.js";
import { deferred } from "../../helpers/deferred.js";
import { recordedDecision } from "../../helpers/recorded-turn.js";

/** Register all six per-turn report tools with minimal non-error results. */
function registerReportTools(ctx: FakeVoxContext): void {
  ctx.respondWith("get-players", { "1": { Civilization: "Rome" } });
  ctx.respondWith("get-events", {});
  ctx.respondWith("get-cities", {});
  ctx.respondWith("get-options", {});
  ctx.respondWith("get-victory-progress", {});
  ctx.respondWith("get-military-report", {});
}

describe("strategy-parameters", () => {
  let ctx: FakeVoxContext;

  beforeEach(() => {
    ctx = createFakeVoxContext();
  });

  describe("refreshGameState", () => {
    it("fans out to all per-turn report tools and stores the state by turn", async () => {
      registerReportTools(ctx);
      const params = makeStrategistParameters({ turn: 5 });

      const state = await refreshGameState(ctx.asContext(), params);

      // All six report tools were invoked.
      expect(ctx.calls("get-players")).toHaveLength(1);
      expect(ctx.calls("get-events")).toHaveLength(1);
      expect(ctx.calls("get-cities")).toHaveLength(1);
      expect(ctx.calls("get-options")).toHaveLength(1);
      expect(ctx.calls("get-victory-progress")).toHaveLength(1);
      expect(ctx.calls("get-military-report")).toHaveLength(1);

      // The returned state is cached under the current turn.
      expect(params.gameStates[5]).toBe(state);
      expect(state.turn).toBe(5);
      expect(state.players).toEqual({ "1": { Civilization: "Rome" } });
    });

    it("gets one own decision bundle with no selector and keeps labels out of content", async () => {
      const params = makeStrategistParameters({ turn: 5, after: 12, before: 34, checkpointID: 34, timeline: "A", mode: "Flavor" });
      ctx.respondWith("get-decision-reports", recordedDecision(params, {
        "get-players": { _Turn: 4, "1": { Civilization: "Rome" } },
        "get-cities": { _Turn: 5 },
        "get-options": { _Turn: 4, IsStrategist: true, Waiting: ["Research"] },
        "get-military-report": { _Turn: 5 },
        "get-victory-progress": { _Turn: 4 },
      }));

      const state = await refreshGameState(ctx.asContext(), params);

      expect(ctx.calls("get-decision-reports")[0].args).toEqual({ PlayerID: 1, Mode: "Flavor", After: 12 });
      expect(ctx.calls()).toHaveLength(1);
      expect(state.players).toEqual({ "1": { Civilization: "Rome" } });
      expect(state.cities).toEqual({});
      expect(state.options).toEqual({});
      expect(state.military).toEqual({});
      expect(state.victory).toEqual({});
      expect(state.waiting).toEqual(["Research"]);
    });

    it.each([{ checkpointID: 35 }, { timeline: "B" }, { gameID: "other" }])(
      "rejects different decision provenance %j before publication", async changed => {
        const params = makeStrategistParameters({ turn: 5, checkpointID: 34, timeline: "A" });
        ctx.respondWith("get-decision-reports", recordedDecision({ ...params, ...changed }));
        await expect(refreshGameState(ctx.asContext(), params)).rejects.toThrow();
        expect(params.gameStates).toEqual({});
      }
    );

    it("does NOT call get-game-settings when metadata is already present", async () => {
      registerReportTools(ctx);
      ctx.respondWith("get-game-settings", { YouAre: { Name: "Egypt", Leader: "Cleopatra", PlayerID: 1 } });
      const params = makeStrategistParameters({ turn: 5 }); // builder presets metadata

      await refreshGameState(ctx.asContext(), params);

      expect(ctx.calls("get-game-settings")).toHaveLength(0);
      // Preset metadata is untouched.
      expect(params.metadata?.YouAre).toEqual({ Name: "Rome", Leader: "Caesar", PlayerID: 1 });
    });

    it("fetches game metadata via get-game-settings when unset", async () => {
      registerReportTools(ctx);
      ctx.respondWith("get-game-settings", { YouAre: { Name: "Egypt", Leader: "Cleopatra", PlayerID: 1 } });
      const params = makeStrategistParameters({ turn: 5, metadata: undefined });

      await refreshGameState(ctx.asContext(), params);

      expect(ctx.calls("get-game-settings")).toHaveLength(1);
      expect(ctx.calls("get-game-settings")[0].args).toEqual({ PlayerID: 1 });
      expect(params.metadata?.YouAre).toEqual({ Name: "Egypt", Leader: "Cleopatra", PlayerID: 1 });
    });

    describe("error handling", () => {
      it("throws when a tool resolves undefined (failWith)", async () => {
        registerReportTools(ctx);
        ctx.failWith("get-cities", "boom");
        const params = makeStrategistParameters({ turn: 5 });

        await expect(refreshGameState(ctx.asContext(), params)).rejects.toThrow(
          /Failed to fetch cities/
        );
        // State was not cached on failure.
        expect(params.gameStates[5]).toBeUndefined();
      });

      it("throws when a tool returns an error envelope (isError)", async () => {
        registerReportTools(ctx);
        ctx.respondWith("get-players", { isError: true, error: "no players" });
        const params = makeStrategistParameters({ turn: 5 });

        await expect(refreshGameState(ctx.asContext(), params)).rejects.toThrow(
          /Failed to fetch players: no players/
        );
      });

      it("reports the tool text from an isError content envelope", async () => {
        registerReportTools(ctx);
        ctx.respondWith("get-events", { isError: true, content: [{ type: "text", text: "events offline" }] });
        const params = makeStrategistParameters({ turn: 5 });

        await expect(refreshGameState(ctx.asContext(), params)).rejects.toThrow(/events offline/);
      });

      it("treats a Success: false report as a failure", async () => {
        registerReportTools(ctx);
        ctx.respondWith("get-military-report", { Success: false, error: "no military" });
        const params = makeStrategistParameters({ turn: 5 });

        await expect(refreshGameState(ctx.asContext(), params)).rejects.toThrow(/no military/);
        expect(params.gameStates[5]).toBeUndefined();
      });
    });

    describe("culling", () => {
      it("culls relative to the highest cached turn and keeps newer (future) snapshots", async () => {
        registerReportTools(ctx);
        // A lagging strategist refreshing turn 30 while a concurrent chat already cached turn 35.
        const future = makeGameState(35);
        const params = makeStrategistParameters({
          turn: 30,
          gameStates: {
            18: makeGameState(18), // older than highest(35) - cullLimit(10) = 25 → culled
            28: makeGameState(28), // within window
            29: makeGameState(29), // within window
            35: future,            // newer chat snapshot → must survive
          },
        });

        await refreshGameState(ctx.asContext(), params, 10);

        const turns = Object.keys(params.gameStates).map(Number).sort((a, b) => a - b);
        expect(turns).toEqual([28, 29, 30, 35]);
        expect(params.gameStates[18]).toBeUndefined();
        // The newer snapshot is not deleted just for being later than this run's turn.
        expect(params.gameStates[35]).toBe(future);
        expect(params.gameStates[30]).toBeDefined();
      });

      it("should retain pending history during concurrent refreshes and release it after success", async () => {
        registerReportTools(ctx);
        const params = makeStrategistParameters({
          turn: 30,
          gameStates: { 1: makeGameState(1), 18: makeGameState(18), 35: makeGameState(35) },
        });
        params._decisionEventWindow = { fromTurn: 1 };
        const composed = { ...params, turn: 30 };

        await Promise.all([
          refreshGameState(ctx.asContext(), params, 10),
          refreshGameState(ctx.asContext(), composed, 10),
        ]);

        expect(params.gameStates[1]).toBeDefined();
        expect(params.gameStates[18]).toBeDefined();
        expect(params.gameStates[35]).toBeDefined();
        expect(composed._decisionEventWindow).toBe(params._decisionEventWindow);
        params._decisionEventWindow.fromTurn = 31;
        expect(composed._decisionEventWindow.fromTurn).toBe(31);
        await refreshGameState(ctx.asContext(), composed, 10);
        expect(params.gameStates[1]).toBeUndefined();
        expect(params.gameStates[18]).toBeUndefined();
        expect(params.gameStates[30]).toBeDefined();
      });
    });

    describe("same-turn in-place update", () => {
      it("updates the existing GameState in place, keeps the larger serialized events, and preserves reports/pending briefings", async () => {
        registerReportTools(ctx);
        ctx.respondWith("get-players", { "1": { Civilization: "Rome (fresh)" } });
        // Fetched events are a strictly larger serialized slice than the cached one.
        ctx.respondWith("get-events", { "5": [{ Type: "A" }, { Type: "B" }, { Type: "C" }] });

        const pending = Promise.resolve("briefing-result");
        const cached = makeGameState(5, {
          events: { "5": [{ Type: "A" }] },
          reports: { briefing: "keep-me" },
          _pendingBriefings: { briefing: pending },
        } as unknown as Parameters<typeof makeGameState>[1]);
        const params = makeStrategistParameters({ turn: 5, gameStates: { 5: cached } });

        const result = await refreshGameState(ctx.asContext(), params);

        // Same object reference — briefing dedup closures stay valid.
        expect(result).toBe(cached);
        expect(params.gameStates[5]).toBe(cached);
        // Non-event fields take the newest fetch.
        expect(cached.players).toEqual({ "1": { Civilization: "Rome (fresh)" } });
        // Larger serialized events win.
        expect(cached.events).toEqual({ "5": [{ Type: "A" }, { Type: "B" }, { Type: "C" }] });
        // reports and pending briefings are untouched.
        expect(cached.reports).toEqual({ briefing: "keep-me" });
        expect(cached._pendingBriefings?.briefing).toBe(pending);
      });

      it("keeps the existing events when the fetched slice is serialized-smaller", async () => {
        registerReportTools(ctx);
        ctx.respondWith("get-events", { "5": [{ Type: "A" }] }); // smaller than cached
        const cached = makeGameState(5, {
          events: { "5": [{ Type: "A" }, { Type: "B" }, { Type: "C" }] },
        } as unknown as Parameters<typeof makeGameState>[1]);
        const params = makeStrategistParameters({ turn: 5, gameStates: { 5: cached } });

        await refreshGameState(ctx.asContext(), params);

        // A smaller late arrival never clobbers the fuller report.
        expect(cached.events).toEqual({ "5": [{ Type: "A" }, { Type: "B" }, { Type: "C" }] });
      });

      it("records eventsAfter on a freshly-created entry", async () => {
        registerReportTools(ctx);
        const params = makeStrategistParameters({ turn: 6, after: 5_999_999, before: 6_999_999 });

        const state = await refreshGameState(ctx.asContext(), params);

        expect(state.eventsAfter).toBe(5_999_999);
      });

      it("a wider refresh (smaller after) supersedes a narrow cached slice even when serialized-smaller", async () => {
        registerReportTools(ctx);
        // The wider fetch returns a strictly SMALLER serialized slice than the cached narrow one.
        // (In production a wider window is a superset and thus larger; this isolates the rule that
        // coverage — not serialized size — decides the winner.)
        ctx.respondWith("get-events", { "6": [{ Type: "x" }] });
        const cached = makeGameState(7, {
          events: { "7": [{ Type: "a" }, { Type: "b" }, { Type: "c" }, { Type: "d" }] },
          eventsAfter: 7_000_000,
        });
        const params = makeStrategistParameters({ turn: 7, after: 5_999_999, gameStates: { 7: cached } });

        await refreshGameState(ctx.asContext(), params);

        // Coverage beats size: the wider slice wins and eventsAfter widens.
        expect(cached.events).toEqual({ "6": [{ Type: "x" }] });
        expect(cached.eventsAfter).toBe(5_999_999);
      });

      it("a narrow late refresh (larger after) never clobbers a wider cached slice, even if serialized-larger", async () => {
        registerReportTools(ctx);
        // The narrow late fetch returns a LARGER serialized slice (turn 7 fully populated). This is
        // exactly the interleaving a size-only rule would mishandle by dropping the folded turn 6.
        ctx.respondWith("get-events", { "7": [{ Type: "a" }, { Type: "b" }, { Type: "c" }, { Type: "d" }, { Type: "e" }] });
        const wide = makeGameState(7, {
          events: { "6": [{ Type: "T6" }], "7": [{ Type: "p" }] },
          eventsAfter: 5_999_999,
        });
        const params = makeStrategistParameters({ turn: 7, after: 7_000_000, gameStates: { 7: wide } });

        await refreshGameState(ctx.asContext(), params);

        // The wider slice (covering dropped turn 6) survives the narrow, larger arrival.
        expect(wide.events).toEqual({ "6": [{ Type: "T6" }], "7": [{ Type: "p" }] });
        expect(wide.eventsAfter).toBe(5_999_999);
      });
    });
  });

  describe("turnEventWindow", () => {
    it("spans every event ID a turn can hold", () => {
      expect(turnEventWindow(5)).toEqual({ after: 5_000_000, before: 5_999_999 });
      expect(turnEventWindow(6).after).toBe(turnEventWindow(5).before + 1);
    });
  });

  describe("ensureGameState", () => {
    it("should repair missing identity while preserving the cached snapshot and its briefings", async () => {
      const cached = makeGameState(5, { reports: { briefing: "previous analysis" } });
      const params = makeStrategistParameters({
        metadata: { GameSpeed: "보통" } as StrategistParametersMetadata,
        gameStates: { 5: cached },
      });
      const recovered = { GameSpeed: "보통", YouAre: { Name: "한국", Leader: "세종", PlayerID: 1 } };
      ctx.respondWith("get-game-settings", recovered);

      expect(await ensureGameState(ctx.asContext(), params)).toBe(cached);
      expect(params.metadata).toBe(recovered);
      expect(cached.reports.briefing).toBe("previous analysis");
      expect(ctx.calls().map(call => call.name)).toEqual(["get-game-settings"]);
      await ensureGameState(ctx.asContext(), params);
      expect(ctx.calls("get-game-settings")).toHaveLength(1);
    });

    it("returns the cached state without making any tool calls", async () => {
      registerReportTools(ctx);
      const cached = makeGameState(5, { reports: { brief: "x" } });
      const params = makeStrategistParameters({ turn: 5, gameStates: { 5: cached } });

      const result = await ensureGameState(ctx.asContext(), params);

      expect(result).toBe(cached);
      expect(ctx.calls()).toHaveLength(0);
    });

    it("does NOT deduplicate concurrent misses, but converges on one cached entry", async () => {
      registerReportTools(ctx);
      const params = makeStrategistParameters({ turn: 5 });

      const [s1, s2] = await Promise.all([
        ensureGameState(ctx.asContext(), params),
        ensureGameState(ctx.asContext(), params),
      ]);

      // Each concurrent miss issued its own independent refresh (no dedup).
      expect(ctx.calls("get-players")).toHaveLength(2);
      // The second refresh updated the first's entry in place, so both converge on one object.
      expect(s1).toBe(s2);
      expect(params.gameStates[5]).toBe(s1);
    });

    it("treats a cached entry with unknown coverage (no eventsAfter) as a hit", async () => {
      registerReportTools(ctx);
      const legacy = makeGameState(5, { events: { "5": [] } }); // no eventsAfter recorded
      const params = makeStrategistParameters({ turn: 5, after: 4_999_999, gameStates: { 5: legacy } });

      const result = await ensureGameState(ctx.asContext(), params);

      expect(result).toBe(legacy);
      expect(ctx.calls()).toHaveLength(0);
    });

    it("returns the cached state when it already covers the requested range (no refresh)", async () => {
      registerReportTools(ctx);
      // The strategist already cached a wide slice for turn 7 (after = 5_999_999).
      const wide = makeGameState(7, { events: { "6": [], "7": [] }, eventsAfter: 5_999_999 });
      // A chat then asks for the narrow current-turn window (after = 7_000_000); the wide slice covers it.
      const params = makeStrategistParameters({ turn: 7, after: 7_000_000, before: 7_999_999, gameStates: { 7: wide } });

      const result = await ensureGameState(ctx.asContext(), params);

      expect(result).toBe(wide);
      expect(ctx.calls()).toHaveLength(0);
    });

    it("refreshes (does not short-circuit) when the cached slice does not cover the wider requested range", async () => {
      // The race: a chat cached turn 7 narrowly while turn 6 was dropped; the strategist must still
      // fetch its wider window so the dropped turn's events are not lost.
      registerReportTools(ctx);
      const chatEntry = makeGameState(7, { events: { "7": [{ Type: "T7" }] }, eventsAfter: 7_000_000 });
      // The strategist's wider fetch spans the dropped turn 6 and the current turn 7.
      ctx.respondWith("get-events", { "6": [{ Type: "T6" }], "7": [{ Type: "T7" }] });
      const params = makeStrategistParameters({ turn: 7, after: 5_999_999, before: 7_999_999, gameStates: { 7: chatEntry } });

      const result = await ensureGameState(ctx.asContext(), params);

      // It refreshed rather than reusing the narrow chat entry.
      expect(ctx.calls("get-events")).toHaveLength(1);
      // The wider slice (turns 6 + 7) supersedes the narrow one, in place (same reference).
      expect(result).toBe(chatEntry);
      expect(chatEntry.events).toEqual({ "6": [{ Type: "T6" }], "7": [{ Type: "T7" }] });
      expect(chatEntry.eventsAfter).toBe(5_999_999);
    });
  });

  describe("getRecentGameState", () => {
    it("returns the most recent state at or before parameters.turn, ignoring newer snapshots", () => {
      const s3 = makeGameState(3), s5 = makeGameState(5), s8 = makeGameState(8);
      const params = makeStrategistParameters({ turn: 5, gameStates: { 3: s3, 5: s5, 8: s8 } });

      // turn 8 exists but is a newer (e.g. chat) snapshot the lagging caller must not read.
      expect(getRecentGameState(params)).toBe(s5);
    });

    it("falls back to the nearest earlier state when the exact turn is missing", () => {
      const s3 = makeGameState(3), s8 = makeGameState(8);
      const params = makeStrategistParameters({ turn: 5, gameStates: { 3: s3, 8: s8 } });

      expect(getRecentGameState(params)).toBe(s3);
    });

    it("honors an explicit maxTurn bound over parameters.turn", () => {
      const s3 = makeGameState(3), s8 = makeGameState(8);
      const params = makeStrategistParameters({ turn: 5, gameStates: { 3: s3, 8: s8 } });

      expect(getRecentGameState(params, Number.MAX_SAFE_INTEGER)).toBe(s8);
    });

    it("returns undefined when no state is at or before the bound", () => {
      const params = makeStrategistParameters({ turn: 2, gameStates: { 8: makeGameState(8) } });

      expect(getRecentGameState(params)).toBeUndefined();
    });
  });

  describe("getGameState", () => {
    it("returns the exact-turn state when present", () => {
      const state = makeGameState(5);
      const params = makeStrategistParameters({ turn: 5, gameStates: { 5: state } });

      expect(getGameState(params, 5)).toBe(state);
    });

    it("returns the closest available state within maxOffset", () => {
      const near = makeGameState(7);
      const far = makeGameState(2);
      const params = makeStrategistParameters({ gameStates: { 7: near, 2: far } });

      // Target 8: turn 7 is distance 1, turn 2 is distance 6 — both default offset 5 picks 7.
      expect(getGameState(params, 8)).toBe(near);
    });

    it("returns undefined when no state is within maxOffset", () => {
      const params = makeStrategistParameters({ gameStates: { 1: makeGameState(1) } });

      expect(getGameState(params, 20, 5)).toBeUndefined();
    });

    it("returns undefined for a missing exact turn when maxOffset <= 0", () => {
      const params = makeStrategistParameters({ gameStates: { 4: makeGameState(4) } });

      expect(getGameState(params, 5, 0)).toBeUndefined();
    });
  });

  describe("buildGameContextMessages", () => {
    it("includes identity without report content when no picture is available", () => {
      const params = makeStrategistParameters({ turn: 5, gameStates: {} });

      const messages = buildGameContextMessages(params);
      expect(messages).toHaveLength(1);
      expect(messages[0].content).toContain("Rome");
    });

    it("renders section headers and projects metadata and dynamic state", () => {
      const params = makeStrategistParameters({
        turn: 5,
        metadata: {
          YouAre: { Name: "Rome", Leader: "Caesar", PlayerID: 1 },
          Difficulty: "Prince",
        } as StrategistParametersMetadata,
        gameStates: {
          5: makeGameState(5, {
            players: { "2": { Civilization: "Egypt", Leader: "Cleopatra" } },
            options: {
              Options: ["expand"],
              CurrentStrategy: "Conquest",
            },
          } as unknown as Parameters<typeof makeGameState>[1]),
        },
      });

      // Context is split across a cached system message (identity) and a user
      // message (dynamic state); assemble both in order to assert on the whole.
      const messages = buildGameContextMessages(params);
      const content = messages.map((m) => m.content as string).join("\n\n");

      // Key section headers present.
      expect(content).toContain("# Situation");
      expect(content).toContain("# Your Civilization");
      expect(content).toContain("# Players");
      expect(content).toContain("# Strategies");

      // YouAre split into "Your Civilization".
      expect(content).toContain("Rome");
      expect(content).toContain("Caesar");
      // Rest of metadata in "Situation".
      expect(content).toContain("Prince");
      // Dynamic player + strategy values rendered.
      expect(content).toContain("Egypt");
      expect(content).toContain("Cleopatra");
      expect(content).toContain("Conquest");

      // "Your Civilization" precedes "Players" in the assembled message.
      expect(content.indexOf("# Your Civilization")).toBeLessThan(content.indexOf("# Players"));
    });
  });
});

describe("ensureGameMetadata", () => {
  it.each([
    undefined,
    { isError: true, content: [{ type: "text", text: "settings unavailable" }] },
    { Success: false, message: "settings unavailable" },
    { YouAre: { Name: "Rome", Leader: "Caesar", PlayerID: 2 } },
    { YouAre: { Name: "Rome", PlayerID: 1 } },
    { YouAre: { Name: 1, Leader: "Caesar", PlayerID: 1 } },
  ])("should recover unusable cached settings by fetching once (%j)", async (metadata) => {
    const ctx = createFakeVoxContext();
    const valid = makeStrategistParameters().metadata;
    ctx.respondWith("get-game-settings", valid);
    const params = makeStrategistParameters({ metadata: metadata as StrategistParametersMetadata });

    expect(await ensureGameMetadata(ctx.asContext(), params)).toBe(valid);
    expect(params.metadata).toBe(valid);
    expect(ctx.calls("get-game-settings")).toHaveLength(1);
  });

  it.each([
    undefined,
    { isError: true, content: [{ type: "text", text: "settings unavailable" }] },
    { Success: false, message: "settings unavailable" },
    { GameSpeed: "Standard" },
    { YouAre: { Name: "Rome", Leader: "Caesar", PlayerID: 2 } },
  ])("should reject unusable fetched settings without retaining them (%j)", async (metadata) => {
    const ctx = createFakeVoxContext();
    ctx.respondWith("get-game-settings", metadata);
    const params = makeStrategistParameters({ metadata: undefined, gameStates: { 5: makeGameState(5) } });

    await expect(ensureGameState(ctx.asContext(), params)).rejects.toThrow();
    expect(params.metadata).toBeUndefined();
    expect(ctx.calls("get-game-settings")).toHaveLength(1);

    const valid = makeStrategistParameters().metadata;
    ctx.respondWith("get-game-settings", valid);
    await ensureGameState(ctx.asContext(), params);
    expect(params.metadata).toBe(valid);
  });

  it("should report failed settings before attempting any per-turn reports", async () => {
    const ctx = createFakeVoxContext();
    ctx.respondWith("get-game-settings", { isError: true, content: [{ type: "text", text: "bridge disconnected" }] });
    const params = makeStrategistParameters({ metadata: undefined });

    await expect(refreshGameState(ctx.asContext(), params)).rejects.toThrow("bridge disconnected");
    expect(ctx.calls().map(call => call.name)).toEqual(["get-game-settings"]);
    expect(params.gameStates).toEqual({});
    expect(params.metadata).toBeUndefined();
  });

  it.each([
    { path: "refresh", load: refreshGameState },
    { path: "cached-state repair", load: ensureGameState },
  ])("should preserve server identity diagnostics during $path without retaining failed metadata", async ({ load }) => {
    const ctx = createFakeVoxContext();
    const error = { Code: "IDENTITY_UNAVAILABLE", Message: "Player identity is unavailable" };
    ctx.respondWith("get-game-settings", { Success: false, Error: error });
    const cached = makeGameState(5, { reports: { briefing: "retained analysis" } });
    const params = makeStrategistParameters({ metadata: undefined, gameStates: { 5: cached } });

    const request = load(ctx.asContext(), params);

    await expect(request).rejects.toThrow(error.Message);
    await expect(request).rejects.toThrow(error.Code);
    expect(params.metadata).toBeUndefined();
    expect(params.gameStates[5]).toBe(cached);
    expect(cached.reports.briefing).toBe("retained analysis");
    expect(ctx.calls().map(call => call.name)).toEqual(["get-game-settings"]);
  });

  it("should retain general settings without identity for player -1 and reuse them", async () => {
    const ctx = createFakeVoxContext();
    const general = { GameSpeed: "Standard" };
    ctx.respondWith("get-game-settings", general);
    const params = makeStrategistParameters({ playerID: -1, metadata: undefined });

    expect(await ensureGameMetadata(ctx.asContext(), params)).toBe(general);
    expect(await ensureGameMetadata(ctx.asContext(), params)).toBe(general);
    expect(ctx.calls("get-game-settings")).toHaveLength(1);
    expect(ctx.calls("get-game-settings")[0].args).toEqual({ PlayerID: -1 });
  });

  it("should not retain metadata when a cached-state repair is cancelled in flight", async () => {
    const context = new VoxContext<StrategistParameters>({}, `metadata-cancel-${Math.random()}`);
    const gate = deferred<NonNullable<StrategistParameters["metadata"]>>();
    vi.spyOn(context, "callTool").mockImplementation(async () => await gate.promise as never);
    const params = makeStrategistParameters({ metadata: undefined, gameStates: { 5: makeGameState(5) } });
    context.setBaseParameters(params);

    const repair = context.withRun({}, run => ensureGameState(context, run.parameters));
    context.abort();
    gate.resolve(makeStrategistParameters().metadata!);

    await expect(repair).rejects.toThrow();
    expect(params.metadata).toBeUndefined();
    expect(params.gameStates[5].reports).toEqual({});
  });
});

/** Local alias so metadata-shaped overrides cast cleanly without importing source types. */
type StrategistParametersMetadata = NonNullable<
  ReturnType<typeof makeStrategistParameters>["metadata"]
>;

describe("refreshGameState cancellation", () => {
  it("should defer metadata publication until all reports arrive and preserve cancellation", async () => {
    const context = new VoxContext<StrategistParameters>({}, `snapshot-cancel-${Math.random()}`);
    const reportsStarted = deferred();
    const reports = deferred<Record<string, unknown>>();
    vi.spyOn(context, "callTool").mockImplementation(async (name: string) => {
      if (name === "get-game-settings") return makeStrategistParameters().metadata as never;
      reportsStarted.resolve();
      return await reports.promise as never;
    });
    const params = makeStrategistParameters({ metadata: undefined });
    context.setBaseParameters(params);
    const refresh = context.withRun({}, run => refreshGameState(context, run.parameters));
    await reportsStarted.promise;

    expect(params.metadata).toBeUndefined();
    context.abort();
    reports.resolve({});

    await expect(refresh).rejects.toThrow();
    expect(params.metadata).toBeUndefined();
    expect(params.gameStates).toEqual({});
  });

  /**
   * A real context whose tool calls wait on a gate, so a test can reset the timeline (abort every
   * run) while an old chat's MCP results are still in flight. `players` names the snapshot.
   */
  function heldContext(players: string, metadata?: StrategistParameters["metadata"]) {
    const context = new VoxContext<StrategistParameters>({}, `cancel-${Math.random()}`);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const respond = (name: string): unknown => {
      if (name === "get-game-settings") return metadata;
      if (name === "get-players") return { snapshot: players };
      return {};
    };
    vi.spyOn(context, "callTool").mockImplementation(async (name: string) => {
      await gate;
      return respond(name) as never;
    });
    return { context, release };
  }

  it("should reject and leave the cache empty when results arrive after the run is cancelled", async () => {
    const { context, release } = heldContext("stale");
    const params = makeStrategistParameters({ turn: 5 });
    context.setBaseParameters(params);

    const refresh = context.withRun({}, (run) => refreshGameState(context, run.parameters));
    context.abort();
    release();

    await expect(refresh).rejects.toThrow();
    expect(params.gameStates).toEqual({});
  });

  it("should leave a fresh same-turn snapshot unchanged when an old refresh resolves late", async () => {
    const old = heldContext("stale");
    const params = makeStrategistParameters({ turn: 5 });
    old.context.setBaseParameters(params);
    const refresh = old.context.withRun({}, (run) => refreshGameState(old.context, run.parameters));
    old.context.abort();

    // The new timeline publishes a fresh snapshot for the same turn before the old results land.
    const fresh = heldContext("fresh");
    fresh.release();
    const state = await refreshGameState(fresh.context, params);
    old.release();

    await expect(refresh).rejects.toThrow();
    expect(params.gameStates[5]).toBe(state);
    expect(state.players).toEqual({ snapshot: "fresh" });
  });

  it("should not publish delayed metadata from a cancelled refresh", async () => {
    const { context, release } = heldContext("stale", { YouAre: { Name: "Egypt", Leader: "Cleopatra", PlayerID: 1 } } as never);
    const params = makeStrategistParameters({ turn: 5, metadata: undefined });
    context.setBaseParameters(params);

    const refresh = context.withRun({}, (run) => refreshGameState(context, run.parameters));
    context.abort();
    release();

    await expect(refresh).rejects.toThrow();
    expect(params.metadata).toBeUndefined();
  });

  it("should still publish a refresh made outside any run", async () => {
    const { context, release } = heldContext("outside", { YouAre: { Name: "Egypt", Leader: "Cleopatra", PlayerID: 1 } } as never);
    const params = makeStrategistParameters({ turn: 5, metadata: undefined });
    release();

    const state = await refreshGameState(context, params);

    expect(params.gameStates[5]).toBe(state);
    expect(params.metadata?.YouAre).toEqual({ Name: "Egypt", Leader: "Cleopatra", PlayerID: 1 });
  });
});
