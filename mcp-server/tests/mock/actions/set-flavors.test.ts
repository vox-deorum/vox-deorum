/**
 * Tests for the set-flavors action tool. The Lua boundary is stubbed (no bridge); the
 * flavor-key normalization (PascalCase <-> FLAVOR_ format), clamping to 0-100, grand
 * strategy enum resolution, the FlavorChanges store write (with the full 0-100 / default-50
 * flavor set), change detection, and the replay push run for real against an in-memory
 * KnowledgeStore. Valid flavor keys come from the real docs/strategies/flavors.json.
 * The GrandStrategy enum map is injected since the mock tier has no DB.
 */

import * as loader from '../../../src/utils/strategies/loader.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, actionPushes, captureDirectives } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import * as tacticalFlavors from '../../../src/utils/strategies/tactical-flavors.js';
import createSetFlavorsTool from '../../../src/tools/actions/set-flavors.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import type { DirectiveUpdates } from '../../../src/knowledge/helpers/directives.js';
import { connectToolClient } from '../tool-client.js';

const tool = createSetFlavorsTool();
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;
let directives: DirectiveUpdates;

beforeEach(async () => {
  store = await setupStore(10);
  directives = captureDirectives();
  enumMappings.GrandStrategy = { 1: 'Conquest', 2: 'Culture' };
  vi.spyOn(tacticalFlavors, 'isTacticalFlavorsEnabled').mockResolvedValue(false);
  client = await connectToolClient(tool);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await client.close();
  delete (enumMappings as any).GrandStrategy;
  await store.close();
});

/**
 * Stub the Lua boundary so super.call() returns a canned previous flavor state.
 * Flavors are keyed in the game's FLAVOR_ format and in MCP range (0-100).
 */
function mockLua(opts: {
  changed?: boolean;
  grandStrategy?: number;
  flavors?: Record<string, number>;
}) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({
    success: true,
    result: {
      Changed: opts.changed ?? true,
      GrandStrategy: opts.grandStrategy ?? 1,
      Flavors: opts.flavors ?? {},
    },
  } as any);
}

