/** Capital link, blockade and monopoly changes are evidence for their owner's paper alone. */
import { describe, expect, it } from 'vitest';
import { projectNewspaperEvent } from '../../src/newspaper/evidence/projection.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import {
  createEvidenceDatabase, event, eventRow as row, projectionContext as context, seedEvidence, summary
} from './fixtures.js';

/** The recorded city, as the visibility processor adds it. */
const atCity = { CityID: 524295, CityX: 34, CityY: 12, City: { Name: 'York', Population: 11 } };

/** One change of each type for a player, with the values the owner's paper should read. */
function changes(PlayerID: number) {
  const city = { PlayerID, CityID: 524295, CityX: 34, CityY: 12 };
  return [
    ['CityCapitalConnectionChanged', { PlayerID, ...atCity, OldLink: 'Industrial', NewLink: 'Disconnected' },
      { ...city, OldLink: 'Industrial', NewLink: 'Disconnected', City: { Name: 'York' } }],
    ['CityBlockadeChanged', { PlayerID, ...atCity, Status: false },
      { ...city, Status: false, City: { Name: 'York' } }],
    ['ResourceMonopolyChanged',
      { PlayerID, ResourceType: 'Iron', Status: 'NoMonopoly', ControlledCopies: 0, TotalCopies: 40 },
      { PlayerID, Resource: 'Iron', Status: 'NoMonopoly', ControlledCopies: 0, TotalCopies: 40 }]
  ] as const;
}

describe('owner-only change events', () => {
  it('gives the owner the recorded values, keeping false and zero', () => {
    for (const [type, payload, values] of changes(0)) {
      expect(projectNewspaperEvent(row(type, payload, 2), context())?.values, type).toEqual(values);
    }
  });

  it('withholds them from everyone else, whatever access or contact they have', () => {
    const teammates = context();
    teammates.players[1].TeamID = 0;
    for (const [type, payload] of changes(1)) {
      // A met civilization, and a teammate, with access the processor never grants them
      expect(projectNewspaperEvent(row(type, payload, 2), context()), type).toBeUndefined();
      expect(projectNewspaperEvent(row(type, payload, 2), teammates), type).toBeUndefined();
    }
    // The owner without recorded access, as when the visibility processor is missing
    for (const [type, payload] of changes(0)) {
      expect(projectNewspaperEvent(row(type, payload, 0), context()), type).toBeUndefined();
    }
  });

  it('applies the same rule to the window and history up to the cutoff', async () => {
    const db = await createEvidenceDatabase();
    try {
      await seedEvidence(db);
      await summary(db, 8, 1, 5, 2);
      let id = 200;
      for (const turn of [9, 11]) {
        for (const [type, payload] of changes(0)) await event(db, ++id, turn, type, payload, 2);
        for (const [type, payload] of changes(1)) await event(db, ++id, turn, type, payload, 2);
      }
      const evidence = await queryNewspaperEvidence(db,
        { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 11, historyFromTurn: 8 });
      const ids = (events: readonly { type: string; source: { id: number } }[]) =>
        events.filter(item => changes(0).some(([type]) => type === item.type)).map(item => item.source.id);
      expect(ids(evidence.events)).toEqual([207, 208, 209]);
      expect(ids(evidence.history!.events)).toEqual([201, 202, 203, 207, 208, 209]);
    } finally {
      await db.destroy();
    }
  });
});
