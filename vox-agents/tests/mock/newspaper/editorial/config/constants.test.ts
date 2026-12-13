/** Named constants, shortcuts, stakes, spans and printable terms, layered by an overlay. */
import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { resolveEditorialSpan, scaleEditorialConstants } from '../../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions, parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import type { FactMetadata } from '../../../../../src/newspaper/editorial/facts/model.js';
import { evaluateTriggerRules } from '../../../../../src/newspaper/editorial/rules/evaluate.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { useCatalogueOverlay } from './overlay.js';

/** Build turn-12 evidence with the given rows and no history. */
function evidenceAt(cities: NewspaperSnapshot[], players: NewspaperSnapshot[] = []): NewspaperEvidence {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: 10, cutoffTurn: 12 },
    cities, players, comparisons: { cities: [], players: [] }, events: [],
  };
}

/** Evaluate one rule against a catalogue's constants and return each subject's audited outcome. */
async function outcomes(config: EditorialConfig, rule: object, evidence: NewspaperEvidence, metadata?: FactMetadata) {
  const trial = await parseEditorialConfig({ ...config, triggers: [rule], templates: [] });
  const result = await evaluateTriggerRules({
    rules: trial.triggers, compiled: await getEditorialExpressions(trial),
    constants: trial.constants, facts: buildNewspaperFacts(evidence, metadata), speedMultiplier: 1,
  });
  return Object.fromEntries(result.audit[0].subjects.map(subject => [subject.subject, subject.outcome]));
}

