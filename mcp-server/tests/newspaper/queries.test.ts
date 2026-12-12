import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { sql, type Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { newspaperEvidenceRequestSchema, newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { newspaperGameCatalogKey } from '../../src/newspaper/evidence/game-catalog.js';
import { readEvents, readSnapshotRange, readSnapshotsAtCutoff } from '../../src/knowledge/history.js';
import { createEvidenceDatabase, seedEvidence, summary, event, city } from './fixtures.js';

const request = { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10, comparisonRange: { fromTurn: 5, toTurn: 10 } };
let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('historical evidence queries', () => {
  it.each(['PlayerCityFounded', 'UnitCityFounded'])('should grade %s from the same-turn city of the founder', async type => {
    await event(db, 201, 9, type, { PlayerID: 1, PlotX: 5, PlotY: 8 }, 0);
    await city(db, 301, 8, { Key: 7, Name: 'Prior City', X: 5, Y: 8, Owner: 'Civ0', Player0: 2 });
    await city(db, 302, 9, { Key: 8, Name: 'New City', X: 5, Y: 8, Owner: 'Civ1' });
    /** Read the founding after each change to the recorded city. */
    const readFounding = async () => (await queryNewspaperEvidence(db, request)).events.find(row => row.source.id === 201);
    expect(await readFounding()).toMatchObject({
      access: { city: { level: 'coarse', source: 'revealed' } },
      relatedSources: [{ table: 'CityInformations', id: 302 }]
    });
    await db.updateTable('CityInformations').set({ Owner: 'Civ0' }).where('ID', '=', 302).execute();
    expect((await readFounding())?.access.city).toEqual({ level: 'rumor', source: 'unrevealed' });
  });

  it('should use snapshots for wonder teasers until the catalog supplies a wonder list', async () => {
    await event(db, 201, 10, 'CityConstructed', { OwnerID: 3, BuildingType: 'Beacon' }, 0);
    await event(db, 202, 10, 'CityConstructed', { OwnerID: 3, BuildingType: 'Petra' }, 0);
    /** Read the candidates that actually reached the newspaper as teasers. */
    const teasers = async () => (await queryNewspaperEvidence(db, request)).events.filter(row => row.access.source === 'unmet');
    expect(await teasers()).toMatchObject([{ values: { Building: 'Beacon' } }]);
    const legacy = { version: 2, units: {}, buildings: {}, improvements: {} };
    await db.insertInto('GameMetadata').values({ Key: newspaperGameCatalogKey, Value: JSON.stringify(legacy) }).execute();
    expect(await teasers()).toMatchObject([{ values: { Building: 'Beacon' } }]);
    await db.updateTable('GameMetadata').set({ Value: JSON.stringify({ ...legacy, version: 3, wonders: ['Petra'] }) })
      .where('Key', '=', newspaperGameCatalogKey).execute();
    expect(await teasers()).toMatchObject([{ values: { Building: 'Petra' } }]);
    await db.updateTable('GameMetadata').set({ Value: JSON.stringify({ ...legacy, version: 3, wonders: [] }) })
      .where('Key', '=', newspaperGameCatalogKey).execute();
    expect(await teasers()).toEqual([]);
  });

  it.each(['known', 'unmet at conquest', 'missing handover ID', 'intervening transfer'])(
    'should name a liberation’s prior occupier only with dated evidence (%s)', async scenario => {
      await summary(db, 30, 1, 4, 1);
      await summary(db, 31, 2, 7, 1);
      await summary(db, 32, 3, scenario === 'unmet at conquest' ? 8 : 4, 1);
      // The conquest predates this edition. The closer conquest was of a different city.
      await event(db, 201, 4, 'CityCaptureComplete', {
        OldOwnerID: 3, NewOwnerID: 1, CityX: 5, CityY: 8, IsConquest: true, City: { CityID: 7 },
      });
      await event(db, 202, 9, 'CityCaptureComplete', {
        OldOwnerID: 0, NewOwnerID: 1, CityX: 6, CityY: 8, IsConquest: true, City: { CityID: 20 },
      });
      if (scenario === 'intervening transfer') {
        await event(db, 203, 9, 'CityCaptureComplete', {
          OldOwnerID: 2, NewOwnerID: 1, CityX: 5, CityY: 8, IsConquest: false, City: { CityID: 7 },
        });
      }
      await event(db, 204, 9, 'CityCaptureComplete', {
        OldOwnerID: 1, NewOwnerID: 2, CityX: 5, CityY: 8, IsConquest: false,
        City: { CityID: scenario === 'missing handover ID' ? undefined : 20, City: 'Harbor' },
      });
      await event(db, 205, 9, 'PlayerLiberated', {
        LiberatingPlayerID: 1, LiberatedPlayerID: 2, CityID: 20, City: { Name: 'Wrong City' },
      });

      const result = await queryNewspaperEvidence(db, request);
      expect(result.events.some(entry => entry.source.id === 201)).toBe(false);
      const liberation = result.events.find(entry => entry.source.id === 205)!;
      if (scenario === 'missing handover ID') {
        expect(liberation.values).not.toHaveProperty('CityName');
        expect(liberation.relatedSources?.some(row => row.id === 204)).toBeFalsy();
      } else {
        expect(liberation.values).toMatchObject({ CityName: 'Harbor', CityX: 5, CityY: 8 });
        expect(liberation.relatedSources).toContainEqual(expect.objectContaining({ table: 'GameEvents', id: 204 }));
      }
      if (scenario === 'known') {
        expect(liberation.values.FormerOwnerID).toBe(3);
        expect(liberation.relatedSources).toContainEqual(expect.objectContaining({ table: 'GameEvents', id: 201 }));
      } else {
        expect(liberation.values).not.toHaveProperty('FormerOwnerID');
        expect(liberation.relatedSources?.some(row => row.id === 201)).toBeFalsy();
      }
    }
  );

  it('should keep the receiving team’s last named technology changes through the cutoff', async () => {
    await event(db, 200, 2, 'TeamTechResearched', { TeamID: 0, TechID: 'Printing Press', ChangeAmount: 1 }, 0);
    await event(db, 201, 4, 'TeamTechResearched', { TeamID: 0, TechID: 'Writing', ChangeAmount: 1 });
    await event(db, 202, 4, 'TeamTechResearched', { TeamID: 0, TechID: 'Writing', ChangeAmount: -1 });
    await event(db, 203, 8, 'TeamTechResearched', { TeamID: 1, TechID: 'Radio', ChangeAmount: 1 });
    await event(db, 204, 9, 'TeamTechResearched', { TeamID: 0, TechID: 8, ChangeAmount: 1 });
    await event(db, 205, 10, 'TeamTechResearched', { TeamID: 0, TechID: 'Writing', ChangeAmount: 0 });
    await event(db, 206, 11, 'TeamTechResearched', { TeamID: 0, TechID: 'Printing Press', ChangeAmount: -1 });

    const evidence = newspaperEvidenceSchema.parse(await queryNewspaperEvidence(db, request));
    expect(evidence.receiverTechnologies).toEqual([
      { name: 'Writing', gained: false, source: { table: 'GameEvents', id: 202, turn: 4, createdAt: 2004 } },
      { name: 'Printing Press', gained: true, source: { table: 'GameEvents', id: 200, turn: 2, createdAt: 2002 } },
    ]);
    expect(evidence.events.some(row => row.source.id === 200 || row.source.id === 202)).toBe(false);
  });

  it('should report a met civilization’s named births and uses without sight', async () => {
    const unit = { GreatPerson: 'Hypatia' };
    await event(db, 201, 8, 'UnitCreated', { PlayerID: 1, UnitID: 11, Unit: unit, PlotX: 2, PlotY: 3 }, 0);
    await event(db, 202, 8, 'GreatPersonExpended', { PlayerID: 1, UnitID: 11, Unit: unit, CityX: 2, CityY: 3 }, 0);

    const result = await queryNewspaperEvidence(db, { ...request, historyFromTurn: 5 });
    const lifeEvents = result.events.filter(row => row.source.id >= 201);
    expect(lifeEvents.map(row => row.source.id)).toEqual([201, 202]);
    expect(lifeEvents.map(row => row.values.Person)).toEqual(['Hypatia', 'Hypatia']);
    expect(result.history?.events.filter(row => row.source.id >= 201)).toEqual(lifeEvents);
  });

  it('should leave a gifted great person out of birth news', async () => {
    await event(db, 201, 8, 'UnitCreated', {
      PlayerID: 0, UnitID: 12, UnitType: 'Great Scientist', Unit: { GreatPerson: 'Temporary Name' },
    });
    await event(db, 202, 8, 'UnitCreated', { PlayerID: 1, UnitID: 11, Unit: { GreatPerson: 'Other Name' } }, 0);
    await event(db, 203, 8, 'UnitConverted', { OldOwnerID: 1, OriginalUnitID: 12, NewOwnerID: 0, ConvertingUnitID: 12 }, 0);
    await event(db, 204, 8, 'UnitConverted', { OldOwnerID: 0, OriginalUnitID: 11, NewOwnerID: 1, ConvertingUnitID: 11 }, 0);
    await event(db, 206, 8, 'UnitCreated', { PlayerID: 1, UnitID: 12, Unit: { GreatPerson: 'Euclid' } }, 0);

    const lifeEvents = (await queryNewspaperEvidence(db, request)).events.filter(row => row.source.id >= 201);
    expect(lifeEvents.map(row => row.source.id)).toEqual([201, 202, 206]);
    expect(lifeEvents[0].values).toMatchObject({ Unit: 'Great Scientist' });
    for (const gifted of lifeEvents.slice(0, 2)) expect(gifted.values).not.toHaveProperty('Person');
    expect(lifeEvents[2].values).toMatchObject({ PlayerID: 1, Person: 'Euclid' });
  });

  it('should name a combat death from the victim’s creation before the replay window', async () => {
    await event(db, 201, 2, 'UnitCreated', {
      PlayerID: 1, UnitID: 11, UnitType: 'Great Scientist', Unit: { GreatPerson: 'Hypatia' },
    });
    await event(db, 202, 3, 'UnitCreated', {
      PlayerID: 0, UnitID: 11, UnitType: 'Great Scientist', Unit: { GreatPerson: 'Euclid' },
    });
    await event(db, 203, 8, 'UnitCaptured', {
      OldOwnerID: 1, NewOwnerID: 0, CapturedUnitID: 11, CapturingUnitID: 31, WasKilled: true, CaptureType: 'Combat',
    });
    await event(db, 204, 8, 'UnitKilledInCombat', {
      KilledPlayerID: 1, KillerPlayerID: 0, KilledUnitType: 'Great Scientist', KillingUnitID: 31,
    });

    const { events } = await queryNewspaperEvidence(db, request);
    const kill = events.find(row => row.source.id === 204);
    expect(kill?.values).toMatchObject({ Person: 'Hypatia', KilledPlayerID: 1, KillerPlayerID: 0 });
    expect(kill?.relatedSources?.map(row => row.id)).toEqual(expect.arrayContaining([201, 203]));
    expect(events.some(row => row.source.id === 201)).toBe(false);
  });

  it.each([false, true])('should keep an unpaired combat kill after an intervening hook (lethal: %s)', async WasKilled => {
    await event(db, 201, 2, 'UnitCreated', {
      PlayerID: 1, UnitID: 11, UnitType: 'Great Scientist', Unit: { GreatPerson: 'Hypatia' },
    });
    await event(db, 203, 8, 'UnitCaptured', {
      OldOwnerID: 1, NewOwnerID: 0, CapturedUnitID: 11, CapturingUnitID: 31, WasKilled, CaptureType: 0,
    });
    await event(db, 204, 8, 'PlayerDoTurn', { PlayerID: 2 });
    await event(db, 205, 8, 'UnitKilledInCombat', {
      KilledPlayerID: 1, KillerPlayerID: 0, KilledUnitType: 'Great Scientist', KillingUnitID: 31,
    });
    const { events } = await queryNewspaperEvidence(db, request);
    const kill = events.find(row => row.source.id === 205);
    expect(kill?.values).toMatchObject({ Unit: 'Great Scientist' });
    expect(kill?.values).not.toHaveProperty('Person');
    if (!WasKilled) {
      expect(events.find(row => row.source.id === 203)).toMatchObject({
        values: { Unit: 'Great Scientist' }, relatedSources: [{ id: 201 }]
      });
    }
  });

  it.each([
    { scenario: 'a live capture', victim: 1, lethal: false, birthTurn: 2 },
    { scenario: 'an unmet victim', victim: 2, lethal: true, birthTurn: 2 },
    { scenario: 'a creation after the kill', victim: 1, lethal: true, birthTurn: 9 },
  ])('should not name a combat death for $scenario', async ({ victim, lethal, birthTurn }) => {
    await event(db, 203, 8, 'UnitCaptured', {
      OldOwnerID: victim, NewOwnerID: 0, CapturedUnitID: 11, CapturingUnitID: 31, WasKilled: lethal, CaptureType: 0,
    });
    await event(db, 204, 8, 'UnitKilledInCombat', {
      KilledPlayerID: victim, KillerPlayerID: 0, KilledUnitType: 'Great Scientist', KillingUnitID: 31,
    });
    await event(db, birthTurn === 9 ? 205 : 201, birthTurn, 'UnitCreated', {
      PlayerID: victim, UnitID: 11, UnitType: 'Great Scientist', Unit: { GreatPerson: 'Hypatia' },
    });

    const { events } = await queryNewspaperEvidence(db, request);
    const kill = events.find(row => row.source.id === 204);
    if (lethal) expect(kill?.values).toMatchObject({ Unit: 'Great Scientist' });
    else expect(kill).toBeUndefined();
    expect(kill?.values.Person).toBeUndefined();
  });

  it('should use the turn index for event windows and lifecycle reads and support recordings without it', async () => {
    const window = await sql<{ detail: string }>`explain query plan select * from GameEvents
      where Turn >= ${6} and Turn <= ${10} and Player0 >= ${1} order by ID`.execute(db);
    const lifecycle = await sql<{ detail: string }>`explain query plan select * from GameEvents
      where Type in ('CityRazed', 'CityCaptureComplete') and Turn <= ${10} and Player0 >= ${1}`.execute(db);
    for (const plan of [window, lifecycle]) {
      expect(plan.rows.some(row => row.detail.includes('SEARCH GameEvents USING INDEX idx_gameevents_turn'))).toBe(true);
    }
    const before = await queryNewspaperEvidence(db, request);
    await db.schema.dropIndex('idx_gameevents_turn').execute();
    expect(await queryNewspaperEvidence(db, request)).toEqual(before);
  });

  it('should return identical evidence with a large superseded history before the required window', async () => {
    // The pre-window diplomacy baseline is required evidence too.
    for (const key of [0, 1, 2]) await summary(db, 3000 + key, key, 4, 2);
    const before = await queryNewspaperEvidence(db, request);
    for (let index = 0; index < 1500; index++) {
      await summary(db, 1000 + index, index % 3, Math.floor(index / 300), 2, {
        Gold: index, PolicyBranches: { Tradition: ['A'] }, DiplomatPoints: { Player1: 800, Player2: 800 }
      });
    }
    expect(await queryNewspaperEvidence(db, request)).toEqual(before);
  });

  it('should read full national facts for a visible player older than the window', async () => {
    await db.deleteFrom('PlayerSummaries').where('Key', '=', 1).execute();
    await summary(db, 100, 0, 2, 2, { DiplomatPoints: {} });
    await summary(db, 101, 1, 2, 1, { CulturePerTurn: 4, PolicyBranches: { Tradition: ['A'] } });
    const result = await queryNewspaperEvidence(db, request);
    const stale = result.players.find(row => row.subjectID === 1)!;
    expect(stale.source.turn).toBe(2);
    expect(stale.values.CulturePerTurn).toBe(4);
    expect(stale.values.PolicyBranches).toEqual({ Tradition: ['A'] });
  });

  it('should retire a razed city using coordinates even when its event precedes the requested event window', async () => {
    await event(db, 110, 11, 'CityRazed', { PlayerID: 1, CityX: 0, CityY: 4 });
    expect((await queryNewspaperEvidence(db, request)).cities.map(row => row.subjectID)).toEqual([42]);
    const later = await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 11, cutoffTurn: 12 });
    expect(later.cities).toEqual([]);
    expect(later.comparisons.cities.map(row => row.subjectID)).toEqual([42]);
    expect(later.events).toEqual([]);
  });

  it('should retire the old capture Key and retain its replacement and later observations', async () => {
    const city = await db.selectFrom('CityInformations').selectAll().executeTakeFirstOrThrow();
    await event(db, 110, 11, 'CityCaptureComplete', {
      OldOwnerID: 1, NewOwnerID: 0, CityX: 0, CityY: 4, IsCapital: false,
      Population: 1, IsConquest: true, TotalGreatWorks: 0, CapturedGreatWorks: 0,
      OldOwner: { Name: 'Leader1', Civilization: 'Civ1' }, NewOwner: { Name: 'Leader0', Civilization: 'Civ0' },
      City: { Owner: 'Civ0', City: 'Port', CityID: 43, Population: 1 }
    });
    await db.insertInto('CityInformations').values({ ...city, ID: 22, Key: 43, Turn: 11, CreatedAt: 2012, Owner: 'Civ0' } as any).execute();
    expect((await queryNewspaperEvidence(db, { ...request, cutoffTurn: 11 })).cities.map(row => row.subjectID)).toEqual([43]);
    await db.insertInto('CityInformations').values({ ...city, ID: 23, Turn: 12, CreatedAt: 2013 } as any).execute();
    expect((await queryNewspaperEvidence(db, { ...request, cutoffTurn: 12 })).cities.map(row => row.subjectID)).toEqual([42, 43]);
  });

  it('should respect same-turn timestamps and flag ties or missing coordinates without guessing', async () => {
    await event(db, 110, 10, 'CityRazed', { PlayerID: 1, CityX: 0, CityY: 4 });
    await db.updateTable('GameEvents').set({ CreatedAt: 3010 }).where('ID', '=', 110).execute();
    const tied = await queryNewspaperEvidence(db, request);
    expect(tied.cities).toHaveLength(1);
    expect(tied.limitations).toEqual(['cityLifecycleOrderUnknown']);
    await db.updateTable('GameEvents').set({ CreatedAt: 3009 }).where('ID', '=', 110).execute();
    expect((await queryNewspaperEvidence(db, request)).cities).toHaveLength(1);
    await db.updateTable('GameEvents').set({ CreatedAt: 3011 }).where('ID', '=', 110).execute();
    expect((await queryNewspaperEvidence(db, request)).cities).toEqual([]);
    await db.deleteFrom('GameEvents').where('ID', '=', 110).execute();
    await event(db, 111, 10, 'CityRazed', { PlayerID: 1 });
    expect((await queryNewspaperEvidence(db, request)).limitations).toEqual(['cityLifecycleUnresolved']);
  });

  it('should retire a city on an unseen removal at its plot, but not on another plot or a future removal', async () => {
    await event(db, 110, 11, 'CityRazed', { PlayerID: 1, CityX: 0, CityY: 5 });
    await event(db, 112, 13, 'CityRazed', { PlayerID: 1, CityX: 0, CityY: 4 });
    expect((await queryNewspaperEvidence(db, { ...request, cutoffTurn: 12 })).cities).toHaveLength(1);
    await event(db, 111, 11, 'CityRazed', { PlayerID: 1, CityX: 0, CityY: 4 }, 0);
    expect((await queryNewspaperEvidence(db, { ...request, cutoffTurn: 12 })).cities).toEqual([]);
  });

  it('should select by cutoff and insertion ID rather than IsLatest or Version', async () => {
    await db.updateTable('PlayerSummaries').set({ Version: 999 }).where('ID', '=', 4).execute();
    const result = await queryNewspaperEvidence(db, request);
    expect(result.players.find(row => row.subjectID === 0)).toMatchObject({
      source: { table: 'PlayerSummaries', id: 5, turn: 10, createdAt: 1010 }, values: { Gold: 20, Era: 'Classical' }
    });
    expect(result.comparisons.players.filter(row => row.subjectID === 0).map(row => row.source.id)).toEqual([1, 5]);
    expect(newspaperEvidenceSchema.parse(result)).toEqual(result);
  });

  it('should order cutoff by turn even when an earlier turn was inserted later', async () => {
    await summary(db, 100, 0, 7, 2, { Gold: 7 });
    const rows = await readSnapshotsAtCutoff(db, 'PlayerSummaries', 10);
    expect(rows.find(row => row.Key === 0)?.ID).toBe(5);
    const range = await readSnapshotRange(db, 'PlayerSummaries', 7, 10);
    expect(range.map(row => row.ID)).toEqual([100, 5, 6]);
  });

  it('should apply city cutoff and same-turn ties before visibility, without falling back to a visible older row', async () => {
    const city = await db.selectFrom('CityInformations').selectAll().executeTakeFirstOrThrow();
    await db.insertInto('CityInformations').values([
      { ...city, ID: 22, Turn: 10, Version: 0, Population: 1 },
      { ...city, ID: 23, Turn: 20, Population: 2 },
      { ...city, ID: 24, Turn: 7, Population: 3 }
    ] as any).execute();
    const result = await queryNewspaperEvidence(db, request);
    expect(result.cities[0]).toMatchObject({ source: { id: 22, turn: 10 }, values: { Population: 1 } });
    expect(result.comparisons.cities.map(row => row.source.id)).toEqual([24, 22]);
    await db.insertInto('CityInformations').values({ ...city, ID: 25, Turn: 10, Player0: 0 } as any).execute();
    expect((await queryNewspaperEvidence(db, request)).cities).toEqual([]);
    await summary(db, 8, 1, 10, 0, { CulturePerTurn: 50 });
    expect((await queryNewspaperEvidence(db, request)).players.map(row => row.subjectID)).toEqual([0]);
  });

  it('should bound events after previous check through cutoff and keep raw false and zero', async () => {
    const result = await queryNewspaperEvidence(db, request);
    expect(result.events.map(row => row.source.id)).toEqual([102, 103, 106]);
    expect(result.events[0].values.IsAggressor).toBe(false);
    expect(result.events[1].values).toEqual({ TeamID: 0, HasTech: false });
    expect(result.events[1].source.createdAt).toBe(2010);
    expect(result.events[2].values).toEqual({ PlayerID: 0, HolyCityID: 42 });
    expect((await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 10 })).events).toEqual([]);
  });

  it('should share exact-turn, type, ID bounds, visibility and ID ordering with live event reads', async () => {
    expect((await readEvents(db, { Turn: 10, Type: 'TeamSetHasTech', After: 102, Before: 103, PlayerID: 0 })).map(row => row.ID)).toEqual([103]);
    expect((await readEvents(db, { FromTurn: 9, ToTurn: 10, PlayerID: 0 })).map(row => row.ID)).toEqual([103, 106]);
  });

  it('should return own trade values, public culture, full city facts and original source IDs', async () => {
    await db.updateTable('PlayerSummaries').set({ Spies: JSON.stringify({
      Envoy: { Role: 'Diplomat', State: 'Schmoozing', Location: 'Port (Civ1)', Network: 200 }
    }) }).where('ID', '=', 5).execute();
    const result = await queryNewspaperEvidence(db, request);
    expect(result.players.map(row => row.subjectID)).toEqual([0, 1]);
    expect(result.players[0].values.OutgoingTradeRoutes).toEqual({ 'Home => Port (Civ1)': { FromGold: 0, ToFood: -1 } });
    expect(result.players[0].values).toHaveProperty('FoundedReligion', null);
    expect(result.players[1].values).toMatchObject({ CulturePerTurn: 9, TourismPerTurn: 0, Gold: 999, PolicyBranches: { Tradition: ['A', 'B'] } });
    expect(result.players[1].values).not.toHaveProperty('OutgoingTradeRoutes');
    expect(result.comparisons.players.find(row => row.subjectID === 1)?.values.PolicyBranches).toEqual({ Tradition: ['A', 'B'] });
    expect(result.cities[0]).toMatchObject({ subjectID: 42, source: { id: 21 }, values: { Population: 0, HitPoints: 0, MajorityReligion: null, IsPuppet: 0, IsCapital: 1, Wonders: ['Beacon'], FoodPerTurn: 999 } });
  });

  it('should anonymize an unmet party, drop events with only unmet parties and avoid retrospective contact grants', async () => {
    await event(db, 107, 10, 'PlayerAdoptPolicy', { PlayerID: 3, PolicyID: 4 });
    await event(db, 108, 10, 'DeclareWar', { OriginatingPlayerID: 3, TargetTeamID: 0, IsAggressor: true, OriginatingPlayer: { Name: 'Leader3', Civilization: 'Civ3' } });
    await event(db, 109, 10, 'MakePeace', { OriginatingPlayerID: 3, TargetTeamID: 0, OriginatingPlayer: { Name: 'Leader3', Civilization: 'Civ3' } });
    await event(db, 112, 10, 'MakePeace', { OriginatingPlayerID: 3, TargetTeamID: 5 });
    const before = await queryNewspaperEvidence(db, request);
    expect(before.events.find(row => row.source.id === 108)?.values)
      .toEqual({ OriginatingPlayerID: { anonymous: true }, TargetTeamID: 0, IsAggressor: true });
    expect(before.events.find(row => row.source.id === 109)?.values).toEqual({ OriginatingPlayerID: { anonymous: true }, TargetTeamID: 0 });
    expect(before.events.map(row => row.source.id)).not.toContain(107);
    expect(before.events.map(row => row.source.id)).not.toContain(112);
    expect(JSON.stringify(before.events)).not.toContain('Civ3');
    await summary(db, 8, 3, 11, 1, { CulturePerTurn: 12 });
    const later = await queryNewspaperEvidence(db, { ...request, cutoffTurn: 11 });
    expect(later.events.map(row => row.source.id)).not.toContain(107);
    expect(later.events.find(row => row.source.id === 108)?.values.OriginatingPlayerID).toEqual({ anonymous: true });
  });

  it('should use the final same-turn contact summary for a meeting and subsequent events', async () => {
    await summary(db, 8, 2, 10, 0);
    await event(db, 110, 10, 'TeamMeet', { CurrentTeamID: 0, OtherTeamID: 2,
      CurrentTeam: { Player_0: 'Leader0' }, OtherTeam: { Player_2: 'Leader2' } });
    await event(db, 111, 10, 'PlayerAdoptPolicy', { PlayerID: 2, PolicyID: 4,
      Player: { Name: 'Leader2', Civilization: 'Civ2' } });
    const before = await queryNewspaperEvidence(db, request);
    expect(before.events.find(row => row.source.id === 110)?.values.OtherTeamID).toEqual({ anonymous: true });
    expect(before.events.map(row => row.source.id)).not.toContain(111);
    await summary(db, 9, 2, 10, 1);
    const result = await queryNewspaperEvidence(db, request);
    expect(result.events.find(row => row.source.id === 110)?.values.OtherTeamID).toBe(2);
    expect(result.events.map(row => row.source.id)).toContain(111);
  });

  it('should keep earlier results unchanged after future rows or restricted fields are added', async () => {
    const before = await queryNewspaperEvidence(db, request);
    await summary(db, 90, 1, 30, 2, { CulturePerTurn: 1000, DiplomatPoints: { Player2: 900 } });
    await event(db, 200, 30, 'TeamSetEra', { TeamID: 0, NewEra: 6 });
    await db.updateTable('PlayerSummaries').set({ CurrentResearch: 'Secret', SciencePerTurn: 99,
      Spies: JSON.stringify({ Secret: { Location: 'Unknown' } }) }).where('Key', '=', 1).execute();
    expect(await queryNewspaperEvidence(db, request)).toEqual(before);
  });

  it('should show foreign deal terms and grade them exact only after a diplomat at one party reaches the threshold', async () => {
    await summary(db, 8, 2, 5, 1);
    await summary(db, 9, 0, 10, 2, { Spies: {
      Envoy1: { Role: 'Diplomat', State: 'Schmoozing', Location: 'Port (Civ1)', Network: 800 }
    } });
    const payload = { FromPlayerID: 1, ToPlayerID: 2, StartTurn: 10, PeaceTreatyType: 0,
      FromPlayer: { Name: 'Leader1', Civilization: 'Civ1' }, ToPlayer: { Name: 'Leader2', Civilization: 'Civ2' },
      FromGives: ['40 Gold'], ToGives: {},
      TurnsRemaining: -1, TradedItems: [{ FromPlayerID: 1, ItemType: 'Gold', Data1: 40, Data2: 0, Data3: 0, Duration: 0 }] };
    await event(db, 107, 10, 'DealMade', payload);
    await event(db, 108, 11, 'DealMade', payload);
    const result = await queryNewspaperEvidence(db, { ...request, cutoffTurn: 11 });
    const older = result.events.find(row => row.source.id === 107)!;
    const newer = result.events.find(row => row.source.id === 108)!;
    for (const deal of [older, newer]) expect(deal.values).toMatchObject(payload);
    expect(older.access.terms).toEqual({ level: 'rumor', source: 'met' });
    expect(newer.access.terms).toEqual({ level: 'exact', source: 'diplomat', points: 800 });
  });

  it('should omit comparison reads when none are requested', async () => {
    const { comparisonRange: _range, ...latestOnly } = request;
    expect((await queryNewspaperEvidence(db, latestOnly)).comparisons).toEqual({ players: [], cities: [] });
  });

  it('should reject invalid perspectives and ranges before querying', () => {
    for (const invalid of [
      { ...request, receiverPlayerID: 22 }, { ...request, cutoffTurn: 4 },
      { ...request, comparisonRange: { fromTurn: 9, toTurn: 8 } },
      { ...request, comparisonRange: { fromTurn: 0, toTurn: 11 } }
    ]) expect(newspaperEvidenceRequestSchema.safeParse(invalid).success).toBe(false);
  });

  it('should publish an unwitnessed researched technology for a met team in full', async () => {
    await event(db, 120, 10, 'TeamTechResearched', { TeamID: 1, TechID: 'Printing Press', ChangeAmount: 3 }, 0);
    const projected = (await queryNewspaperEvidence(db, request)).events.find(row => row.source.id === 120)!;
    expect(projected.values).toEqual({ TeamID: 1, Tech: 'Printing Press', ChangeAmount: 3 });
  });

  it('should report partially known teams and use contact at the event turn', async () => {
    await event(db, 120, 10, 'TeamTechResearched', { TeamID: 7, TechID: 'Pottery', ChangeAmount: 1 }, 0);
    await db.insertInto('PlayerInformations').values([
      { Key: 4, TeamID: 9, Civilization: 'Civ4', Leader: 'Leader4', IsMajor: 1, IsHuman: 0, Data: {} },
      { Key: 5, TeamID: 9, Civilization: 'Civ5', Leader: 'Leader5', IsMajor: 1, IsHuman: 0, Data: {} }
    ] as any).execute();
    await summary(db, 20, 4, 10, 1);
    await summary(db, 21, 5, 10, 0);
    await event(db, 121, 10, 'TeamTechResearched', { TeamID: 9, TechID: 'Pottery', ChangeAmount: 1 }, 0);
    await summary(db, 22, 2, 9, 1);
    await event(db, 122, 8, 'TeamTechResearched', { TeamID: 2, TechID: 'Pottery', ChangeAmount: 1 }, 0);
    await event(db, 123, 10, 'TeamTechResearched', { TeamID: 2, TechID: 'Writing', ChangeAmount: 1 }, 0);

    const { events } = await queryNewspaperEvidence(db, request);
    const ids = events.map(row => row.source.id);
    expect(ids).not.toContain(120);
    expect(events.find(row => row.source.id === 121)?.values).toMatchObject({
      TeamID: { anonymous: true }, TeamMembers: [4, { anonymous: true }], Tech: 'Pottery'
    });
    expect(ids).not.toContain(122);
    expect(ids).toContain(123);
  });

  it('should report each event once in order, keep window bounds and keep a recorded technology loss as a loss', async () => {
    await event(db, 120, 10, 'TeamTechResearched', { TeamID: 1, TechID: 'Pottery', ChangeAmount: 4 }, 1);
    await event(db, 121, 10, 'TeamSetHasTech', { TeamID: 1, TechID: 'Writing', HasTech: true }, 0);
    await event(db, 123, 9, 'TeamTechResearched', { TeamID: 1, TechID: 'Writing', ChangeAmount: 1 }, 0);
    await event(db, 124, 10, 'TeamTechResearched', { TeamID: 1, TechID: 'Writing', ChangeAmount: -1 }, 0);

    const result = await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 9, historyFromTurn: 5 });
    const ids = result.events.map(row => row.source.id);
    expect(ids.filter(id => id >= 120)).toEqual([120, 121, 124]);
    expect(result.events.find(row => row.source.id === 124)?.values).toEqual({ TeamID: 1, Tech: 'Writing', ChangeAmount: -1 });
    expect(result.history?.events.find(row => row.source.id === 123)?.values).toEqual({ TeamID: 1, Tech: 'Writing', ChangeAmount: 1 });
    expect([...ids].sort((a, b) => a - b)).toEqual(ids);
  });
});

