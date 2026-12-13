import { describe, expect, it } from 'vitest';
import type { NewspaperDiplomacySnapshot, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { reference, type FactBuildContext, type FactObject } from '../../../../../src/newspaper/editorial/facts/model.js';
import { buildPlayerFacts, buildPlayerSnapshotFacts } from '../../../../../src/newspaper/editorial/facts/player.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';
import { context, diplomatic, latestRival, minor, own, rival, snapshot } from '../../../../helpers/newspaper-player-facts.js';

describe('newspaper player relation facts', () => {
  describe('public diplomacy', () => {
    it('should report known wars, pacts, and vassalage from permitted observations on either side', () => {
      const earlier = context(3);
      const facts = buildPlayerFacts(own, earlier);
      expect(facts.atWar.value).toBe(true);
      expect(facts.wars.value).toEqual([expect.objectContaining({ kind: 'player', id: rival.subjectID })]);
      expect(buildPlayerFacts(rival, earlier).vassal.value).toBe(true);

      const current = buildPlayerFacts(latestRival, context(6));
      expect(current.friend.value).toBe(false);
      expect(current.enemy.value).toBe(false);
      expect(current.atWar.value).toBe(false);
      expect(current.wars.value).toEqual([]);
      expect(current.ally.value).toBe(true);
    });

    it('should distinguish explicit city-state allies from an unavailable relationship table', () => {
      const at = context(5);
      const facts = buildPlayerFacts(minor, at);
      expect(facts.majorAlly.value).toMatchObject({ kind: 'player', id: own.subjectID });
      expect(facts.ally.value).toBe(true);

      const missing = context(6, { diplomacy: { fromTurn: 2, history: [], baseline: [], gaps: [] } });
      const unknown = buildPlayerFacts(latestRival, missing);
      expect(unknown.relationships).toBeUndefined();
      expect(unknown.atWar).toBeUndefined();
      expect(unknown.enemy).toBeUndefined();
    });

    it('should not carry a relationship across a new national row without a permitted diplomatic observation', () => {
      const evidence = context(6).evidence;
      const at = context(6, { diplomacy: {
        ...evidence.diplomacy!,
        history: evidence.diplomacy!.history.filter(row => row.source.id !== latestRival.source.id),
      } });
      const facts = buildPlayerSnapshotFacts(latestRival, at);

      expect(facts.relationships).toBeUndefined();
    });

    it.each([
      ['unknownRelationship', [{ targetPlayerID: 0, targetTeamID: 4, state: 'unknown' }]],
      ['unresolvedIdentity', []],
      ['ambiguousIdentity', []],
    ] as const)('should hide negative war facts for an incomplete %s row', (kind, entries) => {
      const evidence = context(6).evidence;
      const at = context(6, { diplomacy: {
        ...evidence.diplomacy!,
        history: [...evidence.diplomacy!.history.filter(row => row.source.id !== latestRival.source.id),
          diplomatic(latestRival, true, [...entries])],
        gaps: [{ kind, source: latestRival.source, subjectID: latestRival.subjectID }],
      } });
      const facts = buildPlayerFacts(latestRival, at);

      expect(facts.atWar).toBeUndefined();
      expect(facts.wars).toBeUndefined();
      expect(facts.enemy).toBeUndefined();
    });

    /** Give the rival an unresolved-identity row that lists only the supplied pair with the receiver. */
    function unresolvedContext(state: 'war' | 'peace'): FactBuildContext {
      const evidence = context(6).evidence;
      return context(6, { diplomacy: {
        ...evidence.diplomacy!,
        history: [...evidence.diplomacy!.history.filter(row => row.source.id !== latestRival.source.id),
          diplomatic(latestRival, true, [{ targetPlayerID: 0, targetTeamID: 4, state, warScore: state === 'war' ? 25 : undefined }])],
        gaps: [{ kind: 'unresolvedIdentity', source: latestRival.source, subjectID: latestRival.subjectID }],
      } });
    }

    it('should still report a proved war when another party could not be resolved', () => {
      const facts = buildPlayerFacts(latestRival, unresolvedContext('war'));

      expect(facts.atWar.value).toBe(true);
      expect(facts.enemy.value).toBe(true);
      expect(facts.wars.value).toEqual([expect.objectContaining({ kind: 'player', id: own.subjectID })]);
    });

    it.each([['war', true], ['peace', false]] as const)(
      'should read a listed %s pair and hide unlisted pairs in an unresolved row',
      async (state, war) => {
        const at = unresolvedContext(state);
        const runner = await compileEditorialExpressions([
          { rule: 'unresolved', field: 'values.unlisted', source: 'rival.relation(minor).war' },
          { rule: 'unresolved', field: 'values.listed', source: 'rival.relation(self).war' },
        ]);
        const [[[unlisted, listed]]] = await runner.evaluate({
          facts: buildNewspaperFacts(at.evidence, at.metadata),
          groups: [{ subjects: [{ rival: reference('player', 1), minor: reference('player', 22) }], expressions: [0, 1] }],
        });
        // The unresolved row could have omitted any other pair, so an unlisted pair stays hidden.
        expect(unlisted).toMatchObject({ error: { hidden: 'player.relation.war' } });
        expect(listed).toEqual({ value: war, sources: [latestRival.source] });
      },
    );
  });

  describe('directed relationship facts and policies', () => {
    /** Replace the default player rows and diplomacy history with the supplied observations. */
    function relationshipContext(
      rows: Array<[NewspaperSnapshot, boolean, NewspaperDiplomacySnapshot['relationships']]>
    ): FactBuildContext {
      const base = context(6);
      const named = new Set(rows.map(([row]) => row.subjectID));
      return context(6, {
        players: [...base.players.filter(row => !named.has(row.subjectID)), ...rows.map(([row]) => row)],
        history: {
          ...base.evidence.history!,
          snapshots: {
            players: [...base.evidence.history!.snapshots.players.filter(row => !named.has(row.subjectID)),
              ...rows.map(([row]) => row)],
            cities: base.evidence.history!.snapshots.cities
          }
        },
        diplomacy: {
          fromTurn: 2,
          baseline: [],
          history: rows.map(([row, isMajor, relationships]) => diplomatic(row, isMajor, relationships)),
          gaps: []
        }
      });
    }

    /** Evaluate expressions against one subject set and return the per-expression results. */
    async function evaluate(sources: string[], at: FactBuildContext, subjects: Record<string, ReturnType<typeof reference>> = {}) {
      const runner = await compileEditorialExpressions(sources.map((source, index) => ({
        rule: 'relationship', field: `values.${index}`, source
      })));
      const [[results]] = await runner.evaluate({
        facts: buildNewspaperFacts(at.evidence, at.metadata),
        groups: [{ expressions: sources.map((_, index) => index), subjects: [subjects] }]
      });
      return results;
    }

    it('should orient denouncements and open borders between same-turn observations', async () => {
      const ownRow = snapshot(0, 50, 6, {});
      const rivalRow = snapshot(1, 51, 6, {});
      const at = relationshipContext([
        [ownRow, true, [{ targetPlayerID: 1, targetTeamID: 5, state: 'peace', denouncedThem: true, openBordersTo: true }]],
        [rivalRow, true, [{ targetPlayerID: 0, targetTeamID: 4, state: 'peace', denouncedThem: true, openBordersTo: false }]]
      ]);
      const listed = buildPlayerSnapshotFacts(ownRow, at).relationships.value as FactObject[];
      expect(listed[0]).toMatchObject({
        denouncedThem: { value: true, sources: [ownRow.source] },
        openBordersTo: { value: true, sources: [ownRow.source] }
      });
      expect(listed[0]).not.toHaveProperty('openBordersFrom');
      const results = await evaluate([
        'player.relation(rival).denouncedThem',
        'player.relation(rival).denouncedByThem',
        'player.relation(rival).openBordersTo',
        'player.relation(rival).openBordersFrom'
      ], at, { player: reference('player', 0), rival: reference('player', 1) });
      expect(results).toEqual([
        { value: true, sources: [ownRow.source] },
        { value: true, sources: [rivalRow.source] },
        { value: true, sources: [ownRow.source] },
        { value: false, sources: [rivalRow.source] }
      ]);
    });

    it('should prefer positive denouncement evidence and leave absent directions unset', async () => {
      const ownRow = snapshot(0, 52, 6, {});
      const rivalRow = snapshot(1, 53, 6, {});
      const at = relationshipContext([
        [ownRow, true, [{ targetPlayerID: 1, targetTeamID: 5, state: 'peace', denouncedThem: false }]],
        [rivalRow, true, [{
          targetPlayerID: 0, targetTeamID: 4, state: 'peace', denouncedThem: true, denouncedByThem: true
        }]]
      ]);
      const listed = buildPlayerSnapshotFacts(ownRow, at).relationships.value as FactObject[];
      expect(listed[0].denouncedThem).toEqual({ value: false, sources: [ownRow.source] });
      expect(listed[0]).not.toHaveProperty('denouncedByThem');
      const results = await evaluate([
        'player.relation(rival).denouncedThem',
        'player.relation(rival).denouncedByThem',
        "player.relation(rival).knows('openBordersFrom')"
      ], at, { player: reference('player', 0), rival: reference('player', 1) });
      expect(results).toEqual([
        { value: true, sources: [rivalRow.source] },
        { value: true, sources: [rivalRow.source] },
        { value: false }
      ]);
    });

    it('should not borrow a direction from a reciprocal row on another turn', async () => {
      const ownRow = snapshot(0, 58, 6, {});
      const rivalRow = snapshot(1, 59, 5, {});
      const at = relationshipContext([
        [ownRow, true, [{
          targetPlayerID: 1, targetTeamID: 5, state: 'peace', denouncedThem: false, openBordersTo: false
        }]],
        [rivalRow, true, [{
          targetPlayerID: 0, targetTeamID: 4, state: 'peace', denouncedThem: true, openBordersTo: true
        }]]
      ]);
      const listed = buildPlayerSnapshotFacts(ownRow, at).relationships.value as FactObject[];
      expect(listed[0].denouncedThem).toEqual({ value: false, sources: [ownRow.source] });
      expect(listed[0].openBordersTo).toEqual({ value: false, sources: [ownRow.source] });
      expect(listed[0]).not.toHaveProperty('denouncedByThem');
      expect(listed[0]).not.toHaveProperty('openBordersFrom');
      const results = await evaluate([
        'player.relation(rival).denouncedThem',
        "player.relation(rival).knows('denouncedByThem')",
        "player.relation(rival).knows('openBordersFrom')"
      ], at, { player: reference('player', 0), rival: reference('player', 1) });
      expect(results).toEqual([
        { value: false, sources: [ownRow.source] },
        { value: false },
        { value: false }
      ]);
    });

    it('should take the subject proximity and weariness while reading city-state standing from either side', async () => {
      const ownRow = snapshot(0, 54, 6, {});
      const rivalRow = snapshot(1, 55, 6, {});
      const minorRow = snapshot(22, 56, 6, {});
      const at = relationshipContext([
        [ownRow, true, [{ targetPlayerID: 1, targetTeamID: 5, state: 'war', warScore: 20, warWeariness: 40, proximity: 'Far' }]],
        [rivalRow, true, [{ targetPlayerID: 0, targetTeamID: 4, state: 'war', warScore: -20, proximity: 'Close' }]],
        [minorRow, false, [{
          targetPlayerID: 1, targetTeamID: 5, state: 'peace', ally: true,
          influence: 155, protected: false, proximity: 'Neighbors', warWeariness: 15
        }]]
      ]);
      const results = await evaluate([
        'player.relation(rival).proximity',
        'player.relation(rival).warWeariness',
        "rival.relation(player).knows('warWeariness')",
        'player.relation(rival).warScore',
        'rival.relation(minor).influence',
        'rival.relation(minor).protected',
        'rival.relation(minor).proximity',
        "rival.relation(minor).knows('warWeariness')"
      ], at, { player: reference('player', 0), rival: reference('player', 1), minor: reference('player', 22) });
      expect(results).toEqual([
        { value: 'Far', sources: [ownRow.source] },
        { value: 40, sources: [ownRow.source] },
        { value: false },
        { value: 20, sources: [ownRow.source] },
        { value: 155, sources: [minorRow.source] },
        { value: false, sources: [minorRow.source] },
        { value: 'Neighbors', sources: [minorRow.source] },
        { value: false }
      ]);
    });

    it('should answer hasPolicy only from recorded policy names and cite the branch row', async () => {
      const previous = snapshot(0, 56, 4, { PolicyBranches: { Tradition: ['A'] } });
      const row = snapshot(0, 57, 6, { PolicyBranches: { Tradition: ['A', 'B'], Freedom: ['Constitution'] } });
      const results = await evaluate([
        "self.hasPolicy('A')",
        "self.hasPolicy('Constitution')",
        "self.before.hasPolicy('A')",
        "self.before.hasPolicy('Constitution') === undefined",
        "self.hasPolicy('Missing') === undefined"
      ], relationshipContext([[previous, true, []], [row, true, []]]));
      expect(results).toEqual([
        { value: true, sources: [row.source] },
        { value: true, sources: [row.source] },
        { value: true, sources: [previous.source] },
        { value: true, sources: [previous.source] },
        { value: true }
      ]);

      for (const [index, branches] of [{ Tradition: 3 }, { Tradition: {} }, { Tradition: [] }, null].entries()) {
        const unreadable = snapshot(0, 60 + index, 6, { PolicyBranches: branches });
        const [result] = await evaluate(["self.hasPolicy('A') === undefined"], relationshipContext([[unreadable, true, []]]));
        expect(result).toEqual({ value: true });
      }
    });
  });

  describe('player expressions', () => {
    it('should resolve named gains and losses with their sources and leave unrecorded technologies unknown', async () => {
      const printing = { table: 'GameEvents', id: 110, turn: 1, createdAt: 1 } as const;
      const writing = { table: 'GameEvents', id: 111, turn: 3, createdAt: 3 } as const;
      const at = context(6, { receiverTechnologies: [
        { name: 'Printing Press', gained: true, source: printing },
        { name: 'Writing', gained: false, source: writing },
      ] });
      const expressions = [
        "self.hasTechnology('Printing Press')",
        "self.hasTechnology('Writing')",
        "self.hasTechnology('Radio') === undefined",
        "rival.hasTechnology('Printing Press') === undefined",
        "self.before.hasTechnology('Printing Press') === undefined",
      ];
      const runner = await compileEditorialExpressions(expressions.map(source => ({
        rule: 'research-milestone', field: 'when', source
      })));
      const [[[gain, loss, missing, foreign, historical]]] = await runner.evaluate({
        facts: buildNewspaperFacts(at.evidence, at.metadata),
        groups: [{ expressions: [0, 1, 2, 3, 4], subjects: [{ rival: reference('player', 1) }] }]
      });
      expect(gain).toEqual({ value: true, sources: [printing] });
      expect(loss).toEqual({ value: false, sources: [writing] });
      for (const result of [missing, foreign, historical]) expect(result).toMatchObject({ value: true });
    });

    it('should rank visible majors and reconcile reciprocal relations at the date of a carried snapshot', async () => {
      const at = context(6);
      const sources = [
        'player.before.relation(rival).warScore',
        'player.relation(rival).war',
        "player.before.rank('technologies')",
        "player.rank('technologies')",
        "rival.rank('sciencePerTurn')",
        "minor.knows('before')",
        '!player.before.relation(minor).war',
        'player.before.relation(rival).masterOf',
        'rival.before.relation(player).vassalOf',
      ];
      const runner = await compileEditorialExpressions(sources.map((source, index) => ({
        rule: 'player-observation', field: `values.${index}`, source
      })));
      const [[[beforeWarScore, currentWar, beforeRank, currentRank, hiddenRank, minorBefore, unmetRelation, master, vassal]]] =
        await runner.evaluate({
          facts: buildNewspaperFacts(at.evidence, at.metadata),
          groups: [{
            expressions: sources.map((_, index) => index),
            subjects: [{ player: reference('player', 0), rival: reference('player', 1), minor: reference('player', 22) }]
          }]
        });
      expect(beforeWarScore).toEqual({ value: -42, sources: [own.source, rival.source] });
      expect(currentWar).toEqual({ value: false, sources: [latestRival.source] });
      expect(beforeRank).toEqual({ value: 1, sources: [own.source, rival.source] });
      expect(currentRank).toEqual({ value: 2, sources: [own.source, latestRival.source] });
      expect(hiddenRank).toMatchObject({ error: { hidden: 'player.rank' } });
      expect(minorBefore).toEqual({ value: false });
      expect(unmetRelation).toMatchObject({ error: { hidden: 'player.relation' }, sources: [own.source] });
      expect(master).toEqual({ value: true, sources: [own.source, rival.source] });
      expect(vassal).toEqual({ value: true, sources: [rival.source] });
    });

    it('should keep an unrecorded pair distinct from a conflicting war observation', async () => {
      const evidence = context(6).evidence;
      const latestOwn = snapshot(0, 14, 6, own.values);
      const at = context(6, {
        players: [latestOwn, latestRival, minor],
        history: {
          ...evidence.history!,
          snapshots: { players: [...evidence.history!.snapshots.players, latestOwn], cities: evidence.history!.snapshots.cities }
        },
        diplomacy: {
          ...evidence.diplomacy!,
          history: [...evidence.diplomacy!.history,
            diplomatic(latestOwn, true, [{ targetPlayerID: 1, targetTeamID: 5, state: 'war', warScore: 25 }])],
        }
      });
      const expressions = [
        'rival.enemy', 'rival.atWar', 'rival.wars.length',
        'rival.relation(self).war', 'rival.relation(self).warScore', 'rival.relation(minor).war'
      ];
      const runner = await compileEditorialExpressions(expressions.map(source => ({ rule: 'conflict', field: 'values.war', source })));
      const [[results]] = await runner.evaluate({
        facts: buildNewspaperFacts(at.evidence, at.metadata),
        groups: [{ subjects: [{ rival: reference('player', 1), minor: reference('player', 22) }],
          expressions: [0, 1, 2, 3, 4, 5] }],
      });

      expect(results.slice(0, 5)).toEqual(['player.enemy', 'player.atWar', 'player.wars', 'player.relation.war', 'player.relation.warScore']
        .map(hidden => expect.objectContaining({ error: expect.objectContaining({ hidden }) })));
      expect(results[5]).toEqual({ value: false });
    });
  });
});
