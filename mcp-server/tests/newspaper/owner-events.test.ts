/** Capital link, blockade and monopoly changes are evidence for their owner's paper alone. */
import { describe, expect, it } from 'vitest';
import { newspaperEvidenceSchema, type NewspaperEvidence } from '../../src/newspaper/contracts/evidence.js';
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

  it('attaches the tier held before each change, from before the window and within one turn', async () => {
    const db = await createEvidenceDatabase();
    try {
      await seedEvidence(db);
      await summary(db, 8, 1, 5, 2);
      /** Record one monopoly change with the access its owner got. */
      const change = (id: number, turn: number, PlayerID: number, ResourceType: string, Status: string, level = 2) =>
        event(db, id, turn, 'ResourceMonopolyChanged',
          { PlayerID, ResourceType, Status, ControlledCopies: 1, TotalCopies: 40 }, level);
      await change(201, 5, 0, 'Iron', 'Strategic');
      await change(202, 6, 0, 'Iron', 'Global');
      // Neither a change recorded without access nor another player's change is our earlier tier
      await change(203, 7, 0, 'Iron', 'NoMonopoly', 0);
      await change(204, 8, 1, 'Iron', 'NoMonopoly');
      await change(205, 11, 0, 'Iron', 'Strategic');
      await change(206, 11, 0, 'Wine', 'Global');
      await change(207, 11, 0, 'Iron', 'NoMonopoly');
      await change(208, 11, 1, 'Iron', 'Global');
      await db.updateTable('GameEvents').set({ Player1: 2 } as any).where('ID', 'in', [204, 208]).execute();
      // Player 1 sees its own national readings, as the recorder grants
      await db.updateTable('PlayerSummaries').set({ Player1: 2 } as any).where('Key', '=', 1).execute();

      const request = { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 11 };
      const earlier = (events: NewspaperEvidence['events']) =>
        events.filter(item => item.type === 'ResourceMonopolyChanged')
          .map(item => [item.source.id, item.previousStatus?.status, item.previousStatus?.source.id]);
      const evidence = newspaperEvidenceSchema.parse(await queryNewspaperEvidence(db, request));
      expect(earlier(evidence.events)).toEqual([[205, 'Global', 202], [206, undefined, undefined], [207, 'Strategic', 205]]);
      const first = evidence.events.find(item => item.source.id === 205)!;
      expect(first.previousStatus!.source).toEqual({ table: 'GameEvents', id: 202, turn: 6, createdAt: 2006 });
      // The earlier tier is context on the change, never a field of it or an event of its own
      expect(Object.keys(first.values)).toEqual(['PlayerID', 'Resource', 'Status', 'ControlledCopies', 'TotalCopies']);

      // A longer history reads the predecessor before its own start
      const history = await queryNewspaperEvidence(db, { ...request, historyFromTurn: 5 });
      expect(earlier(history.history!.events).slice(0, 3))
        .toEqual([[202, 'Strategic', 201], [205, 'Global', 202], [206, undefined, undefined]]);

      // The other player reads only their own changes and their own earlier tier
      const other = await queryNewspaperEvidence(db, { ...request, receiverPlayerID: 1 });
      expect(earlier(other.events)).toEqual([[208, 'NoMonopoly', 204]]);
    } finally {
      await db.destroy();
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
