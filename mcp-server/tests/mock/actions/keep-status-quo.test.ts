/**
 * Tests for the keep-status-quo action tool. The Lua boundary (the refresh script
 * run via super.call) is stubbed; the post-processing — reading the previous
 * StrategyChanges, writing a new version with the trimmed rationale, the
 * "[skipped]" sentinel short-circuit, and the status-quo action push — runs for
 * real against an in-memory KnowledgeStore.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, actionPushes, captureDirectives } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import * as loader from '../../../src/utils/strategies/loader.js';
import createKeepStatusQuoTool from '../../../src/tools/actions/keep-status-quo.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import type { DirectiveUpdates } from '../../../src/knowledge/helpers/directives.js';
import { connectToolClient } from '../tool-client.js';

const tool = createKeepStatusQuoTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;
let directives: DirectiveUpdates;

beforeEach(async () => {
  store = await setupStore(10);
  enumMappings.GrandStrategy = { 1: 'Conquest', 2: 'Culture' };
  enumMappings.EconomicStrategy = { 10: 'Growth' };
  enumMappings.MilitaryStrategy = { 20: 'War' };
  directives = captureDirectives();
  client = await connectToolClient(tool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await client.close();
  delete (enumMappings as any).GrandStrategy;
  delete (enumMappings as any).EconomicStrategy;
  delete (enumMappings as any).MilitaryStrategy;
  await store.close();
});

/** Stub the refresh Lua call to succeed (or fail). */
function mockLua(success = true) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success, result: true } as any);
}

/** Stub the refresh Lua call to report the settings the game reapplied, as Lua returns them. */
function mockReapplied(result: Record<string, unknown>) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: true, result } as any);
}

/** Seed a baseline StrategyChanges row so the status-quo carry-forward has data. */
async function seedStrategy(playerID: number) {
  await store.storeMutableKnowledge('StrategyChanges', playerID, {
    GrandStrategy: 'Conquest',
    EconomicStrategies: ['Growth'],
    MilitaryStrategies: ['War'],
    Rationale: 'baseline',
  } as any);
}

