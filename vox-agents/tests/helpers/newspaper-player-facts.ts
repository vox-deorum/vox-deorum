/** Dated player observations and fact-build contexts shared by the player fact tests. */
import type {
  NewspaperDiplomacySnapshot, NewspaperEvent, NewspaperEvidence, NewspaperSnapshot
} from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { distanceContext } from '../../src/newspaper/editorial/facts/distance.js';
import type { FactBuildContext } from '../../src/newspaper/editorial/facts/model.js';
import { buildTimeline, observedAt, rowsAt } from '../../src/newspaper/editorial/facts/timeline.js';

/** Record a readable national or city observation with its own provenance. */
export function snapshot(subjectID: number, id: number, turn: number, values: NewspaperSnapshot['values'],
  table: NewspaperSnapshot['source']['table'] = 'PlayerSummaries'): NewspaperSnapshot {
  return { subjectID, source: { table, id, turn, createdAt: turn }, values };
}

/** Record a public diplomatic observation alongside its national row. */
export function diplomatic(row: NewspaperSnapshot, isMajor: boolean, relationships: NewspaperDiplomacySnapshot['relationships'],
  majorAllyPlayerID?: number | null): NewspaperDiplomacySnapshot {
  return { source: row.source, subjectID: row.subjectID, teamID: row.subjectID + 4, isMajor, relationships, majorAllyPlayerID };
}

/** Record an already permitted event from the evidence query. */
export function event(id: number, turn: number, type: string, values: NewspaperEvent['values']): NewspaperEvent {
  return { source: { table: 'GameEvents', id, turn, createdAt: turn }, type, values };
}

export const own = snapshot(0, 10, 2, { Score: 100, SciencePerTurn: 17, FoundedReligion: null, Technologies: 13 });
export const rival = snapshot(1, 11, 3, { Technologies: 12 });
export const minor = snapshot(22, 12, 5, { Population: 4, Resources: { Silver: 2 }, Technologies: 100 });
export const latestRival = snapshot(1, 13, 6, {
  Technologies: 15,
  Relationships: { Egypt: ['War (Our Score: 42%; Our War Weariness: 10%)'] },
});
export const ownCity = snapshot(100, 20, 3, { OwnerID: 0, X: 1, Y: 2, IsCapital: 1 }, 'CityInformations');
export const rivalCity = snapshot(200, 21, 4, { OwnerID: 1, X: 4, Y: 2, IsCapital: true }, 'CityInformations');
export const disputedCity = snapshot(201, 22, 5, { X: 2, Y: 2, IsCapital: true }, 'CityInformations');
export const namesRivalTeam = event(100, 6, 'TeamSetEra', { TeamID: 5 });
export const namesMinorBeforeContact = event(101, 4, 'SetAlly', { MinorPlayerID: 22, NewAllyPlayerID: 0 });
export const namesMinorAfterContact = event(102, 5, 'SetAlly', { MinorPlayerID: 22, NewAllyPlayerID: 0 });

/** Make dated cutoff and historical player contexts from permitted rows only. */
export function context(turn: number, changes: Partial<NewspaperEvidence> = {}): FactBuildContext {
  const evidence: NewspaperEvidence = {
    request: { receiverPlayerID: 0, previousCheckTurn: 4, cutoffTurn: 6, historyFromTurn: 1 },
    players: [own, latestRival, minor],
    cities: [ownCity, rivalCity, disputedCity],
    events: [namesMinorAfterContact, namesRivalTeam],
    comparisons: { players: [], cities: [] },
    history: {
      fromTurn: 1,
      baseline: { players: [], cities: [] },
      snapshots: { players: [own, rival, minor, latestRival], cities: [ownCity, rivalCity, disputedCity] },
      gaps: [],
      events: [namesMinorBeforeContact, namesMinorAfterContact, namesRivalTeam],
    },
    diplomacy: {
      fromTurn: 2,
      baseline: [],
      history: [
        diplomatic(own, true, []),
        diplomatic(rival, true, [{ targetPlayerID: 0, targetTeamID: 4, state: 'war', warScore: 42, master: 'voluntary' }]),
        diplomatic(minor, false, [{ targetPlayerID: 0, targetTeamID: 4, state: 'peace', ally: true }], 0),
        diplomatic(latestRival, true, [{ targetPlayerID: 0, targetTeamID: 4, state: 'peace', defensivePact: true }]),
      ],
      gaps: [],
    },
    ...changes,
  };
  const events = evidence.history?.events ?? [];
  const playerTimeline = buildTimeline(evidence, 'players', events);
  const cityTimeline = buildTimeline(evidence, 'cities', events);
  const players = rowsAt(playerTimeline, turn);
  const cities = rowsAt(cityTimeline, turn);
  return {
    evidence, turn, receiverId: 0, players, cities, events: events.filter(record => record.source.turn <= turn),
    ideologies: ['Order', 'Freedom', 'Autocracy'],
    metadata: { playerIdentities: {
      0: { name: 'Egypt', leader: 'Ramesses', major: true, human: true, teamId: 4 },
      1: { name: 'The Netherlands', leader: 'William', major: true, human: false, teamId: 5 },
      22: { name: 'Geneva', leader: 'Geneva', major: false, human: false, teamId: 26 },
      23: { name: 'Unmet City-State', major: false, teamId: 27 },
    } },
    firstCityTurn: () => undefined,
    cityHistory: () => [],
    playerAt: (id, at) => observedAt(playerTimeline, id, at),
    ...distanceContext(cities, 0, { x: 0, y: 0 })
  };
}
