/** Exercise live options and saved selections through an MCP client backed by an in-memory store. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore, seedPlayer } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import * as playerPersona from '../../../src/knowledge/getters/player-persona.js';
import * as playerStrategy from '../../../src/knowledge/getters/player-strategy.js';
import * as strategyLoader from '../../../src/utils/strategies/loader.js';
import * as tacticalFlavors from '../../../src/utils/strategies/tactical-flavors.js';
import { getTool } from '../../../src/tools/index.js';
import createGetOptionsTool from '../../../src/tools/knowledge/get-options.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { connectToolClient } from '../tool-client.js';

const tool = createGetOptionsTool();
const originalEconomicStrategy = enumMappings.EconomicStrategy;
const originalMilitaryStrategy = enumMappings.MilitaryStrategy;
const originalPolicyID = enumMappings.PolicyID;
const originalBranchType = enumMappings.BranchType;
const originalTechID = enumMappings.TechID;
let store: KnowledgeStore;
let client: Awaited<ReturnType<typeof connectToolClient>>;

beforeEach(async () => {
  store = await setupStore(10);
  // getPlayerRelationships validates the player against stored PlayerInformations.
  await seedPlayer(store, 0, { civilization: 'Rome', teamID: 0 });
  // The GrandStrategy options list reads this enum; the mock tier never loads it from a game DB.
  enumMappings.GrandStrategy = { 0: 'None', 1: 'Capitalist' };

  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: true, result: [{ PlayerID: 0 }] });
  // Persona/strategy cache reads would otherwise fall back to their own Lua getters.
  vi.spyOn(playerPersona, 'getPlayerPersona').mockResolvedValue(null);
  vi.spyOn(playerStrategy, 'getPlayerStrategy').mockResolvedValue(null);
  // The database summary tools would hit the game DB, which the mock tier lacks.
  vi.spyOn(getTool('getTechnology')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(getTool('getPolicy')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(getTool('getEconomicStrategy')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(getTool('getMilitaryStrategy')!, 'getSummaries').mockResolvedValue([] as any);
  vi.spyOn(strategyLoader, 'loadGrandStrategyDescriptions').mockResolvedValue({ Capitalist: 'Long-term direction' });
  vi.spyOn(tacticalFlavors, 'isTacticalFlavorsEnabled').mockResolvedValue(false);

  client = await connectToolClient(tool);
});

afterEach(async () => {
  await client.close();
  vi.restoreAllMocks();
  delete (enumMappings as any).GrandStrategy;
  if (originalEconomicStrategy) enumMappings.EconomicStrategy = originalEconomicStrategy;
  else delete enumMappings.EconomicStrategy;
  if (originalMilitaryStrategy) enumMappings.MilitaryStrategy = originalMilitaryStrategy;
  else delete enumMappings.MilitaryStrategy;
  if (originalPolicyID) enumMappings.PolicyID = originalPolicyID;
  else delete enumMappings.PolicyID;
  if (originalBranchType) enumMappings.BranchType = originalBranchType;
  else delete enumMappings.BranchType;
  if (originalTechID) enumMappings.TechID = originalTechID;
  else delete enumMappings.TechID;
  await store.close();
});

/** Seed this player's PolicyChanges row (what set-policy writes when the selection is made/cleared). */
async function seedPolicy(policy: string, isBranch: number, rationale: string): Promise<void> {
  await store.storeMutableKnowledge('PolicyChanges', 0, { Policy: policy, IsBranch: isBranch, Rationale: rationale });
}

describe('get-options: live strategist status', () => {
  it('should report the current mark and waits even when options are already saved', async () => {
    await store.storeTimedKnowledge('PlayerOptions', { data: { PlayerID: 0 }, turn: 9 });
    vi.mocked(LuaFunction.prototype.execute)
      .mockResolvedValueOnce({ success: true, result: [
        { PlayerID: 0, IsStrategist: true, Waiting: ['Research', 'Policy', 'Ideology'] },
      ] })
      .mockResolvedValueOnce({ success: true, result: [
        { PlayerID: 0, IsStrategist: false, Waiting: {} },
        { PlayerID: 1, IsStrategist: true, Waiting: ['Policy'] },
      ] });

    expect(await client.call({ PlayerID: 0 })).toMatchObject({
      IsStrategist: true,
      Waiting: ['Research', 'Policy', 'Ideology'],
    });
    expect(LuaFunction.prototype.execute).toHaveBeenCalledWith(0);
    const after = await client.call({ PlayerID: 0 });
    expect(after.IsStrategist).toBe(false);
    expect(after).not.toHaveProperty('Waiting');
  });
});

