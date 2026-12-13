import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { newspaperGameCatalogKey } from '../../src/newspaper/evidence/game-catalog.js';
import { createEvidenceDatabase, event, saveGameCatalog, seedEvidence, summary } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
const request = { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 12, historyFromTurn: 10 };

beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('unit loss reports', () => {
  it('classifies kills and owner-matched live captures with the recording catalog', async () => {
    await saveGameCatalog(db, {
      units: { Longbowman: { category: 'land', civilizations: ['Civ1'] }, Triplane: { category: 'air', civilizations: ['Civ0'] } },
      buildings: {}, improvements: {},
    });
    await event(db, 199, 8, 'UnitCreated', { PlayerID: 1, UnitID: 7, UnitType: 'Longbowman' });
    await event(db, 200, 9, 'UnitCreated', { PlayerID: 0, UnitID: 7, UnitType: 'Triplane' });
    await event(db, 201, 11, 'UnitCaptured', { NewOwnerID: 0, OldOwnerID: 1, CapturedUnitID: 7, WasKilled: false });
    await event(db, 202, 11, 'UnitKilledInCombat', { KillerPlayerID: 1, KilledPlayerID: 0, KilledUnitType: 'Triplane' });
    await event(db, 203, 11, 'UnitKilledInCombat', { KillerPlayerID: 0, KilledPlayerID: 3, KilledUnitType: 'Longbowman' });
    await summary(db, 70, 2, 10, 1);
    await event(db, 204, 11, 'UnitKilledInCombat', { KillerPlayerID: 2, KilledPlayerID: 1, KilledUnitType: 'Longbowman' });
    await event(db, 205, 11, 'UnitKilledInCombat', { KilledPlayerID: 0, KilledUnitType: 'Triplane' });
    const { events } = await queryNewspaperEvidence(db, request);
    expect(events.find(row => row.source.id === 201)).toMatchObject({
      values: { Unit: 'Longbowman', UnitCategory: 'land', UniqueUnit: true },
      relatedSources: [{ id: 199, turn: 8 }],
    });
    expect(events.find(row => row.source.id === 202)?.values)
      .toMatchObject({ Unit: 'Triplane', UnitCategory: 'air', UniqueUnit: true });
    expect(events.find(row => row.source.id === 203)?.values).not.toHaveProperty('UnitCategory');
    const thirdPartyKill = events.find(row => row.source.id === 204);
    expect(thirdPartyKill?.values).toMatchObject({ Unit: 'Longbowman', UnitCategory: 'land' });
    expect(thirdPartyKill?.values).not.toHaveProperty('UniqueUnit');
    // A loss without a recorded opponent is classified but not marked unique.
    const unopposed = events.find(row => row.source.id === 205);
    expect(unopposed?.values).toMatchObject({ Unit: 'Triplane', UnitCategory: 'air' });
    expect(unopposed?.values).not.toHaveProperty('UniqueUnit');
  });

  it('classifies civilian losses consistently across kills and both capture sources', async () => {
    await saveGameCatalog(db, { units: { Worker: { category: 'worker' } }, buildings: {}, improvements: {} });
    await event(db, 200, 8, 'UnitCreated', { PlayerID: 1, UnitID: 7, UnitType: 'Worker' });
    await event(db, 201, 11, 'UnitCaptured', { NewOwnerID: 0, OldOwnerID: 1, CapturedUnitID: 7, WasKilled: false });
    await event(db, 202, 11, 'UnitCaptured', {
      NewOwnerID: 0, OldOwnerID: 1, CapturedUnitID: (1 << 17) + 7, WasKilled: false, CapturedUnit: { UnitType: 'Worker' },
    });
    await event(db, 203, 11, 'UnitKilledInCombat', { KillerPlayerID: 0, KilledPlayerID: 1, KilledUnitType: 'Worker' });

    const { events } = await queryNewspaperEvidence(db, request);
    for (const id of [201, 202, 203]) {
      expect(events.find(row => row.source.id === id)?.values).toMatchObject({ Unit: 'Worker', UnitCategory: 'worker' });
    }
  });

  it('marks the combat kill of a unique unit and leaves its lethal capture hook unmarked', async () => {
    await saveGameCatalog(db, { units: { Longbowman: { category: 'land', civilizations: ['Civ1'] } }, buildings: {}, improvements: {} });
    await event(db, 200, 8, 'UnitCreated', { PlayerID: 1, UnitID: 7, UnitType: 'Longbowman' });
    await event(db, 201, 11, 'UnitCaptured', {
      NewOwnerID: 0, OldOwnerID: 1, CapturingUnitID: 6, CapturedUnitID: 7, WasKilled: true, CaptureType: 'Combat',
    });
    await event(db, 202, 11, 'UnitKilledInCombat', {
      KillerPlayerID: 0, KilledPlayerID: 1, KillingUnitID: 6, KilledUnitType: 'Longbowman',
    });

    const { events } = await queryNewspaperEvidence(db, request);
    const capture = events.find(row => row.type === 'UnitCaptured');
    expect(capture?.values).toMatchObject({ WasKilled: true });
    expect(capture?.values).not.toHaveProperty('UniqueUnit');
    expect(events.find(row => row.type === 'UnitKilledInCombat')?.values).toMatchObject({ UniqueUnit: true });
  });

  it.each([
    { state: 'missing', value: undefined },
    { state: 'malformed JSON', value: '{not valid json' },
    { state: 'invalid shape', value: '{"units":null,"buildings":{},"improvements":{}}' },
  ])('names a live capture when the catalog is $state', async ({ value }) => {
    if (value !== undefined) await db.insertInto('GameMetadata').values({ Key: newspaperGameCatalogKey, Value: value }).execute();
    await event(db, 200, 8, 'UnitCreated', { PlayerID: 1, UnitID: 7, UnitType: 'Longbowman' });
    await event(db, 201, 11, 'UnitCaptured', { NewOwnerID: 0, OldOwnerID: 1, CapturedUnitID: 7, WasKilled: false });

    const { events } = await queryNewspaperEvidence(db, request);
    const capture = events.find(row => row.source.id === 201);
    expect(capture).toMatchObject({ values: { Unit: 'Longbowman' }, relatedSources: [{ id: 200, turn: 8 }] });
    expect(capture?.values).not.toHaveProperty('UnitCategory');
    expect(capture?.values).not.toHaveProperty('UniqueUnit');
  });
});
