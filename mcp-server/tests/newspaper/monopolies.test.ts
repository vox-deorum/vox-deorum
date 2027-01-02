import { sql } from 'kysely';
import { expect, it } from 'vitest';
import { newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import { createEvidenceDatabase, seedEvidence, summary } from './fixtures.js';

it('reads only final linked owner checkpoints with full access and tolerates old recordings', async () => {
  const db = await createEvidenceDatabase();
  try {
    await seedEvidence(db);
    const request = { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 13 };
    const Monopolies = { Silk: { Status: 'NoMonopoly', ControlledCopies: 5, TotalCopies: 10, OneCopyTarget: 'Global' } };
    await summary(db, 11, 0, 8, 2, { CheckpointEventID: 8000001, Monopolies });
    await summary(db, 12, 0, 11, 2, { CheckpointEventID: 11000001, Monopolies });
    await summary(db, 13, 0, 11, 2, { CheckpointEventID: 11000002, Monopolies });
    await summary(db, 14, 0, 11, 2, { CheckpointEventID: null, Monopolies });
    await summary(db, 15, 0, 12, 1, { CheckpointEventID: 12000001, Monopolies });
    await summary(db, 16, 1, 13, 2, { CheckpointEventID: 13000001, Monopolies });
    const result = newspaperEvidenceSchema.parse(await queryNewspaperEvidence(db, request));
    expect(result.monopolies?.map(row => row.source.id)).toEqual([11, 13]);
    expect(result.monopolies?.[1]?.readings).toEqual(Monopolies);
    expect(JSON.stringify(result.players)).not.toContain('OneCopyTarget');
    await db.schema.alterTable('PlayerSummaries').dropColumn('Monopolies').execute();
    await sql`pragma query_only = on`.execute(db);
    expect((await queryNewspaperEvidence(db, request)).monopolies).toBeUndefined();
  } finally {
    await db.destroy();
  }
});
