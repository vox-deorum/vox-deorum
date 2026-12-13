/** Evidence builders and the expression compiler shared by the fact runtime tests. */
import type { NewspaperEvent, NewspaperEvidence, NewspaperSnapshot } from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import {
  compileEditorialExpressions, type EditorialShortcutDefinitions,
} from '../../src/newspaper/editorial/shared/expressions.js';

/** Make one readable final city observation for its turn. */
export function city(id: number, turn: number, sourceID: number, fields: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return {
    subjectID: id,
    source: { table: 'CityInformations', id: sourceID, turn, createdAt: turn * 10 + 2 },
    values: { X: 0, Y: 0, OwnerID: 0, Population: 3, FoodPerTurn: -2, ...fields },
  };
}

/** Make a known major with a readable city-owning identity. */
export function player(id: number): NewspaperSnapshot {
  return {
    subjectID: id,
    source: { table: 'PlayerSummaries', id: id + 100, turn: 1, createdAt: 10 },
    values: { Population: 12 },
  };
}

/** Supply a permitted located event that can appear in different reporting windows. */
export function event(id: number, turn: number, x = 0, y = 0): NewspaperEvent {
  return {
    source: { table: 'GameEvents', id, turn, createdAt: turn * 10 + 1 },
    type: 'GreatPersonExpended',
    values: { PlayerID: 0, PlotX: x, PlotY: y },
  };
}

export const own = player(0);
export const foreign = player(1);
export const identity = { playerIdentities: { 0: { major: true, name: 'Rome' }, 1: { major: true, name: 'Carthage' } } };

/** Start an evidence window with visible players and no city assumptions. */
export function evidence(cities: NewspaperSnapshot[], events: NewspaperEvent[] = []): NewspaperEvidence & {
  history: NonNullable<NewspaperEvidence['history']>;
} {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: 18, cutoffTurn: 20, historyFromTurn: 10 },
    players: [own, foreign],
    cities,
    comparisons: { players: [], cities: [] },
    events: events.filter(item => item.source.turn > 18),
    history: {
      fromTurn: 10,
      baseline: { players: [own, foreign], cities: [] },
      snapshots: { players: [], cities: [] },
      gaps: [],
      events,
    },
  };
}

/** Compile controlled rules in the production expression runner. */
export function compile(sources: string[], shortcuts?: EditorialShortcutDefinitions, stakes?: EditorialShortcutDefinitions) {
  return compileEditorialExpressions(sources.map((source, index) => ({
    rule: 'fact-runtime', field: `when[${index}]`, source,
  })), { shortcuts, stakes });
}
