import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { createEvidenceDatabase, event, projectedEventsByID, seedLateContacts } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedLateContacts(db); });
afterEach(async () => { await db.destroy(); });

/** Read one published window, indexed by the original event ID. */
const projectedEvents = () => projectedEventsByID(db);

describe('unit promotions and upgrades', () => {
  it('should report only the receiver\'s promotions and name a unit only by its global ID', async () => {
    const oldUnit = { UnitType: 'Spearman', Level: 4 };
    await event(db, 10, 8, 'UnitPromoted', { PlayerID: 0, PromotionType: 'Drill I', UnitID: 131080, Unit: oldUnit }, 2);
    await event(db, 11, 8, 'UnitPromoted', { PlayerID: 2, PromotionType: 'Shock I', UnitID: 131082, Unit: oldUnit }, 2);
    await event(db, 12, 8, 'UnitPromoted', { PlayerID: 0, PromotionType: 'Drill II', UnitID: 8, Unit: oldUnit }, 2);
    await event(db, 18, 8, 'UnitPromoted', { PlayerID: 1, PromotionType: 'Drill I', UnitID: 131080, Unit: oldUnit }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 12]);
    expect(rows.get(10)?.values).toEqual({ PlayerID: 0, Promotion: 'Drill I', Unit: 'Spearman', UnitLevel: 4 });
    expect(rows.get(12)?.values).toEqual({ PlayerID: 0, Promotion: 'Drill II' });
  });

  it('should name only individually seen units of an upgrade and protect ambiguous unit lookups', async () => {
    const oldUnit = { UnitType: 'Spearman', Level: 4 };
    const newUnit = { UnitType: 'Pikeman', Level: 4 };
    await event(db, 13, 8, 'UnitUpgraded', {
      PlayerID: 1, OldUnitID: 131080, NewUnitID: 131081, IsGoodyHut: false,
      OldUnit: { ...oldUnit, VisibleTo: [0] }, NewUnit: { ...newUnit, VisibleTo: [1] }
    }, 2);
    await event(db, 14, 8, 'UnitConverted', {
      OldOwnerID: 1, NewOwnerID: 1, OriginalUnitID: 131082, ConvertingUnitID: 131081, IsUpgrade: 1,
      OriginalUnit: { ...oldUnit, VisibleTo: [1] }, ConvertingUnit: { ...newUnit, VisibleTo: [0] }
    }, 2);
    await event(db, 15, 8, 'UnitUpgraded', {
      PlayerID: 0, OldUnitID: 131080, NewUnitID: 9, OldUnit: oldUnit, NewUnit: newUnit, IsGoodyHut: true
    }, 2);
    await event(db, 16, 8, 'UnitConverted', { OldOwnerID: 1, NewOwnerID: 0, IsUpgrade: false }, 2);
    await event(db, 17, 8, 'UnitUpgraded', {
      PlayerID: 2, OldUnitID: 131080, NewUnitID: 131081,
      OldUnit: { ...oldUnit, VisibleTo: [0] }, NewUnit: { ...newUnit, VisibleTo: [0] }
    }, 2);
    await event(db, 19, 8, 'UnitConverted', {
      OldOwnerID: 0, NewOwnerID: 0, OriginalUnitID: 8, ConvertingUnitID: 131081, IsUpgrade: true,
      OriginalUnit: oldUnit, ConvertingUnit: newUnit
    }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([13, 14, 15, 19]);
    expect(rows.get(13)?.values).toEqual({ PlayerID: 1, OldUnit: 'Spearman', IsGoodyHut: false });
    expect(rows.get(14)?.values).toEqual({ OldOwnerID: 1, NewOwnerID: 1, IsUpgrade: 1, NewUnit: 'Pikeman' });
    expect(rows.get(15)?.values).toEqual({ PlayerID: 0, OldUnit: 'Spearman', IsGoodyHut: true });
    expect(rows.get(19)?.values).toEqual({ OldOwnerID: 0, NewOwnerID: 0, IsUpgrade: true, NewUnit: 'Pikeman' });
  });

  it('should report an upgrade once when both hooks fire for the same owner, units and turn', async () => {
    const conversion = { OldOwnerID: 0, NewOwnerID: 0, OriginalUnitID: 131080, ConvertingUnitID: 131081, IsUpgrade: true };
    await event(db, 10, 8, 'UnitUpgraded', { PlayerID: 0, OldUnitID: 131080, NewUnitID: 131081, IsGoodyHut: true }, 2);
    await event(db, 11, 8, 'UnitConverted', conversion, 2);
    await event(db, 12, 8, 'UnitConverted', {
      ...conversion, OldOwnerID: 1, NewOwnerID: 1, ConvertingUnit: { UnitType: 'Pikeman', VisibleTo: [0, 1] }
    }, 2);
    await event(db, 13, 9, 'UnitConverted', conversion, 2);

    const rows = await projectedEvents();
    expect([...rows].map(([id, row]) => [id, row.type])).toEqual([
      [10, 'UnitUpgraded'], [12, 'UnitConverted'], [13, 'UnitConverted']
    ]);
  });

  it('should not report a foreign upgrade when the tile is visible but both units are hidden', async () => {
    const oldUnit = { UnitType: 'Spearman', VisibleTo: [1] };
    const newUnit = { UnitType: 'Pikeman', VisibleTo: [1] };
    await event(db, 10, 8, 'UnitUpgraded', {
      PlayerID: 1, OldUnitID: 131080, NewUnitID: 131081, OldUnit: oldUnit, NewUnit: newUnit
    }, 2);
    await event(db, 11, 8, 'UnitConverted', {
      OldOwnerID: 1, NewOwnerID: 1, OriginalUnitID: 131082, ConvertingUnitID: 131083, IsUpgrade: true,
      OriginalUnit: oldUnit, ConvertingUnit: newUnit
    }, 2);

    expect([...await projectedEvents()]).toEqual([]);
  });
});