describe('editorial constants and shortcuts', () => {
  const overlay = useCatalogueOverlay();

  it('should let an overlay change a rule that reads a named threshold through a shortcut', async () => {
    const base = await stockEditorialConfig();
    await overlay.write('constants.json', {
      distances: { neighboring: 9 },
      types: { settlers: ['Colonist'] },
      shortcuts: { city: { testNeighbor: 'city.is.neighbor' } },
    });
    const modified = await overlay.load();
    // Our city at x 0 and a foreign city eight tiles away.
    const cities: NewspaperSnapshot[] = [0, 1].map(owner => ({
      subjectID: owner + 10,
      source: { table: 'CityInformations', id: owner + 100, turn: 12, createdAt: 1 },
      values: { OwnerID: owner, X: owner * 8, Y: 0, Population: 4 },
    }));
    const rule = (when: string) => ({ id: 'report-neighbor', subject: 'city', tier: 'filler', when });

    expect(await outcomes(base, rule('city.is.neighbor'), evidenceAt(cities))).toEqual({ 'city/10': 'false', 'city/11': 'false' });
    expect(await outcomes(modified, rule('city.is.testNeighbor'), evidenceAt(cities))).toEqual({ 'city/10': 'false', 'city/11': 'fired' });
    expect(modified.constants.distances).toEqual({ ...base.constants.distances, neighboring: 9 });
    expect(modified.constants.types).toEqual({ ...base.constants.types, settlers: ['Colonist'] });
    expect(modified.constants.shortcuts.city).toEqual({ ...base.constants.shortcuts.city, testNeighbor: 'city.is.neighbor' });
  });

  it('should apply overlay tier bases and numeric stakes and audit non-finite stakes', async () => {
    await overlay.write('constants.json', {
      tiers: { filler: 36 },
      stakes: { player: { testPoints: 'self.gold / 2', invalidPoints: 'Infinity' } },
    });
    const config = await parseEditorialConfig({
      ...await overlay.load(),
      triggers: [{
        id: 'test-stakes', subject: 'world', tier: 'filler', when: 'true',
        adjust: ['self.stake.testPoints', 'self.stake.invalidPoints'],
      }],
      templates: [],
    });
    const facts = buildNewspaperFacts(evidenceAt([], [{
      subjectID: 0, values: { Gold: 26 }, source: { table: 'PlayerSummaries', id: 1, turn: 12, createdAt: 1 },
    }]));
    const result = await evaluateTriggerRules({
      rules: config.triggers, compiled: await getEditorialExpressions(config),
      constants: config.constants, facts, speedMultiplier: 1,
    });
    expect(result.developments).toMatchObject([{ definitionId: 'test-stakes', tier: 'filler', importance: 49 }]);
    expect(result.audit[0].subjects[0]).toMatchObject({
      tierBase: 36, adjustments: [{ points: 13 }, { points: 0, error: expect.any(String) }],
    });
  });

  it('should classify the bound player using visible identity and the current regional list', async () => {
    const base = await stockEditorialConfig();
    await overlay.write('constants.json', { types: { eastAsianCivilizations: ['Egypt', 'Geneva'] } });
    const modified = await overlay.load();
    const players: NewspaperSnapshot[] = [0, 1, 2, 22].map(id => ({
      subjectID: id, source: { table: 'PlayerSummaries', id, turn: 12, createdAt: 1 }, values: {},
    }));
    // Player 2 has no recorded identity, so its civilization is unreadable.
    const metadata = { playerIdentities: {
      0: { name: 'Egypt', major: true },
      1: { name: 'China', major: true },
      22: { name: 'Geneva', major: false },
    } };
    const rule = { id: 'report-east-asian', subject: 'player', tier: 'filler', when: 'player.is.eastAsian' };
    expect(await outcomes(base, rule, evidenceAt([], players), metadata)).toMatchObject({
      'player/0': 'false', 'player/1': 'fired', 'player/2': 'hidden', 'player/22': 'false',
    });
    expect(await outcomes(modified, rule, evidenceAt([], players), metadata)).toMatchObject({
      'player/0': 'fired', 'player/1': 'false', 'player/2': 'hidden', 'player/22': 'false',
    });
  });

  it('should scale named and literal spans by game speed', async () => {
    await overlay.write('constants.json', { spans: { recent: 7, short: 0.5 }, weights: { testWeight: -2.5 } });
    const config = await overlay.load();
    const scaled = scaleEditorialConstants(config.constants, 0.67);
    expect(scaled).toMatchObject({ recent: 5, short: 1, long: 27, neighboring: config.constants.distances.neighboring });
    expect(scaled.settlers).toEqual(config.constants.types.settlers);
    expect(scaled.testWeight).toBe(-2.5);
    expect(resolveEditorialSpan(7, config.constants, 0.67)).toBe(5);
    expect(resolveEditorialSpan('recent', config.constants, 3)).toBe(21);
    expect(() => resolveEditorialSpan('neighboring', config.constants, 1)).toThrow(RangeError);
  });

  it('should save spans and weights at their Standard values', async () => {
    await overlay.write('constants.json', { spans: { recent: 7 }, weights: { testWeight: -2.5 } });
    const config = await overlay.load();
    const restored = await parseEditorialConfig(JSON.parse(JSON.stringify(config)));
    expect(restored).toEqual(config);
    expect(restored.constants.spans.recent).toBe(7);
    expect(restored.constants.weights.testWeight).toBe(-2.5);
  });

  it.each([
    { distances: { 'too-far': 10 } },
    { distances: { turn: 10 } },
    ...['values', 'triggerValues', 'group', 'subject', 'period', '$kind'].map(name => ({ sizes: { [name]: 1 } })),
    { sizes: { neighboring: 10 } },
    { tiers: { neighboring: 10 } },
    { tiers: { turn: 75 } },
    { weights: { filler: 10 } },
    { spans: { recent: 0 } },
    { shares: { dominant: 1.1 } },
    { types: { workers: ['Worker', 2] } },
    { shortcuts: { world: { alert: 'true' } } },
    { shortcuts: { city: { knows: 'true' } } },
    { terms: { 'too-far': '1' } },
    { terms: { turn: '1' } },
  ])('should reject the invalid or ambiguous overlay constant %o', async constants => {
    await overlay.write('constants.json', constants);
    await expect(overlay.load()).rejects.toMatchObject({ issues: expect.any(Array) });
  });

  describe('printable terms', () => {
    it('should load printable terms in the authored and serialized catalogue', async () => {
      const stock = await stockEditorialConfig();
      const terms = {
        capital: 'self.capital.name',
        ruler: "self.ideology == 'Order' ? 'the Party' : 'the Crown'",
      };
      await overlay.write('constants.json', { terms });
      const config = await overlay.load();
      expect(config.constants.terms).toEqual({ ...stock.constants.terms, ...terms });
      const restored = await parseEditorialConfig(JSON.parse(JSON.stringify(config)));
      expect(restored.constants.terms).toEqual(config.constants.terms);
      const { terms: _terms, ...constants } = config.constants;
      const withoutTerms = await parseEditorialConfig({ ...config, constants });
      expect(withoutTerms.constants.terms).toBeUndefined();
    });
  });
});
