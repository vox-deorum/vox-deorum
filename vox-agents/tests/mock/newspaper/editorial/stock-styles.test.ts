/** Behavioral checks for the stock newspaper style preferences, one table per style family. */
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  NewspaperCongressObservation, NewspaperDiplomacySnapshot, NewspaperEvidence, NewspaperSnapshot,
} from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { getEditorialExpressions } from '../../../../src/newspaper/editorial/config/load.js';
import type { AuthoredVariant, EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { applyStylePreferences } from '../../../../src/newspaper/editorial/selection/styles.js';
import type { EditorialCandidate } from '../../../../src/newspaper/editorial/selection/templates.js';
import type { ChoiceExpressionErrors } from '../../../../src/newspaper/editorial/shared/eligibility.js';
import { relationship } from '../../../helpers/newspaper-diplomacy.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

type Relationship = NewspaperDiplomacySnapshot['relationships'][number];
type StyleTags = { voice?: string; stance?: string; genre?: string };
type StoryFacts = Partial<Pick<EditorialCandidate, 'importance' | 'tier' | 'urgent' | 'tags'>>;

/** One additional player the fixture exposes at the cutoff turn. */
interface OtherPlayer {
  id: number;
  values?: Record<string, unknown>;
  relationships?: Relationship[];
  major?: boolean;
}

/** One receiver city the fixture exposes with an optional unhappiness breakdown. */
interface FixtureCity {
  name: string;
  unhappiness?: unknown;
}

/** Optional players, relationships, cities, Congress record and receiver name a style test can add. */
interface FixtureExtra {
  others?: OtherPlayer[];
  relationships?: Relationship[];
  cities?: FixtureCity[];
  congress?: NewspaperEvidence['congress'];
  name?: string;
}

/** The receiver's situation: era, recorded player values and the extra evidence around it. */
interface Situation {
  era?: string;
  values?: Record<string, unknown>;
  extra?: FixtureExtra;
}

/**
 * Compare two variant weights, or a weight with a number. `before.<id>` reads the weight the
 * same variant had under the row's `before` situation.
 */
type Check = [string, '>' | '<' | '=', string | number];

/** One table row: the variants on offer, the story, the situation and the expected ordering. */
interface StyleRow extends Situation {
  name: string;
  styles: Record<string, StyleTags>;
  story?: StoryFacts;
  before?: Situation;
  checks: Check[];
}

let config: EditorialConfig;

/** Build a permitted snapshot with a predictable row reference. */
function snapshot(subjectID: number, turn: number, values: Record<string, unknown>): NewspaperSnapshot {
  return { subjectID, values, source: { table: 'PlayerSummaries', id: turn * 100 + subjectID, turn, createdAt: turn * 1000 } };
}

/** Pair a player row with the relationship entries that player observed. */
function diplomatic(
  row: NewspaperSnapshot, isMajor: boolean, relationships: Relationship[] = [],
): NewspaperDiplomacySnapshot {
  return { source: row.source, subjectID: row.subjectID, teamID: row.subjectID + 100, isMajor, relationships };
}

/** Build receiver evidence with optional other players, their relationships and the receiver's cities. */
function fixture(era: string, values: Record<string, unknown> = {}, extra: FixtureExtra = {}): NewspaperEvidence {
  const receiver = snapshot(0, 10, { Era: era, Gold: 20, ...values });
  const others = (extra.others ?? []).map(other => snapshot(other.id, 10, other.values ?? {}));
  const observations = [
    diplomatic(receiver, true, extra.relationships ?? []),
    ...(extra.others ?? []).map((other, index) => diplomatic(
      others[index], other.major ?? true, other.relationships ?? [],
    )),
  ];
  const cities = (extra.cities ?? []).map((city, index) => ({
    subjectID: 100 + index,
    source: { table: 'CityInformations' as const, id: 300 + index, turn: 10, createdAt: 10_000 },
    values: {
      OwnerID: 0, Name: city.name, IsCapital: index === 0 ? 1 : 0, X: index, Y: 0,
      ...(city.unhappiness === undefined ? {} : { UnhappinessSources: city.unhappiness }),
    },
  }));
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: 5, cutoffTurn: 10 },
    players: [receiver, ...others],
    cities, comparisons: { players: [], cities: [] }, events: [],
    ...(extra.congress ? { congress: extra.congress } : {}),
    diplomacy: { fromTurn: 5, baseline: [], history: observations, gaps: [] },
  };
}