describe('set-flavors', () => {
  it.each([
    { PlayerID: 0, value: 0 },
    { PlayerID: 0, value: 100 },
    { PlayerID: 21, value: 0 },
    { PlayerID: 21, value: 100 },
  ])('accepts flavor $value for player $PlayerID without changing another player', async ({ PlayerID, value }) => {
    const otherPlayer = PlayerID === 0 ? 1 : 0;
    await store.storeMutableKnowledge('FlavorChanges', otherPlayer, {
      Offense: 25,
      GrandStrategy: 'Conquest',
      Rationale: 'Unchanged player',
    } as any);
    mockLua({ flavors: {} });

    const result = await client.call({
      PlayerID,
      Flavors: { Attackers: value },
      Rationale: 'Endpoint flavor',
    });

    expect(result.Success).toBe(true);
    expect((await store.getMutableKnowledge('FlavorChanges', PlayerID) as any)?.Offense).toBe(value);
    expect((await store.getMutableKnowledge('FlavorChanges', otherPlayer) as any)?.Offense).toBe(25);
  });

  it('stores the full flavor set: clamped overrides, previous values, and 50 defaults', async () => {
    // Previously Offense=80 (FLAVOR_OFFENSE) in MCP range; everything else default.
    mockLua({ flavors: { FLAVOR_OFFENSE: 80 } });

    await client.call({
      PlayerID: 0,
      Flavors: { Defenders: 999, Science: 10 }, // 999 clamps to 100
      Rationale: 'turtle',
    });

    const row = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(row).not.toBeNull();
    expect(row.Offense).toBe(80); // carried over from previous
    expect(row.Defense).toBe(100); // clamped override
    expect(row.Science).toBe(10); // override
    expect(row.Culture).toBe(50); // untouched flavor defaults to 50
    expect(row.Rationale).toBe('turtle');
    expect(row.Turn).toBe(10);
    // The instruction holds the same full set, with the grand strategy the game kept
    const instructed = directives.get(0)!.Flavors!;
    expect(instructed).toMatchObject({ GrandStrategy: 'Conquest', Rationale: 'turtle', Turn: 10 });
    expect(instructed.Flavors).toMatchObject({ Offense: 80, Defense: 100, Science: 10, Culture: 50 });
    expect(Object.fromEntries(Object.keys(instructed.Flavors).map(key => [key, row[key]]))).toEqual(instructed.Flavors);
  });

  it('resolves the grand strategy enum, records the change, and pushes the before/after names', async () => {
    mockLua({ grandStrategy: 1 }); // previously Conquest

    await client.call({
      PlayerID: 0,
      GrandStrategy: 'Culture',
      Rationale: 'pivot',
    });

    const row = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(row.GrandStrategy).toBe('Culture');
    expect(directives.get(0)?.Flavors).toMatchObject({ GrandStrategy: 'Culture', Rationale: 'pivot', Turn: 10 });

    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ playerID: 0, actionType: 'flavors', replayPrefix: 'AI preferences', rationale: 'pivot', turn: 10 });
    expect(pushes[0].summary).toContain('Conquest');
    expect(pushes[0].summary).toContain('Culture');
  });

  it('writes FlavorChanges visible only to the acting player', async () => {
    mockLua({ flavors: {} });

    await client.call({ PlayerID: 0, Flavors: { Attackers: 70 }, Rationale: 'r' });

    expect(await store.getMutableKnowledge('FlavorChanges', 0, 0)).not.toBeUndefined();
    expect(await store.getMutableKnowledge('FlavorChanges', 0, 1)).toBeUndefined();
  });

  it('reports a changed flavor value in the replay summary', async () => {
    mockLua({ flavors: { FLAVOR_OFFENSE: 30 } }); // previously Offense=30

    await client.call({
      PlayerID: 0,
      Flavors: { Attackers: 90 },
      Rationale: 'aggressive',
    });

    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ playerID: 0, actionType: 'flavors', replayPrefix: 'AI preferences', rationale: 'aggressive', turn: 10 });
    expect(pushes[0].summary).toContain('Attackers');
    expect(pushes[0].summary).toContain('30');
    expect(pushes[0].summary).toContain('90');
  });

  it('pushes an event without a replay message when nothing changed', async () => {
    mockLua({ flavors: { FLAVOR_OFFENSE: 70 } }); // previously Offense=70

    await client.call({
      PlayerID: 0,
      Flavors: { Attackers: 70 }, // same value
      Rationale: 'noop',
    });

    const pushes = actionPushes();
    expect(pushes).toHaveLength(1);
    expect(pushes[0].replayPrefix).toBeUndefined(); // no replay message when nothing changed
  });

  it('accepts only advertised names and stores the original flavor', async () => {
    vi.spyOn(loader, 'loadFlavorDescriptions').mockResolvedValue({ Military: { Offense: ['Attack', 'Advance'] } });
    mockLua({ flavors: { FLAVOR_OFFENSE: 30 } });
    await client.call({ PlayerID: 0, Flavors: { Attack: 80, Offense: 10 }, Rationale: 'advance' });
    expect(vi.mocked(LuaFunction.prototype.execute).mock.calls.some(([, values]) =>
      (values as any)?.FLAVOR_OFFENSE === 80)).toBe(true);
    expect(await store.getMutableKnowledge('FlavorChanges', 0)).toMatchObject({ Offense: 80 });
    expect(actionPushes()[0].summary).toContain('Attack');
  });

  it('ignores unknown flavor keys not present in flavors.json', async () => {
    mockLua({ flavors: {} });

    await client.call({
      PlayerID: 0,
      Flavors: { NotARealFlavor: 99, Attackers: 70 },
      Rationale: 'r',
    });

    const row = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(row.Offense).toBe(70);
    expect(row.NotARealFlavor).toBeUndefined();
  });

  it('passes the five tactical flavors to the game when the switch is on', async () => {
    vi.mocked(tacticalFlavors.isTacticalFlavorsEnabled).mockResolvedValue(true);
    mockLua({ flavors: {} });

    await client.call({
      PlayerID: 0,
      Flavors: { Attackers: 60, Defenders: 40, Risk: 80, Occupation: 60, Attrition: 70, HoldCity: 90, HoldGround: 40 },
      Rationale: 'tactical',
    });

    const flavorCall = vi.mocked(LuaFunction.prototype.execute).mock.calls
      .find(([, flavors]) => flavors !== null && typeof flavors === 'object')!;
    expect(flavorCall[1]).toMatchObject({
      FLAVOR_OFFENSE: 60,
      FLAVOR_DEFENSE: 40,
      FLAVOR_RISK: 80,
      FLAVOR_OCCUPATION: 60,
      FLAVOR_ATTRITION: 70,
      FLAVOR_HOLD_CITY: 90,
      FLAVOR_HOLD_GROUND: 40,
    });
    const row = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(row).toMatchObject({ Risk: 80, Occupation: 60, Attrition: 70, HoldCity: 90, HoldGround: 40 });
  });

  it('drops the five tactical flavors when the switch is off', async () => {
    mockLua({ flavors: {} });

    await client.call({
      PlayerID: 0,
      Flavors: { Attackers: 70, Risk: 80, HoldCity: 90 },
      Rationale: 'tactical off',
    });

    const flavorCall = vi.mocked(LuaFunction.prototype.execute).mock.calls
      .find(([, flavors]) => flavors !== null && typeof flavors === 'object')!;
    expect(flavorCall[1]).toEqual({
      FLAVOR_OFFENSE: 70,
      FLAVOR_INFRASTRUCTURE: 50,
      FLAVOR_WATER_CONNECTION: 50,
      FLAVOR_AIRLIFT: 50,
      FLAVOR_NAVAL_TILE_IMPROVEMENT: 50,
    });
    const row = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(row.Offense).toBe(70);
    expect(row.Risk).toBe(50);
    expect(row.HoldCity).toBe(50);
  });

  it('does no store write or push when the Lua call fails', async () => {
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false } as any);

    const result = await client.call({ PlayerID: 0, Flavors: { Attackers: 70 }, Rationale: 'r' });
    expect(result.Success).toBe(false);
    expect(await store.getMutableKnowledgeHistory('FlavorChanges', 0)).toHaveLength(0);
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });

  it('applies hidden fixed and derived flavors, ignores direct sets, and keeps summaries clean', async () => {
    mockLua({ flavors: { FLAVOR_NAVAL_GROWTH: 20 } });

    await client.call({
      PlayerID: 0,
      Flavors: { NavalGrowth: 80, NavalTileImprovement: 10, Infrastructure: 99, WaterConnection: 0, Airlift: 80 },
      Rationale: 'hidden rules',
    });

    const flavorCall = vi.mocked(LuaFunction.prototype.execute).mock.calls
      .find(([, flavors]) => flavors !== null && typeof flavors === 'object')!;
    expect(flavorCall[1]).toEqual({
      FLAVOR_NAVAL_GROWTH: 80,
      FLAVOR_NAVAL_TILE_IMPROVEMENT: 80,
      FLAVOR_INFRASTRUCTURE: 50,
      FLAVOR_WATER_CONNECTION: 50,
      FLAVOR_AIRLIFT: 50,
    });
    const row = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(row).toMatchObject({ NavalGrowth: 80, NavalTileImprovement: 80, Infrastructure: 50, Gold: 50 });
    expect(directives.get(0)!.Flavors!.Flavors).toMatchObject({
      NavalGrowth: 80, NavalTileImprovement: 80, Infrastructure: 50,
    });
    const summary = actionPushes()[0].summary;
    expect(summary).toContain('NavalGrowth');
    expect(summary).not.toContain('NavalTileImprovement');
    expect(summary).not.toContain('Infrastructure');
  });

  it.each([
    { current: { FLAVOR_NAVAL_GROWTH: 80 }, expected: 80 },
    { current: { FLAVOR_NAVAL_GROWTH: 0 }, expected: 0 },
    { current: {}, expected: 50 },
  ])('keeps the effective derived source when updating another flavor ($expected)', async ({ current, expected }) => {
    vi.spyOn(loader, 'loadFlavorDescriptions').mockResolvedValue({ Expansion: {
      NavalGrowth: 'Naval growth',
      NavalTileImprovement: { deriveFrom: 'NavalGrowth' },
      Infrastructure: { hidden: true },
      Gold: 'Gold',
    } });
    mockLua({ flavors: current });

    await client.call({ PlayerID: 0, Flavors: { Gold: 70 }, Rationale: 'gold only' });

    const flavorCall = vi.mocked(LuaFunction.prototype.execute).mock.calls
      .find(([, flavors]) => flavors !== null && typeof flavors === 'object')!;
    expect(flavorCall[1]).toEqual({
      FLAVOR_GOLD: 70,
      FLAVOR_NAVAL_TILE_IMPROVEMENT: expected,
      FLAVOR_INFRASTRUCTURE: 50,
    });
    const row = (await store.getMutableKnowledge('FlavorChanges', 0)) as any;
    expect(row).toMatchObject({ NavalGrowth: expected, NavalTileImprovement: expected, Infrastructure: 50, Gold: 70 });
  });

  it('does no store write or push when the hidden flavor read fails', async () => {
    vi.spyOn(loader, 'loadFlavorDescriptions').mockResolvedValue({ Expansion: {
      NavalGrowth: 'Naval growth',
      NavalTileImprovement: { deriveFrom: 'NavalGrowth' },
    } });
    vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false } as any);

    const result = await client.call({ PlayerID: 0, Flavors: { Gold: 70 }, Rationale: 'r' });
    expect(result.Success).toBe(false);
    expect(await store.getMutableKnowledgeHistory('FlavorChanges', 0)).toHaveLength(0);
    expect(actionPushes()).toHaveLength(0);
    expect(directives.size).toBe(0);
  });
});