describe('get-options: first tenets and ideology', () => {
  beforeEach(() => {
    enumMappings.PolicyID = { 10: 'Aristocracy', 20: 'Hero of the People', 21: 'Avant Garde' };
    enumMappings.BranchType = { 1: 'Order' };
    vi.mocked(getTool('getPolicy')!.getSummaries).mockResolvedValue([
      { Type: 'POLICY_ARISTOCRACY', Name: 'Aristocracy', Branch: 'Tradition', Level: null, Help: 'Build wonders faster' },
      { Type: 'POLICY_HERO_OF_THE_PEOPLE', Name: 'Hero of the People', Branch: 'Order', Level: 1, Help: 'Hero of the People\nEarn great people faster' },
      { Type: 'POLICY_AVANT_GARDE', Name: 'Avant Garde', Branch: 'Freedom', Level: 1, Help: 'Earn more great people' },
    ]);
  });

  it('should show ideology and label first tenets once the window opens', async () => {
    vi.mocked(LuaFunction.prototype.execute)
      .mockResolvedValueOnce({ success: true, result: [{ PlayerID: 0, Ideology: -1, FirstTenet: -1 }] })
      .mockResolvedValueOnce({ success: true, result: [
        { PlayerID: 0, FirstTenetWindowOpen: true, FirstTenets: {} },
      ] })
      .mockResolvedValueOnce({ success: true, result: [
        { PlayerID: 0, FirstTenetWindowOpen: true, FirstTenets: [20, 21], Policies: [10] },
      ] });

    expect(await client.call({ PlayerID: 0 })).not.toHaveProperty('Ideology');
    const open = await client.call({ PlayerID: 0 });
    expect(open.Ideology).toEqual({ Current: 'None', FirstTenet: 'None' });
    expect(open.Options.Policies).toEqual({});

    const result = await client.call({ PlayerID: 0 });
    expect(result.Options.Policies).toEqual({
      'Aristocracy (Continuing Tradition Branch)': 'Build wonders faster',
      'Hero of the People (First Tenet of Ideology Order)': 'Earn great people faster',
      'Avant Garde (First Tenet of Ideology Freedom)': 'Earn more great people',
    });
  });

  it('shows both queued picks and uses the live slot to decide whether to show the first-tenet rationale', async () => {
    await seedPolicy('Aristocracy', 0, 'build wonders');
    await store.storeMutableKnowledge('IdeologyChanges', 0, { Tenet: 'Hero of the People', Rationale: 'earn great people' });
    vi.mocked(LuaFunction.prototype.execute)
      .mockResolvedValueOnce({ success: true, result: [{ PlayerID: 0, FirstTenet: 20, NextPolicy: 10, Ideology: -1 }] })
      .mockResolvedValueOnce({ success: true, result: [{ PlayerID: 0, FirstTenetWindowOpen: true, FirstTenet: 21, Ideology: -1 }] })
      .mockResolvedValueOnce({ success: true, result: [{ PlayerID: 0, FirstTenetWindowOpen: true, FirstTenet: -1, Ideology: -1 }] })
      .mockResolvedValueOnce({ success: true, result: [{ PlayerID: 0, FirstTenet: 20, Ideology: 1, Policies: [20] }] });

    const pending = await client.call({ PlayerID: 0 });
    expect(pending.Policy).toEqual({ Next: 'Aristocracy (Policy)', Rationale: 'build wonders' });
    expect(pending.Ideology).toEqual({ Current: 'None', FirstTenet: 'Hero of the People', Rationale: 'earn great people' });
    expect((await client.call({ PlayerID: 0 })).Ideology).toEqual({ Current: 'None', FirstTenet: 'Avant Garde' });
    expect((await client.call({ PlayerID: 0 })).Ideology).toEqual({ Current: 'None', FirstTenet: 'None' });

    const adopted = await client.call({ PlayerID: 0 });
    expect(adopted.Ideology).toEqual({ Current: 'Order' });
    expect(adopted.Options.Policies).toEqual({ 'Hero of the People (Level 1 Tenet of Ideology Order)': 'Earn great people faster' });
  });
});

