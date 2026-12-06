import { describe, expect, it } from "vitest";
import {
  isScheduledDecision,
  normalizePacing,
  resolvePacingVerdict,
  shouldInterruptDecision,
  type PacingVerdict,
  type TriageVerdict,
} from "../../../src/strategist/pacing/policy.js";
import { pacingInterruptionRegistry } from "../../../src/strategist/pacing/registry.js";
import { eventImportanceTiers } from "../../../src/knowledge/events/event-importance.js";
import {
  getDecisionTurnContext,
  mergeCachedEvents,
  withEventWindowFallback,
  type EventWindow,
  type GameState,
  type StrategistParameters,
} from "../../../src/strategist/strategy-parameters.js";
import { ImportantEventsPacingInterruption } from "../../../src/strategist/pacing/important-events.js";

describe("strategist pacing", () => {
  it("normalizes missing config to every turn with no interruption", () => {
    expect(normalizePacing()).toEqual({ everyTurns: 1, interruption: "none" });
  });

  it("throws for an unknown interruption config", () => {
    expect(() => normalizePacing({ interruption: "future-but-not-installed" }))
      .toThrow(/Unknown pacing interruption/);
  });

  it("runs first turn and then on cadence", () => {
    const pacing = normalizePacing({ everyTurns: 5 });

    expect(isScheduledDecision(12, undefined, pacing)).toBe(true);
    expect(isScheduledDecision(14, 12, pacing)).toBe(false);
    expect(isScheduledDecision(17, 12, pacing)).toBe(true);
  });

  it("does not interrupt when interruption is none", () => {
    const pacing = normalizePacing({ interruption: "none" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true }
      } as any,
      events: {
        "4": [{ Type: "DeclareWar", OriginatingPlayer: 2, TargetTeam: 1 }]
      } as any
    }, 1, pacing)).toBe(false);
  });

  it("interrupts for war or peace involving the player's team", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        // Consolidated shape: OriginatingPlayer is a "<id>: <Civ>" string, TargetTeam
        // is an object carrying an embedded numeric .ID.
        "4": [{ Type: "MakePeace", OriginatingPlayer: "2: Babylon", TargetTeam: { Player_3: "Oda Nobunaga", ID: 7 } }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("interrupts when the player itself declares war", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        // Player 1 (team 7) is the originator; target team is someone else.
        "4": [{ Type: "DeclareWar", OriginatingPlayer: "1: Rome", TargetTeam: { ID: 3 } }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("interrupts when a teammate declares war on the player's behalf", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 },
        "5": { Civilization: "Greece", Leader: "Alexander", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        // Player 5 shares team 7 with player 1, so this counts for player 1.
        "4": [{ Type: "DeclareWar", OriginatingPlayer: "5: Greece", TargetTeam: { ID: 3 } }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("interrupts when the player's team completes research", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        // Consolidated shape: Team is an object carrying an embedded numeric .ID,
        // Tech is a localized string.
        "4": [{ Type: "TeamTechResearched", Team: { Player_1: "Caesar", ID: 7 }, Tech: "Writing", ChangeAmount: 1 }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("interrupts when a team with no resolved members (numeric Team) completes research", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        // When the team object is empty, cleanEventData leaves Team as a bare number.
        "4": [{ Type: "TeamTechResearched", Team: 7, Tech: "Writing", ChangeAmount: 1 }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("interrupts when the player's team gains a technology", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        "4": [{ Type: "TeamSetHasTech", Team: { Player_1: "Caesar", ID: 7 }, Tech: "Writing", HasTech: true }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("ignores technology loss events", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        // A tech loss has HasTech=false, which cleanEventData drops entirely.
        "4": [{ Type: "TeamSetHasTech", Team: { Player_1: "Caesar", ID: 7 }, Tech: "Writing" }]
      } as any
    }, 1, pacing)).toBe(false);
  });

  it("interrupts when the player adopts culture", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        // Consolidated shape: Player is a "<id>: <Civ>" string, Policy is a localized name.
        "4": [{ Type: "PlayerAdoptPolicy", Player: "1: Rome", Policy: "Organization" }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("interrupts when an important relayed message targets the player", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        "4": [{ Type: "RelayedMessage", ToPlayerID: 1, FromPlayerID: 2, Importance: 7 }]
      } as any
    }, 1, pacing)).toBe(true);
  });

  it("ignores relayed messages below the important-event threshold", () => {
    const pacing = normalizePacing({ everyTurns: 10, interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        "4": [{ Type: "RelayedMessage", ToPlayerID: 1, FromPlayerID: 2, Importance: 6 }]
      } as any
    }, 1, pacing)).toBe(false);
  });

  it("ignores unrelated important events", () => {
    const pacing = normalizePacing({ interruption: "importantEvents" });

    expect(shouldInterruptDecision({
      turn: 4,
      reports: {},
      players: {
        "1": { Civilization: "Rome", Leader: "Caesar", IsMajor: true, TeamID: 7 }
      } as any,
      events: {
        "4": [
          { Type: "DeclareWar", OriginatingPlayer: "2: Babylon", TargetTeam: { ID: 3 } },
          { Type: "TeamTechResearched", Team: { Player_2: "Hammurabi", ID: 3 }, Tech: "Writing", ChangeAmount: 1 },
          { Type: "PlayerAdoptPolicyBranch", Player: "2: Babylon", Branch: "Authority" }
        ]
      } as any
    }, 1, pacing)).toBe(false);
  });

  it("delegates interruption checks through registered strategies", () => {
    const name = "test-always-interrupt";
    pacingInterruptionRegistry.register({
      name,
      label: "Test always interrupt",
      shouldInterrupt: () => true
    });

    try {
      const pacing = normalizePacing({ interruption: name });
      expect(shouldInterruptDecision({
        turn: 4,
        reports: {},
        players: {} as any,
        events: {} as any
      }, 1, pacing)).toBe(true);
    } finally {
      pacingInterruptionRegistry.unregister(name);
    }
  });
});

