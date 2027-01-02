import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { newspaperEvidenceSchema } from '../../src/newspaper/contracts/evidence.js';
import { queryNewspaperEvidence } from '../../src/newspaper/evidence/queries.js';
import {
  city, createEvidenceDatabase, insertPlayer, newspaperRequest, openEvidenceRecording, summary
} from './fixtures.js';

it('keeps city and award readings private across publication bounds and read-only replay', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'owner-readings-'));
  const file = join(directory, 'game.sqlite');
  const live = await createEvidenceDatabase(file);
  try {
    await insertPlayer(live, 0, 'Civ0');
    await insertPlayer(live, 1, 'Civ1', { teamID: 0 });
    await insertPlayer(live, 2, 'Civ2');
    for (const turn of [10, 11, 12]) {
      const access = { Player0: 2, Player1: 2, Player2: 1, CheckpointEventID: turn * 100 };
      await city(live, turn, turn, {
        ...access, Owner: 'Civ0', MajorOwnerID: 0, Name: 'York',
        CapitalLink: turn === 11 ? 'Disconnected' : 'Connected', FullBlockade: turn === 11 ? 0 : 1
      });
      await summary(live, turn, 0, turn, 2, {
        ...access, Monopolies: { Iron: {
          Status: turn === 11 ? 'Strategic' : 'Global', ControlledCopies: 6, TotalCopies: 10
        } }
      });
    }
    const replay = openEvidenceRecording(file);
    try {
      for (const receiverPlayerID of [0, 1, 2]) {
        const request = newspaperRequest({ receiverPlayerID, historyFromTurn: 10,
          comparisonRange: { fromTurn: 10, toTurn: 10 } });
        const evidence = newspaperEvidenceSchema.parse(await queryNewspaperEvidence(live, request));
        expect(newspaperEvidenceSchema.parse(await queryNewspaperEvidence(replay, request))).toEqual(evidence);
        const rows = [...evidence.history!.baseline.cities, ...evidence.comparisons.cities,
          ...evidence.history!.snapshots.cities, ...evidence.cities];
        expect(rows.map(row => row.source.turn)).toEqual([10, 10, 11, 11]);
        if (receiverPlayerID === 0) {
          expect(rows.map(row => row.values.FullBlockade)).toEqual([true, true, false, false]);
          expect(rows.map(row => row.values.CapitalLink)).toEqual(['Connected', 'Connected', 'Disconnected', 'Disconnected']);
          expect(evidence.monopolies?.map(row => row.readings.Iron.Status)).toEqual(['Global', 'Strategic']);
        } else {
          expect(evidence.monopolies).toBeUndefined();
          expect(JSON.stringify(evidence)).not.toMatch(/CapitalLink|FullBlockade|Monopolies/);
        }
      }
    } finally {
      await replay.destroy();
    }
    await live.updateTable('CityInformations').set({ CheckpointEventID: null }).execute();
    const detached = await queryNewspaperEvidence(live, newspaperRequest());
    expect(detached.cities[0].values).not.toHaveProperty('FullBlockade');
    expect(detached.cities[0].values).not.toHaveProperty('CapitalLink');
  } finally {
    await live.destroy();
    rmSync(directory, { recursive: true });
  }
});
