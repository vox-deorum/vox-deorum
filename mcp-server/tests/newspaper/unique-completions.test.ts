import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, event, cityObservation, saveGameCatalog, seedEvidence } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
const request = { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 12, historyFromTurn: 10 };

beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('first unique completions', () => {
  it('finds first unique completions before the reporting window and orders same-turn builds', async () => {
    await saveGameCatalog(db, {
      units: { Longbowman: { category: 'land', civilizations: ['Civ0'] }, 'Ship of the Line': { category: 'naval', civilizations: ['Civ0'] } },
      buildings: { 'Coffee House': ['Civ0'] }, improvements: { 'Terrace Farm': ['Civ0'], Moai: ['Civ0'] },
    });
    const build = { OwnerID: 0, CityID: 1, BuildingType: 'Coffee House' };
    const improve = { PlayerID: 0, PlotX: 1, PlotY: 2, ImprovementType: 'Terrace Farm' };
    const train = { PlayerID: 0, CityID: 1, WithGold: false, WithFaith: false };
    await event(db, 199, 9, 'CityConstructed', { ...build, IsGoldPurchase: true });
    await event(db, 200, 9, 'BuildFinished', { ...improve, PlayerID: 1 });
    await event(db, 201, 9, 'UnitCreated', { PlayerID: 0, UnitID: 1, UnitType: 'Longbowman' });
    await event(db, 202, 9, 'CityTrained', { ...train, UnitID: 1 });
    await event(db, 203, 9, 'BuildFinished', improve);
    await event(db, 204, 11, 'UnitCreated', { PlayerID: 0, UnitID: 2, UnitType: 'Longbowman' });
    await event(db, 205, 11, 'CityTrained', { ...train, UnitID: 2 });
    await event(db, 206, 11, 'UnitCreated', { PlayerID: 0, UnitID: 3, UnitType: 'Ship of the Line' });
    await event(db, 207, 11, 'CityTrained', { ...train, UnitID: 3 });
    await event(db, 208, 11, 'BuildFinished', improve);
    await event(db, 209, 11, 'BuildFinished', { ...improve, ImprovementType: 'Moai' });
    await event(db, 210, 11, 'CityConstructed', build);
    await event(db, 211, 11, 'CityConstructed', build);

    const { events } = await queryNewspaperEvidence(db, request);
    const first = events.filter(event => event.values.FirstUniqueCompletion === true);
    expect(first.map(event => event.source.id)).toEqual([207, 209, 210]);
    expect(events.map(event => event.source.id)).toEqual(expect.arrayContaining([205, 208, 211]));

    const replay = await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 8, historyFromTurn: 8 });
    expect(replay.events.filter(event => event.values.FirstUniqueCompletion === true).map(event => event.source.id))
      .toEqual([202, 203, 207, 209, 210]);
  });

  it.each([
    { hook: 'PlayerCityFounded', plotDetails: { Plot: { CityID: 61 } } },
    { hook: 'UnitCityFounded', plotDetails: {} },
  ])('skips unique buildings granted at $hook, including before the reporting window', async ({ hook, plotDetails }) => {
    await saveGameCatalog(db, { units: {}, improvements: {}, buildings: { 'Coffee House': ['Civ0'] } });
    const build = { OwnerID: 0, CityID: 61, BuildingType: 'Coffee House', IsGoldPurchase: false, IsFaithPurchase: false };
    await event(db, 201, 9, 'CityConstructed', build);
    await event(db, 202, 9, hook, { PlayerID: 0, PlotX: 6, PlotY: 5, ...plotDetails });
    await cityObservation(db, { ID: 22, Key: 61, Turn: 9, X: 6, Y: 5, Owner: 'Civ0', Player0: 2 });
    await event(db, 203, 11, 'CityConstructed', build);
    await event(db, 204, 11, 'PlayerCityFounded', { PlayerID: 0, PlotX: 8, PlotY: 5, Plot: { CityID: 62 } });

    const current = await queryNewspaperEvidence(db, request);
    expect(current.events.find(row => row.source.id === 203)?.values)
      .toMatchObject({ CityX: 6, CityY: 5, FirstUniqueCompletion: true });

    const replay = await queryNewspaperEvidence(db, { ...request, previousCheckTurn: 8, historyFromTurn: 8 });
    expect(replay.events.find(row => row.source.id === 201)?.values).toMatchObject({ UniqueBuilding: true });
    expect(replay.events.filter(row => row.values.FirstUniqueCompletion === true).map(row => row.source.id)).toEqual([203]);
  });

  it('counts faith recruitment as a unique completion for religious units', async () => {
    await saveGameCatalog(db, {
      units: { Missionary: { category: 'religious', civilizations: ['Civ0'] }, Longbowman: { category: 'land', civilizations: ['Civ0'] } },
      buildings: {}, improvements: {},
    });
    const train = { PlayerID: 0, CityID: 1, WithGold: false };
    await event(db, 201, 11, 'UnitCreated', { PlayerID: 0, UnitID: 1, UnitType: 'Missionary' });
    await event(db, 202, 11, 'CityTrained', { ...train, UnitID: 1, WithFaith: true });
    await event(db, 203, 11, 'UnitCreated', { PlayerID: 0, UnitID: 2, UnitType: 'Longbowman' });
    await event(db, 204, 11, 'CityTrained', { ...train, UnitID: 2, WithFaith: true });
    await event(db, 205, 12, 'UnitCreated', { PlayerID: 0, UnitID: 3, UnitType: 'Longbowman' });
    await event(db, 206, 12, 'CityTrained', { ...train, UnitID: 3, WithFaith: false });

    const { events } = await queryNewspaperEvidence(db, request);
    expect(events.filter(row => row.values.FirstUniqueCompletion === true).map(row => row.source.id)).toEqual([202, 206]);
    expect(events.find(row => row.source.id === 202)?.values).toMatchObject({ Unit: 'Missionary', WithFaith: true });
  });

  it('reports only the receiver\'s completed unique improvements', async () => {
    await saveGameCatalog(db, { units: {}, buildings: {}, improvements: { 'Terrace Farm': ['Civ0', 'Civ1'] } });
    const build = { PlotX: 1, PlotY: 2, ImprovementType: 'Terrace Farm' };
    await event(db, 201, 11, 'BuildFinished', { ...build, PlayerID: 0 });
    await event(db, 202, 11, 'BuildFinished', { ...build, PlayerID: 1 });
    const { events } = await queryNewspaperEvidence(db, request);
    expect(events.filter(row => row.type === 'BuildFinished')).toMatchObject([
      { source: { id: 201 }, values: { Improvement: 'Terrace Farm', UniqueImprovement: true } },
    ]);
  });
});
