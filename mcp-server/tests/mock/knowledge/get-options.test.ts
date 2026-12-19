/**
 * Read recorded options through an MCP client backed by an in-memory store: captured choices,
 * reasons that match them, frozen instructions, and control only at a seat's own steered turn end.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, seedPlayer, recordTurnEnd, useTimeline } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import { gameDatabase } from '../../../src/server.js';
import * as strategyLoader from '../../../src/utils/strategies/loader.js';
import { getTool } from '../../../src/tools/index.js';
import createGetOptionsTool from '../../../src/tools/knowledge/get-options.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import type { DirectiveContext } from '../../../src/knowledge/schema/timed.js';
import { connectToolClient } from '../tool-client.js';

const tool = createGetOptionsTool();
const injectedEnums = ['GrandStrategy', 'EconomicStrategy', 'MilitaryStrategy', 'TechID', 'PolicyID', 'BranchType'] as const;
const originalEnums = Object.fromEntries(injectedEnums.map(name => [name, enumMappings[name]]));
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;

/** Rome's raw options as `readPlayerOptions` returns them, with an empty Lua table for empty lists. */
function options(overrides: Record<string, unknown> = {}) {
  return {
    PlayerID: 0, EconomicStrategies: [10], MilitaryStrategies: [20], Technologies: [100, 101], NextResearch: 101,
    Policies: {}, PolicyBranches: [1], NextPolicy: null, NextBranch: null, FirstTenets: {}, FirstTenet: -1, Ideology: -1,
    Waiting: {}, FirstTenetWindowOpen: false, ...overrides,
  };
}

/** Every persona column with one value. */
function persona(value = 5): Record<string, number> {
  return Object.fromEntries([
    'VictoryCompetitiveness', 'WonderCompetitiveness', 'MinorCivCompetitiveness', 'Boldness',
    'WarBias', 'HostileBias', 'WarmongerHate', 'NeutralBias', 'FriendlyBias', 'GuardedBias', 'AfraidBias',
    'DiplomaticBalance', 'Friendliness', 'WorkWithWillingness', 'WorkAgainstWillingness', 'Loyalty',
    'MinorCivFriendlyBias', 'MinorCivNeutralBias', 'MinorCivHostileBias', 'MinorCivWarBias',
    'DenounceWillingness', 'Forgiveness', 'Meanness', 'Neediness', 'Chattiness', 'DeceptiveBias',
  ].map(field => [field, value]));
}

/** Rome's steered turn end with its own options, strategy and persona, and the instructions since the last capture. */
async function steered(eventId: number, overrides: Record<string, unknown> = {}, directives?: DirectiveContext) {
  await recordTurnEnd(store, eventId, 0, {
    Steered: true,
    PlayerOptions: [options(overrides), options({ PlayerID: 1 })],
    PlayerStrategy: { GrandStrategy: 1, EconomicStrategies: [10], MilitaryStrategies: [20] },
    PlayerPersona: persona(),
  }, directives ? { directives: new Map([[0, directives]]) } : {});
}