describe('newspaper construction events', () => {
  it('should publish a witnessed construction without a significance marker', async () => {
    await event(db, 201, 10, 'CityConstructed', { OwnerID: 1, CityID: 42, BuildingType: 'Granary' });
    await db.updateTable('GameEvents').set({ CreatedAt: 4010 }).where('ID', '=', 201).execute();

    const constructed = (await queryNewspaperEvidence(db, request)).events.find(row => row.source.id === 201)!;
    expect(constructed.values).toMatchObject({ Building: 'Granary', CityX: 0, CityY: 4 });
    expect(constructed.values).not.toHaveProperty('IsImportant');
  });

  it('should tease a wonder by an unmet civilization only when a single city records it as a wonder', async () => {
    // Player 3 is never met. Pyramids is recorded at one plot, Heroic Epic at two, so only Pyramids counts.
    await city(db, 30, 9, { Key: 50, X: 9, Owner: 'Civ3', Name: 'Lyon', Player0: 0, Wonders: ['Pyramids', 'Heroic Epic'] });
    await city(db, 31, 9, { Key: 51, X: 8, Owner: 'Civ2', Name: 'Tyre', Player0: 0, Wonders: ['Heroic Epic'] });
    await event(db, 201, 10, 'CityConstructed', { OwnerID: 3, CityID: 50, BuildingType: 'Pyramids', City: { City: 'Lyon' } }, 2);
    await event(db, 202, 10, 'CityConstructed', { OwnerID: 3, CityID: 50, BuildingType: 'Heroic Epic' }, 2);

    const events = (await queryNewspaperEvidence(db, request)).events;
    expect(events.find(row => row.source.id === 201)).toMatchObject({
      values: { OwnerID: { anonymous: true }, Building: 'Pyramids' }, access: { level: 'rumor', source: 'unmet' }
    });
    expect(events.map(row => row.source.id)).not.toContain(202);
    expect(JSON.stringify(events)).not.toMatch(/Lyon|Civ3/);
  });
});