describe("resolvePacingVerdict", () => {
  /** Build a decision verdict with an explicit tier override. */
  const decide = (tier: "small" | "default" | "large"): PacingVerdict => ({ decide: true, tier });

  it.each<[string, boolean, TriageVerdict | undefined, PacingVerdict]>([
    ["no triage, due", true, undefined, { decide: true }],
    ["no triage, not due", false, undefined, { decide: false, reason: "turn" }],
    ["triage skips a due turn", true, "skip", decide("default")],
    ["triage demotes a due turn", true, "small", decide("default")],
    ["triage escalates a due turn", true, "large", decide("large")],
    ["triage skips", false, "skip", { decide: false, reason: "evaluator" }],
    ["triage picks small", false, "small", decide("small")],
    ["triage picks large", false, "large", decide("large")],
  ])("%s", (_name, due, triage, verdict) => {
    expect(resolvePacingVerdict({ scheduled: due, interrupted: false, triage })).toEqual(verdict);
    expect(resolvePacingVerdict({ scheduled: false, interrupted: due, triage })).toEqual(verdict);
  });
});

describe("mergeCachedEvents", () => {
  it("merges skipped-turn event reports into a decision window", () => {
    const parameters = {
      gameStates: {
        2: {
          turn: 2,
          reports: {},
          events: { "2": [{ Type: "BuildFinished" }] }
        },
        3: {
          turn: 3,
          reports: {},
          events: { "3": [{ Type: "DeclareWar" }] }
        }
      }
    } as unknown as StrategistParameters;

    expect(mergeCachedEvents(parameters, 2, 3)).toEqual({
      "2": [{ Type: "BuildFinished" }],
      "3": [{ Type: "DeclareWar" }]
    });
  });

  it("carries over the get-events markdown config so the merge renders with headings", () => {
    const markdownConfig = { configs: [{ format: "Turn {key}" }, { format: "{key}" }] };
    const parameters = {
      gameStates: {
        2: {
          turn: 2,
          reports: {},
          events: { "2": [{ Type: "BuildFinished" }], _markdownConfig: markdownConfig }
        },
        3: {
          turn: 3,
          reports: {},
          events: { "3": [{ Type: "DeclareWar" }], _markdownConfig: markdownConfig }
        }
      }
    } as unknown as StrategistParameters;

    expect(mergeCachedEvents(parameters, 2, 3)).toEqual({
      _markdownConfig: markdownConfig,
      "2": [{ Type: "BuildFinished" }],
      "3": [{ Type: "DeclareWar" }]
    });
  });
});

