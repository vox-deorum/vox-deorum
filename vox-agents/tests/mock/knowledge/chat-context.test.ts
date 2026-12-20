import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { VoxContext } from "../../../src/agents/runtime/vox-context.js";
import { config } from "../../../src/agents/config/load.js";
import { bashToolName } from "../../../src/agents/tools/bash-tool.js";
import { workspaceNodeSupported } from "../../../src/agents/workspace/player-workspace.js";
import { WorkspaceStore } from "../../../src/agents/workspace/workspace-store.js";
import { prepareChatPicture } from "../../../src/knowledge/chat-context.js";
import { buildGameContextMessages, ensureGameState, type StrategistParameters } from "../../../src/strategist/strategy-parameters.js";
import { makeGameState, makeStrategistParameters } from "../../helpers/fake-vox-context.js";
import { deferred } from "../../helpers/deferred.js";

/** The isolated parameters of a live message, independent of the seat's decision turn. */
const chatOverrides = (): Partial<StrategistParameters> => ({
  turn: -1, liveTurn: 100, after: -1, before: undefined, checkpointID: undefined, timeline: undefined, gameStates: {},
});

/** Provide one seat with an older cached decision and a changing MCP report head. */
function fixture() {
  const context = new VoxContext<StrategistParameters>({}, `chat-picture-${Math.random()}`);
  const decision = makeGameState(81, { checkpointID: 81_000_020, timeline: "A", reports: { Economy: "old decision briefing" } });
  const base = makeStrategistParameters({ gameID: "g", turn: 81, gameStates: { 81: decision } });
  context.setBaseParameters(base);
  const heads = { GameID: "g", Timeline: "A", CheckpointID: 99_000_030, EventID: 100_000_011 };
  const read = vi.spyOn(context, "callTool").mockImplementation(async (name, args) => {
    if (name === "get-report-context") return { ...heads } as never;
    if (name === "get-players") return { _Turn: Math.floor(heads.CheckpointID / 1_000_000), 1: { Civilization: "Rome", Gold: heads.CheckpointID % 1_000_000 } } as never;
    return { _Turn: 99 } as never;
  });
  return { context, base, heads, decision, read };
}

