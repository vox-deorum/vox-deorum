/** Exercise permitted war and peace incidents, settlements and pair continuity. */
import { describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { DiplomacyMemory } from '../../../../../src/newspaper/contracts/diplomacy.js';
import { inferWarAndPeace } from '../../../../../src/newspaper/editorial/diplomacy/war-peace.js';
import { context, relationship, snapshot, event, evidence, scores } from '../../../../helpers/newspaper-diplomacy.js';

/** Run the standalone inference with receiver-aware metadata and optional prior pair memory. */
function detect(input: NewspaperEvidence, memory?: DiplomacyMemory, historyTurns?: number) {
  return inferWarAndPeace(input, { ...context, receiverTeamId: input.request.receiverPlayerID + 100 }, memory, historyTurns);
}

describe('war and peace editorial inference', () => {
  describe('local incident reconstruction', () => {
    it('should distinguish our declarations, imposed declarations and foreign openings without treating false as intent', () => {
      const observations = [snapshot(0, 9, [relationship(1)]), snapshot(1, 9, [relationship(2)])];
      for (const [origin, target, receiver] of [[0, 1, 0], [1, 0, 0], [1, 2, 0]] as const) {
        const result = detect(evidence([event('DeclareWar', 1, 10, origin, target, { IsAggressor: true })], observations, 10, 5, receiver));
        expect(result.audit).toHaveLength(1);
        expect(result.audit[0]).toMatchObject({ kind: 'war', stage: 'declaration' });
        expect(result.audit[0].rootInitiator).toBe(origin);
      }
      const ambiguous = detect(evidence([event('DeclareWar', 1, 10, 1, 0, { IsAggressor: false })], observations));
      expect(ambiguous.audit[0].alternatives.length).toBeGreaterThan(0);
    });

    it('should explain a defensive pact and vassals on both sides in one account without inventing recursive acting pairs', () => {
      const observations = [snapshot(0, 9, [relationship(1), relationship(3, 'peace', { vassal: 'voluntary' })]),
        snapshot(1, 9, [relationship(2, 'peace', { defensivePact: true }), relationship(4, 'peace', { vassal: 'capitulated' })]),
        snapshot(2, 9, [relationship(1, 'peace', { defensivePact: true })]), snapshot(3, 9, [relationship(0, 'peace', { master: 'voluntary' })]),
        snapshot(4, 9, [relationship(1, 'peace', { master: 'capitulated' })]),
        snapshot(2, 10, [relationship(0, 'war', { warScore: 0 })]), snapshot(3, 10, [relationship(1, 'war', { warScore: 0 })])];
      const calls = [event('DeclareWar', 1, 10, 0, 1, { IsAggressor: true }), event('DeclareWar', 2, 10, 0, 0, { IsAggressor: true }),
        event('DeclareWar', 3, 10, 0, 1, { IsAggressor: true }), event('DeclareWar', 4, 10, 0, 4, { IsAggressor: false })];
      const result = detect(evidence(calls, observations));
      expect(result.audit).toHaveLength(1);
      expect(result.audit[0].participants.slice().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
      expect(result.memory.pairs['0/0']).toBeUndefined();
      expect(result.audit[0].sources.filter(source => source.table === 'GameEvents')).toHaveLength(4);
      const vassalReader = detect(evidence(calls, observations, 10, 5, 3));
      expect(vassalReader.audit[0].stage).toBe('followingMaster');
      const pactReader = detect(evidence(calls, observations, 10, 5, 2));
      expect(pactReader.audit[0].stage).toBe('defensivePact');
      const foreign = detect(evidence(calls, observations, 10, 5, 5));
      expect(foreign.audit[0].stage).toBe('vassalsJoining');
    });

    it('should keep independent wars on the same turn separate and ignore dynamic event ordering', () => {
      const observations = [snapshot(0, 9, [relationship(1), relationship(2)]), snapshot(3, 9, [relationship(4)])];
      const calls = [event('DeclareWar', 3, 10, 3, 4, { IsAggressor: true }), event('DeclareWar', 1, 10, 0, 1, { IsAggressor: true }),
        event('DeclareWar', 2, 10, 0, 2, { IsAggressor: true }), event('DeclareWar', 10_900_001, 10, 1, 0)];
      const result = detect(evidence(calls, observations));
      expect(result.audit).toHaveLength(3);
      expect(new Set(result.audit.map(incident => incident.incidentId)).size).toBe(3);
    });

    it('should attach deep city-state and allied-vassal recursion through joined members of both sides', () => {
      const observations = [snapshot(0, 9, [relationship(1), relationship(3, 'peace', { vassal: 'voluntary' })]),
        snapshot(1, 9, [relationship(2, 'peace', { defensivePact: true })]),
        snapshot(2, 9, [relationship(1, 'peace', { defensivePact: true })]), snapshot(3, 9, [relationship(0, 'peace', { master: 'voluntary' })]),
        snapshot(10, 9, [relationship(0)], { majorAllyPlayerID: 2 }), snapshot(11, 9, [relationship(0)], { majorAllyPlayerID: 3 }),
        snapshot(2, 10, [relationship(0, 'war'), relationship(3, 'war')]), snapshot(3, 10, [relationship(1, 'war'), relationship(2, 'war')])];
      const calls = [event('DeclareWar', 1, 10, 0, 1, { IsAggressor: true }), event('DeclareWar', 2, 10, 0, 0, { IsAggressor: true }),
        event('DeclareWar', 3, 10, 0, 1), event('DeclareWar', 4, 10, 10, 3), event('DeclareWar', 5, 10, 11, 2), event('DeclareWar', 6, 10, 10, 11)];
      const result = detect(evidence(calls, observations));
      expect(result.audit).toHaveLength(1);
      expect(result.audit[0].participants.slice().sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 10, 11]);
      expect(result.audit[0].sources.filter(source => source.table === 'GameEvents')).toHaveLength(6);
      expect(result.memory.pairs['2/3'].state).toBe('war');
    });

    describe('city-state alliance changes', () => {
      const observations = [snapshot(0, 9, [relationship(1)]), snapshot(1, 9, [relationship(2, 'peace', { defensivePact: true })]),
        snapshot(2, 9, [relationship(1, 'peace', { defensivePact: true })]), snapshot(2, 10, [relationship(0, 'war')]),
        snapshot(10, 9, [relationship(0)], { majorAllyPlayerID: 1 }), snapshot(10, 10, [relationship(0)], { majorAllyPlayerID: 0 })];
      const changed: NewspaperEvent = { type: 'SetAlly', values: { MinorPlayerID: 10, OldAllyPlayerID: 1, NewAllyPlayerID: 0 },
        source: { table: 'GameEvents', id: 4, turn: 10, createdAt: 10000 } };
      const calls = [event('DeclareWar', 10, 10, 0, 1, { IsAggressor: true }), event('DeclareWar', 11, 10, 0, 0), event('DeclareWar', 12, 10, 10, 2)];
      /** Place the alliance change at a native ID before or after the calls, or at a dynamic ID. */
      const changedAt = (id: number) => ({ ...changed, source: { ...changed.source, id } });
      // The minor's turn-10 row shows it at war, without saying why.
      const visibleAfter = observations.map(row => row.subjectID === 10 && row.source.turn === 10 ?
        { ...row, relationships: [relationship(1, 'war'), relationship(2, 'war')] } : row);

      it('should join the city-state through an alliance change recorded before the calls', () => {
        const result = detect(evidence([changed, ...calls], observations));
        expect(result.audit).toHaveLength(1);
        expect(result.audit[0].participants).toContain(10);
        expect(result.audit[0].sources.some(source => source.table === 'GameEvents' && source.id === 4)).toBe(true);
      });

      it.each([['later', 20], ['dynamic', 10_900_001]])('should not use a %s alliance change to explain earlier calls', (_case, id) => {
        expect(detect(evidence([changedAt(id), ...calls], observations)).audit.filter(entry => entry.kind === 'war')).toHaveLength(2);
      });

      it('should keep a later alliance change separate even when the city-state is seen at war', () => {
        expect(detect(evidence([changedAt(20), ...calls], visibleAfter)).audit.filter(entry => entry.kind === 'war')).toHaveLength(2);
      });

      it('should keep one ambiguous incident when the city-state joins without a recorded alliance change', () => {
        const hiddenChange = detect(evidence(calls, visibleAfter));
        expect(hiddenChange.audit).toHaveLength(1);
        expect(hiddenChange.audit[0].alternatives.length).toBeGreaterThan(0);
      });
    });

    it('should retain a broad missing-root incident and avoid naming hidden identities from global context', () => {
      const input = evidence([event('DeclareWar', 1, 10, 0, 14, { IsAggressor: true })]);
      const result = detect(input);
      expect(result.audit).toHaveLength(1);
      expect(result.audit[0].participants).not.toContain(14);
      expect(result.audit[0].confidence).toBe('ambiguous');
      expect(result.memory.pairs).toEqual({});
    });

    it('should distinguish a direct city-state attack from allied participation', () => {
      const observations = [snapshot(0, 9, [relationship(1), relationship(10)]), snapshot(1, 9, [relationship(0, 'war')]),
        ...[10, 11, 12, 13].map(minor => snapshot(minor, 9, [relationship(0)], { majorAllyPlayerID: 1 }))];
      const direct = detect(evidence([event('DeclareWar', 1, 10, 0, 10, { IsAggressor: true })], observations));
      expect(direct.audit[0].stage).toBe('cityStateAttack');
      const joining = detect(evidence([event('DeclareWar', 1, 10, 10, 0, { IsAggressor: false })], observations));
      expect(joining.audit[0].stage).toBe('cityStateJoining');
      const cascade = detect(evidence([event('DeclareWar', 1, 10, 0, 1, { IsAggressor: true }),
        ...[10, 11, 12, 13].map((minor, index) => event('DeclareWar', index + 2, 10, minor, 0, { IsAggressor: false }))], observations));
      expect(cascade.audit).toHaveLength(1);
      expect(cascade.audit[0].participants).toHaveLength(6);
      expect(cascade.audit[0].participants).toContain(13);
      expect(detect(evidence([event('DeclareWar', 1, 10, 10, 11)], observations)).audit[0].stage).toBeUndefined();
    });

    it('should report later alliance-driven war participation and avoid a duplicate new opening', () => {
      const input = evidence([{ type: 'MinorAlliesChanged', values: { MinorPlayerID: 10, MajorPlayerID: 0, IsNowAlly: true },
        source: { table: 'GameEvents', id: 1, turn: 10, createdAt: 10000 } }],
      [snapshot(0, 9, [relationship(1, 'war')]), snapshot(10, 9, [relationship(1)], { majorAllyPlayerID: null }),
        snapshot(10, 10, [relationship(1, 'war')], { majorAllyPlayerID: 0 })]);
      const result = detect(input);
      expect(result.audit.some(trigger => trigger.stage === 'allianceChange')).toBe(true);
      expect(result.incidents.find(incident => incident.id.startsWith('alliance/'))?.role).toBeUndefined();
      expect(result.audit.filter(trigger => trigger.sources.some(source => source.id === 1010))).toHaveLength(1);
      const repeated = structuredClone(input);
      repeated.diplomacy!.history.push(snapshot(10, 10, [relationship(1, 'war')], {
        majorAllyPlayerID: 0, source: { table: 'PlayerSummaries', id: 1011, turn: 10, createdAt: 10001 },
      }));
      expect(detect(repeated).audit.filter(entry => entry.stage === 'allianceChange')).toHaveLength(1);
      const longstanding = structuredClone(input);
      longstanding.diplomacy!.history[1].relationships[0].state = 'war';
      expect(detect(longstanding).audit.some(trigger => trigger.stage === 'allianceChange')).toBe(false);
      const unknown = structuredClone(input);
      unknown.diplomacy!.history[1].relationships = [];
      expect(detect(unknown).audit.some(trigger => trigger.stage === 'allianceChange')).toBe(false);

    });

    it('should not credit an already active pact partner as newly joining a recursive declaration', () => {
      const input = evidence([event('DeclareWar', 1, 10, 0, 1, { IsAggressor: true }), event('DeclareWar', 2, 10, 0, 0)],
        [snapshot(0, 9, [relationship(1)]), snapshot(1, 9, [relationship(2, 'peace', { defensivePact: true })]),
          snapshot(2, 9, [relationship(0, 'war'), relationship(1, 'peace', { defensivePact: true })]), snapshot(2, 10, [relationship(0, 'war')])]);
      const result = detect(input);
      expect(result.audit.find(entry => entry.incidentId === 'war/10/1')!.participants).toEqual([0, 1]);
    });

    it.each(['master', 'vassal'] as const)('should infer inherited existing wars when a new voluntary %s relationship appears', kind => {
      const old = relationship(1);
      const relation = kind === 'master' ? relationship(1, 'peace', { master: 'voluntary' }) : relationship(1, 'peace', { vassal: 'voluntary' });
      const input = evidence([event('DeclareWar', 1, 10, 0, 2, { IsAggressor: false })],
        [snapshot(0, 9, [old, relationship(2)]), snapshot(1, 9, [relationship(2, 'war')]), snapshot(0, 10, [relation, relationship(2, 'war')])]);
      expect(detect(input).audit[0].stage).toBe('inheritedWars');
    });
  });

  describe('settlements and continuity', () => {
    it('should retain a city-state war observed from the minor side when another front makes peace', () => {
      const result = detect(evidence([event('MakePeace', 1, 10, 0, 1)], [snapshot(0, 9, [relationship(1, 'war')]),
        snapshot(10, 9, [relationship(0, 'war')]), snapshot(10, 10, [relationship(0, 'war')])]));
      expect(result.memory.pairs['0/10']).toMatchObject({ state: 'war', perspective: 0, lastObserved: 10 });
      expect(result.audit.some(trigger => trigger.stage === 'partial')).toBe(true);
      expect(result.audit.some(trigger => trigger.stage === 'quietFronts')).toBe(false);
      const resumed = detect(evidence([], [snapshot(10, 11, [relationship(0)]), snapshot(10, 12, [relationship(0, 'war')])], 12, 10), result.memory);
      expect(resumed.incidents.find(entry => entry.resumed)).toMatchObject({ turn: 12, observed: true });
    });
    it('should match a following peace deal and fall back for a giver with unaligned terms', () => {
      const calls = [event('MakePeace', 2, 10, 0, 1), event('DealMade', 3, 10, 0, 1, {
        FromPlayerID: 0, ToPlayerID: 1, FromGives: ['Peace Treaty', '100 Gold'], ToGives: ['World Map'],
        TradedItems: [
          { ItemType: 'PeaceTreaty', FromPlayerID: 0 }, { ItemType: 'Gold', FromPlayerID: 0, Data1: 100 },
          { ItemType: 'Maps', FromPlayerID: 1 }, { ItemType: 'Techs', FromPlayerID: 0 },
          { ItemType: 'OpenBorders', FromPlayerID: 0 },
        ],
      })];
      const deal = calls[1];
      deal.relatedSources = [
        { table: 'PlayerSummaries', id: 901, turn: 9, createdAt: 9000 },
        { table: 'CityInformations', id: 2010, turn: 10, createdAt: 10000 },
      ];
      const observations = [snapshot(0, 9, [relationship(1, 'war')])];
      const terms = { concessions: ['gold', 'World Map', 'technologies', 'open borders'],
        initiatorGives: 'gold, technologies, open borders', targetGives: 'World Map' };
      const result = detect(evidence(calls, observations));
      expect(result.audit[0]).toMatchObject({ stage: 'concessions', ...terms });
      expect(result.incidents.find(entry => entry.kind === 'peace')).toMatchObject(terms);
      expect(result.incidents.find(entry => entry.kind === 'peace')?.sources)
        .toEqual(expect.arrayContaining([deal.source, ...deal.relatedSources]));
      const earlyDeal = { ...calls[1], source: { ...calls[1].source, id: 1 } };
      expect(detect(evidence([earlyDeal, calls[0]], observations)).audit[0].stage).toBe('quietFronts');
      delete calls[1].values.FromGives;
      expect(detect(evidence(calls, observations)).incidents.find(entry => entry.kind === 'peace')).toMatchObject(terms);
      delete calls[1].values.TradedItems;
      const hidden = detect(evidence(calls, observations));
      expect(hidden.audit[0].concessions).toBeUndefined();
      expect(hidden.incidents.find(entry => entry.kind === 'peace')).toMatchObject({
        concessions: [], initiatorGives: null, targetGives: null,
      });
    });

    it('should include peace cascades, distinguish capitulation, and keep a remaining known front active', () => {
      const observations = [snapshot(0, 9, [relationship(1, 'war'), relationship(2, 'war'), relationship(3, 'peace', { vassal: 'voluntary' })]),
        snapshot(3, 9, [relationship(0, 'peace', { master: 'voluntary' })]), snapshot(3, 10, [relationship(1)]),
        snapshot(0, 10, [relationship(1), relationship(2, 'war'), relationship(3, 'peace', { vassal: 'voluntary' })])];
      const calls = [event('MakePeace', 1, 10, 0, 1), event('MakePeace', 2, 10, 0, 1)];
      const result = detect(evidence(calls, observations));
      expect(result.audit.filter(entry => entry.kind === 'peace')).toHaveLength(1);
      expect(result.audit[0].stage).toBe('vassalsIncluded');
      expect(result.audit[0].participants).toContain(3);
      const partial = detect(evidence(calls.slice(0, 1), observations));
      expect(partial.audit[0].stage).toBe('partial');
      const capitulation = detect(evidence(calls.slice(0, 1), [...observations, snapshot(1, 10, [relationship(0, 'peace', { master: 'capitulated' })])]));
      expect(capitulation.audit[0].stage).toBe('capitulation');
    });

    it('should reset pair continuity on peace followed by renewed war and never update a self pair', () => {
      const first = detect(scores([[5, 0], [7, 30], [9, 35]], 4));
      const calls = [event('MakePeace', 1, 10, 0, 1), event('DeclareWar', 2, 10, 0, 1, { IsAggressor: true }), event('DeclareWar', 3, 10, 0, 0)];
      const result = detect(evidence(calls, [snapshot(0, 10, [relationship(1, 'war', { warScore: 1 })])], 10, 9), first.memory);
      expect(result.memory.pairs['0/1']).toMatchObject({ state: 'war', since: 10 });
      expect(result.memory.pairs['0/1'].observations.at(-1)?.warScore).toBe(1);
      expect(result.memory.pairs['0/0']).toBeUndefined();
      expect(result.audit.some(trigger => trigger.stage === 'resumed')).toBe(true);
    });

    it('should distinguish an initial opening from a renewed war in the same reporting period', () => {
      const result = detect(evidence([], [snapshot(0, 0, [relationship(1)]), snapshot(0, 1, [relationship(1, 'war')]),
        snapshot(0, 2, [relationship(1)]), snapshot(0, 3, [relationship(1, 'war')])], 3, 0));
      expect(result.incidents.map(({ turn, resumed, observed }) => ({ turn, resumed, observed }))).toEqual([
        { turn: 1, resumed: false, observed: true }, { turn: 3, resumed: true, observed: true },
      ]);
      expect(result.audit.find(entry => entry.stage === 'resumed')?.sources.map(source => source.turn).sort()).toEqual([1, 2, 3]);
      expect(result.memory.pairs['0/1'].since).toBe(3);
    });

    it('should keep observed peace anchored but restart continuity after a gap', () => {
      const result = detect(evidence([], [
        snapshot(0, 0, [relationship(1, 'war')]), snapshot(0, 1, [relationship(1)]),
        snapshot(0, 10, [relationship(1)]),
      ], 10, 0));
      expect(result.memory.pairs['0/1']).toMatchObject({ state: 'peace', since: 1, peaceAnchored: true });
      const afterGap = detect(evidence([], [snapshot(0, 21, [relationship(1)])], 21, 10), result.memory);
      expect(afterGap.memory.pairs['0/1']).toMatchObject({
        state: 'peace', since: 21, lastObserved: 21, peaceAnchored: true,
      });
      expect(result.memory.pairs['0/1'].since).toBe(1);
    });
  });
});