/** A round end with options for Rome and Greece. */
async function round(eventId: number, overrides: Record<string, unknown> = {}, directives?: DirectiveContext) {
  await recordTurnEnd(store, eventId, 63, {
    PlayerOptions: [options(overrides), options({ PlayerID: 1 })],
  }, directives ? { directives: new Map([[0, directives]]) } : {});
}

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  // Recording a turn end localizes its payload, which needs the absent localization DB
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  store = await setupStore(100);
  await seedPlayer(store, 0, { civilization: 'Rome', teamID: 0 });
  await seedPlayer(store, 1, { civilization: 'Greece', teamID: 1 });
  Object.assign(enumMappings, {
    GrandStrategy: { 0: 'None', 1: 'Capitalist', 2: 'Conquest' },
    EconomicStrategy: { 10: 'Growth' },
    MilitaryStrategy: { 20: 'Defense' },
    TechID: { 100: 'Pottery', 101: 'Writing' },
    PolicyID: { 10: 'Aristocracy', 20: 'Hero of the People', 21: 'Avant Garde' },
    BranchType: { 1: 'Liberty', 2: 'Order' },
  });
  // The database summary tools would hit the game DB, which the mock tier lacks.
  vi.spyOn(getTool('getTechnology')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(getTool('getPolicy')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(getTool('getEconomicStrategy')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(getTool('getMilitaryStrategy')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(strategyLoader, 'loadGrandStrategyDescriptions').mockResolvedValue({ Capitalist: 'Long-term direction' });
  vi.spyOn(strategyLoader, 'loadFlavorDescriptions').mockResolvedValue({
    Offense: 'Attack preference', HoldCity: 'City defense preference',
  });
  client = await connectToolClient(tool);
  vi.mocked(LuaFunction.prototype.execute).mockClear();
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  for (const name of injectedEnums) {
    if (originalEnums[name]) (enumMappings as any)[name] = originalEnums[name];
    else delete (enumMappings as any)[name];
  }
  await store.close();
});

describe('get-options: control', () => {
  it('shows the mark and held choices only at the requested player\'s own steered turn end', async () => {
    await round(99_000_050);
    await steered(100_000_010, { Waiting: ['Research', 'Policy'], NextResearch: null });
    await recordTurnEnd(store, 100_000_020, 1, { PlayerOptions: [options({ PlayerID: 1 })] });
    await round(100_000_050);

    const own = await client.call({ PlayerID: 0, AsOf: 100_000_010 });
    expect(own).toMatchObject({ IsStrategist: true, Waiting: ['Research', 'Policy'], _Turn: 100 });
    // A round end, another player's turn end, an unmarked major or an event without a checkpoint confers nothing.
    for (const [PlayerID, AsOf] of [[0, 100_000_050], [0, 100_000_020], [1, 100_000_020], [1, 100_000_010], [0, 100_000_011]]) {
      const report = await client.call({ PlayerID, AsOf });
      expect(report.IsStrategist, `${PlayerID} at ${AsOf}`).toBe(false);
      expect(report, `${PlayerID} at ${AsOf}`).not.toHaveProperty('Waiting');
    }
    // A newest read omits both.
    const newest = await client.call({ PlayerID: 0 });
    expect(newest).not.toHaveProperty('IsStrategist');
    expect(newest).not.toHaveProperty('Waiting');
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it('proves the mark at a steered turn end whose options failed, without held choices', async () => {
    await round(99_000_050);
    await recordTurnEnd(store, 100_000_010, 0, { Steered: true, PlayerOptions: 'malformed' });
    const report = await client.call({ PlayerID: 0, AsOf: 100_000_010 });
    expect(report).toMatchObject({ IsStrategist: true, _Turn: 99 });
    expect(report).not.toHaveProperty('Waiting');
  });

  it('answers NO_PICTURE without recorded options, and for AsOf -1', async () => {
    await expect(client.call({ PlayerID: 0 })).rejects.toThrow(/NO_PICTURE/);
    await round(99_000_050);
    await expect(client.call({ PlayerID: 0, AsOf: -1 })).rejects.toThrow(/NO_PICTURE/);
    await expect(client.call({ PlayerID: 0, Timeline: 'another' })).rejects.toThrow(/TIMELINE_MISMATCH/);
    expect((await client.call({ PlayerID: 0 }))._Turn).toBe(99);
  });
});

describe('get-options: choices and reasons', () => {
  it('renders the captured choices, with a reason only for the same selection and kind', async () => {
    await steered(100_000_010, { NextResearch: 101, NextBranch: 1 }, {
      Research: { Technology: 'Writing', Rationale: 'Unlock libraries', Turn: 100 },
      Policy: { Policy: 'Liberty', IsBranch: true, Rationale: 'expand', Turn: 100 },
    });
    const matching = await client.call({ PlayerID: 0, AsOf: 100_000_010 });
    expect(matching.Technology).toEqual({ Next: 'Writing', Rationale: 'Unlock libraries' });
    expect(matching.Policy).toEqual({ Next: 'Liberty (New Branch)', Rationale: 'expand' });

    // The game picked something else, or the same name as a different kind.
    await steered(101_000_010, { NextResearch: 100, NextPolicy: 10 }, {
      Policy: { Policy: 'Aristocracy', IsBranch: true, Rationale: 'build wonders', Turn: 101 },
    });
    const mismatched = await client.call({ PlayerID: 0, AsOf: 101_000_010 });
    expect(mismatched.Technology).toEqual({ Next: 'Pottery' });
    expect(mismatched.Policy).toEqual({ Next: 'Aristocracy (Policy)' });

    // A cleared selection shows no reason.
    await steered(102_000_010, { NextResearch: null }, { Research: { Technology: 'None', Rationale: 'done', Turn: 102 } });
    expect((await client.call({ PlayerID: 0, AsOf: 102_000_010 })).Technology).toEqual({ Next: 'None' });

    // Earlier bounds still read their own capture.
    expect((await client.call({ PlayerID: 0, AsOf: 100_000_010 })).Technology).toEqual({ Next: 'Writing', Rationale: 'Unlock libraries' });
  });

  it('shows the queued first tenet and its reason once the window opens', async () => {
    vi.mocked(getTool('getPolicy')!.getSummaries).mockResolvedValue([
      { Type: 'POLICY_HERO_OF_THE_PEOPLE', Name: 'Hero of the People', Branch: 'Order', Level: 1, Help: 'Earn great people faster' },
      { Type: 'POLICY_AVANT_GARDE', Name: 'Avant Garde', Branch: 'Freedom', Level: 1, Help: 'Earn more great people' },
    ] as any);
    await steered(100_000_010, { PolicyBranches: {} });
    expect(await client.call({ PlayerID: 0, AsOf: 100_000_010 })).not.toHaveProperty('Ideology');

    await steered(101_000_010, { PolicyBranches: {}, FirstTenetWindowOpen: true, FirstTenets: [20, 21], FirstTenet: 20 }, {
      Tenet: { Tenet: 'Hero of the People', Rationale: 'earn great people', Turn: 101 },
    });
    const open = await client.call({ PlayerID: 0, AsOf: 101_000_010 });
    expect(open.Ideology).toEqual({ Current: 'None', FirstTenet: 'Hero of the People', Rationale: 'earn great people' });
    expect(open.Options.Policies).toEqual({
      'Hero of the People (First Tenet of Ideology Order)': 'Earn great people faster',
      'Avant Garde (First Tenet of Ideology Freedom)': 'Earn more great people',
    });

    await steered(102_000_010, { PolicyBranches: {}, FirstTenetWindowOpen: true, FirstTenets: [20, 21], FirstTenet: 21 });
    expect((await client.call({ PlayerID: 0, AsOf: 102_000_010 })).Ideology).toEqual({ Current: 'None', FirstTenet: 'Avant Garde' });

    await steered(103_000_010, { PolicyBranches: {}, Ideology: 2 });
    expect((await client.call({ PlayerID: 0, AsOf: 103_000_010 })).Ideology).toEqual({ Current: 'Order' });
  });

  it('explains captured strategy and persona values only when the instruction set them', async () => {
    await steered(100_000_010, {}, {
      Strategy: { GrandStrategy: 'Capitalist', EconomicStrategies: ['Growth'], MilitaryStrategies: ['Defense'], Rationale: 'Grow rich', Turn: 100 },
      Persona: { Values: { Boldness: 5 }, Rationale: 'Stay bold', Turn: 100 },
    });
    const matching = await client.call({ PlayerID: 0, AsOf: 100_000_010 });
    expect(matching.Strategy).toEqual({
      GrandStrategy: 'Capitalist', EconomicStrategies: ['Growth'], MilitaryStrategies: ['Defense'], Rationale: 'Grow rich',
    });
    expect(matching.Persona).toMatchObject({ Boldness: 5, Rationale: 'Stay bold' });

    // The game AI changed course: the captured values stay, the reasons go.
    await steered(101_000_010, {}, {
      Strategy: { GrandStrategy: 'Conquest', Rationale: 'Attack', Turn: 101 },
      Persona: { Values: { Boldness: 9 }, Rationale: 'Be bolder', Turn: 101 },
    });
    const mismatched = await client.call({ PlayerID: 0, AsOf: 101_000_010 });
    expect(mismatched.Strategy).toEqual({ GrandStrategy: 'Capitalist', EconomicStrategies: ['Growth'], MilitaryStrategies: ['Defense'] });
    expect(mismatched.Persona).toMatchObject({ Boldness: 5 });
    expect(mismatched.Persona).not.toHaveProperty('Rationale');
  });
});

describe('get-options: recorded instructions', () => {
  it('keeps flavors and relationships as recorded with each capture, and empties flavors without history or after a clear', async () => {
    // A loaded save without flavor history still lists the flavor choices.
    await round(99_000_050);
    const none = await client.call({ PlayerID: 0, Mode: 'Flavor' });
    expect(none.Strategy).toEqual({ Flavors: {} });
    expect(none.Options.Flavors).toEqual({ Offense: 'Attack preference' });
    expect(none).not.toHaveProperty('Relationships');

    await steered(100_000_010, {}, {
      Flavors: { Flavors: { Offense: 72, HoldCity: 80 }, GrandStrategy: 'Capitalist', Rationale: 'Protect border cities', Turn: 100 },
      Relationships: { 1: { Public: 10, Private: -5, Rationale: 'Wary of Greece', Turn: 100 } },
    });
    // A later capture carries the frozen instructions forward.
    await round(100_000_050);
    for (const AsOf of [100_000_010, 100_000_050]) {
      const flavors = await client.call({ PlayerID: 0, Mode: 'Flavor', AsOf });
      expect(flavors.Strategy, `${AsOf}`).toEqual({ GrandStrategy: 'Capitalist', Flavors: { Offense: 72 }, Rationale: 'Protect border cities' });
      expect(flavors.Relationships, `${AsOf}`).toEqual({ Greece: { Public: 10, Private: -5, Rationale: 'Wary of Greece', UpdatedTurn: 100 } });
    }
    // Earlier bounds stay without them.
    expect((await client.call({ PlayerID: 0, Mode: 'Flavor', AsOf: 99_000_050 })).Strategy).toEqual({ Flavors: {} });

    useTimeline(store, 'tactical-timeline', true);
    expect((await client.call({ PlayerID: 0, Mode: 'Flavor' })).Strategy.Flavors).toEqual({ Offense: 72, HoldCity: 80 });

    await round(101_000_050, {}, { Flavors: { Flavors: {}, Cleared: true, Rationale: '', Turn: 101 } });
    // The captured grand strategy stays; the cleared flavors and their reason go.
    expect((await client.call({ PlayerID: 0, Mode: 'Flavor' })).Strategy).toEqual({ GrandStrategy: 'Capitalist', Flavors: {} });
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it('does not substitute the requested grand strategy or explain a captured mismatch in Flavor mode', async () => {
    const flavors = { Flavors: { Offense: 72 }, GrandStrategy: 'Conquest', Rationale: 'Attack', Turn: 99 };
    await round(99_000_050, {}, { Flavors: flavors });
    expect((await client.call({ PlayerID: 0, Mode: 'Flavor' })).Strategy).toEqual({ Flavors: { Offense: 72 } });
    await steered(100_000_010);
    expect((await client.call({ PlayerID: 0, Mode: 'Flavor' })).Strategy).toEqual({
      GrandStrategy: 'Capitalist', Flavors: { Offense: 72 },
    });
  });

  it('seeds a recapture after a rewind only from the instructions frozen at retained captures', async () => {
    const writing = { Technology: 'Writing', Rationale: 'Unlock libraries', Turn: 99 };
    await steered(99_000_010, {}, { Research: writing });
    await steered(100_000_010, { NextResearch: 100 }, { Research: { Technology: 'Pottery', Rationale: 'Pots first', Turn: 100 } });
    expect((await client.call({ PlayerID: 0 })).Technology).toEqual({ Next: 'Pottery', Rationale: 'Pots first' });

    // A save of turn 100 loads, undoing turn 100's instruction. The replayed turn end arrives on a
    // new connection that has recorded no instruction since.
    store.setResyncing();
    await steered(100_000_010);
    expect((await client.call({ PlayerID: 0 })).Technology).toEqual({ Next: 'Writing', Rationale: 'Unlock libraries' });
    expect(await store.getDatabase().selectFrom('PlayerOptions').select(['CheckpointEventID', 'Directives'])
      .where('PlayerID', '=', 0).where('CheckpointEventID', 'is not', null).orderBy('CheckpointEventID').execute()).toEqual([
      { CheckpointEventID: 99_000_010, Directives: { Research: writing } },
      { CheckpointEventID: 100_000_010, Directives: { Research: writing } },
    ]);
  });
});