describe("recorded chat picture", () => {
  it("holds the decision at 81 while each message reads latest reports and owns its briefings", async () => {
    const { context, base, heads, decision, read } = fixture();
    const hold = deferred();
    const started = deferred();
    const running = context.withRun({ overrides: { checkpointID: decision.checkpointID, timeline: "A" } }, async run => {
      expect(await ensureGameState(context, run.parameters)).toBe(decision);
      started.resolve();
      await hold.promise;
      expect(run.parameters.gameStates[81]).toBe(decision);
      expect(decision.reports.Economy).toBe("old decision briefing");
    });
    await started.promise;
    const chat = () => context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      expect(run.parameters.liveTurn).toBe(100);
      expect(run.parameters.turn).toBe(99);
      expect(Object.keys(run.parameters.gameStates)).toEqual(["99"]);
      return run.parameters.gameStates[99];
    });
    const first = await chat();
    first.reports.Economy = "chat briefing";
    const second = await chat();
    expect(second).not.toBe(first);
    expect(second.reports).toEqual({});
    expect(read.mock.calls.filter(call => call[0] === "get-report-context")).toHaveLength(4);
    expect(read.mock.calls.filter(call => call[0] !== "get-report-context")).toHaveLength(12);
    expect(read.mock.calls.filter(call => call[0] !== "get-report-context").every(call =>
      !("AsOf" in call[1]) && !("Timeline" in call[1]))).toBe(true);
    heads.CheckpointID = 99_000_080; // New checkpoint in the same calendar turn.
    const next = await chat();
    expect(next.players?.["1"]).toMatchObject({ Gold: 80 });
    expect(first.players?.["1"]).toMatchObject({ Gold: 30 });
    expect(next.reports).toEqual({});
    expect(next).not.toBe(first);
    expect(base.gameStates).toEqual({ 81: decision });
    hold.resolve();
    await running;
  });

  it("does not publish a cancelled refresh late or reuse a same-ID picture after a rewind", async () => {
    const { context, heads, read } = fixture();
    const gate = deferred();
    const entered = deferred();
    read.mockImplementation(async (name, _args, params) => {
      if (name === "get-report-context") return { ...heads } as never;
      if (params.timeline === "A") {
        entered.resolve();
        await gate.promise;
      }
      return { _Turn: 99 } as never;
    });
    const old = context.withRun({ overrides: chatOverrides() }, run => prepareChatPicture(context, run.parameters));
    await entered.promise;
    context.abort();
    heads.Timeline = "B";
    const next = await context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      return run.parameters.gameStates[99];
    });
    gate.resolve();
    await expect(old).rejects.toThrow();
    expect(next.timeline).toBe("B");
    const repeated = await context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      return run.parameters.gameStates[99];
    });
    expect(repeated).not.toBe(next);
  });

  it.each([false, true])("answers with identity but no picture when context is unavailable: %s", async unavailableContext => {
    const { context, heads, read, base } = fixture();
    read.mockImplementation(async name => {
      if (name === "get-report-context" && !unavailableContext) return { ...heads } as never;
      return { isError: true, content: [{ type: "text", text: "NO_PICTURE" }] } as never;
    });
    await context.withRun({ overrides: chatOverrides() }, async run => {
      await prepareChatPicture(context, run.parameters);
      expect(run.parameters.gameStates).toEqual({});
      expect(buildGameContextMessages(run.parameters)).toHaveLength(1);
      expect(buildGameContextMessages(run.parameters)[0].content).toContain("Rome");
    });
    expect(base.gameStates[81].reports.Economy).toBe("old decision briefing");
    if (unavailableContext) expect(read.mock.calls.map(call => call[0])).toEqual(["get-report-context"]);
  });

  it.skipIf(!workspaceNodeSupported())("shows a file-enabled chat only the records from before its picture, and none without one", async () => {
    const savedTelemetryDir = config.telemetryDir;
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "vox-chat-records-"));
    config.telemetryDir = folder;
    const store = WorkspaceStore.open(path.join(folder, "seat.db"));
    try {
      const { context, heads, read } = fixture();
      context.files = { game: "write", shared: {}, quota: 20 };
      context.store = store;
      context.registerAgentTools();
      const bash = context.tools[bashToolName] as any;
      /** A decision's turn record and the catalog naming it. */
      const record = (turn: number) => store.commit({
        kind: "turn", turn, author: "host", changes: [
          { path: `records/turn-${turn}/players.md`, type: "file", content: `decision ${turn}\n` },
          { path: "records/CATALOG.md", type: "file", content: `through ${turn}\n` },
        ],
      });
      record(98);
      store.commit({ kind: "notes", turn: 98, author: "host", changes: [{ path: "game/plan.md", type: "file", content: "plan\n" }] });
      /** One message that lists what it can read. */
      const message = (during?: () => void) => context.withRun({ overrides: chatOverrides() }, async run => {
        await prepareChatPicture(context, run.parameters);
        during?.();
        const listed = await bash.execute({ Command: "ls records; cat records/CATALOG.md; cat game/plan.md" }, { toolCallId: "c", messages: [] });
        return listed.stdout as string;
      });

      // A decision records turns 99 and 100, with a briefing, while the round-99 message is answered.
      const bound = await message(() => {
        record(99);
        record(100);
        store.commit({ kind: "briefing", turn: 100, author: "host", changes: [{ path: "records/turn-100/briefings/military.md", type: "file", content: "new\n" }] });
      });
      expect(bound).toContain("turn-98");
      expect(bound).not.toMatch(/turn-99|turn-100/);
      expect(bound).toContain("through 98");
      expect(bound).toContain("plan");

      // Without a picture, the decision records stay hidden; the notes stay readable.
      heads.CheckpointID = 100_000_010;
      read.mockImplementation(async name => (name === "get-report-context"
        ? { isError: true, content: [{ type: "text", text: "NO_PICTURE" }] } : { _Turn: 100 }) as never);
      const blind = await message();
      expect(blind).not.toMatch(/turn-\d+|through/);
      expect(blind).toContain("plan");
    } finally {
      store.close();
      config.telemetryDir = savedTelemetryDir;
      fs.rmSync(folder, { recursive: true, force: true });
    }
  });
});
