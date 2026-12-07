import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { newspaperAnonymousSubject } from '../../src/newspaper/contracts/evidence.js';
import {
  newspaperGameCatalogKey, newspaperGameCatalogVersion, type NewspaperGameCatalog
} from '../../src/newspaper/evidence/game-catalog.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { city, createEvidenceDatabase, event, summary } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => {
  db = await createEvidenceDatabase();
  for (const key of [0, 1, 2, 22, 23]) {
    await db.insertInto('PlayerInformations').values({
      Key: key, TeamID: key, Civilization: `Civ${key}`, Leader: `Leader${key}`,
      IsMajor: key < 22 ? 1 : 0, IsHuman: 0, Data: '{}'
    }).execute();
  }
  await summary(db, 1, 0, 5, 2);
  await summary(db, 2, 1, 5, 1);
  await summary(db, 3, 22, 5, 1);
  // Contact after the events must not make their subjects readable in replay.
  await summary(db, 4, 2, 9, 1);
  await summary(db, 5, 23, 9, 1);
});
afterEach(async () => { await db.destroy(); });

/** Read one published window, indexed by the original event ID. */
async function projectedEvents() {
  const evidence = await queryNewspaperEvidence(db, { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 });
  return new Map(evidence.events.map(row => [row.source.id, row]));
}

/** Save the per-game names and wonder classifications used by these recorded rows. */
async function saveCatalog(overrides: Partial<NewspaperGameCatalog & { version: number }> = {}) {
  await db.insertInto('GameMetadata').values({
    Key: newspaperGameCatalogKey,
    Value: JSON.stringify({
      version: newspaperGameCatalogVersion, buildings: {}, units: {}, improvements: {}, religions: { 2: 'Taoism' },
      wonders: ['Petra'], nationalWonders: ['Heroic Epic'], cityEvents: { 2: 'Flood' },
      cityEventChoices: { 2: 'Rebuild', 3: 'Evacuate' }, playerEvents: { 2: 'Reform' },
      playerEventChoices: { 2: 'Reorganize', 3: 'Festival' }, worldCityEventChoices: [3], worldPlayerEventChoices: [3],
      ...overrides
    })
  }).execute();
}

