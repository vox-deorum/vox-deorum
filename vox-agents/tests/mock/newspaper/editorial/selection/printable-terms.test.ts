/** Check printable term evaluation, placeholder merging and per-variant evidence. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { evaluateEditorialTerms, runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';
import { scaleEditorialConstants } from '../../../../../src/newspaper/editorial/config/constants.js';
import { prepareEditorialExpressions } from '../../../../../src/newspaper/editorial/config/expressions.js';
import { parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { evaluateTriggerRules } from '../../../../../src/newspaper/editorial/rules/evaluate.js';
import { matchTemplates } from '../../../../../src/newspaper/editorial/selection/templates.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';

/** Build a catalogue whose terms and variants exercise every printable result. */
async function catalogue() {
  const base = await stockEditorialConfig();
  return parseEditorialConfig({
    ...base,
    constants: {
      ...base.constants,
      terms: {
        ...base.constants.terms,
        ruler: "self.ideology == 'Order' ? 'the Party' : 'the Crown'",
        capital: 'self.capital.name',
        zero: '0',
        missing: 'undefined',
        flag: 'true',
        empty: "''",
        broken: 'unboundTermName',
        hidden: 'self.notARecordedFact',
      },
    },
    triggers: [{ id: 'report', subject: 'world', tier: 'filler', when: 'true' }],
    templates: [{
      id: 'report', triggers: ['report'], tags: [], weight: { base: 1 },
      variants: [
        {
          id: 'printed', headline: '{{terms.ruler}} rules',
          body: ['The {{terms.civilizationAdjective}} capital of {{terms.capital}} reports {{terms.zero}} voices.'],
          links: [{ placeholder: 'terms.capital', label: 'Visit {{terms.capital}}', target: { type: 'screen', screen: 'map' } }],
          weight: { base: 1 },
        },
        { id: 'plain', headline: 'Plain report', body: ['No terms here.'], weight: { base: 1 } },
        {
          id: 'emptyLink', headline: 'Empty link', body: ['See {{terms.empty}}.'],
          links: [{ placeholder: 'terms.empty', label: '{{terms.empty}}', target: { type: 'screen', screen: 'map' } }],
          weight: { base: 1 },
        },
        { id: 'missing', headline: '{{terms.missing}}', body: ['Hidden.'], weight: { base: 1 } },
      ],
    }],
  });
}

describe('printable terms', () => {
  const citySource = { table: 'CityInformations' as const, id: 201, turn: 10, createdAt: 10_000 };
  const owner = {
    subjectID: 0,
    source: { table: 'PlayerSummaries' as const, id: 2, turn: 10, createdAt: 10 },
    values: { PolicyBranches: { Order: [] } },
  };
  const city = { subjectID: 11, source: citySource, values: { OwnerID: 0, Name: 'Paris', IsCapital: 1 } };
  const evidence: NewspaperEvidence = {
    request: { receiverPlayerID: 0, cutoffTurn: 10, previousCheckTurn: 8, historyFromTurn: 5 },
    players: [owner], cities: [city], events: [], comparisons: { players: [], cities: [] },
    history: {
      fromTurn: 5, baseline: { players: [], cities: [] },
      snapshots: { players: [owner], cities: [city] }, events: [], gaps: [],
    },
  };
  let config: Awaited<ReturnType<typeof catalogue>>;
  let facts: ReturnType<typeof buildNewspaperFacts>;
  let compiled: Awaited<ReturnType<typeof prepareEditorialExpressions>>;
  let batch: { facts: typeof facts; constants: ReturnType<typeof scaleEditorialConstants> };
  let terms: Awaited<ReturnType<typeof evaluateEditorialTerms>>;

  beforeAll(async () => {
    config = await catalogue();
    facts = buildNewspaperFacts(
      evidence,
      { playerIdentities: { 0: { name: 'France', leader: 'Napoleon', major: true } } },
      { ideologies: config.constants.types.ideologies },
    );
    compiled = await prepareEditorialExpressions(config);
    batch = { facts, constants: scaleEditorialConstants(config.constants, 1) };
    terms = await evaluateEditorialTerms(compiled, batch);
  });

  it('should evaluate usable terms with their sources and leave out unusable ones', () => {
    expect(terms.get('civilization')).toEqual({ value: 'France', sources: [owner.source] });
    expect(terms.get('leader')).toEqual({ value: 'Napoleon', sources: [owner.source] });
    expect(terms.get('civilizationAdjective')).toEqual({ value: 'French', sources: [owner.source] });
    expect(terms.get('ruler')?.value).toBe('the Party');
    expect(terms.get('capital')?.value).toBe('Paris');
    expect(terms.get('capital')?.sources).toEqual(expect.arrayContaining([citySource]));
    expect(terms.get('zero')?.value).toBe(0);
    expect(terms.get('empty')?.value).toBe('');
    for (const name of ['missing', 'flag', 'broken', 'hidden']) expect(terms.has(name), name).toBe(false);
  });

  it('should offer only variants whose terms print and cite term sources only for those variants', async () => {
    const rules = await evaluateTriggerRules({
      rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1,
    });
    const candidates = await matchTemplates(rules.developments, config, compiled, batch, undefined, terms);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].values).toMatchObject({
      'terms.civilizationAdjective': 'French',
      'terms.ruler': 'the Party', 'terms.capital': 'Paris', 'terms.zero': 0,
    });
    // A link printed in the body needs a nonempty label, and a missing term removes its variant.
    expect(candidates[0].variants.map((variant) => variant.id)).toEqual(['printed', 'plain']);
    expect(candidates[0].variantSources.printed).toEqual(expect.arrayContaining([citySource]));
    expect(candidates[0].variantSources.plain).toEqual([]);
  });

  it('should report a failing term in the decision but not a hidden fact read', async () => {
    const checked = await runEditorialCheck({
      campaignId: 'campaign', timelineId: 'timeline', receiver: { playerId: 0, label: 'France' },
      evidence, facts, speedMultiplier: 1, state: createInitialPublicationState(),
      config: { ...config, templates: [] },
    });
    expect(checked.decision.choiceErrors).toEqual([
      expect.objectContaining({ message: expect.stringContaining('unboundTermName') }),
    ]);
  });
});
