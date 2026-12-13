import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { evaluateEditorialTerms } from '../../../../src/newspaper/editorial/check.js';
import { scaleEditorialConstants } from '../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions } from '../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { evaluateTriggerRules } from '../../../../src/newspaper/editorial/rules/evaluate.js';
import { createStoryMerger } from '../../../../src/newspaper/editorial/selection/merge.js';
import { matchTemplates, substitute, type EditorialCandidate } from '../../../../src/newspaper/editorial/selection/templates.js';
import type { ChoiceExpressionErrors } from '../../../../src/newspaper/editorial/shared/eligibility.js';
import { gameEvent } from '../../../helpers/newspaper-editorial.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

type Event = NewspaperEvidence['events'][number];
const playerIdentities = {
  0: { name: 'Siam', major: true },
  1: { name: 'Rome', major: true },
  2: { name: 'Greece', major: true },
  22: { name: 'Geneva', major: false },
  23: { name: 'Sofia', major: false },
  24: { name: 'Bern', major: false },
};

/** Record a conquest with the city ID assigned by its new owner. */
function capture(id: number, oldOwner: number, newOwner: number, cityId: number, tile?: [number, number], capital = false): Event {
  return gameEvent(id, 'CityCaptureComplete', 10, {
    OldOwnerID: oldOwner, NewOwnerID: newOwner, IsCapital: capital, IsConquest: true,
    ...(tile && { CityX: tile[0], CityY: tile[1] }),
    City: { City: 'Copperport', CityID: cityId },
  });
}

/** Keep only the stock templates this group tests, and the rules they read. */
async function stockSubset(templateIds: RegExp): Promise<EditorialConfig> {
  const stock = await stockEditorialConfig();
  const templates = stock.templates.filter(template => templateIds.test(template.id));
  const triggerIds = new Set(templates.flatMap(template => template.triggers));
  return { ...stock, templates, triggers: stock.triggers.filter(rule => triggerIds.has(rule.id)) };
}

/** Run the stock rules and merger, placing printable originals unless the fixture leaves them out. */
async function roundups(config: EditorialConfig, events: Event[], unplaced: number[] = []) {
  const players: NewspaperEvidence['players'] = Object.keys(playerIdentities).map(Number).map(subjectID => ({
    subjectID, values: {},
    source: { table: 'PlayerSummaries', id: subjectID, turn: 10, createdAt: 1000 },
  }));
  const facts = buildNewspaperFacts({
    request: { receiverPlayerID: 0, cutoffTurn: 10, previousCheckTurn: 5, historyFromTurn: 5 },
    players, cities: [], events, comparisons: { players: [], cities: [] },
    history: {
      fromTurn: 5,
      baseline: {
        players: players.map(player => ({ ...player, source: { ...player.source, turn: 5, createdAt: 500 } })),
        cities: [],
      },
      snapshots: { players: [], cities: [] }, gaps: [], events,
    },
  }, { playerIdentities });
  const compiled = await getEditorialExpressions(config);
  const batch = { facts, constants: scaleEditorialConstants(config.constants, 1) };
  const terms = await evaluateEditorialTerms(compiled, batch);
  const { developments } = await evaluateTriggerRules({
    rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1,
  });
  const errors: ChoiceExpressionErrors = new Map();
  const candidates = await matchTemplates(developments, config, compiled, batch, errors, terms);
  const originals = candidates.filter(candidate => candidate.variants.length > 0);
  const merge = createStoryMerger(candidates, config, compiled, batch, errors, new Set(), terms);
  const placed = originals.filter(candidate => !covered(candidate).some(id => unplaced.includes(id)));
  const merged = await merge?.(placed, () => true) ?? [];
  expect([...errors.values()]).toEqual([]);
  return { originals, merged };
}

/** Read the event rows retained by the combined story. */
function covered(story: EditorialCandidate): number[] {
  return story.sources.filter(source => source.table === 'GameEvents').map(source => source.id).sort((a, b) => a - b);
}

/** Render all eligible prose so the assertions do not depend on a random draw. */
function copy(story: EditorialCandidate): string {
  return story.variants.map(variant =>
    substitute([variant.headline, ...variant.body].join(' '), story.values)).join(' ');
}

describe('stock newspaper merges', () => {
  describe('city captures', () => {
    let config: EditorialConfig;
    beforeAll(async () => {
      config = await stockSubset(/^(?:city-capture-|we-capture-capital-|our-capital-falls-).*account$/);
    });

    it('should combine only the selected loss and capital recapture on the same tile', async () => {
      const { merged } = await roundups(config, [
        capture(1, 0, 1, 100, [42, 6]),
        capture(2, 0, 1, 200, [42, 6]),
        capture(3, 1, 0, 300, [42, 6], true),
        capture(4, 0, 1, 400, [42, 7]),
      ], [1]);
      expect(merged).toHaveLength(1);
      const [story] = merged;
      expect(story.templateIds).toContain('we-capture-capital-account');
      expect(story.mergedCandidateIds).toHaveLength(2);
      expect(covered(story)).toEqual([2, 3]);
      expect(copy(story)).toMatch(/Copperport/);
    });

    it('should keep same-named cities separate without a shared known tile', async () => {
      const { originals, merged } = await roundups(config, [
        capture(1, 0, 1, 100, [42, 6]),
        capture(2, 1, 0, 200, [42, 7], true),
        capture(3, 0, 1, 300),
      ]);
      expect(originals).toHaveLength(3);
      expect(merged).toEqual([]);
    });
  });

  describe('city-state alliances', () => {
    it('should combine changes to our formal alliances and leave unrelated events out', async () => {
      const config = await stockSubset(/^city-state-ally|^city-state-alliance-roundup-account$/);
      const { merged } = await roundups(config, [
        gameEvent(1, 'SetAlly', 8, { MinorPlayerID: 22, OldAllyPlayerID: 0, NewAllyPlayerID: -1 }),
        gameEvent(2, 'SetAlly', 9, { MinorPlayerID: 23, OldAllyPlayerID: -1, NewAllyPlayerID: 0 }),
        gameEvent(3, 'SetAlly', 10, { MinorPlayerID: 24, OldAllyPlayerID: 1, NewAllyPlayerID: 2 }),
      ]);
      expect(merged).toHaveLength(1);
      const [story] = merged;
      expect(story.mergedCandidateIds).toHaveLength(2);
      expect(covered(story)).toEqual([1, 2]);
      expect(copy(story)).toContain('Geneva');
      expect(copy(story)).toContain('Sofia');
      expect(copy(story)).not.toContain('Bern');
    });
  });
});
