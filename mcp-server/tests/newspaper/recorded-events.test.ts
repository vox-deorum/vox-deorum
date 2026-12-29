import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { newspaperAnonymousSubject } from '../../src/newspaper/contracts/evidence.js';
import { createEvidenceDatabase, event, projectedEventsByID, recordedEventCatalog, saveGameCatalog, seedLateContacts } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedLateContacts(db); });
afterEach(async () => { await db.destroy(); });

/** Read one published window, indexed by the original event ID. */
const projectedEvents = () => projectedEventsByID(db);

/** Save the recorded-event catalog with optional overrides. */
const saveCatalog = (overrides: Record<string, unknown> = {}) => saveGameCatalog(db, { ...recordedEventCatalog, ...overrides });

describe('land grabs, ancient ruins and the Long Count', () => {
  it('requires recorded access to a land grab and keeps an unmet owner anonymous', async () => {
    const transfer = { FromPlayerID: 1, ToPlayerID: 0, PlotX: 0, PlotY: 7, Plot: { Owner: 'Civ1' } };
    await event(db, 10, 8, 'StealPlot', transfer, 2);
    await event(db, 11, 8, 'StealPlot', { ...transfer, ToPlayerID: 22 }, 0);
    await event(db, 12, 8, 'StealPlot', { ...transfer, FromPlayerID: 2 }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 12]);
    expect(rows.get(10)?.values).toEqual({ FromPlayerID: 1, ToPlayerID: 0, PlotX: 0, PlotY: 7 });
    expect(rows.get(12)?.values.FromPlayerID).toEqual(newspaperAnonymousSubject);
  });

  it('keeps ruins rewards and calendar changes with their owner even when another player has sight', async () => {
    for (const [id, type, payload] of [
      [10, 'GoodyHutReceivedBonus', { GoodyKey: 'GOODY_PRODUCTION', GoodyType: 'Supplies!', UnitID: 131075, PlotX: 4, PlotY: 5 }],
      [11, 'GoodyHutTechResearched', { TechID: 'Writing' }],
      [12, 'PlayerEndOfMayaLongCount', { OldBaktun: 7, CurrentBaktun: 8 }],
      [13, 'GoodyHutReceivedBonus', { GoodyType: 'Supplies!' }],
    ] as const) {
      await event(db, id, 8, type, { ...payload, PlayerID: 0 }, 2);
      await event(db, id + 10, 8, type, { ...payload, PlayerID: 1 }, 2);
    }

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 11, 12]);
    expect(rows.get(10)?.values).toEqual({ PlayerID: 0, GoodyKey: 'GOODY_PRODUCTION', PlotX: 4, PlotY: 5 });
    expect(rows.get(11)?.values).toEqual({ PlayerID: 0, Tech: 'Writing' });
    expect(rows.get(12)?.values).toEqual({ PlayerID: 0, OldBaktun: 7, CurrentBaktun: 8 });
  });
});

describe('works, camps, city-states and wonders', () => {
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

  it('should keep camp positions only for plots currently in sight', async () => {
    for (const level of [0, 1, 2]) await event(db, 10 + level, 8, 'BarbariansCampFounded', {
      PlotX: 2 + level, PlotY: 5, Plot: { Owner: 'Civ2', City: 'Hidden city' }
    }, level);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([12]);
    expect(rows.get(12)?.values).toEqual({ PlotX: 4, PlotY: 5 });
    expect(rows.get(12)?.access.source).toBe('sight');
  });

  it('should keep city-state roles straight and anonymize identities contacted only after the event', async () => {
    await event(db, 10, 8, 'PlayerProtected', { MajorPlayerID: 2, MinorPlayerID: 22, MajorPlayer: { Name: 'Hidden major' } }, 0);
    await event(db, 11, 8, 'PlayerRevoked', { MajorPlayerID: 1, MinorPlayerID: 23, PledgeNowBroken: false });
    await event(db, 12, 8, 'PlayerBoughtOut', { BuyingPlayerID: 2, MinorPlayerID: 23 }, 2);
    await event(db, 17, 8, 'PlayerBoughtOut', { BuyingPlayerID: 1, MinorPlayerID: 23 });

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([10, 11, 17]);
    expect(rows.get(10)?.values).toEqual({ MajorPlayerID: newspaperAnonymousSubject, MinorPlayerID: 22 });
    expect(rows.get(11)?.values).toEqual({ MajorPlayerID: 1, MinorPlayerID: newspaperAnonymousSubject, PledgeNowBroken: false });
    expect(rows.get(17)?.values).toEqual({ BuyingPlayerID: 1, MinorPlayerID: newspaperAnonymousSubject });
  });

  it('should keep only safe city-state gift fields and anonymize an uncontacted city-state', async () => {
    await event(db, 13, 8, 'MinorGift', {
      MinorPlayerID: 23, MajorPlayerID: 0, GiftType: 'UNIT', GiftValue: 15, FriendshipBoost: 5, IsFirstDiscovery: true
    }, 2);
    await event(db, 14, 8, 'PlayerGifted', {
      GivingPlayerID: 0, ReceivingPlayerID: 23, GoldAmount: -1, UnitType: 'Archer', PlotX: -1, PlotY: -1
    }, 2);
    await event(db, 15, 8, 'PlayerGifted', { GivingPlayerID: 0, ReceivingPlayerID: 22, GoldAmount: 250 }, 2);
    await event(db, 16, 8, 'MinorGift', { MinorPlayerID: 22, MajorPlayerID: 0, GiftType: 'CULTURE', GiftValue: 10 }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([13, 14, 15, 16]);
    expect(rows.get(13)?.values).toEqual({
      MinorPlayerID: newspaperAnonymousSubject, MajorPlayerID: 0, GiftType: 'UNIT', FriendshipBoost: 5, IsFirstDiscovery: true
    });
    expect(rows.get(14)?.values).toEqual({ GivingPlayerID: 0, ReceivingPlayerID: newspaperAnonymousSubject });
    expect(rows.get(15)?.values).toEqual({ GivingPlayerID: 0, ReceivingPlayerID: 22, GoldAmount: 250 });
    expect(rows.get(16)?.values).toMatchObject({ GiftType: 'CULTURE', GiftValue: 10 });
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