describe('newly reported recorded events', () => {
  it('should name works and religions only for a civilization met on the event turn', async () => {
    await saveCatalog();
    await event(db, 10, 8, 'GreatWorkCreated', { PlayerID: 1, UnitID: 131080, GreatWorkType: 'The Tempest' }, 0);
    await event(db, 11, 8, 'GreatWorkCreated', { PlayerID: 2, GreatWorkType: 'Hidden work' }, 2);
    await event(db, 12, 8, 'PlayerSecularizes', { PlayerID: 1, StateReligion: 2, IsSecularizing: false }, 0);
    await event(db, 13, 8, 'PlayerSecularizes', { PlayerID: 2, StateReligion: 'Hidden faith', IsSecularizing: true }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 12]);
    expect(rows.get(10)?.values).toEqual({ PlayerID: 1, GreatWork: 'The Tempest' });
    expect(rows.get(12)?.values).toEqual({ PlayerID: 1, StateReligion: 'Taoism', IsSecularizing: false });
  });

  it('should report private promotions and protect foreign or ambiguous unit lookups', async () => {
    const oldUnit = { UnitType: 'Spearman', Level: 4 };
    const newUnit = { UnitType: 'Pikeman', Level: 4 };
    await event(db, 10, 8, 'UnitPromoted', { PlayerID: 0, PromotionType: 'Drill I', UnitID: 131080, Unit: oldUnit }, 2);
    await event(db, 11, 8, 'UnitPromoted', { PlayerID: 2, PromotionType: 'Shock I', UnitID: 131082, Unit: newUnit }, 2);
    await event(db, 12, 8, 'UnitPromoted', { PlayerID: 0, PromotionType: 'Drill II', UnitID: 8, Unit: oldUnit }, 2);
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
    await event(db, 18, 8, 'UnitPromoted', { PlayerID: 1, PromotionType: 'Drill I', UnitID: 131080, Unit: oldUnit }, 2);
    await event(db, 19, 8, 'UnitConverted', {
      OldOwnerID: 0, NewOwnerID: 0, OriginalUnitID: 8, ConvertingUnitID: 131081, IsUpgrade: true,
      OriginalUnit: oldUnit, ConvertingUnit: newUnit
    }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 12, 13, 14, 15, 19]);
    expect(rows.get(10)?.values).toEqual({ PlayerID: 0, Promotion: 'Drill I', Unit: 'Spearman', UnitLevel: 4 });
    expect(rows.get(12)?.values).toEqual({ PlayerID: 0, Promotion: 'Drill II' });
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

  it('should keep camp positions only for plots currently in sight', async () => {
    for (const level of [0, 1, 2]) await event(db, 10 + level, 8, 'BarbariansCampFounded', {
      PlotX: 2 + level, PlotY: 5, Plot: { Owner: 'Civ2', City: 'Hidden city' }
    }, level);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([12]);
    expect(rows.get(12)?.values).toEqual({ PlotX: 4, PlotY: 5 });
    expect(rows.get(12)?.access.source).toBe('sight');
  });

  it('should keep city-state roles straight and suppress uncontacted identities and unsafe gift fields', async () => {
    await event(db, 10, 8, 'PlayerProtected', { MajorPlayerID: 2, MinorPlayerID: 22, MajorPlayer: { Name: 'Hidden major' } }, 0);
    await event(db, 11, 8, 'PlayerRevoked', { MajorPlayerID: 1, MinorPlayerID: 23, PledgeNowBroken: false });
    await event(db, 12, 8, 'PlayerBoughtOut', { BuyingPlayerID: 2, MinorPlayerID: 23 }, 2);
    await event(db, 13, 8, 'MinorGift', {
      MinorPlayerID: 23, MajorPlayerID: 0, GiftType: 'UNIT', GiftValue: 15, FriendshipBoost: 5, IsFirstDiscovery: true
    }, 2);
    await event(db, 14, 8, 'PlayerGifted', {
      GivingPlayerID: 0, ReceivingPlayerID: 23, GoldAmount: -1, UnitType: 'Archer', PlotX: -1, PlotY: -1
    }, 2);
    await event(db, 15, 8, 'PlayerGifted', { GivingPlayerID: 0, ReceivingPlayerID: 22, GoldAmount: 250 }, 2);
    await event(db, 16, 8, 'MinorGift', { MinorPlayerID: 22, MajorPlayerID: 0, GiftType: 'CULTURE', GiftValue: 10 }, 2);
    await event(db, 17, 8, 'PlayerBoughtOut', { BuyingPlayerID: 1, MinorPlayerID: 23 });

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 11, 13, 14, 15, 16, 17]);
    expect(rows.get(10)?.values).toEqual({ MajorPlayerID: newspaperAnonymousSubject, MinorPlayerID: 22 });
    expect(rows.get(11)?.values).toEqual({ MajorPlayerID: 1, MinorPlayerID: newspaperAnonymousSubject, PledgeNowBroken: false });
    expect(rows.get(13)?.values).toEqual({
      MinorPlayerID: newspaperAnonymousSubject, MajorPlayerID: 0, GiftType: 'UNIT', FriendshipBoost: 5, IsFirstDiscovery: true
    });
    expect(rows.get(14)?.values).toEqual({ GivingPlayerID: 0, ReceivingPlayerID: newspaperAnonymousSubject });
    expect(rows.get(15)?.values).toEqual({ GivingPlayerID: 0, ReceivingPlayerID: 22, GoldAmount: 250 });
    expect(rows.get(16)?.values).toMatchObject({ GiftType: 'CULTURE', GiftValue: 10 });
    expect(rows.get(17)?.values).toEqual({ BuyingPlayerID: 1, MinorPlayerID: newspaperAnonymousSubject });
  });

  it('should admit an improvement gift only to the paying team even with recorded plot sight', async () => {
    const gift = { ReceivingPlayerID: 22, GoldAmount: -1, UnitType: -1, PlotX: 4, PlotY: 5 };
    await event(db, 10, 8, 'PlayerGifted', { ...gift, GivingPlayerID: 1 }, 2);
    await event(db, 11, 8, 'PlayerGifted', { ...gift, GivingPlayerID: 0 }, 2);

    expect([...(await projectedEvents()).keys()]).toEqual([11]);

    await db.updateTable('PlayerInformations').set({ TeamID: 0 }).where('Key', '=', 1).execute();
    const teamRows = await projectedEvents();
    expect(teamRows.get(10)?.values).toEqual({ GivingPlayerID: 1, ReceivingPlayerID: 22, PlotX: 4, PlotY: 5 });
    expect(teamRows.get(11)?.values).toEqual({ GivingPlayerID: 0, ReceivingPlayerID: 22, PlotX: 4, PlotY: 5 });
  });

  it('should keep a food gift amount only for the team member who received food', async () => {
    await db.updateTable('PlayerInformations').set({ TeamID: 0 }).where('Key', '=', 1).execute();
    const gift = { MinorPlayerID: 22, GiftType: 'FOOD', FriendshipBoost: 5 };
    await event(db, 10, 8, 'MinorGift', { ...gift, MajorPlayerID: 0, GiftValue: 0 }, 2);
    await event(db, 11, 8, 'MinorGift', { ...gift, MajorPlayerID: 1, GiftValue: 15 }, 2);

    const rows = await projectedEvents();
    expect(rows.get(10)?.values).toMatchObject({ MajorPlayerID: 0, GiftType: 'FOOD', FriendshipBoost: 5 });
    expect(rows.get(10)?.values).not.toHaveProperty('GiftValue');
    expect(rows.get(11)?.values).toMatchObject({ MajorPlayerID: 1, GiftType: 'FOOD', GiftValue: 15 });
  });

  it('should report private scripted starts and choices only to their owner', async () => {
    await saveCatalog();
    await db.insertInto('PlayerInformations').values({
      Key: 3, TeamID: 0, Civilization: 'Civ3', Leader: 'Leader3', IsMajor: 1, IsHuman: 0, Data: '{}'
    }).execute();
    await summary(db, 6, 3, 5, 2);
    await city(db, 10, 7, { Owner: 'Civ0' });
    const known = { PlayerID: 0, CityID: 42, City: { Name: 'Wrong lookup' } };
    const teammate = { ...known, PlayerID: 3 };
    await event(db, 10, 8, 'CityEventActivated', { ...teammate, EventID: 2 }, 2);
    await event(db, 11, 8, 'CityEventChoiceActivated', { ...teammate, ChoiceID: 2 }, 2);
    await event(db, 12, 8, 'CityEventActivated', { ...known, EventID: 2 }, 2);
    await event(db, 13, 8, 'CityEventChoiceActivated', { ...known, ChoiceID: 2 }, 2);
    await event(db, 14, 8, 'EventActivated', { PlayerID: 0, EventID: 2 }, 2);
    await event(db, 15, 8, 'EventChoiceActivated', { PlayerID: 3, EventChoiceID: 2 }, 2);
    await event(db, 16, 8, 'EventActivated', { PlayerID: 3, EventID: 2 }, 2);
    await event(db, 17, 8, 'EventChoiceActivated', { PlayerID: 0, EventChoiceID: 2 }, 2);
    await event(db, 18, 8, 'EventActivated', { PlayerID: 0, EventID: 999 }, 2);
    await event(db, 19, 8, 'CityEventActivated', { ...known, CityID: 43, EventID: 2 }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([12, 13, 14, 17, 19]);
    expect(rows.get(12)?.values).toEqual({ PlayerID: 0, CityID: 42, CityX: 0, CityY: 4, City: { Name: 'Port' }, EventName: 'Flood' });
    expect(rows.get(13)?.values).toMatchObject({ ChoiceName: 'Rebuild', City: { Name: 'Port' } });
    expect(rows.get(14)?.values).toEqual({ PlayerID: 0, EventName: 'Reform' });
    expect(rows.get(17)?.values).toEqual({ PlayerID: 0, ChoiceName: 'Reorganize' });
    expect(rows.get(19)?.values).toEqual({ PlayerID: 0, EventName: 'Flood' });
  });

  it('should report a city celebration ending only for a met owner with recorded access', async () => {
    await city(db, 10, 7);
    await event(db, 10, 8, 'CityEndsWLTKD', { OwnerID: 1, PlotX: 0, PlotY: 4, Unused: 0 }, 2);
    await event(db, 11, 8, 'CityEndsWLTKD', { OwnerID: 2, PlotX: 3, PlotY: 5 }, 2);
    await event(db, 12, 8, 'CityEndsWLTKD', { OwnerID: 1, PlotX: 0, PlotY: 4 }, 0);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10]);
    expect(rows.get(10)?.values).toEqual({ OwnerID: 1, PlotX: 0, PlotY: 4, City: { Name: 'Port' } });
  });

  it.each(['current', 'older'])('should keep spy missions out of scripted reports with a %s catalog', async version => {
    await saveCatalog(version === 'older' ? {
      version: 5,
      cityEventChoices: { 4: 'Infiltrate', 5: 'Counterspy' }, playerEventChoices: { 4: 'Repatriate' },
      worldCityEventChoices: [4], worldPlayerEventChoices: [4]
    } : {});
    await city(db, 10, 7, { Owner: 'Civ0' });
    await event(db, 10, 8, 'CityEventChoiceActivated', { PlayerID: 0, CityID: 42, ChoiceID: 4 }, 2);
    await event(db, 11, 8, 'EventChoiceActivated', { PlayerID: 1, EventChoiceID: 4 }, 0);
    await event(db, 12, 8, 'EspionageResult', { SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 'Undetected' }, 2);
    await event(db, 13, 8, 'CityEventChoiceActivated', { PlayerID: 0, CityID: 42, ChoiceID: 5 }, 2);
    await event(db, 14, 8, 'CityEventChoiceActivated', { PlayerID: 1, CityID: 43, ChoiceID: 4 }, 2);
    await event(db, 15, 8, 'EventChoiceActivated', { PlayerID: 0, EventChoiceID: 4 }, 2);
    await event(db, 16, 8, 'EspionageResult', { SourcePlayerID: 0, TargetPlayerID: 1, SpyResult: 'Undetected' }, 2);
    await event(db, 17, 9, 'PlayerDoTurn', { PlayerID: 0 }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([16]);
    expect(rows.get(16)?.values).toMatchObject({ Perspective: 'source', SpyResult: 'Undetected' });
  });

  it('should report only world choices from a met rival, regardless of city sight', async () => {
    await saveCatalog();
    await city(db, 10, 7);
    const rivalCity = { PlayerID: 1, CityID: 42, City: { Name: 'Port' } };
    await event(db, 10, 8, 'CityEventActivated', { ...rivalCity, EventID: 2 }, 2);
    await event(db, 11, 8, 'CityEventChoiceActivated', { ...rivalCity, ChoiceID: 2 }, 2);
    await event(db, 12, 8, 'EventActivated', { PlayerID: 1, EventID: 2 }, 2);
    await event(db, 13, 8, 'EventChoiceActivated', { PlayerID: 1, EventChoiceID: 2 }, 2);
    await event(db, 14, 8, 'CityEventChoiceActivated', { ...rivalCity, ChoiceID: 3 }, 0);
    await event(db, 15, 8, 'EventChoiceActivated', { PlayerID: 1, EventChoiceID: 3 }, 0);
    await event(db, 16, 8, 'CityEventChoiceActivated', { ...rivalCity, PlayerID: 2, ChoiceID: 3 }, 2);
    await event(db, 17, 8, 'EventChoiceActivated', { PlayerID: 2, EventChoiceID: 3 }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([14, 15]);
    expect(rows.get(14)?.values).toMatchObject({ PlayerID: 1, ChoiceName: 'Evacuate', City: { Name: 'Port' } });
    expect(rows.get(15)?.values).toEqual({ PlayerID: 1, ChoiceName: 'Festival' });
  });

  it('should mark chance choices for the owner and withhold them from met rivals and teammates', async () => {
    await saveCatalog({
      cityEventChoices: { 6: 'Clear debris' }, playerEventChoices: { 5: 'Reform' },
      chanceCityEventChoices: [6], chancePlayerEventChoices: [5],
      // Even an overlapping saved notification list cannot make an unresolved roll public.
      worldCityEventChoices: [6], worldPlayerEventChoices: [5]
    });
    await db.insertInto('PlayerInformations').values({
      Key: 3, TeamID: 0, Civilization: 'Civ3', Leader: 'Leader3', IsMajor: 1, IsHuman: 0, Data: '{}'
    }).execute();
    await summary(db, 6, 3, 5, 2);
    for (const [offset, playerID] of [[0, 0], [2, 1], [4, 3]]) {
      await event(db, 10 + offset, 8, 'CityEventChoiceActivated', { PlayerID: playerID, CityID: 42, ChoiceID: 6 }, 2);
      await event(db, 11 + offset, 8, 'EventChoiceActivated', { PlayerID: playerID, EventChoiceID: 5 }, 2);
    }

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 11]);
    expect(rows.get(10)?.values).toMatchObject({ PlayerID: 0, ChoiceName: 'Clear debris', MayFail: true });
    expect(rows.get(11)?.values).toEqual({ PlayerID: 0, ChoiceName: 'Reform', MayFail: true });
  });

  it('should mark catalog wonders and allow only a world wonder teaser about an unmet builder', async () => {
    for (const [id, OwnerID, BuildingType] of [
      [10, 1, 'Heroic Epic'], [11, 1, 'Petra'], [12, 2, 'Petra'], [13, 2, 'Heroic Epic'], [14, 1, 'Granary']
    ] as const) {
      await event(db, id, 8, 'CityConstructed', { OwnerID, BuildingType }, 2);
    }
    expect((await projectedEvents()).get(10)?.values).toEqual({ OwnerID: 1, Building: 'Heroic Epic' });
    await saveCatalog();
    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 11, 12, 14]);
    expect(rows.get(10)?.values).toEqual({ OwnerID: 1, Building: 'Heroic Epic', NationalWonder: true });
    expect(rows.get(11)?.values).toEqual({ OwnerID: 1, Building: 'Petra', WorldWonder: true });
    expect(rows.get(12)?.values).toEqual({ OwnerID: newspaperAnonymousSubject, Building: 'Petra', WorldWonder: true });
    expect(rows.get(14)?.values).toEqual({ OwnerID: 1, Building: 'Granary' });
  });
});
