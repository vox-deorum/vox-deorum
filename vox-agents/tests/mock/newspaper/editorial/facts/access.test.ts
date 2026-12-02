import { describe, expect, it } from 'vitest';
import type {
  NewspaperAccess, NewspaperEvent, NewspaperEvidence, NewspaperSnapshot,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { EditorialAccessScores } from '../../../../../src/newspaper/editorial/config/constants.js';
import { accessScore, anonymousName } from '../../../../../src/newspaper/editorial/facts/access.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { reference } from '../../../../../src/newspaper/editorial/facts/model.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';

/** A controlled score table with a distinct value for every fixed source. */
const scores: EditorialAccessScores = {
  party: 0, public: 1, met: -10, embassy: -5, friendship: 2, researchAgreement: 3, defensivePact: 5,
  diplomatPoints: 100, diplomatMax: 6, unrevealed: -9, revealed: -3, tradeRoute: 4, sight: 7,
  spy: 3, spyPoints: 200, spyMax: 7, unmet: 0,
};

/** Record a visible snapshot with an access grade. */
function snapshot(table: 'PlayerSummaries' | 'CityInformations', id: number, access: NewspaperAccess,
  values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return { subjectID: id, source: { table, id: id + 50, turn: 10, createdAt: 100 }, access, values };
}

/** Record an admitted event with an access grade. */
function event(id: number, type: string, access: NewspaperEvent['access'], values: NewspaperEvent['values']): NewspaperEvent {
  return { source: { table: 'GameEvents', id, turn: 9, createdAt: 95 }, type, access, values };
}

/** Build cutoff facts for one receiver and the supplied rows. */
function facts(players: NewspaperSnapshot[], cities: NewspaperSnapshot[], events: NewspaperEvent[]) {
  const evidence: NewspaperEvidence = {
    request: { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10, historyFromTurn: 0 },
    players, cities, events, comparisons: { players: [], cities: [] },
    history: { fromTurn: 0, baseline: { players: [], cities: [] }, snapshots: { players, cities }, gaps: [], events },
  };
  return buildNewspaperFacts(evidence, {
    playerIdentities: { 0: { name: 'France', major: true }, 1: { name: 'Rome', major: true } },
  }, { accessScores: scores });
}

describe('newspaper access facts', () => {
  it('should score each source from the table, with network points for diplomats and spies', () => {
    expect(accessScore({ level: 'rumor', source: 'met' }, scores)).toBe(scores.met);
    expect(accessScore({ level: 'coarse', source: 'revealed' }, scores)).toBe(scores.revealed);
    expect(accessScore({ level: 'coarse', source: 'diplomat', points: 250 }, scores)).toBe(3);
    expect(accessScore({ level: 'exact', source: 'diplomat', points: 5000 }, scores)).toBe(scores.diplomatMax);
    expect(accessScore({ level: 'exact', source: 'spy' }, scores)).toBe(scores.spy);
    expect(accessScore({ level: 'exact', source: 'spy', points: 600 }, scores)).toBe(scores.spy + 3);
    expect(accessScore({ level: 'exact', source: 'spy', points: 9000 }, scores)).toBe(scores.spy + scores.spyMax);
    expect(accessScore({ level: 'rumor', source: 'unmet' }, scores)).toBe(scores.unmet);
  });

  it('should expose the grade of players, cities and events to rules, nesting an event’s city and terms', async () => {
    const own = snapshot('PlayerSummaries', 0, { level: 'exact', source: 'party' });
    const rome = snapshot('PlayerSummaries', 1, { level: 'coarse', source: 'diplomat', points: 250 });
    const port = snapshot('CityInformations', 7, { level: 'exact', source: 'spy', points: 600 }, { OwnerID: 1, Name: 'Ostia', X: 1, Y: 1 });
    const deal = event(90, 'DealMade', {
      level: 'coarse', source: 'diplomat', points: 250,
      city: { level: 'coarse', source: 'revealed' }, terms: { level: 'rumor', source: 'met' },
    }, { FromPlayerID: 1, ToPlayerID: 1 });
    const model = facts([own, rome], [port], [deal]);
    const runner = await compileEditorialExpressions([
      'player.access.level', 'player.access.source', 'player.access.score',
      'city.access.score', 'event.access.terms.level', 'event.access.terms.score', 'event.access.city.source',
      "self.access.source",
    ].map((source, index) => ({ rule: 'access', field: `values.v${index}`, source })));
    const [[values]] = await runner.evaluate({ facts: model, groups: [{
      expressions: [0, 1, 2, 3, 4, 5, 6, 7],
      subjects: [{ player: reference('player', 1), city: reference('city', 7), event: reference('event', 90) }],
    }] });
    expect(values.map(result => 'value' in result ? result.value : result)).toEqual([
      'coarse', 'diplomat', 3, scores.spy + 3, 'rumor', scores.met, 'revealed', 'party',
    ]);
  });

  it('should tell rules whether our diplomat at a court reads its treaties exactly', () => {
    /** Read the terms level a player's diplomat grade gives. */
    const terms = (points: number) => {
      const rome = snapshot('PlayerSummaries', 1, { level: 'exact', source: 'diplomat', points });
      const access = facts([rome], [], []).players[1].current!.access!.value as Record<string, { value: unknown }>;
      return (access.terms?.value as Record<string, { value: unknown }> | undefined)?.level.value;
    };
    expect(terms(5000)).toBe('exact');
    expect(terms(250)).toBe('coarse');
    const met = snapshot('PlayerSummaries', 1, { level: 'rumor', source: 'met' });
    expect(facts([met], [], []).players[1].current!.access!.value).not.toHaveProperty('terms');
  });

  it('should leave the score out when the catalogue has no access table', () => {
    const rome = snapshot('PlayerSummaries', 1, { level: 'rumor', source: 'met' });
    const evidence: NewspaperEvidence = {
      request: { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 },
      players: [rome], cities: [], events: [], comparisons: { players: [], cities: [] },
    };
    const access = buildNewspaperFacts(evidence).players[1].current!.access!.value as Record<string, unknown>;
    expect(access).toHaveProperty('level');
    expect(access).not.toHaveProperty('score');
  });

  it('should never resolve an anonymous teaser subject to a name', async () => {
    const own = snapshot('PlayerSummaries', 0, { level: 'exact', source: 'party' });
    const rome = snapshot('PlayerSummaries', 1, { level: 'rumor', source: 'met' });
    const wonder = event(91, 'CityConstructed', { level: 'rumor', source: 'unmet' },
      { OwnerID: { anonymous: true }, Building: 'Great Library' });
    const runner = await compileEditorialExpressions([
      'event.player.name', 'nameOf(event.player)', "event.player.get('name') ?? 'none'", 'event.access.score',
      "players.filter(p => p.get('name')).map(p => p.name).join()",
    ].map((source, index) => ({ rule: 'anonymous', field: `values.v${index}`, source })));
    const model = facts([own, rome], [], [wonder]);
    const [[[name, generic, optional, score, names]]] = await runner.evaluate({ facts: model, groups: [{
      expressions: [0, 1, 2, 3, 4], subjects: [{ event: reference('event', 91) }],
    }] });
    expect(name).toMatchObject({ error: { hidden: 'event.player.name' } });
    expect(generic).toMatchObject({ value: anonymousName });
    expect(optional).toMatchObject({ value: 'none' });
    expect(score).toMatchObject({ value: scores.unmet });
    // Only the civilizations the receiver met can be named anywhere in the model.
    expect(names).toMatchObject({ value: 'France,Rome' });
  });
});
