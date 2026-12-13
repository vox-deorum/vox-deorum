/** Check coarse figures, anonymous names and rumor copy for stories the receiver knows only in part. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperAccess } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { editorialCoarseWordsSchema, scaleEditorialConstants, type EditorialCoarseWords } from '../../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions, parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import { anonymousName } from '../../../../../src/newspaper/editorial/facts/access.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { renderAuthoredText } from '../../../../../src/newspaper/editorial/presentation/issue.js';
import { evaluateTriggerRules } from '../../../../../src/newspaper/editorial/rules/evaluate.js';
import { createStoryMerger } from '../../../../../src/newspaper/editorial/selection/merge.js';
import { matchTemplates, printStyle, substitute } from '../../../../../src/newspaper/editorial/selection/templates.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { playerRow } from '../../../../helpers/newspaper-presentation.js';

/** Controlled coarse words, so the tests check which bucket prints rather than the stock wording. */
const coarse: EditorialCoarseWords = {
  numbers: [{ upTo: 4, word: 'FEW' }, { upTo: 999, word: 'MANY' }, { word: 'LOTS' }],
  population: [{ upTo: 999_999, word: 'TOWNSFOLK' }, { word: 'MULTITUDES' }],
  percentages: [{ upTo: 50, word: 'LOW' }, { word: 'HIGH' }],
};

const values = { count: 3, gold: 450, population: 10, happinessPercentage: 62, turnsLeft: 3, observedTurn: 42, city: 'Ostia 2' };
const text = '{{count|city|cities}}, {{gold}} gold, {{population}} people, {{happinessPercentage}}, {{turnsLeft}}, {{observedTurn}}, {{city}}';

let stock: Awaited<ReturnType<typeof stockEditorialConfig>>;
beforeAll(async () => { stock = await stockEditorialConfig(); });

describe('coarse story numbers', () => {
  it.each([
    ['a count', '{{count|city|cities}}', 'FEW cities'],
    ['an amount', '{{gold}}', 'MANY'],
    ['a population', '{{population}}', 'TOWNSFOLK'],
    ['a percentage', '{{happinessPercentage}}', 'HIGH'],
    ['a span of turns', '{{turnsLeft}}', '3 turns'],
    ['a turn point', '{{observedTurn}}', 'turn 42'],
    ['a name with digits', '{{city}}', 'Ostia 2'],
  ])('should print %s below the exact level as %s', (_, placeholder, expected) => {
    for (const level of ['coarse', 'rumor'] as const)
      expect(substitute(placeholder, values, undefined, { presentation: { level }, coarse })).toBe(expected);
  });

  it('should print exact figures for an exact story or without a word table', () => {
    // Size 10 prints on the census scale (about 631,000 residents) at every level.
    const exact = '3 cities, 450 gold, 630,000 people, 62 percent, 3 turns, turn 42, Ostia 2';
    expect(substitute(text, values, undefined, { presentation: { level: 'exact' }, coarse })).toBe(exact);
    expect(substitute(text, values, undefined, { presentation: { level: 'rumor' } })).toBe(exact);
  });

  it('should keep the receiver own figures exact below the exact level', () => {
    const mixed = { ourStrength: 20, theirStrength: 25, 'triggerValues.report.ourUnits': 3 };
    for (const level of ['coarse', 'rumor'] as const) {
      expect(substitute('Ours {{ourStrength}}, their {{theirStrength}}, {{triggerValues.report.ourUnits}} regiments',
        mixed, undefined, { presentation: { level }, coarse }))
        .toBe('Ours 20, their MANY, 3 regiments');
    }
  });

  it('should capitalize a coarse word that opens a sentence', () => {
    const lower = { ...coarse, numbers: [{ word: 'a few' }] };
    expect(substitute('{{count}} regiments marched.', { count: 3 }, '', { presentation: { level: 'coarse' }, coarse: lower }))
      .toBe('A few regiments marched.');
  });

  it('should coarsen figures in deal terms by the terms level and keep digits inside names', () => {
    const terms = { dealTerms: 'Rome provides 300 Gold and a B17 for 30 turns.', count: 2 };
    expect(substitute('{{dealTerms}} {{count}}', terms, undefined, { presentation: { level: 'exact', terms: 'coarse' }, coarse }))
      .toBe('Rome provides MANY Gold and a B17 for MANY turns. FEW');
    expect(substitute('{{dealTerms}}', terms, undefined, { presentation: { level: 'coarse', terms: 'exact' }, coarse }))
      .toBe(terms.dealTerms);
  });

  it('should reject a word table whose bounds would leave a bucket unreachable', () => {
    expect(editorialCoarseWordsSchema.safeParse(coarse).success).toBe(true);
    const unordered = { ...coarse, numbers: [{ upTo: 100, word: 'MANY' }, { upTo: 10, word: 'FEW' }, { word: 'LOTS' }] };
    expect(editorialCoarseWordsSchema.safeParse(unordered).success).toBe(false);
  });
});