describe("getDecisionTurnContext", () => {
  const baseParameters = {
    playerID: 2,
    turn: 37,
    gameStates: {},
    metadata: {
      YouAre: {
        Leader: "Wu Zetian",
        Name: "China"
      }
    }
  } as unknown as StrategistParameters;

  it("omits the last decision turn when it was the previous turn", () => {
    expect(getDecisionTurnContext({
      ...baseParameters,
      lastDecisionTurn: 36
    })).toBe("You, Wu Zetian (leader of China, Player 2), are making strategic decisions after turn 37.");
  });

  it("includes the last decision turn when there was a skipped gap", () => {
    expect(getDecisionTurnContext({
      ...baseParameters,
      lastDecisionTurn: 32
    })).toBe("You, Wu Zetian (leader of China, Player 2), are making strategic decisions after turn 37 (last decision made at turn 32).");
  });

  describe("in file mode", () => {
    it("should name the last decision turn even when it was the previous turn", () => {
      const inline = getDecisionTurnContext({ ...baseParameters, lastDecisionTurn: 36 });
      const files = getDecisionTurnContext({ ...baseParameters, lastDecisionTurn: 36 }, true);
      expect(inline).not.toContain("36");
      expect(files).toContain("36");
      expect(files).toContain("37");
    });

    it("should say when no decision has completed", () => {
      const none = getDecisionTurnContext({ ...baseParameters, lastDecisionTurn: undefined }, true);
      expect(none).not.toBe(getDecisionTurnContext({ ...baseParameters, lastDecisionTurn: undefined }));
      expect(none).toContain("37");
    });

    it("should name a distant last decision turn as inline does", () => {
      const parameters = { ...baseParameters, lastDecisionTurn: 32 };
      expect(getDecisionTurnContext(parameters, true)).toBe(getDecisionTurnContext(parameters));
    });
  });
});

