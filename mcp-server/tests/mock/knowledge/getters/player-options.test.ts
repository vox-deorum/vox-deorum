/** Exercise option collection at the Lua boundary with a real in-memory knowledge store. */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setupStore } from '../../helpers.js';
import { LuaFunction } from '../../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../../src/knowledge/helpers/enum.js';
import { getPlayerOptions } from '../../../../src/knowledge/getters/player-options.js';
import { setupKnowledgeDatabase } from '../../../../src/knowledge/schema/setup.js';
import type { KnowledgeStore } from '../../../../src/knowledge/store.js';

let store: KnowledgeStore;

const injectedEnums = ['EconomicStrategy', 'MilitaryStrategy', 'TechID', 'PolicyID', 'BranchType'];

beforeEach(async () => {
  store = await setupStore(10);
  enumMappings.EconomicStrategy = { 10: 'Growth', 11: 'Trade' };
  enumMappings.MilitaryStrategy = { 20: 'War', 21: 'Defense' };
  enumMappings.TechID = { 100: 'Pottery', 101: 'Writing' };
  enumMappings.PolicyID = { 200: 'Tradition', 201: 'Liberty', 202: 'Hero of the People', 203: 'Avant Garde' };
  enumMappings.BranchType = { 300: 'Honor', 301: 'Piety', 302: 'Order' };
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const key of injectedEnums) delete (enumMappings as any)[key];
  await store.close();
});

/** Stub the Lua boundary to return canned player options. */
function mockLua(result: unknown, success = true) {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success, result } as any);
}

/** A player with one queued and one available choice in each normal queue. */
const samplePlayer = (playerId: number) => ({
  PlayerID: playerId,
  EconomicStrategies: [10],
  MilitaryStrategies: [20],
  Technologies: [100],
  NextResearch: 101,
  Policies: [200],
  PolicyBranches: [300],
  NextPolicy: 201,
  NextBranch: 301,
});

describe('getPlayerOptions', () => {
  it('should return no options and save nothing after a failed or empty Lua read', async () => {
    mockLua([samplePlayer(0)], false);
    expect(await getPlayerOptions()).toEqual([]);

    mockLua({});
    expect(await getPlayerOptions()).toEqual([]);
    expect(await store.getDatabase().selectFrom('PlayerOptions').selectAll().execute()).toEqual([]);
  });

  it('should resolve IDs, normalize missing choices and save options for each owner only', async () => {
    mockLua([
      { ...samplePlayer(0), FirstTenetWindowOpen: true, FirstTenets: [202, 203], FirstTenet: 202, Ideology: -1 },
      { PlayerID: 1, Technologies: {}, FirstTenets: {}, FirstTenet: -1, Ideology: 302 },
    ]);

    expect(await getPlayerOptions()).toMatchObject([
      {
        PlayerID: 0,
        EconomicStrategies: ['Growth'],
        MilitaryStrategies: ['War'],
        Technologies: ['Pottery'],
        NextResearch: 'Writing',
        Policies: ['Tradition'],
        PolicyBranches: ['Honor'],
        NextPolicy: 'Liberty',
        NextBranch: 'Piety',
        FirstTenetWindowOpen: true,
        FirstTenets: ['Hero of the People', 'Avant Garde'],
        FirstTenet: 'Hero of the People',
        Ideology: null,
      },
      {
        PlayerID: 1,
        EconomicStrategies: [],
        MilitaryStrategies: [],
        Technologies: [],
        Policies: [],
        PolicyBranches: [],
        NextResearch: null,
        NextPolicy: null,
        FirstTenetWindowOpen: false,
        FirstTenets: [],
        FirstTenet: null,
        Ideology: 'Order',
      },
    ]);

    const options = store.getDatabase().selectFrom('PlayerOptions').selectAll();
    expect(await options.where('Player0', '>', 0).execute()).toMatchObject([
      { PlayerID: 0, Turn: 10, NextResearch: 'Writing', FirstTenet: 'Hero of the People' },
    ]);
    expect(await options.where('Player1', '>', 0).execute()).toMatchObject([
      { PlayerID: 1, Turn: 10, Ideology: 'Order' },
    ]);
  });

  it('does not write to the store when saving=false', async () => {
    mockLua([samplePlayer(0)]);
    const result = await getPlayerOptions(false);
    expect(result).toMatchObject([{ PlayerID: 0, Technologies: ['Pottery'], NextResearch: 'Writing' }]);

    const rows = await store.getDatabase().selectFrom('PlayerOptions').selectAll().execute();
    expect(rows).toHaveLength(0);
  });

  it('keeps old player options and records ideology choices after writable setup upgrades the schema', async () => {
    const db = store.getDatabase();
    for (const column of ['FirstTenets', 'FirstTenet', 'Ideology']) {
      await db.schema.alterTable('PlayerOptions').dropColumn(column).execute();
    }
    await store.storeTimedKnowledge('PlayerOptions', { data: { PlayerID: 0, NextPolicy: 'Aristocracy' }, turn: 9 });

    await setupKnowledgeDatabase(db);
    mockLua([{ PlayerID: 0, FirstTenets: [202], FirstTenet: 202, Ideology: -1 }]);
    await getPlayerOptions();

    expect(await db.selectFrom('PlayerOptions').selectAll().orderBy('Turn').execute()).toMatchObject([
      { Turn: 9, NextPolicy: 'Aristocracy', FirstTenets: null, FirstTenet: null, Ideology: null },
      { Turn: 10, FirstTenets: ['Hero of the People'], FirstTenet: 'Hero of the People', Ideology: null },
    ]);
  });
});