describe('anonymous subjects', () => {
  it('should print a generic phrase from the pool, capitalized at the start of a sentence', () => {
    const style = { anonymousNames: ['a far land'], seed: 'story' };
    expect(substitute('{{rival}} marches. Word is {{rival}} wins.', { rival: anonymousName }, '', style))
      .toBe('A far land marches. Word is a far land wins.');
  });

  it('should keep the same phrase for the same story and fall back to readable text without a pool', () => {
    const style = { anonymousNames: ['one', 'two', 'three', 'four'], seed: 'story' };
    const first = substitute('{{rival}}', { rival: anonymousName }, undefined, style);
    expect(substitute('{{rival}}', { rival: anonymousName }, undefined, style)).toBe(first);
    expect(style.anonymousNames).toContain(first);
    expect(substitute('{{rival}}', { rival: anonymousName }).trim()).not.toBe('');
  });

  it('should not mark a generic phrase as a name', () => {
    const variant = { id: 'v', headline: 'h', body: ['b'], links: [] };
    const nodes = renderAuthoredText('{{rival}} and {{ally}}', { rival: anonymousName, ally: 'Rome' }, variant,
      ['rival', 'ally'], { anonymousNames: ['a far land'] });
    expect(nodes.filter(node => node.type === 'text' && node.isName).map(node => node.text)).toEqual(['Rome']);
  });
});

const names = ['France', 'Rome', 'Persia'];

/** Match a catalogue against the receiver, known exactly, and foreign players with the given grades. */
async function matchPlayers(config: EditorialConfig, grades: NewspaperAccess[]) {
  const players = [{ level: 'exact', source: 'party' } as NewspaperAccess, ...grades]
    .map((access, subjectID) => playerRow(subjectID, {}, 10, access));
  const facts = buildNewspaperFacts({
    request: { receiverPlayerID: 0, cutoffTurn: 10, previousCheckTurn: 8 },
    players, cities: [], events: [], comparisons: { players: [], cities: [] },
  }, { playerIdentities: Object.fromEntries(players.map((_, id) => [id, { name: names[id], major: true }])) });
  const compiled = await getEditorialExpressions(config);
  const batch = { facts, constants: scaleEditorialConstants(config.constants, 1) };
  const rules = await evaluateTriggerRules({ rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1 });
  return { candidates: await matchTemplates(rules.developments, config, compiled, batch), compiled, batch };
}

/** Build one player rule over the stock catalogue, reporting at the player's level unless `ruleLevel` is off. */
function catalogue(variants: unknown[],
  { defaults = {}, ruleLevel = true }: { defaults?: Record<string, unknown>; ruleLevel?: boolean } = {}) {
  return parseEditorialConfig({
    ...stock, defaults: { ...stock.defaults, ...defaults },
    triggers: [{
      id: 'report', subject: 'player', tier: 'filler', when: '!player.self', values: { rival: 'player.name' },
      ...(ruleLevel ? { access: 'player.access.level' } : {}),
    }],
    templates: [{ id: 'report', triggers: ['report'], tags: ['international'], variants }],
  });
}

/** Match the catalogue's rule against one foreign player with the given grade. */
async function story(config: EditorialConfig, access: NewspaperAccess) {
  const { candidates: [candidate] } = await matchPlayers(config, [access]);
  return candidate;
}

const plain = { id: 'plain', headline: '{{rival}} acts', body: ['{{rival}} acts.'] };
const rumored = { id: 'rumored', voice: 'rumor', stance: 'neutral', genre: 'report', headline: 'Word of {{rival}}', body: ['They say {{rival}} acts.'] };
const met: NewspaperAccess = { level: 'rumor', source: 'met' };

