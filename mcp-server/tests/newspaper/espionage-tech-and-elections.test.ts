import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../src/knowledge/schema/base.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, espionageOperation, event, newspaperRequest, playerTurn, seedEvidence } from './fixtures.js';

let db: Kysely<KnowledgeDatabase>;
beforeEach(async () => { db = await createEvidenceDatabase(); await seedEvidence(db); });
afterEach(async () => { await db.destroy(); });

/** Record one research gain event. */
async function techGain(id: number, turn: number, teamID: number, tech: unknown, change = 1) {
  await event(db, id, turn, 'TeamTechResearched', { TeamID: teamID, TechID: tech, ChangeAmount: change });
}

/** Record one election result row. */
async function election(id: number, turn: number, type: 'ElectionResultSuccess' | 'ElectionResultFailure',
  values: Record<string, unknown>, level = 1) {
  await event(db, id, turn, type, values, level);
}

describe('likely stolen technology', () => {
  it('should use the recorded technology and amount before considering nearby gains', async () => {
    await espionageOperation(db, 300, 11, { SpyResult: 'Identified', TechID: 'Writing', AmountStolen: 48 });
    await techGain(305, 11, 0, 'Civil Service');
    await playerTurn(db, 310, 11, 1);
    const report = (await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 300);
    expect(report?.values).toMatchObject({ Tech: 'Writing', AmountStolen: 48 });
    expect(report?.relatedSources).toBeUndefined();
    const defender = (await queryNewspaperEvidence(db, newspaperRequest({ receiverPlayerID: 1 }))).events.find(row => row.source.id === 300);
    expect(defender?.values.Perspective).toBe('target');
    expect(defender?.values).not.toHaveProperty('Tech');
    expect(defender?.values).not.toHaveProperty('AmountStolen');
  });

  it.each(['Undetected', 'Killed'])('should attach a uniquely matched named gain to a %s result and cite both rows', async spyResult => {
    await espionageOperation(db, 300, 11, { SpyResult: spyResult });
    await techGain(305, 11, 0, 'Civil Service');

    const reported = (await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 300)!;

    expect(reported.values.Tech).toBe('Civil Service');
    expect(reported.relatedSources).toMatchObject([{ table: 'GameEvents', id: 305, turn: 11 }]);
  });

  it('should leave the outcome alone without a matching gain, name or positive change', async () => {
    await espionageOperation(db, 300, 11, { SpyResult: 'Undetected' });
    await techGain(305, 11, 0, 'None');
    await techGain(306, 11, 0, '');
    await techGain(307, 11, 0, 'Writing', 0);
    await techGain(308, 11, 0, 'Writing', -1);

    expect((await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 300)?.values)
      .not.toHaveProperty('Tech');
  });

  it('should not attach a gain by another team than the spy owner\'s', async () => {
    await espionageOperation(db, 300, 11, { SpyResult: 'Undetected' });
    await techGain(305, 11, 1, 'Civil Service');

    expect((await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 300)?.values)
      .not.toHaveProperty('Tech');
  });

  it.each([
    ['two operations, including an unprojected teammate operation', async () => {
      await espionageOperation(db, 303, 11, { SourcePlayerID: 2, TargetPlayerID: 1, SpyResult: 'Undetected' });
    }],
    ['two gains', async () => { await techGain(306, 11, 0, 'Theology'); }],
  ])('should withhold a gain when the match is ambiguous between %s', async (_label, addRival) => {
    await db.updateTable('PlayerInformations').set({ TeamID: 0 }).where('Key', '=', 2).execute();
    await espionageOperation(db, 300, 11, { SpyResult: 'Undetected' });
    await techGain(305, 11, 0, 'Civil Service');
    await addRival();

    const result = await queryNewspaperEvidence(db, newspaperRequest());

    expect(result.events.some(row => row.source.id === 303)).toBe(false);
    expect(result.events.find(row => row.source.id === 300)?.values).not.toHaveProperty('Tech');
  });
});

describe('private election evidence', () => {
  it.each([
    ['a city-state', { Owner: 'City-State Manila', City: 'Manila', CityID: 9 }, { CityState: 'Manila' }],
    ['another civilization', { Owner: 'Civ1', City: 'Port' }, {}],
  ])('should report success only to the affected player, naming the owner only when it is %s', async (_label, City, named) => {
    await election(400, 11, 'ElectionResultSuccess', { PlayerID: 0, SpyID: 4, Value: 12, CityX: 5, CityY: 6, City }, 0);

    const reported = (await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 400)!;

    expect(reported).toMatchObject({ type: 'ElectionResultSuccess' });
    expect(reported.values).toEqual({ PlayerID: 0, InfluenceChange: 12, CityX: 5, CityY: 6, ...named });
  });

  it('should convert a failed election loss and normalize the capital plot', async () => {
    await election(400, 11, 'ElectionResultFailure', {
      PlayerID: 0, SpyID: 4, DiminishAmount: 150, CapitalX: 7, CapitalY: 8,
      Capital: { Owner: 'City-State Manila', City: 'A relocated capital' }
    }, 2);

    const reported = (await queryNewspaperEvidence(db, newspaperRequest())).events.find(row => row.source.id === 400)!;

    expect(reported.values).toEqual({
      PlayerID: 0, InfluenceChange: -1.5, CityState: 'Manila', CityX: 7, CityY: 8
    });
  });

  it('should skip a failed election without an assigned spy and a success for another player', async () => {
    await election(400, 11, 'ElectionResultFailure', {
      PlayerID: 0, SpyID: -1, DiminishAmount: 150, CapitalX: 7, CapitalY: 8
    });
    await election(401, 11, 'ElectionResultSuccess', {
      PlayerID: 1, SpyID: 4, Value: 12, CityX: 5, CityY: 6
    }, 2);

    const result = await queryNewspaperEvidence(db, newspaperRequest());

    expect(result.events.some(row => row.source.id === 400 || row.source.id === 401)).toBe(false);
  });
});