describe("withEventWindowFallback", () => {
  /** Three cached per-turn slices over turns 1–3 plus the current-turn entry as `state`. */
  function makeParams(): { parameters: StrategistParameters; state: GameState } {
    const gameStates = {
      1: { turn: 1, reports: {}, events: { "1": [{ Type: "T1" }] } },
      2: { turn: 2, reports: {}, events: { "2": [{ Type: "T2" }] } },
      3: { turn: 3, reports: {}, events: { "3": [{ Type: "T3" }] } },
    } as unknown as StrategistParameters["gameStates"];
    const parameters = { turn: 3, gameStates } as unknown as StrategistParameters;
    return { parameters, state: gameStates[3] };
  }

  it("writes the merged window to state.mergedEvents and never mutates the immutable events slice", async () => {
    const { parameters, state } = makeParams();
    const sliceBefore = state.events;

    const decided = await withEventWindowFallback(parameters, state, 1, async () => true);

    expect(decided).toBe(true);
    // The full window (turns 1–3) landed on the derived field.
    expect(state.mergedEvents).toEqual({
      "1": [{ Type: "T1" }],
      "2": [{ Type: "T2" }],
      "3": [{ Type: "T3" }],
    });
    // The per-turn slice object is untouched (same reference, same value).
    expect(state.events).toBe(sliceBefore);
    expect(state.events).toEqual({ "3": [{ Type: "T3" }] });
  });

  it("should preserve the full original window while cumulatively removing lowest tiers", async () => {
    const { parameters, state } = makeParams();
    const seen: Array<{ window: EventWindow; merged: Record<string, unknown> }> = [];

    // Always fail so every window is attempted in order.
    const decided = await withEventWindowFallback(parameters, state, 1, async (window) => {
      seen.push({ window, merged: { ...(state.mergedEvents as Record<string, unknown>) } });
      return false;
    });

    expect(decided).toBe(false);
    expect(seen.map(entry => entry.window.fromTurn)).toEqual([1, 1]);
    expect(seen.map(entry => Object.keys(entry.merged))).toEqual([["1", "2", "3"], []]);
    expect(seen[1]!.window.droppedTiers).toBe(1);
    expect(seen[1]!.merged).toEqual({});
    expect(seen).toHaveLength(2);
    expect(state.mergedEvents).toEqual({});
    // The immutable slice is still just the current turn.
    expect(state.events).toEqual({ "3": [{ Type: "T3" }] });
  });

  it("should stop after the first successful trimmed attempt", async () => {
    const { parameters, state } = makeParams();
    const seen: Array<{ fromTurn: number; toTurn: number }> = [];

    const decided = await withEventWindowFallback(parameters, state, 1, async (window) => {
      seen.push(window);
      return window.droppedTiers === 1;
    });

    expect(decided).toBe(true);
    expect(seen).toEqual([{ fromTurn: 1, toTurn: 3 }, { fromTurn: 1, toTurn: 3, droppedTiers: 1 }]);
    // The immutable per-turn slice is untouched after successful trimming.
    expect(state.events).toEqual({ "3": [{ Type: "T3" }] });
  });

  /** The fallback trim level at which an event type is dropped. */
  function levelDropping(type: string): number {
    return eventImportanceTiers.length - eventImportanceTiers.findIndex(tier => (tier.types as readonly string[]).includes(type));
  }

  /** A single-turn window (turn 3) with one event in each importance group the trims reach. */
  function makeTieredParams(): { parameters: StrategistParameters; state: GameState } {
    const markdownConfig = { configs: [{ format: "Turn {key}" }] };
    const gameStates = {
      3: {
        turn: 3,
        reports: {},
        events: { _markdownConfig: markdownConfig, "3": [{ Type: "TileRevealed" }, { Type: "CombatResult" }, { Type: "DeclareWar" }] },
      },
    } as unknown as StrategistParameters["gameStates"];
    const parameters = { turn: 3, gameStates } as unknown as StrategistParameters;
    return { parameters, state: gameStates[3] };
  }

  it("should skip tiers with no events while preserving metadata and turning points", async () => {
    const { parameters, state } = makeTieredParams();
    const seen: Array<{ window: EventWindow; merged: Record<string, unknown> }> = [];

    const decided = await withEventWindowFallback(parameters, state, 3, async (window) => {
      seen.push({ window, merged: { ...(state.mergedEvents as Record<string, unknown>) } });
      return false;
    });

    expect(decided).toBe(false);
    // Noise goes before military detail, and levels that would drop nothing new are skipped.
    expect(seen.map(entry => entry.window)).toEqual([
      { fromTurn: 3, toTurn: 3 },
      { fromTurn: 3, toTurn: 3, droppedTiers: 1 },
      { fromTurn: 3, toTurn: 3, droppedTiers: levelDropping("CombatResult") },
    ]);
    expect(Object.keys(seen[0]!.merged)).toEqual(["3", "_markdownConfig"]);
    expect(seen[1]!.merged).toEqual({
      "3": [{ Type: "CombatResult" }, { Type: "DeclareWar" }],
      _markdownConfig: { configs: [{ format: "Turn {key}" }] },
    });
    // The most important group is never dropped, even at the deepest level.
    expect(seen[2]!.merged).toEqual({
      "3": [{ Type: "DeclareWar" }],
      _markdownConfig: { configs: [{ format: "Turn {key}" }] },
    });
    expect(state.mergedEvents?._markdownConfig).toEqual({ configs: [{ format: "Turn {key}" }] });
  });

  it("keeps the trimmed window when dropping a group is enough", async () => {
    const { parameters, state } = makeTieredParams();
    const seen: EventWindow[] = [];

    // Accept the first window that is small enough to hold the decision.
    const decided = await withEventWindowFallback(parameters, state, 3, async (window) => {
      seen.push(window);
      return ((state.mergedEvents as Record<string, unknown>)["3"] as unknown[]).length <= 2;
    });

    expect(decided).toBe(true);
    expect(seen).toEqual([
      { fromTurn: 3, toTurn: 3 },
      { fromTurn: 3, toTurn: 3, droppedTiers: 1 },
    ]);
    expect(state.mergedEvents).toEqual({
      "3": [{ Type: "CombatResult" }, { Type: "DeclareWar" }],
      _markdownConfig: { configs: [{ format: "Turn {key}" }] },
    });
    // Trimming copies: the cached per-turn slice keeps every event.
    expect(state.events).toEqual({
      "3": [{ Type: "TileRevealed" }, { Type: "CombatResult" }, { Type: "DeclareWar" }],
      _markdownConfig: { configs: [{ format: "Turn {key}" }] },
    });
  });

  it("should keep turning points while removing newer noise and unit events", async () => {
    const events = {
      "2": [{ Type: "DeclareWar" }, { Type: "TileRevealed" }],
      "3": [{ Type: "UnitCreated" }, { Type: "RelayedMessage" }],
    };
    const parameters = {
      turn: 3,
      gameStates: {
        2: { turn: 2, reports: {}, events: { "2": events["2"] } },
        3: { turn: 3, reports: {}, events: { "3": events["3"] } },
      },
    } as unknown as StrategistParameters;
    const state = parameters.gameStates[3]!;
    const originalSlice = state.events;
    const attempts: Array<{ window: EventWindow; merged: Record<string, unknown> }> = [];

    const decided = await withEventWindowFallback(parameters, state, 2, async (window) => {
      attempts.push({ window, merged: structuredClone(state.mergedEvents) as Record<string, unknown> });
      return false;
    });

    expect(decided).toBe(false);
    const fullWindow = attempts.filter(entry => entry.window.fromTurn === 2);
    expect(fullWindow[0]!.merged).toEqual({ "2": events["2"], "3": events["3"] });
    expect(fullWindow.at(-1)!.merged).toEqual({
      "2": [{ Type: "DeclareWar" }],
      "3": [{ Type: "RelayedMessage" }],
    });
    expect(state.events).toBe(originalSlice);
    expect(state.events).toEqual({ "3": events["3"] });
  });

  it("should fall back to the current turn's turning points when older ones still overflow", async () => {
    const parameters = {
      turn: 3,
      gameStates: {
        1: { turn: 1, reports: {}, events: { "1": [{ Type: "DeclareWar" }] } },
        2: { turn: 2, reports: {}, events: { "2": [{ Type: "TileRevealed" }] } },
        3: { turn: 3, reports: {}, events: { "3": [{ Type: "MakePeace" }, { Type: "UnitMoved" }] } },
      },
    } as unknown as StrategistParameters;
    const state = parameters.gameStates[3]!;
    const windows: EventWindow[] = [];

    // Only a report without the older turning point fits.
    const decided = await withEventWindowFallback(parameters, state, 1, async (window) => {
      windows.push(window);
      return !JSON.stringify(state.mergedEvents).includes("DeclareWar");
    });

    expect(decided).toBe(true);
    expect(windows.at(-1)).toMatchObject({ fromTurn: 3, toTurn: 3 });
    expect(windows.slice(0, -1).every(window => window.fromTurn === 1)).toBe(true);
    expect(state.mergedEvents).toEqual({ "3": [{ Type: "MakePeace" }] });
    // Only the derived report narrowed; the cached per-turn slices are untouched.
    expect(parameters.gameStates[1]!.events).toEqual({ "1": [{ Type: "DeclareWar" }] });
  });

  it("returns false without calling attempt when the window is empty", async () => {
    const { parameters, state } = makeParams();
    let attempts = 0;

    // eventFromTurn ahead of the current turn => no windows.
    const decided = await withEventWindowFallback(parameters, state, 4, async () => {
      attempts++;
      return true;
    });

    expect(decided).toBe(false);
    expect(attempts).toBe(0);
  });
});

describe("ImportantEventsPacingInterruption reads the per-turn slice, not the merged window", () => {
  const interruption = new ImportantEventsPacingInterruption();

  it("interrupts on a war event present in state.events even when mergedEvents is empty", () => {
    const state = {
      turn: 5,
      reports: {},
      players: { "1": { TeamID: 0 } },
      events: { "5": [{ Type: "DeclareWar", OriginatingPlayer: "1: Rome", TargetTeam: { ID: 9 } }] },
      mergedEvents: {},
    } as unknown as GameState;

    expect(interruption.shouldInterrupt({ state, playerID: 1 })).toBe(true);
  });

  it("does NOT interrupt when the war event lives only in mergedEvents (slice reader ignores it)", () => {
    const state = {
      turn: 5,
      reports: {},
      players: { "1": { TeamID: 0 } },
      events: {},
      mergedEvents: { "5": [{ Type: "DeclareWar", OriginatingPlayer: "1: Rome", TargetTeam: { ID: 9 } }] },
    } as unknown as GameState;

    expect(interruption.shouldInterrupt({ state, playerID: 1 })).toBe(false);
  });
});
