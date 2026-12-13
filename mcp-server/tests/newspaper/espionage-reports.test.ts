import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { createEvidenceDatabase, espionageOperation, event, newspaperRequest, playerTurn, seedEvidence } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

describe('espionage operation evidence', () => {
  it('should project the source perspective regardless of generic visibility and keep only permitted fields', async () => {
    await espionageOperation(db, 300, 11, { SpyResult: 'Undetected' }, 0);

    const result = await queryNewspaperEvidence(db, newspaperRequest());
    const projected = result.events.find(row => row.source.id === 300);

    expect(projected).toMatchObject({
      type: 'EspionageResult',
      source: { table: 'GameEvents', id: 300, turn: 11 },
      values: {
        Perspective: 'source', SpyResult: 'Undetected', SourcePlayerID: 0, TargetPlayerID: 1,
        CityX: 2, CityY: 3, CityName: 'Port'
      }
    });
    expect(projected?.values).not.toHaveProperty('TechID');
    expect(projected?.values).not.toHaveProperty('AmountStolen');
    expect(projected).not.toHaveProperty('reportTurn');
    expect(newspaperEvidenceSchema.parse(result)).toEqual(result);
  });

  it('should accept recorded names and numeric results in enum order while skipping unknown results', async () => {
    const names = ['Undetected', 'Detected', 'Identified', 'Killed', 'KilledNotIdentified'];
    for (const [index, name] of names.entries()) {
      await espionageOperation(db, 300 + index, 11, { SpyResult: index % 2 === 0 ? index : name });
    }
    await espionageOperation(db, 310, 11, { SpyResult: 5 });
    await espionageOperation(db, 311, 11, { SpyResult: 'None' });

    const result = await queryNewspaperEvidence(db, newspaperRequest());
    const projected = result.events.filter(row => row.type === 'EspionageResult' && row.source.id >= 300);

    expect(projected.map(row => row.source.id)).toEqual([300, 301, 302, 303, 304]);
    expect(projected.map(row => row.values.SpyResult)).toEqual(names);
  });

  it('should publish only to the exact parties, not to teammates or generic visibility witnesses', async () => {
    await db.updateTable('PlayerInformations').set({ TeamID: 0 }).where('Key', '=', 1).execute();
    await espionageOperation(db, 300, 11, { SourcePlayerID: 1, TargetPlayerID: 2 }, 2);
    await espionageOperation(db, 301, 11, { SourcePlayerID: 2, TargetPlayerID: 1 }, 2);
    await espionageOperation(db, 302, 11, { SourcePlayerID: 2, TargetPlayerID: 3 }, 2);

    const result = await queryNewspaperEvidence(db, newspaperRequest());

    expect(result.events.filter(row => row.source.id >= 300 && row.type === 'EspionageResult')).toEqual([]);
  });

  it('should not publish a legacy operation without recorded source and target parties', async () => {
    await event(db, 300, 11, 'EspionageResult',
      { SpyOwnerID: 0, SpyIndex: 1, SpyResult: 'Undetected', CityX: 2, CityY: 3 }, 2);

    const result = await queryNewspaperEvidence(db, newspaperRequest());

    expect(result.events.filter(row => row.type === 'EspionageResult')).toEqual([]);
  });
});