/** Build one public Congress observation at the fixture cutoff turn. */
function congressEvidence(
  fields: Partial<NewspaperCongressObservation> = {},
): NewspaperEvidence['congress'] {
  return {
    observations: [{
      source: { table: 'VictoryProgress', id: 900, turn: 10, createdAt: 10_000 },
      available: true,
      votingNow: false,
      activeResolutions: [],
      proposals: [],
      ...fields,
    }],
  };
}

/** Build one authored variant whose style starts at general, neutral and report. */
function variant(id: string, style: StyleTags = {}): AuthoredVariant {
  return {
    id, headline: id, body: [id],
    voice: style.voice ?? 'general',
    stance: style.stance ?? 'neutral',
    genre: style.genre ?? 'report',
    weight: { base: 1, adjustments: [] },
    links: [],
  };
}

/** Build a selected candidate with explicit style variants and story facts. */
function styleCandidate(id: string, variants: EditorialCandidate['variants'], facts: StoryFacts = {}): EditorialCandidate {
  return {
    id, subject: `player/${id}`, period: { from: 5, to: 10 }, triggerIds: [], ruleIds: [], templateIds: [],
    seriesKeys: [], tier: facts.tier ?? 'routine', tags: facts.tags ?? [], importance: facts.importance ?? 50, urgent: facts.urgent ?? false,
    weight: 1, variants,
    variantWeights: Object.fromEntries(variants.map(item => [item.id, 1])),
    variantSources: {}, variantBindings: {}, values: {}, sources: [], fingerprint: id,
  };
}

/** Apply the stock style rules to selected candidates against one receiver fixture. */
async function applyStock(
  candidates: EditorialCandidate[], era: string, values: Record<string, unknown> = {}, extra: FixtureExtra = {},
) {
  const compiled = await getEditorialExpressions(config);
  const choiceErrors: ChoiceExpressionErrors = new Map();
  const metadata = extra.name ? { playerIdentities: { 0: { name: extra.name } } } : {};
  const result = await applyStylePreferences(candidates, compiled, {
    constants: {},
    facts: buildNewspaperFacts(fixture(era, values, extra), metadata, {
      ideologies: config.constants.types.ideologies,
    }),
  }, choiceErrors);
  return { ...result, choiceErrors };
}

/** Variants that differ only in stance, beside a neutral one. */
const stances = (...ids: string[]) => Object.fromEntries([...ids.map(id => [id, { stance: id }]), ['neutral', {}]]);
/** Variants that differ only in genre, beside a report. */
const genres = (...ids: string[]) => Object.fromEntries([...ids.map(id => [id, { genre: id }]), ['report', {}]]);
/** Variants that differ only in voice. */
const voices = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, { voice: id }]));

/** Three cities whose most common top cause of unhappiness is the given one. */
const leadingCause = (cause: string, other = 'Gold') => ({ cities: [
  { name: 'Paris', unhappiness: { [cause]: 4 } },
  { name: 'Orleans', unhappiness: { [cause]: 2 } },
  { name: 'Lyon', unhappiness: { [other]: 2 } },
] });

/** A war with player 1, with the given relationship details. */
const atWar = (extra: Partial<Relationship>) => ({ others: [{ id: 1 }], relationships: [relationship(1, 'war', extra)] });

/** Run one row and check every ordering it expects. */
async function expectRow({ name, styles, story, era = 'Modern Era', values, extra, before, checks }: StyleRow) {
  const candidate = styleCandidate(name, Object.entries(styles).map(([id, tags]) => variant(id, tags)), story);
  /** Weights for the row's candidate in one situation. */
  const weigh = async (situation: Situation) => (await applyStock(
    [candidate], situation.era ?? era, situation.values, situation.extra,
  )).selected[0].variantWeights;
  const weights = await weigh({ era, values, extra });
  const earlier = before ? await weigh(before) : {};
  for (const [left, op, right] of checks) {
    const value = typeof right === 'number' ? right
      : right.startsWith('before.') ? earlier[right.slice('before.'.length)] : weights[right];
    const label = `${left} ${op} ${right}`;
    if (op === '>') expect(weights[left], label).toBeGreaterThan(value);
    else if (op === '<') expect(weights[left], label).toBeLessThan(value);
    else expect(weights[left], label).toEqual(value);
  }
}