describe('get-options: saved policy selections', () => {
  it('should omit rationale when no policy is selected or the selection was cleared', async () => {
    expect((await client.call({ PlayerID: 0 })).Policy).toEqual({ Next: 'None' });

    await seedPolicy('None', 1, 'Branch completed');
    expect((await client.call({ PlayerID: 0 })).Policy).toEqual({ Next: 'None' });
  });

  it('should report a queued branch and its replacement policy with their own rationales', async () => {
    enumMappings.BranchType = { 1: 'Liberty' };
    enumMappings.PolicyID = { 10: 'Aristocracy' };
    vi.mocked(LuaFunction.prototype.execute)
      .mockResolvedValueOnce({ success: true, result: [{ PlayerID: 0, NextBranch: 1 }] })
      .mockResolvedValueOnce({ success: true, result: [{ PlayerID: 0, NextPolicy: 10 }] });

    await seedPolicy('Liberty', 1, 'expand');
    expect((await client.call({ PlayerID: 0 })).Policy).toEqual({ Next: 'Liberty (New Branch)', Rationale: 'expand' });

    await seedPolicy('Aristocracy', 0, 'build wonders');
    expect((await client.call({ PlayerID: 0 })).Policy).toEqual({ Next: 'Aristocracy (Policy)', Rationale: 'build wonders' });
  });
});

describe('get-options: report modes', () => {
  it('should default to Strategy and show tactical flavors in Flavor mode only when enabled', async () => {
    enumMappings.EconomicStrategy = { 10: 'Growth' };
    enumMappings.MilitaryStrategy = { 20: 'Defense' };
    await store.storeMutableKnowledge('StrategyChanges', 0, {
      GrandStrategy: 'Capitalist', EconomicStrategies: ['Growth'], MilitaryStrategies: ['Defense'],
      Rationale: 'Protect the economy',
    });
    // The saved row has numeric values for the entire flavor catalog.
    const defaults = Object.fromEntries(Object.keys(await strategyLoader.loadFlavorDescriptions()).map(name => [name, 50]));
    await store.storeMutableKnowledge('FlavorChanges', 0, {
      ...defaults, GrandStrategy: 'Capitalist', Offense: 72, HoldCity: 80, Rationale: 'Protect border cities',
    });
    enumMappings.TechID = { 100: 'Pottery', 101: 'Writing' };
    await store.storeMutableKnowledge('ResearchChanges', 0, { Technology: 'Writing', Rationale: 'Unlock libraries' });
    vi.mocked(getTool('getTechnology')!.getSummaries).mockResolvedValue([
      { Name: 'Pottery', Help: 'Unlocks the Granary' },
    ] as any);
    vi.mocked(LuaFunction.prototype.execute).mockResolvedValue({
      success: true,
      result: [{ PlayerID: 0, EconomicStrategies: [10], MilitaryStrategies: [20], Technologies: [100], NextResearch: 101 }],
    });
    vi.spyOn(strategyLoader, 'loadFlavorDescriptions').mockResolvedValue({
      Offense: 'Attack preference', HoldCity: 'City defense preference',
    });
    vi.mocked(getTool('getEconomicStrategy')!.getSummaries).mockResolvedValue([
      { Type: 'Growth', Description: 'Expand the economy' },
    ] as any);
    vi.mocked(getTool('getMilitaryStrategy')!.getSummaries).mockResolvedValue([
      { Type: 'Defense', Description: 'Protect the empire' },
    ] as any);

    const strategy = await client.call({ PlayerID: 0 });
    expect(strategy.Strategy).toEqual({
      GrandStrategy: 'Capitalist', EconomicStrategies: ['Growth'], MilitaryStrategies: ['Defense'],
      Rationale: 'Protect the economy',
    });
    expect(strategy.Options).toMatchObject({
      GrandStrategies: { Capitalist: 'Long-term direction' },
      EconomicStrategies: { Growth: 'Expand the economy' },
      MilitaryStrategies: { Defense: 'Protect the empire' },
      Technologies: { Pottery: 'Unlocks the Granary' },
    });
    expect(strategy.Technology).toEqual({ Next: 'Writing', Rationale: 'Unlock libraries' });
    expect(strategy.Options).not.toHaveProperty('Flavors');

    const disabled = await client.call({ PlayerID: 0, Mode: 'Flavor' });
    expect(disabled.Strategy).toMatchObject({
      GrandStrategy: 'Capitalist', Flavors: { Offense: 72 }, Rationale: 'Protect border cities',
    });
    expect(disabled.Strategy).not.toHaveProperty('EconomicStrategies');
    expect(disabled.Options.Flavors).toEqual({ Offense: 'Attack preference' });
    expect(disabled.Strategy.Flavors).not.toHaveProperty('HoldCity');

    vi.mocked(tacticalFlavors.isTacticalFlavorsEnabled).mockResolvedValue(true);
    const enabled = await client.call({ PlayerID: 0, Mode: 'Flavor' });
    expect(enabled.Options.Flavors).toEqual({ Offense: 'Attack preference', HoldCity: 'City defense preference' });
    expect(enabled.Strategy.Flavors).toMatchObject({ Offense: 72, HoldCity: 80 });
  });
});
