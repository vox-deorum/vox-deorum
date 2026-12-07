import { describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';

const access = { level: 'exact', source: 'party' } as const;
const identity = { playerIdentities: {
  0: { name: 'Rome', teamId: 0, major: true }, 1: { name: 'Egypt', teamId: 1, major: true },
  2: { name: 'Greece', teamId: 2, major: true }, 3: { name: 'Persia', teamId: 3, major: true },
} };

/** Make a dated national summary, using the recorder's formatted map keys for active routes. */
function player(id: number, turn: number, partners?: string[]): NewspaperSnapshot {
  return {
    access, subjectID: id, source: { table: 'PlayerSummaries', id: turn * 10 + id, turn, createdAt: turn * 10 + 5 },
    values: partners ? { OutgoingTradeRoutes: {
      Available: 4,
      ...Object.fromEntries(partners.map((name, i) => [`Rome (Rome) => Port ${i} (${name})`, { TurnsLeft: 8 }])),
    } } : {},
  };
}

/** Make a permitted event to check which reported endings support a loss. */
function event(id: number, type: string, values: NewspaperEvent['values']): NewspaperEvent {
  return { access, source: { table: 'GameEvents', id, turn: 20, createdAt: 201 }, type, values };
}

/** Build dated evidence and evaluate the same fact paths that trigger rules use. */
async function read(rows: NewspaperSnapshot[], expressions: string[], events: NewspaperEvent[] = [], windowFromTurn = 17) {
  const others = [player(1, 17, ['Greece']), player(2, 17)];
  const input: NewspaperEvidence = {
    request: { receiverPlayerID: 0, previousCheckTurn: 18, cutoffTurn: 20 },
    comparisons: { players: [], cities: [] }, players: [rows.at(-1)!, ...others], cities: [], events,
    history: {
      fromTurn: 17, baseline: { players: [rows[0], ...others], cities: [] },
      snapshots: { players: rows.slice(1), cities: [] }, gaps: [], events,
    },
  };
  const runner = await compileEditorialExpressions(expressions.map(source => ({ rule: 'trade-facts', field: 'values.fact', source })));
  const [[[...results]]] = await runner.evaluate({
    facts: buildNewspaperFacts(input, identity), groups: [{ subjects: [{}], windowFromTurn, expressions: expressions.map((_, i) => i) }],
  });
  return results;
}

describe('newspaper trade partner facts', () => {
  it('should measure shares, find a new majority and cite the loss of a large partner', async () => {
    const baseline = player(0, 17, ['Egypt', 'Greece', 'Rome']);
    const tied = player(0, 18, ['Egypt', 'Egypt', 'Greece', 'Rome']);
    const dominant = player(0, 19, ['Egypt', 'Egypt', 'Rome']);
    const latest = player(0, 20, ['Greece', 'Rome']);
    const completion = event(101, 'PlayerTradeRouteCompleted', { OriginPlayerID: 0, DestinationPlayerID: 1 });
    const plunder = event(102, 'PlayerPlunderedTradeRoute', { OriginOwnerID: 0, DestinationOwnerID: 1 });
    const incoming = event(103, 'PlayerTradeRouteCompleted', { OriginPlayerID: 1, DestinationPlayerID: 0 });
    const war = event(104, 'DeclareWar', { OriginatingPlayerID: 1, TargetTeamID: 0 });
    const results = await read([baseline, tied, dominant, latest], [
      'game.trade.current.totalRoutes', 'game.trade.current.partners[0].share',
      'game.trade.history.map(s => s.totalRoutes).join(",")', 'game.trade.newDominantPartners.map(s => s.turn).join(",")',
      'game.trade.newDominantPartners[0].share', 'game.trade.lostPartners[0].previousShare',
      'game.trade.lostPartners[0].partner.name',
      'game.trade.lostPartners.map(s => [s.completed, s.plundered, s.warDeclared].join(",")).join(";")',
    ], [completion, plunder, incoming, war]);

    expect(results.map(result => result.value)).toEqual([2, 0.5, '4,3,2', '19', 2 / 3, 2 / 3, 'Egypt', '1,1,true']);
    expect(results[5].sources).toEqual(expect.arrayContaining([dominant.source, latest.source, completion.source, plunder.source, war.source]));
    expect(results[5].sources).not.toContainEqual(incoming.source);
  });

  it('should hide unresolved partners and avoid changes across a missing route map', async () => {
    const results = await read([
      player(0, 17, ['Egypt', 'Egypt']), player(0, 18), player(0, 19, ['Greece', 'Greece']), player(0, 20, ['Persia']),
    ], [
      'game.trade.current.totalRoutes', 'game.trade.current.unresolvedRoutes', 'game.trade.current.partners.length',
      'game.trade.newDominantPartners.length', 'game.trade.lostPartners.length',
    ]);
    expect(results.map(result => result.value)).toEqual([1, 1, 0, 0, 0]);
  });

  it('should date a threshold crossing in its reporting window and require multiple routes', async () => {
    const rows = [player(0, 17, []), player(0, 18, ['Egypt']), player(0, 19, ['Egypt', 'Egypt']), player(0, 20, [])];
    const expressions = ['game.trade.newDominantPartners.map(s => s.turn).join(",")', 'game.trade.lostPartners.map(s => s.share).join(",")'];
    expect((await read(rows, expressions)).map(result => result.value)).toEqual(['19', '0']);
    expect((await read(rows, expressions, [], 19)).map(result => result.value)).toEqual(['', '0']);
  });
});
