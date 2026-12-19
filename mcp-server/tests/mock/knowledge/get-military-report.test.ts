import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordTurnEnd, setupStore } from '../helpers.js';
import { LuaFunction } from '../../../src/bridge/lua-function.js';
import { enumMappings } from '../../../src/knowledge/helpers/enum.js';
import { gameDatabase } from '../../../src/server.js';
import createGetMilitaryReportTool from '../../../src/tools/knowledge/get-military-report.js';
import type { KnowledgeStore } from '../../../src/knowledge/store.js';
import { connectToolClient } from '../tool-client.js';

const tool = createGetMilitaryReportTool();
const injectedEnums = ['AIType', 'UnitType'] as const;
const originalEnums = Object.fromEntries(injectedEnums.map(name => [name, enumMappings[name]]));
let client: Awaited<ReturnType<typeof connectToolClient>>;
let store: KnowledgeStore;

/** One tactical zone as Lua returns it, with every recorded column. */
function zone(id: number, fields: Record<string, unknown>) {
  return {
    ZoneID: id, Territory: 'Friendly', Dominance: 'Friendly', Domain: 'Land', Posture: 'Hold', AreaID: 3, City: null,
    CenterX: 0, CenterY: 0, Plots: 1, Value: 0, FriendlyStrength: 0, EnemyStrength: 0, NeutralStrength: 0,
    Neighbors: [], Units: {}, ...fields,
  };
}

/** Player 2's units and zones, by AI type and unit type IDs. */
const report = [
  {
    1: { 10: { Count: 4, Strength: 8 } },
    2: { 11: { NukeDamageLevel: 2 } },
    3: { 12: { Count: 1 }, 13: { Count: 1 }, 14: { Count: 2 } },
  },
  {
    1: zone(1, {
      Value: 12, FriendlyStrength: 500, EnemyStrength: 250, City: 'Rome', AreaID: 3, Plots: 6, CenterX: 4, CenterY: 7,
      Units: { Rome: { 10: 3 } },
    }),
    2: zone(2, { Domain: 'Sea', Units: { Rome: { 11: 2 } } }),
  },
];

beforeEach(async () => {
  vi.spyOn(LuaFunction.prototype, 'execute').mockResolvedValue({ success: false });
  // Recording a turn end localizes its payload, which needs the absent localization DB
  vi.spyOn(gameDatabase, 'localizeObject').mockImplementation(async value => value);
  store = await setupStore(12);
  Object.assign(enumMappings, {
    AIType: { 1: 'Attack', 2: 'Icbm', 3: 'Support' },
    UnitType: { 10: 'Warrior', 11: 'NuclearMissile', 12: 'GreatGeneral', 13: 'GreatAdmiral', 14: 'SiegeTower' },
  });
  await recordTurnEnd(store, 12_000_001, 1, { MilitaryReport: [{}, {}] });
  await recordTurnEnd(store, 12_000_002, 2, { MilitaryReport: structuredClone(report) });
  client = await connectToolClient(tool);
  // Only reads must leave the game alone; store startup asks it for identities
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

describe('get-military-report', () => {
  it('returns combat, nuke, support-unit, and tactical-zone data', async () => {
    const result = await client.call({ PlayerID: 2 });

    expect(result._Turn).toBe(12);
    expect(result['Unit Stats'].Attack.Warrior).toMatchObject({ Count: 4, Strength: 8 });
    expect(result['Unit Stats'].Icbm.NuclearMissile).toEqual({ NukeDamageLevel: 2 });
    expect(result['Unit Stats'].Support).toMatchObject({
      GreatGeneral: { Count: 1 },
      GreatAdmiral: { Count: 1 },
      SiegeTower: { Count: 2 },
    });
    expect(result['Friendly Land Zone 1']).toMatchObject({
      ZoneValue: 12,
      City: 'Rome',
      Units: { Rome: { Warrior: 3 } },
    });
    expect(result['Friendly Sea Zone 2'].Units).toEqual({ Rome: { NuclearMissile: 2 } });

    // Each player reads its own recorded report, here a valid empty one
    const otherPerspective = await client.call({ PlayerID: 1 });
    expect(otherPerspective).toEqual({ 'Unit Stats': {}, _Turn: 12 });
    expect(LuaFunction.prototype.execute).not.toHaveBeenCalled();
  });

  it('answers NO_PICTURE for a player without a recorded report', async () => {
    await expect(client.call({ PlayerID: 3 })).rejects.toThrow(/NO_PICTURE/);
  });
});