describe('keep-status-quo', () => {
  it('carries the previous strategies forward into a new version and pushes a status-quo action with no replay message', async () => {
    mockLua();
    await seedStrategy(0);

    const result = await client.call({ PlayerID: 0, Mode: 'Strategy', Rationale: 'Stay the course' });
    expect(result.Success).toBe(true);

    const history = await store.getMutableKnowledgeHistory('StrategyChanges', 0);
    expect(history.map((h) => h.Version)).toEqual([2, 1]);

    const latest = history.find((h) => h.Version === 2)!;
    expect(latest.GrandStrategy).toBe('Conquest');
    expect(latest.EconomicStrategies).toEqual(['Growth']);
    expect(latest.MilitaryStrategies).toEqual(['War']);
    expect(latest.Rationale).toBe('Stay the course');
    expect(latest.Turn).toBe(10);

    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ playerID: 0, actionType: 'status-quo', rationale: 'Stay the course', turn: 10 });
    expect(pushes[0].replayPrefix).toBeUndefined(); // status-quo fires the event only, no replay message
    expect(pushes[0].summary).toContain('Strategy');
  });

  it('writes defaults when no previous strategy exists', async () => {
    mockLua();

    await client.call({ PlayerID: 2, Mode: 'Strategy', Rationale: 'fresh' });

    const latest = (await store.getMutableKnowledge('StrategyChanges', 2))!;
    expect(latest.EconomicStrategies).toEqual([]);
    expect(latest.MilitaryStrategies).toEqual([]);
    expect(latest.Rationale).toBe('fresh');
  });

  it('refreshes in-game settings but records nothing for the "[skipped]" sentinel', async () => {
    mockReapplied({ GrandStrategy: 1, EconomicStrategies: [10], MilitaryStrategies: [20] });
    await seedStrategy(0);

    const result = await client.call({ PlayerID: 0, Mode: 'Strategy', Rationale: '[skipped]' });
    expect(result.Success).toBe(true);

    // No new StrategyChanges version, no action push, no instruction.
    const history = await store.getMutableKnowledgeHistory('StrategyChanges', 0);
    expect(history.map((h) => h.Version)).toEqual([1]);
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });

  it('records the strategies the game reapplied as the instruction the rationale endorses, returning only true', async () => {
    mockReapplied({ GrandStrategy: 1, EconomicStrategies: {}, MilitaryStrategies: [20] });

    const result = await client.call({ PlayerID: 0, Mode: 'Strategy', Rationale: 'Stay the course' });

    expect(result).toMatchObject({ Success: true, Result: true });
    expect(directives).toEqual(new Map([[0, { Strategy: {
      GrandStrategy: 'Conquest', EconomicStrategies: [], MilitaryStrategies: ['War'], Rationale: 'Stay the course', Turn: 10,
    } }]]));
  });

  it('records reapplied custom flavors by name, and no instruction when none apply', async () => {
    mockReapplied({ GrandStrategy: 2, Flavors: { FLAVOR_OFFENSE: 70 } });
    await client.call({ PlayerID: 0, Mode: 'Flavor', Rationale: 'Keep pushing' });
    expect(directives).toEqual(new Map([[0, { Flavors: {
      Flavors: { Offense: 70 }, GrandStrategy: 'Culture', Rationale: 'Keep pushing', Turn: 10,
    } }]]));

    // An empty Lua table arrives as a list; the game keeps no custom flavors to endorse
    mockReapplied({ GrandStrategy: 2, Flavors: [] });
    await client.call({ PlayerID: 1, Mode: 'Flavor', Rationale: 'Nothing custom' });
    expect(directives.has(1)).toBe(false);
  });

  it('does no store write or push when the Lua refresh fails', async () => {
    mockLua(false);
    await seedStrategy(0);

    const result = await client.call({ PlayerID: 0, Mode: 'Strategy', Rationale: 'keep' });
    expect(result.Success).toBe(false);

    const history = await store.getMutableKnowledgeHistory('StrategyChanges', 0);
    expect(history.map((h) => h.Version)).toEqual([1]); // only the seed remains
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });

  it('applies hidden flavor rules on a Flavor refresh and records what the game receives', async () => {
    vi.spyOn(loader, 'loadFlavorDescriptions').mockResolvedValue({ Expansion: {
      NavalGrowth: 'Naval growth',
      NavalTileImprovement: { deriveFrom: 'NavalGrowth' },
      Infrastructure: { hidden: true },
      Gold: 'Gold',
    } });
    await store.storeMutableKnowledge('FlavorChanges', 0, {
      NavalGrowth: 20, NavalTileImprovement: 90, Infrastructure: 80, Gold: 50,
      GrandStrategy: 'Conquest', Rationale: 'baseline',
    } as any);
    const current = { FLAVOR_NAVAL_GROWTH: 0, FLAVOR_INFRASTRUCTURE: 90, FLAVOR_GOLD: 70 };
    vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async (...args: any[]) => {
      if (args.length >= 3) return { success: true, result: { GrandStrategy: 1, Flavors: args[2] } } as any;
      return { success: true, result: { Flavors: current, GrandStrategy: 1 } } as any;
    });

    const result = await client.call({ PlayerID: 0, Mode: 'Flavor', Rationale: 'Keep priorities' });
    expect(result).toMatchObject({ Success: true, Result: true });

    const refresh = vi.mocked(LuaFunction.prototype.execute).mock.calls.find((args) => args.length >= 3)!;
    expect(refresh[2]).toEqual({
      FLAVOR_NAVAL_GROWTH: 0,
      FLAVOR_GOLD: 70,
      FLAVOR_NAVAL_TILE_IMPROVEMENT: 0,
      FLAVOR_INFRASTRUCTURE: 50,
    });
    expect(directives.get(0)!.Flavors!.Flavors).toEqual({
      NavalGrowth: 0, Gold: 70, NavalTileImprovement: 0, Infrastructure: 50,
    });
    const latest = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(latest).toMatchObject({
      NavalGrowth: 0, Gold: 70, NavalTileImprovement: 0, Infrastructure: 50, Rationale: 'Keep priorities',
    });
    expect(actionPushes()[0]).toMatchObject({ actionType: 'status-quo', rationale: 'Keep priorities' });
  });

  it('applies hidden flavor rules on a skipped Flavor refresh without recording', async () => {
    vi.spyOn(loader, 'loadFlavorDescriptions').mockResolvedValue({ Expansion: {
      NavalGrowth: 'Naval growth',
      NavalTileImprovement: { deriveFrom: 'NavalGrowth' },
      Infrastructure: { hidden: true },
    } });
    await store.storeMutableKnowledge('FlavorChanges', 0, {
      NavalGrowth: 80, NavalTileImprovement: 80, Infrastructure: 50,
      GrandStrategy: 'Conquest', Rationale: 'baseline',
    } as any);
    const current = { FLAVOR_NAVAL_GROWTH: 80, FLAVOR_INFRASTRUCTURE: 90, FLAVOR_NAVAL_TILE_IMPROVEMENT: 10 };
    vi.spyOn(LuaFunction.prototype, 'execute').mockImplementation(async (...args: any[]) => {
      if (args.length >= 3) return { success: true, result: { GrandStrategy: 1, Flavors: args[2] } } as any;
      return { success: true, result: { Flavors: current, GrandStrategy: 1 } } as any;
    });

    const result = await client.call({ PlayerID: 0, Mode: 'Flavor', Rationale: '[skipped]' });
    expect(result).toMatchObject({ Success: true, Result: true });

    const refresh = vi.mocked(LuaFunction.prototype.execute).mock.calls.find((args) => args.length >= 3)!;
    expect(refresh[2]).toEqual({
      FLAVOR_NAVAL_GROWTH: 80,
      FLAVOR_INFRASTRUCTURE: 50,
      FLAVOR_NAVAL_TILE_IMPROVEMENT: 80,
    });
    expect(await store.getMutableKnowledgeHistory('FlavorChanges', 0)).toHaveLength(1);
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });
});
