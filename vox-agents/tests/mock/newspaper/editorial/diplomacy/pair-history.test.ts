/** Exercise directional war-score history and the reporting period of pair facts. */
import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { diplomacyMemorySchema, type DiplomacyMemory } from '../../../../../src/newspaper/contracts/diplomacy.js';
import { inferWarAndPeace } from '../../../../../src/newspaper/editorial/diplomacy/war-peace.js';
import { context, relationship, snapshot, event, evidence, scores } from '../../../../helpers/newspaper-diplomacy.js';

/** Run the standalone inference with receiver-aware metadata and optional prior pair memory. */
function detect(input: NewspaperEvidence, memory?: DiplomacyMemory, historyTurns?: number) {
  return inferWarAndPeace(input, { ...context, receiverTeamId: input.request.receiverPlayerID + 100 }, memory, historyTurns);
}

describe('war and peace pair history', () => {
  describe('directional score history', () => {
    it('should retain long history, one older anchor, and no duplicate observations across checks', () => {
      const first = detect(scores([[0, 0], [1, 0], [5, 25], [8, 30]]));
      const next = detect(scores([[5, 25], [8, 30], [43, 35]], 8), first.memory);
      expect(next.memory.pairs['0/1'].observations.map(({ turn, warScore }) => [turn, warScore]))
        .toEqual([[1, 0], [5, 25], [8, 30], [43, 35]]);
      expect(first.memory.pairs['0/1'].observations.map(({ turn }) => turn)).toEqual([0, 1, 5, 8]);
    });

    it('should use the fixed receiver perspective and ignore scores past the cutoff', () => {
      const result = detect(evidence([], [
        snapshot(1, 2, [relationship(0, 'war', { warScore: -12 })]),
        snapshot(0, 2, [relationship(1, 'war', { warScore: 15 })]),
        snapshot(0, 4, [relationship(1, 'war', { warScore: 19 })]),
      ], 3, 1));
      expect(result.memory.pairs['0/1'].observations.at(-1)).toMatchObject({ warScore: 15, scoreSource: { id: 200 } });
    });

    it('should keep a settled score in its original direction across serialized memory and hide unsigned scores', () => {
      const opening = detect(evidence([], [snapshot(1, 4, [relationship(0, 'war', { warScore: -62 })]),
        snapshot(0, 5, [relationship(1, 'war', { warScore: 25 })])], 5, 0, 1));
      expect(opening.memory.pairs['0/1'].observations.at(-1)?.warScore).toBeUndefined();
      const resume = diplomacyMemorySchema.parse(JSON.parse(JSON.stringify(opening.memory)));
      const settlement = detect(evidence([event('MakePeace', 1, 8, 0, 1)], [snapshot(1, 8, [relationship(0)])], 8, 5, 1), resume);
      expect(settlement.incidents[0].pair).toMatchObject({ state: 'peace', lastWarScore: { score: -62, source: { id: 401 } } });
      expect(settlement.incidents[0].pair?.warScore).toBeUndefined();
    });

    it('should hide conflicting and unobserved pair state without treating it as peace', () => {
      const input = evidence([], [snapshot(0, 4, [relationship(1, 'war', { warScore: 3 })]),
        snapshot(0, 5, [relationship(1, 'war', { warScore: 5 })]), snapshot(1, 5, [relationship(0)]),
        snapshot(0, 6, [relationship(1, 'war')]), snapshot(0, 7, [])], 7, 0);
      const result = detect(input);
      expect(result.memory.pairs['0/1'].observations.map(({ turn, state, warScore }) => [turn, state, warScore])).toEqual([
        [4, 'war', 3], [5, 'unknown', undefined], [6, 'war', undefined], [7, 'unknown', undefined],
      ]);
      expect(result.incidents.map(incident => incident.turn)).toEqual([4]);
    });

    it('should use a same-turn wartime score only when it precedes the settlement', () => {
      const row = snapshot(0, 8, [relationship(1, 'war', { warScore: 17 })]);
      const peace = event('MakePeace', 1, 8, 0, 1);
      const prior = snapshot(0, 7, [relationship(1, 'war', { warScore: 13 })]);
      row.source.createdAt = peace.source.createdAt - 1;
      expect(detect(evidence([peace], [prior, row], 8, 7)).incidents[0].pair?.lastWarScore).toMatchObject({ score: 17, source: row.source });
      row.source.createdAt = peace.source.createdAt;
      expect(detect(evidence([peace], [prior, row], 8, 7)).incidents[0].pair?.lastWarScore?.score).toBe(13);
    });

    it('should keep native declarations and settlements anchored when same-day reports disagree', () => {
      const war = event('DeclareWar', 1, 5, 0, 1);
      const peace = event('MakePeace', 2, 8, 0, 1);
      const warScore = snapshot(0, 5, [relationship(1, 'war', { warScore: 12 })]);
      const wrongPeace = snapshot(1, 5, [relationship(0)]);
      const wrongWar = snapshot(0, 8, [relationship(1, 'war', { warScore: 19 })]);
      const confirmedPeace = snapshot(1, 8, [relationship(0)]);
      const result = detect(evidence([war, peace], [snapshot(0, 4, [relationship(1)]), warScore, wrongPeace, wrongWar, confirmedPeace], 8, 4));
      expect(result.incidents).toMatchObject([
        { turn: 5, kind: 'war', pair: { state: 'war', since: 5, warScore: 12, scoreSource: warScore.source } },
        { turn: 8, kind: 'peace', pair: { state: 'peace', since: 8, peaceAnchored: true,
          lastWarScore: { score: 12, source: warScore.source } } },
      ]);
      expect(result.memory.pairs['0/1'].state).toBe('peace');
      expect(result.incidents[0].pair?.sources).toEqual([war.source, warScore.source]);
      expect(result.incidents[1].pair?.sources).toEqual([peace.source, confirmedPeace.source]);
    });

    it('should recognize renewed war after ambiguous reports and a serialized check', () => {
      const originalWar = snapshot(0, 1, [relationship(1, 'war', { warScore: 22 })]);
      const settlement = snapshot(0, 2, [relationship(1)]);
      const gap = [snapshot(0, 8, [relationship(1)]), snapshot(1, 8, [relationship(0, 'war')])];
      const renewal = snapshot(0, 9, [relationship(1, 'war')]);
      const peace = detect(evidence([], [originalWar, settlement], 2, 1));
      const skipped = detect(evidence([], gap, 8, 7), peace.memory, 0);
      expect(skipped.incidents).toEqual([]);
      expect(skipped.memory.pairs['0/1'].observations.at(-1)).toMatchObject({ state: 'unknown', since: null, peaceAnchored: false });
      const saved = diplomacyMemorySchema.parse(JSON.parse(JSON.stringify(skipped.memory)));
      const afterGap = detect(evidence([], [renewal], 9, 8), saved, 0);
      const uninterrupted = detect(evidence([], [originalWar, settlement, ...gap, renewal], 9, 8));
      expect(afterGap.incidents).toEqual(uninterrupted.incidents);
      expect(afterGap.incidents[0]).toMatchObject({ turn: 9, resumed: true, observed: true });
      expect(afterGap.incidents[0].role).toBeUndefined();
      expect(afterGap.incidents[0].sources).toContainEqual(settlement.source);
      const native = detect(evidence([event('DeclareWar', 1, 9, 0, 1)], [renewal], 9, 8), saved);
      expect(native.incidents[0]).toMatchObject({ resumed: true, observed: false, role: 'initiator' });
    });

    it('should preserve the fact of a settlement score without claiming continuous peace after a gap', () => {
      const result = detect(evidence([], [snapshot(0, 1, [relationship(1, 'war', { warScore: -24 })]),
        snapshot(0, 2, [relationship(1)]), snapshot(0, 3, []), snapshot(0, 4, [relationship(1)])], 4, 1));
      expect(result.memory.pairs['0/1'].observations.at(-1)).toMatchObject({ state: 'peace', peaceAnchored: false,
        lastWarScore: { score: -24, turn: 1 } });
    });
  });

  describe('reporting period and retained evidence', () => {
    it('should retain the scaled long span, a configured wider window, or the full current period', () => {
      const input = scores(Array.from({ length: 101 }, (_, turn) => [turn, turn % 30]), 99);
      const slow = inferWarAndPeace(input, { ...context, standardTurnsPerGameTurn: 0.5 });
      expect(slow.memory.pairs['0/1'].observations[0].turn).toBe(19);
      const explicit = detect(input, undefined, 55);
      expect(explicit.memory.pairs['0/1'].observations[0].turn).toBe(44);
      input.request.previousCheckTurn = 30;
      const period = detect(input);
      expect(period.memory.pairs['0/1'].observations[0].turn).toBe(29);
    });

    it('should reconstruct old transitions without reporting them and agree with an earlier skipped check', () => {
      const rows = [snapshot(0, 1, [relationship(1)]), snapshot(0, 4, [relationship(1, 'war', { warScore: -14 })]),
        snapshot(0, 7, [relationship(1)]), snapshot(0, 9, [relationship(1, 'war', { warScore: 9 })])];
      const earlierCalls = [event('DeclareWar', 1, 3, 0, 1), event('MakePeace', 2, 6, 0, 1)];
      const laterCall = event('DeclareWar', 3, 9, 0, 1);
      const initial = detect(evidence(earlierCalls, rows.slice(0, 3), 7, 0));
      const replay = evidence([laterCall], rows, 9, 7);
      replay.history = { fromTurn: 0, baseline: { players: [], cities: [] }, snapshots: { players: [], cities: [] },
        gaps: [], events: [...earlierCalls, laterCall] };
      const cold = detect(replay);
      const resumed = detect(replay, diplomacyMemorySchema.parse(JSON.parse(JSON.stringify(initial.memory))));
      expect(initial.incidents[0].resumed).toBe(false);
      expect(cold.incidents).toEqual(resumed.incidents);
      expect(cold.memory).toEqual(resumed.memory);
      expect(cold.incidents).toHaveLength(1);
      expect(cold.incidents[0]).toMatchObject({ turn: 9, resumed: true, observed: false });
    });

    it('should keep the fronts and score of each settlement as of its reporting date', () => {
      const calls = [event('MakePeace', 1, 8, 0, 1), event('MakePeace', 3, 11, 0, 2)];
      const deal = event('DealMade', 2, 8, 0, 1, {
        FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Peace Treaty', '100 Gold'],
        TradedItems: [{ ItemType: 'PeaceTreaty', FromPlayerID: 0 }, { ItemType: 'Gold', FromPlayerID: 0 }],
      });
      const input = evidence([...calls, deal], [snapshot(0, 7, [relationship(1, 'war', { warScore: 5 }), relationship(2, 'war')]),
        snapshot(0, 8, [relationship(1), relationship(2, 'war')]), snapshot(0, 11, [relationship(1), relationship(2)])], 11, 7);
      const result = detect(input);
      expect(result.incidents).toMatchObject([
        { turn: 8, partial: true, concessions: ['100 Gold'], pair: { lastWarScore: { score: 5 } } },
        { turn: 11, partial: false, concessions: [] },
      ]);
    });
  });
});