describe('stock newspaper styles', () => {
  beforeAll(async () => {
    config = await stockEditorialConfig();
  });

  describe('voice by era', () => {
    it.each<StyleRow>([
      { name: 'Ancient era', era: 'Ancient Era', styles: voices('general', 'spoken', 'broadcast', 'feed'),
        checks: [['broadcast', '=', 0], ['feed', '=', 0], ['general', '<', 'spoken']] },
      { name: 'Atomic era', era: 'Atomic Era', styles: voices('broadcast', 'spoken', 'feed'),
        checks: [['spoken', '<', 'broadcast'], ['feed', '=', 0]] },
      { name: 'Information era', era: 'Information Era', styles: voices('broadcast', 'spoken', 'feed'),
        checks: [['spoken', '<', 'broadcast'], ['feed', '>', 'broadcast']] },
      { name: 'Future era', era: 'Future Era', styles: voices('broadcast', 'spoken', 'feed'),
        checks: [['spoken', '<', 'broadcast'], ['feed', '>', 'broadcast']] },
    ])('should weigh voices that fit the $name', expectRow);

    it('should keep the original draw when separate rules exclude every voice', async () => {
      const candidate = styleCandidate('modern-only', ['broadcast', 'feed'].map(id => variant(id, { voice: id })));
      const { selected } = await applyStock([candidate], 'Ancient Era');
      expect(selected[0].variantWeights).toEqual({ broadcast: 1, feed: 1 });
    });
  });

  describe('genre and stance by story', () => {
    it.each<StyleRow>([
      { name: 'discourage a joke on an urgent story', story: { urgent: true }, styles: genres('joke'), checks: [['joke', '<', 'report']] },
      { name: 'raise an editorial on an important story', story: { importance: 90 }, styles: genres('editorial'), checks: [['editorial', '>', 'report']] },
      { name: 'raise a proverb above a ledger on a religion story', story: { tags: ['religion'] },
        styles: genres('proverb', 'ledger'), checks: [['proverb', '>', 'ledger']] },
      { name: 'leave a proverb and a ledger equal on a cities story', story: { tags: ['cities'] },
        styles: genres('proverb', 'ledger'), checks: [['proverb', '=', 'ledger']] },
      { name: 'raise a report above a joke on a military story', story: { tags: ['military'] }, styles: genres('joke'), checks: [['report', '>', 'joke']] },
      { name: 'raise a notice above an anecdote on a diplomacy story', story: { tags: ['diplomacy'] },
        styles: genres('notice', 'anecdote'), checks: [['notice', '>', 'anecdote']] },
      { name: 'put an obituary below a report on a science story', story: { tags: ['science'] }, styles: genres('obituary'), checks: [['obituary', '<', 'report']] },
      { name: 'weight an obituary on a military story higher at war than at peace', story: { tags: ['military'] },
        styles: genres('obituary'), extra: atWar({ warScore: 0 }), before: {}, checks: [['obituary', '>', 'before.obituary']] },
      { name: 'raise a local stance on city and domestic news', story: { tags: ['cities', 'domestic'] },
        styles: stances('local'), checks: [['local', '>', 'neutral']] },
    ])('should $name', expectRow);
  });

  describe('policies and ideologies', () => {
    it.each<StyleRow>([
      { name: 'raise devout and lower rationalist under Fealty', era: 'Medieval Era', values: { PolicyBranches: { Fealty: ['A'] } },
        styles: stances('devout', 'rationalist'), checks: [['devout', '>', 'neutral'], ['rationalist', '<', 'neutral']] },
      { name: 'raise elitist and lower environmentalist under Industry', era: 'Industrial Era', values: { PolicyBranches: { Industry: ['A'] } },
        styles: stances('elitist', 'environmentalist'), checks: [['elitist', '>', 'neutral'], ['environmentalist', '<', 'neutral']] },
      { name: 'leave devout equal to neutral without recorded policy branches',
        styles: stances('devout'), checks: [['devout', '=', 'neutral']] },
      { name: 'raise a joke under Order', era: 'Industrial Era', values: { PolicyBranches: { Order: ['A'] } },
        styles: genres('joke'), checks: [['joke', '>', 'report']] },
      { name: 'lower a government-critical letter under Autocracy', era: 'Industrial Era', values: { PolicyBranches: { Autocracy: ['A'] } },
        styles: { critical: { stance: 'government-critical', genre: 'letter' }, neutral: {} }, checks: [['critical', '<', 'neutral']] },
      // Each ideology row compares with the same era and story without the ideology.
      { name: 'raise tabloid and feed voices under Freedom', era: 'Information Era', values: { PolicyBranches: { Freedom: ['A'] } },
        before: {}, styles: voices('general', 'tabloid', 'feed'),
        checks: [['tabloid', '>', 'before.tabloid'], ['feed', '>', 'before.feed']] },
      { name: 'raise press and pamphlet voices under Order', era: 'Industrial Era', values: { PolicyBranches: { Order: ['A'] } },
        before: {}, styles: voices('general', 'press', 'pamphlet'),
        checks: [['press', '>', 'before.press'], ['pamphlet', '>', 'before.pamphlet']] },
      { name: 'raise broadcast and crier voices under Autocracy', values: { PolicyBranches: { Autocracy: ['A'] } },
        before: {}, styles: voices('general', 'broadcast', 'crier'),
        checks: [['broadcast', '>', 'before.broadcast'], ['crier', '>', 'before.crier']] },
    ])('should $name', expectRow);
  });

  describe('religion and happiness', () => {
    const faithStances = stances('devout', 'pluralist');
    it.each<StyleRow>([
      { name: 'raise devout and lower pluralist with a founded religion', values: { FoundedReligion: 'X' },
        styles: faithStances, checks: [['devout', '>', 'neutral'], ['pluralist', '<', 'neutral']] },
      { name: 'raise pluralist without a founded religion', values: { FoundedReligion: null },
        styles: faithStances, checks: [['pluralist', '>', 'neutral']] },
      ...[-1, '', {}, undefined].map((founded): StyleRow => ({
        name: `ignore the founded religion reading ${JSON.stringify(founded)}`, values: { FoundedReligion: founded },
        styles: faithStances, checks: [['devout', '=', 'neutral'], ['pluralist', '=', 'neutral']] })),
      { name: 'lift traditional when the majority faith differs from the founded one', values: { FoundedReligion: 'X', MajorityReligion: 'Y' },
        styles: stances('traditional'), checks: [['traditional', '>', 'neutral']] },
      { name: 'leave traditional unchanged when the majority faith is the founded one', values: { FoundedReligion: 'X', MajorityReligion: 'X' },
        styles: stances('traditional'), checks: [['traditional', '=', 'neutral']] },
      ...[-1, '', {}, undefined].map((majority): StyleRow => ({
        name: `ignore the majority faith reading ${JSON.stringify(majority)}`, values: { FoundedReligion: 'X', MajorityReligion: majority },
        styles: stances('traditional'), checks: [['traditional', '=', 'neutral']] })),
      { name: 'ignore a majority faith when the founded religion is unreadable', values: { FoundedReligion: -1, MajorityReligion: 'Y' },
        styles: stances('traditional'), checks: [['traditional', '=', 'neutral']] },
      // Happiness is left unrecorded, so only the golden-age status decides.
      { name: 'lift pro-government and artistic during an active golden age', values: { GoldenAge: '5 turns remaining' },
        styles: stances('pro-government', 'artistic'), checks: [['pro-government', '>', 'neutral'], ['artistic', '>', 'neutral']] },
      { name: 'leave pro-government and artistic unchanged while a golden age is stalled', values: { GoldenAge: 'Need More Happiness' },
        styles: stances('pro-government', 'artistic'), checks: [['pro-government', '=', 'neutral'], ['artistic', '=', 'neutral']] },
      { name: 'raise populist during a deficit', values: { GoldPerTurn: -4 }, styles: stances('populist'), checks: [['populist', '>', 'neutral']] },
    ])('should $name', expectRow);
  });

  describe('city unhappiness', () => {
    it.each<StyleRow>([
      { name: 'raise populist, a letter and lower elitist when poverty leads', extra: leadingCause('Gold', 'Culture'),
        styles: { ...stances('populist', 'elitist'), letter: { genre: 'letter' }, report: {} },
        checks: [['populist', '>', 'neutral'], ['elitist', '<', 'neutral'], ['letter', '>', 'report']] },
      { name: 'raise artistic and an anecdote when boredom leads', extra: leadingCause('Culture'),
        styles: { ...stances('artistic'), anecdote: { genre: 'anecdote' }, report: {} },
        checks: [['artistic', '>', 'neutral'], ['anecdote', '>', 'report']] },
      { name: 'raise devout and pluralist when religious unrest leads', extra: leadingCause('Religion'),
        styles: stances('devout', 'pluralist'), checks: [['devout', '>', 'neutral'], ['pluralist', '>', 'neutral']] },
      { name: 'raise local and lower national when isolation leads', extra: leadingCause('Isolation', 'Culture'),
        styles: stances('local', 'national'), checks: [['local', '>', 'neutral'], ['national', '<', 'neutral']] },
      { name: 'raise environmentalist and lower industrialist when specialists lead', extra: leadingCause('Specialists', 'Culture'),
        styles: stances('environmentalist', 'industrialist'), checks: [['environmentalist', '>', 'neutral'], ['industrialist', '<', 'neutral']] },
      { name: 'raise an analysis when illiteracy leads', extra: leadingCause('Science'),
        styles: genres('analysis'), checks: [['analysis', '>', 'report']] },
      { name: 'leave populist unchanged when one city of five has poverty as its top cause', extra: { cities: [
        { name: 'Paris', unhappiness: { Gold: 5 } }, ...['Orleans', 'Lyon', 'Tours', 'Marseille'].map(name => ({ name, unhappiness: { Culture: 2 } })),
      ] }, styles: stances('populist'), checks: [['populist', '=', 'neutral']] },
      { name: 'leave populist unchanged without visible cities', styles: stances('populist'), checks: [['populist', '=', 'neutral']] },
    ])('should $name', expectRow);
  });

  describe('era fit', () => {
    it.each(['environmentalist', 'industrialist'])('should suppress %s before the Industrial era and keep it after', async stance => {
      await expectRow({ name: stance, era: 'Ancient Era', styles: stances(stance), checks: [[stance, '<', 'neutral']] });
      await expectRow({ name: stance, era: 'Modern Era', styles: stances(stance), checks: [[stance, '=', 'neutral']] });
    });
  });

  describe('war and diplomacy', () => {
    it.each<StyleRow>([
      { name: 'lower hawkish and raise conciliatory under war weariness', extra: atWar({ warScore: 0, warWeariness: 60 }),
        styles: stances('hawkish', 'conciliatory'), checks: [['hawkish', '<', 'neutral'], ['conciliatory', '>', 'neutral']] },
      { name: 'raise government-critical and conciliatory and lower hawkish while losing a war', extra: atWar({ warScore: -30 }),
        styles: stances('government-critical', 'hawkish', 'conciliatory'),
        checks: [['government-critical', '>', 'neutral'], ['hawkish', '<', 'neutral'], ['conciliatory', '>', 'neutral']] },
      { name: 'raise hawkish while winning a war', extra: atWar({ warScore: 30 }), styles: stances('hawkish'), checks: [['hawkish', '>', 'neutral']] },
      { name: 'raise hawkish when two players have denounced the receiver', extra: {
        others: [{ id: 1 }, { id: 2 }],
        relationships: [relationship(1, 'war', { warScore: 0, denouncedByThem: true }), relationship(2, 'peace', { denouncedByThem: true })],
      }, styles: stances('hawkish'), checks: [['hawkish', '>', 'neutral']] },
      { name: 'raise national for a large nation', values: { Cities: 8 }, styles: stances('national'), checks: [['national', '>', 'neutral']] },
      { name: 'lift local and lower national for a small nation', values: { Cities: 2 },
        styles: stances('local', 'national'), checks: [['local', '>', 'neutral'], ['national', '<', 'neutral']] },
      { name: 'lift national for the world leader', values: { Score: 80 },
        extra: { others: [{ id: 1, values: { Score: 50 } }, { id: 2, values: { Score: 10 } }] },
        styles: stances('national'), checks: [['national', '>', 'neutral']] },
      { name: 'raise government-critical and lower pro-government in last place', values: { Score: 10 },
        extra: { others: [{ id: 1, values: { Score: 50 } }, { id: 2, values: { Score: 80 } }] },
        styles: stances('government-critical', 'pro-government'), checks: [['government-critical', '>', 'neutral'], ['pro-government', '<', 'neutral']] },
      { name: 'raise government-critical and traditional and lower pro-government for a vassal',
        extra: { others: [{ id: 1 }], relationships: [relationship(1, 'peace', { master: 'voluntary' })] },
        styles: stances('government-critical', 'traditional', 'pro-government'),
        checks: [['government-critical', '>', 'neutral'], ['traditional', '>', 'neutral'], ['pro-government', '<', 'neutral']] },
      { name: 'raise national for a master',
        extra: { others: [{ id: 1 }], relationships: [relationship(1, 'peace', { vassal: 'voluntary' })] },
        styles: stances('national'), checks: [['national', '>', 'neutral']] },
    ])('should $name', expectRow);
  });

  describe('world congress', () => {
    const resolution = (name: string) => ({ congress: congressEvidence({ activeResolutions: [{ name }] }) });
    it.each<StyleRow>([
      { name: 'raise artistic and lower rationalist while the arts resolution is active', extra: resolution('Endowment for the Arts'),
        styles: stances('artistic', 'rationalist'), checks: [['artistic', '>', 'neutral'], ['rationalist', '<', 'neutral']] },
      { name: 'raise conciliatory and lower hawkish for Global Peace Accords', extra: resolution('Global Peace Accords'), before: {},
        styles: stances('conciliatory', 'hawkish'), checks: [['conciliatory', '>', 'before.conciliatory'], ['hawkish', '<', 'before.hawkish']] },
      { name: 'favor a matching World Ideology', values: { PolicyBranches: { Order: ['A'] } }, extra: resolution('World Ideology: Order'),
        styles: stances('pro-government', 'government-critical'), checks: [['pro-government', '>', 'neutral'], ['government-critical', '=', 'neutral']] },
      { name: 'oppose a different World Ideology', values: { PolicyBranches: { Order: ['A'] } }, extra: resolution('World Ideology: Freedom'),
        styles: stances('pro-government', 'government-critical'), checks: [['government-critical', '>', 'neutral'], ['pro-government', '=', 'neutral']] },
      { name: 'lift an analysis during a voting session on an international story', story: { tags: ['international'] },
        extra: { congress: congressEvidence({ votingNow: true }) }, styles: genres('analysis'), checks: [['analysis', '>', 'report']] },
      { name: 'leave an analysis unchanged during a voting session on a cities story', story: { tags: ['cities'] },
        extra: { congress: congressEvidence({ votingNow: true }) }, styles: genres('analysis'), checks: [['analysis', '=', 'report']] },
      { name: 'leave artistic unchanged without a congress fact', styles: stances('artistic'), checks: [['artistic', '=', 'neutral']] },
      { name: 'leave artistic unchanged for an unavailable league',
        extra: { congress: congressEvidence({ available: false, activeResolutions: [{ name: 'Endowment for the Arts' }] }) },
        styles: stances('artistic'), checks: [['artistic', '=', 'neutral']] },
      { name: 'leave artistic unchanged without an active resolutions field',
        extra: { congress: congressEvidence({ activeResolutions: undefined }) },
        styles: stances('artistic'), checks: [['artistic', '=', 'neutral']] },
    ])('should $name', expectRow);
  });

  describe('rule evaluation', () => {
    it('should record no choice error when every stock style is in play', async () => {
      const styles = config.styles;
      if (!styles) throw new Error('The stock catalogue has no style definitions.');
      const story = {
        importance: 90, urgent: true,
        tags: [
          'cities', 'domestic', 'military', 'international', 'religion', 'wonders', 'science',
          'diplomacy', 'city-states', 'congress',
        ],
      };
      const all = [
        styleCandidate('voices', styles.voice.map(({ id }) => variant(id, { voice: id })), story),
        styleCandidate('stances', styles.stance.map(({ id }) => variant(id, { stance: id })), story),
        styleCandidate('genres', styles.genre.map(({ id }) => variant(id, { genre: id })), story),
      ];
      const values = {
        PolicyBranches: { Order: ['A'], Fealty: ['B'], Tradition: ['C'] },
        FoundedReligion: 'X',
        HappinessPercentage: 30,
        GoldenAge: '5 turns remaining',
        GoldPerTurn: -4,
      };
      const situations: FixtureExtra[] = [
        // The settled receiver has no visible cities, so the city rules still run with an empty list.
        {},
        // A readable breakdown in every city exercises the city rules with matching top causes.
        { cities: [
          { name: 'Paris', unhappiness: { Gold: 5 } },
          { name: 'Orleans', unhappiness: { Gold: 4 } },
          { name: 'Lyon', unhappiness: { Gold: 3 } },
          { name: 'Tours', unhappiness: { Gold: 2 } },
          { name: 'Marseille', unhappiness: { Culture: 4 } },
          { name: 'Rouen', unhappiness: { Culture: 3 } },
          { name: 'Grenoble', unhappiness: { Science: 3 } },
          { name: 'Dijon', unhappiness: { Religion: 2 } },
          { name: 'Amiens', unhappiness: { Isolation: 2 } },
          { name: 'Brest', unhappiness: { PillagedTiles: 2 } },
        ] },
        // A missing breakdown and an empty breakdown must leave the city rules unchanged.
        { cities: [{ name: 'Paris' }, { name: 'Orleans', unhappiness: {} }] },
        // The receiver is at war with a neighbor, so the pair and relation rules evaluate too.
        {
          others: [{ id: 1 }, { id: 2 }],
          relationships: [
            relationship(1, 'war', { warScore: -30, warWeariness: 60, denouncedByThem: true }),
            relationship(2, 'peace', { denouncedByThem: true }),
          ],
        },
        // A recorded Congress exercises every resolution, proposal, session and project rule.
        { name: 'Receiver', congress: congressEvidence({
          votingNow: true,
          activeResolutions: [
            'Endowment for the Arts', 'World Science Initiative', 'World Religion: X', 'Global Peace Accords',
            'Casus Belli', 'Cold War', 'Cultural Heritage Sites', 'Historical Landmarks', 'Natural Heritage Sites',
            'Scholars in Residence', 'Passport System', 'Travel Ban', 'Decolonization', 'Global Liberation',
            'World Ideology: Order', 'World Ideology: Freedom', 'Sanction: Receiver', "World's Fair", 'Treasure Fleet',
          ].map(name => ({ name })),
          proposals: [
            { name: 'World Science Initiative', isEnact: true, proposer: 'Receiver' },
            { name: 'International Games', isEnact: true },
            { name: 'Global Wargames', isEnact: true },
            { name: 'International Space Station', isEnact: true },
          ],
        }) },
        // An unavailable league keeps its recorded agenda out of every Congress rule.
        { congress: congressEvidence({
          available: false,
          activeResolutions: [{ name: 'Endowment for the Arts' }],
          proposals: [{ name: 'Endowment for the Arts', isEnact: true, proposer: 'Receiver' }],
        }) },
        // An available league without an agenda field exercises the guarded session rules.
        { congress: congressEvidence({
          votingNow: false, expectedSessionTurn: 10, activeResolutions: undefined, proposals: undefined,
        }) },
      ];
      for (const extra of situations)
        expect((await applyStock(all, 'Ancient Era', values, extra)).choiceErrors.size).toBe(0);
    });
  });
});
