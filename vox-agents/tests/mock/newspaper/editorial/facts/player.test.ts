import { describe, expect, it } from 'vitest';
import type { NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { type FactWindow } from '../../../../../src/newspaper/editorial/facts/model.js';
import { buildPlayerFacts, buildPlayerSnapshotFacts } from '../../../../../src/newspaper/editorial/facts/player.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';
import {
  context, latestRival, minor, namesMinorAfterContact, namesRivalTeam, own, ownCity, rival, rivalCity, snapshot,
} from '../../../../helpers/newspaper-player-facts.js';

describe('newspaper player facts', () => {
  describe('identity and readable fields', () => {
    it('should include a known city-state from its first observation without treating it as a major', () => {
      const at = context(5);
      expect(at.playerAt(22, 4)).toBeUndefined();
      expect(at.playerAt(23, 5)).toBeUndefined();
      const facts = buildPlayerFacts(minor, at);
      expect(facts).toMatchObject({
        name: { value: 'Geneva' },
        teamId: { value: 26 },
        cityState: { value: true },
        major: { value: false },
        population: { value: 4, sources: [minor.source] },
      });
      expect(facts.cities.value).toEqual([]);
      expect(facts.capital).toBeUndefined();
      expect(facts.distance).toBeUndefined();
      expect(facts.score).toBeUndefined();
    });

    it('should keep readable nulls, measured values, and foreign missing fields distinct', async () => {
      const at = context(6);
      expect(buildPlayerFacts(own, at)).toMatchObject({
        leader: { value: 'Ramesses' },
        human: { value: true },
        self: { value: true },
        distance: { value: 0 },
        sciencePerTurn: { value: 17 },
        foundedReligion: { value: null }
      });
      const facts = buildPlayerFacts(latestRival, at);
      expect(facts.technologies.value).toBe(15);
      expect(facts.sciencePerTurn).toBeUndefined();

      // An empty number column is unreadable; an empty text column is a readable null.
      const blankRow = snapshot(0, 15, 6, { ...own.values, Score: null, Gold: '', MajorityReligion: null });
      const blanks = buildPlayerFacts(blankRow, at);
      expect(blanks).not.toHaveProperty('score');
      expect(blanks).not.toHaveProperty('gold');
      expect(blanks.majorityReligion).toMatchObject({ value: null });

      // Rules see the same difference: the empty numbers are unknown and the empty text reads as null.
      const runner = await compileEditorialExpressions([
        'self.knows("score") || self.knows("gold")',
        'self.score > 0',
        'self.knows("majorityReligion") && self.majorityReligion === null',
      ].map((source, index) => ({ rule: 'blank-columns', field: `when[${index}]`, source })));
      const blankEvidence = context(6, { players: [blankRow, latestRival, minor] }).evidence;
      const [[[known, compared, religion]]] = await runner.evaluate({
        facts: buildNewspaperFacts(blankEvidence, at.metadata),
        groups: [{ expressions: [0, 1, 2], subjects: [{}] }],
      });
      expect(known).toHaveProperty('value', false);
      expect(compared).toHaveProperty('error.hidden', 'player.score');
      expect(religion).toHaveProperty('value', true);
    });
  });

  describe('covert presence', () => {
    it('should expose projected diplomat presence only for a known foreign major and cite its rows', () => {
      const row = snapshot(1, 40, 6, { TheirDiplomatHere: true, OurDiplomatThere: false });
      const support = snapshot(1, 41, 5, {});
      row.relatedSources = [support.source];
      const facts = buildPlayerSnapshotFacts(row, context(6));

      expect(facts.theirDiplomatHere).toEqual({ value: true, sources: [row.source, support.source] });
      expect(facts.ourDiplomatThere).toEqual({ value: false, sources: [row.source, support.source] });
    });

    it('should accept recorded numeric presence while omitting absent and malformed readings', () => {
      const numeric = snapshot(1, 42, 6, { TheirDiplomatHere: 1, OurDiplomatThere: 0 });
      const absent = snapshot(1, 43, 6, {});
      const malformed = snapshot(1, 44, 6, { TheirDiplomatHere: 'yes', OurDiplomatThere: null });

      expect(buildPlayerSnapshotFacts(numeric, context(6))).toMatchObject({
        theirDiplomatHere: { value: true },
        ourDiplomatThere: { value: false },
      });
      for (const key of ['theirDiplomatHere', 'ourDiplomatThere'] as const) {
        expect(buildPlayerSnapshotFacts(absent, context(6))).not.toHaveProperty(key);
        expect(buildPlayerSnapshotFacts(malformed, context(6))).not.toHaveProperty(key);
      }
    });

    it('should expose diplomat network points, keep zero for a readable absence and hide other readings', () => {
      const row = snapshot(1, 47, 6, { OurDiplomatThere: true, OurDiplomatPoints: 450 });
      const support = snapshot(1, 48, 5, {});
      row.relatedSources = [support.source];
      expect(buildPlayerSnapshotFacts(row, context(6)).ourDiplomatPoints)
        .toEqual({ value: 450, sources: [row.source, support.source] });

      const absentPoints = snapshot(1, 49, 6, { OurDiplomatThere: false, OurDiplomatPoints: 0 });
      expect(buildPlayerSnapshotFacts(absentPoints, context(6)).ourDiplomatPoints)
        .toEqual({ value: 0, sources: [absentPoints.source] });
      // An unrecorded network is not a measured zero.
      const unrecorded = snapshot(1, 56, 6, { OurDiplomatThere: false });
      expect(buildPlayerSnapshotFacts(unrecorded, context(6))).not.toHaveProperty('ourDiplomatPoints');
      for (const [index, points] of ['450', null, -1, Number.POSITIVE_INFINITY, Number.NaN].entries()) {
        const malformed = snapshot(1, 50 + index, 6, { OurDiplomatPoints: points });
        expect(buildPlayerSnapshotFacts(malformed, context(6))).not.toHaveProperty('ourDiplomatPoints');
      }
    });

    it('should keep presence off the receiver and city-states', () => {
      const ownRow = snapshot(0, 45, 6, { TheirDiplomatHere: true, OurDiplomatThere: true, OurDiplomatPoints: 450 });
      const minorRow = snapshot(22, 46, 6, { TheirDiplomatHere: true, OurDiplomatThere: true, OurDiplomatPoints: 450 });

      for (const key of ['theirDiplomatHere', 'ourDiplomatThere', 'ourDiplomatPoints'] as const) {
        expect(buildPlayerSnapshotFacts(ownRow, context(6))).not.toHaveProperty(key);
        expect(buildPlayerSnapshotFacts(minorRow, context(6))).not.toHaveProperty(key);
      }
    });
  });

  describe('ideology', () => {
    /** Record a player row with the same readable values and a chosen policy-branch map. */
    function policyRow(branches: unknown, id: number, turn = 6): NewspaperSnapshot {
      return snapshot(0, id, turn, branches === undefined ? own.values : { ...own.values, PolicyBranches: branches });
    }

    it('should derive the readable ideology branch from policy-branch keys', () => {
      const row = policyRow({ Freedom: ['Constitution'] }, 14);
      expect(buildPlayerFacts(row, context(6)).ideology).toEqual({ value: 'Freedom', sources: [row.source] });
    });

    it('should record null when the player has no recorded ideology', () => {
      for (const [index, branches] of [{ Tradition: [] }, {}, [], null].entries()) {
        const row = policyRow(branches, 20 + index);
        expect(buildPlayerFacts(row, context(6)).ideology).toEqual({ value: null, sources: [row.source] });
      }
    });

    it('should omit ideology when policy data is withheld or unreadable', () => {
      for (const [index, branches] of [undefined, 'withheld'].entries()) {
        const row = policyRow(branches, 30 + index);
        expect(buildPlayerFacts(row, context(6))).not.toHaveProperty('ideology');
      }
    });

    it('should derive ideology on a dated snapshot as well as the cutoff', () => {
      const row = policyRow({ Order: ['Autocracy'] }, 40, 3);
      expect(buildPlayerSnapshotFacts(row, context(3)).ideology).toEqual({ value: 'Order', sources: [row.source] });
    });
  });

  describe('cities and events', () => {
    it('should find a dated capital and closest cities using only the asserted owner', () => {
      const facts = buildPlayerFacts(latestRival, context(6));
      expect(facts.cities.value).toEqual([expect.objectContaining({ kind: 'city', id: rivalCity.subjectID })]);
      expect(facts.capital).toEqual({
        value: expect.objectContaining({ kind: 'city', id: rivalCity.subjectID }),
        sources: [rivalCity.source],
      });
      expect(facts.distance).toEqual({ value: 3, sources: [rivalCity.source, ownCity.source] });
      expect(buildPlayerSnapshotFacts(rival, context(3)).capital).toBeUndefined();
    });

    it('should match permitted team and player events without linking pre-contact parties', () => {
      const at = context(6);
      const rivalEvents = (buildPlayerFacts(latestRival, at).events.value as FactWindow).entries;
      const minorEvents = (buildPlayerFacts(minor, at).events.value as FactWindow).entries;
      expect(rivalEvents).toEqual([{ turn: 6, field: {
        value: expect.objectContaining({ kind: 'event', id: namesRivalTeam.source.id }), sources: [namesRivalTeam.source],
      } }]);
      expect(minorEvents.map(item => item.field.sources)).toEqual([[namesMinorAfterContact.source]]);
    });
  });
});