describe('defender operation reports', () => {
  it('should date a defender report at the next player turn and mask an unidentified source', async () => {
    await espionageOperation(db, 300, 10, { SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 'Detected' });
    await playerTurn(db, 320, 11, 0);

    const before = await queryNewspaperEvidence(db, { ...newspaperRequest(), previousCheckTurn: 9, cutoffTurn: 10 });
    expect(before.events.some(row => row.source.id === 300)).toBe(false);

    const result = await queryNewspaperEvidence(db, newspaperRequest());
    const reported = result.events.find(row => row.source.id === 300)!;

    expect(reported).toMatchObject({
      source: { id: 300, turn: 10 },
      reportTurn: 11,
      relatedSources: [{ table: 'GameEvents', id: 320, turn: 11 }],
      values: {
        Perspective: 'target', SpyResult: 'Detected', TargetPlayerID: 0, CityX: 2, CityY: 3, CityName: 'Port'
      }
    });
    expect(reported.values).not.toHaveProperty('SourcePlayerID');
  });

  it('should reveal the source only for identified or killed results and skip an undetected operation', async () => {
    const results = ['Detected', 'KilledNotIdentified', 'Identified', 'Killed', 'Undetected'];
    for (const [index, spyResult] of results.entries()) {
      await espionageOperation(db, 300 + index, 10, { SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: spyResult });
    }
    await playerTurn(db, 320, 11, 0);

    const result = await queryNewspaperEvidence(db, newspaperRequest());
    const reported = (id: number) => result.events.find(row => row.source.id === id);

    expect(reported(300)?.values).not.toHaveProperty('SourcePlayerID');
    expect(reported(301)?.values).not.toHaveProperty('SourcePlayerID');
    expect(reported(302)?.values).toMatchObject({ SourcePlayerID: 1, SpyResult: 'Identified' });
    expect(reported(303)?.values).toMatchObject({ SourcePlayerID: 1, SpyResult: 'Killed' });
    expect(reported(304)).toBeUndefined();
  });

  it('should cite a same-turn marker after the operation and ignore one recorded before it', async () => {
    await espionageOperation(db, 300, 10, { SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 'Detected' });
    await playerTurn(db, 310, 10, 0);

    const result = await queryNewspaperEvidence(db, { ...newspaperRequest(), previousCheckTurn: 9, cutoffTurn: 10 });
    const reported = result.events.find(row => row.source.id === 300)!;

    expect(reported).not.toHaveProperty('reportTurn');
    expect(reported.relatedSources).toMatchObject([{ table: 'GameEvents', id: 310, turn: 10 }]);
    const nextWindow = await queryNewspaperEvidence(db, newspaperRequest());
    expect(nextWindow.events.some(row => row.source.id === 300)).toBe(false);

    // A marker recorded before the operation does not count; the next turn's marker dates the report.
    await db.updateTable('GameEvents').set({ ID: 290 }).where('ID', '=', 310).execute();
    await playerTurn(db, 320, 11, 0);
    const later = (await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 300)!;
    expect(later.reportTurn).toBe(11);
    expect(later.relatedSources).toMatchObject([{ table: 'GameEvents', id: 320, turn: 11 }]);
  });

  it('should require a same or next turn marker for the exact defender', async () => {
    await espionageOperation(db, 300, 10, { SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 'Detected' });
    await playerTurn(db, 310, 10, 1);
    await playerTurn(db, 320, 12, 0);

    expect((await queryNewspaperEvidence(db, { ...newspaperRequest(), cutoffTurn: 12 })).events
      .some(row => row.source.id === 300)).toBe(false);
  });

  it.each([
    ['a defender report dated after the window', { SourcePlayerID: 1, TargetPlayerID: 0 }, 9,
      { previousCheckTurn: 10, cutoffTurn: 10, historyFromTurn: 9 }, { source: { turn: 9 }, reportTurn: 10 }],
    ['a source operation on the window bound', {}, 10, { historyFromTurn: 9 }, { source: { turn: 10 } }],
  ])('should keep %s out of the events and include it in history', async (_label, parties, turn, window, expected) => {
    await espionageOperation(db, 300, turn, { ...parties, SpyResult: 'Detected' });
    await playerTurn(db, 320, 10, 0);

    const result = await queryNewspaperEvidence(db, { ...newspaperRequest(), ...window });

    expect(result.events.some(row => row.source.id === 300)).toBe(false);
    expect(result.history?.events.find(row => row.source.id === 300)).toMatchObject(expected);
  });

  it.each([
    ['a capture of the operation plot before the marker', [
      ['CityCaptureComplete', 310, 11, { OldOwnerID: 0, NewOwnerID: 1, CityX: 2, CityY: 3 }]], false],
    ['a flip that took the city from the defender', [
      ['CityFlipped', 310, 11, { CityID: 42, OldOwnerID: 0, NewOwnerID: 1, City: { Name: 'Port' } }]], false],
    ['losses at another plot, before the operation or after the marker', [
      ['CityCaptureComplete', 290, 10, { OldOwnerID: 2, NewOwnerID: 0, CityX: 2, CityY: 3 }],
      ['CityRazed', 310, 11, { PlayerID: 1, CityX: 8, CityY: 9 }],
      ['CityCaptureComplete', 330, 11, { OldOwnerID: 0, NewOwnerID: 1, CityX: 2, CityY: 3 }]], true],
    ['flips of another owner or another city', [
      ['CityFlipped', 310, 11, { CityID: 42, OldOwnerID: 1, NewOwnerID: 2 }],
      ['CityFlipped', 311, 11, { CityID: 99, OldOwnerID: 0, NewOwnerID: 2, City: { Name: 'Other port' } }]], true],
  ] as const)('should decide the defender report after %s', async (_label, losses, kept) => {
    await espionageOperation(db, 300, 10, { SourcePlayerID: 1, TargetPlayerID: 0, SpyResult: 'Detected' });
    await playerTurn(db, 320, 11, 0);
    for (const [type, id, turn, payload] of losses) await event(db, id, turn, type, payload);

    const reported = (await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 300);
    if (kept) expect(reported).toMatchObject({ reportTurn: 11 });
    else expect(reported).toBeUndefined();
  });
});