describe('rumor variants and the wrapper', () => {
  it('should tell a player story exactly unless its rule chooses the player level', async () => {
    const candidate = await story(await catalogue([plain, rumored], { ruleLevel: false }), met);
    expect(candidate.presentation).toBeUndefined();
    expect(candidate.variants.map(variant => variant.id)).toEqual(['plain']);
  });

  it('should wrap the ordinary copy of a rumor story that has no rumor variant, unless the switch is off', async () => {
    const wrapped = await story(await catalogue([plain]), met);
    expect(wrapped.variants.map(variant => variant.id)).toEqual(['plain']);
    expect(wrapped.presentation).toEqual({ level: 'rumor', wrap: true });
    const unwrapped = await story(await catalogue([plain], { defaults: { rumorWrapper: false } }), met);
    expect(unwrapped.presentation).toEqual({ level: 'rumor' });
  });

  it('should offer rumor variants only to rumor stories and mark only inexact ones', async () => {
    const config = await catalogue([plain, rumored]);
    const rumor = await story(config, met);
    expect(rumor.variants.map(variant => variant.id)).toEqual(['rumored']);
    expect(rumor.presentation).toEqual({ level: 'rumor' });
    const coarse = await story(config, { level: 'coarse', source: 'diplomat', points: 300 });
    expect(coarse.variants.map(variant => variant.id)).toEqual(['plain']);
    expect(coarse.presentation).toEqual({ level: 'coarse' });
    const exact = await story(config, { level: 'exact', source: 'diplomat', points: 900 });
    expect(exact.presentation).toBeUndefined();
  });

  it('should tell a merged story at the least exact level of the stories it combines', async () => {
    /** Merge an exactly known lead with a rumored member under the given merged variants. */
    const merged = async (variants: unknown[]) => {
      const config = await parseEditorialConfig({
        ...stock, constants: { ...stock.constants, coarse },
        triggers: [
          { id: 'lead', subject: 'player', tier: 'filler', when: "!player.self && player.access.level === 'exact'",
            values: { rival: 'player.name' }, access: 'player.access.level' },
          { id: 'tail', subject: 'player', tier: 'filler', when: "!player.self && player.access.level === 'rumor'",
            values: { rival: 'player.name' }, access: 'player.access.level' },
        ],
        templates: [
          { id: 'lead', triggers: ['lead'], tags: ['international'], variants: [plain],
            merge: { match: 'true', min: 1, values: { gold: '450' }, variants } },
          { id: 'tail', triggers: ['tail'], tags: ['international'], variants: [plain] },
        ],
      });
      const { candidates, compiled, batch } = await matchPlayers(config, [{ level: 'exact', source: 'diplomat', points: 900 }, met]);
      const merger = createStoryMerger(candidates, config, compiled, batch, new Map(), new Set())!;
      const [story] = await merger(candidates, () => true);
      return { story, config };
    };
    const combined = { id: 'combined', headline: '{{rival}} and others', body: ['{{merge.values.gold}} gold changed hands.'] };
    const whispered = { ...combined, id: 'whispered', voice: 'rumor', stance: 'neutral', genre: 'report' };

    const wrapped = await merged([combined]);
    expect(wrapped.story.mergedCandidateIds).toHaveLength(2);
    expect(wrapped.story.variants.map(variant => variant.id)).toEqual(['combined']);
    expect(wrapped.story.presentation).toEqual({ level: 'rumor', wrap: true });
    const printed = substitute(combined.body[0], wrapped.story.values, undefined, printStyle(wrapped.config, wrapped.story));
    expect(printed).toBe('MANY gold changed hands.');

    const voiced = await merged([combined, whispered]);
    expect(voiced.story.variants.map(variant => variant.id)).toEqual(['whispered']);
    expect(voiced.story.presentation).toEqual({ level: 'rumor' });
  });

  it('should let a variant test the story level', async () => {
    const conditional = { ...plain, id: 'conditional', when: "access.level === 'coarse'" };
    const config = await catalogue([plain, conditional]);
    expect((await story(config, { level: 'coarse', source: 'friendship' })).variants.map(variant => variant.id))
      .toEqual(['plain', 'conditional']);
    expect((await story(config, met)).variants.map(variant => variant.id)).toEqual(['plain']);
  });
});
