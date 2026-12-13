import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, seedEvidence, summary, event, city } from './fixtures.js';

const request = { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10, comparisonRange: { fromTurn: 5, toTurn: 10 } };
let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('city lifecycle in evidence', () => {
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
});
