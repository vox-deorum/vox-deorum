import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, seedEvidence, event } from './fixtures.js';

const request = { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10, comparisonRange: { fromTurn: 5, toTurn: 10 } };
let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('great person births, uses and deaths', () => {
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
});
