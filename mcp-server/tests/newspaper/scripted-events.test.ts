import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { city, createEvidenceDatabase, event, insertPlayer, projectedEventsByID, recordedEventCatalog, saveGameCatalog, seedLateContacts, summary } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedLateContacts(db); });
afterEach(async () => { await db.destroy(); });

/** Read one published window, indexed by the original event ID. */
const projectedEvents = () => projectedEventsByID(db);

/** Save the recorded-event catalog with optional overrides. */
const saveCatalog = (overrides: Record<string, unknown> = {}) => saveGameCatalog(db, { ...recordedEventCatalog, ...overrides });

const ownCity = { PlayerID: 0, CityID: 42, City: { Name: 'Wrong lookup' } };
const teammateCity = { ...ownCity, PlayerID: 3 };

/** Record the receiver's teammate Civ3, the scripted catalog, and the receiver's observation of its city 42. */
async function seedTeammateAndCity() {
  await saveCatalog();
  await insertPlayer(db, 3, 'Civ3', { teamID: 0 });
  await summary(db, 6, 3, 5, 2);
  await city(db, 10, 7, { Owner: 'Civ0' });
}

describe('scripted city and empire events', () => {
  it('should report scripted starts only to their owner, naming the city only from a matching observation', async () => {
    await seedTeammateAndCity();
    await event(db, 10, 8, 'CityEventActivated', { ...teammateCity, EventID: 2 }, 2);
    await event(db, 12, 8, 'CityEventActivated', { ...ownCity, EventID: 2 }, 2);
    await event(db, 14, 8, 'EventActivated', { PlayerID: 0, EventID: 2 }, 2);
    await event(db, 16, 8, 'EventActivated', { PlayerID: 3, EventID: 2 }, 2);
    await event(db, 18, 8, 'EventActivated', { PlayerID: 0, EventID: 999 }, 2);
    await event(db, 19, 8, 'CityEventActivated', { ...ownCity, CityID: 43, EventID: 2 }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([12, 14, 19]);
    expect(rows.get(12)?.values).toEqual({ PlayerID: 0, CityID: 42, CityX: 0, CityY: 4, City: { Name: 'Port' }, EventName: 'Flood' });
    expect(rows.get(14)?.values).toEqual({ PlayerID: 0, EventName: 'Reform' });
    expect(rows.get(19)?.values).toEqual({ PlayerID: 0, EventName: 'Flood' });
  });

  it('should report private scripted choices only to their owner', async () => {
    await seedTeammateAndCity();
    await event(db, 11, 8, 'CityEventChoiceActivated', { ...teammateCity, ChoiceID: 2 }, 2);
    await event(db, 13, 8, 'CityEventChoiceActivated', { ...ownCity, ChoiceID: 2 }, 2);
    await event(db, 15, 8, 'EventChoiceActivated', { PlayerID: 3, EventChoiceID: 2 }, 2);
    await event(db, 17, 8, 'EventChoiceActivated', { PlayerID: 0, EventChoiceID: 2 }, 2);

    const rows = await projectedEvents();
    expect([...rows.keys()]).toEqual([13, 17]);
    expect(rows.get(13)?.values).toMatchObject({ ChoiceName: 'Rebuild', City: { Name: 'Port' } });
    expect(rows.get(17)?.values).toEqual({ PlayerID: 0, ChoiceName: 'Reorganize' });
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
});
