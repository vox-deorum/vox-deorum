/** Behavioral checks for style preferences on prose draws and for reader votes on story ranking. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createInitialPublicationState, type PublicationState, type PublishedItemRecord } from '../../../../src/newspaper/contracts/publication.js';
import { editorialConfigSchema, type EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { check, engineConfig, fixture, historyItem, snapshot } from '../../../helpers/newspaper-engine.js';

let config: EditorialConfig;

/** Build a catalogue whose ledger story prints one styled template with the supplied rules and variant styles. */
function styleCatalogue(
  rules: NonNullable<EditorialConfig['styles']>['rules'],
  variants: { id: string; stance: string; genre: string }[] = [
    { id: 'letter', stance: 'neutral', genre: 'letter' },
    { id: 'report', stance: 'neutral', genre: 'report' },
  ],
  tags: string[] = [],
): EditorialConfig {
  return editorialConfigSchema.parse({
    ...config,
    styles: {
      voice: [{ id: 'general' }],
      stance: [{ id: 'neutral' }, { id: 'pro-government' }, { id: 'government-critical' }],
      genre: [{ id: 'report' }, { id: 'letter' }], rules,
    },
    templates: [{
      id: 'styled', triggers: ['ledger'], tags, weight: { base: 1 },
      variants: variants.map(variant => ({
        ...variant, headline: variant.id, body: [variant.id], voice: 'general', weight: { base: 1 },
      })),
    }],
  });
}

/** Publish the styled ledger story and give each variant's chance in its prose draw. */
async function drawOdds(catalogue: EditorialConfig): Promise<Record<string, number>> {
  const result = await check(fixture(), undefined, catalogue, 'branch', 'campaign', 4);
  if (result.status !== 'published') throw new Error(result.reason);
  const article = result.state.issues[0].items.find(item => item.templateIds.includes('styled'));
  if (!article) throw new Error('The styled story did not print.');
  const options = result.decision.variantDraws![article.id];
  const total = options.reduce((sum, option) => sum + option.drawWeight, 0);
  return Object.fromEntries(options.map(option => [option.id, option.drawWeight / total]));
}

describe('editorial engine style and feedback', () => {
  beforeAll(async () => {
    config = await engineConfig();
  });

  describe('style preferences', () => {
    it('should prefer a tag combination using visible happiness without changing eligibility or story selection', async () => {
      const prose = { headline: 'Settlers', body: ['The town trained settlers.'], voice: 'general', weight: { base: 1 } };
      const tagged = editorialConfigSchema.parse({
        ...config,
        styles: {
          voice: [{ id: 'general' }], stance: [{ id: 'neutral' }, { id: 'pro-government' }],
          genre: [{ id: 'report' }, { id: 'letter' }],
          rules: [{
            id: 'happy-letters', match: { stance: 'pro-government', genre: 'letter' },
            when: "(self.knows('happinessPercentage') && self.happinessPercentage > 50) || " +
              "(subject.kind === 'city' && city.own && city.knows('happinessDelta') && city.happinessDelta > 0)",
            multiplier: 4,
          }],
        },
        triggers: [{ id: 'settlers', subject: 'city', tier: 'notable', when: 'city.own', adjust: '10' }],
        templates: [{ id: 'settlers', triggers: ['settlers'], tags: [], weight: { base: 1 }, variants: [
          { ...prose, id: 'ineligible', stance: 'pro-government', genre: 'letter', when: 'false', weight: { base: 1000 } },
          { ...prose, id: 'supportive-letter', stance: 'pro-government', genre: 'letter' },
          { ...prose, id: 'supportive-report', stance: 'pro-government', genre: 'report' },
          { ...prose, id: 'neutral-letter', stance: 'neutral', genre: 'letter' },
        ] }],
      });
      const unweighted = { ...tagged, styles: { ...tagged.styles!, rules: [] } };
      const campaigns = Array.from({ length: 12 }, (_, i) => `campaign-${i}`);
      /** Run one city story with independent national and local readings. */
      async function publish(campaign: string, national?: number, local?: number, catalogue = tagged) {
        const evidence = fixture();
        if (national !== undefined) evidence.players[0].values.HappinessPercentage = national;
        const values = { OwnerID: 0, Name: 'Tours', ...(local === undefined ? {} : { HappinessDelta: local }) };
        evidence.cities.push({
          subjectID: 2, source: { table: 'CityInformations', id: 42, turn: 10, createdAt: 10_000 }, values,
        });
        const result = await check(evidence, createInitialPublicationState(), catalogue, 'branch', campaign, 4);
        if (result.status !== 'published') throw new Error(result.reason);
        const article = result.state.issues[0].items.find(entry => entry.templateIds.includes('settlers'));
        if (!article) throw new Error('The settler story did not print.');
        const pool = Object.fromEntries(result.decision.variantDraws![article.id].map(option => [option.id, option.drawWeight]));
        return { decision: result.decision, articleSources: article.sources, variant: result.decision.selectedVariants[article.id], pool };
      }
      /** Publish the story in every campaign with the same readings. */
      const everyCampaign = (national?: number, local?: number, catalogue = tagged) =>
        Promise.all(campaigns.map(campaign => publish(campaign, national, local, catalogue)));
      const chosen = (runs: { variant: string }[]) => runs.map(run => run.variant);
      const letters = (runs: { variant: string }[]) => runs.filter(run => run.variant === 'supportive-letter').length;

      const baseline = await everyCampaign(70, undefined, unweighted);
      const happier = await everyCampaign(70);
      expect(letters(happier)).toBeGreaterThan(letters(baseline));
      // The recorded pool keeps every eligible variant, drops the ineligible one and boosts only the letter.
      const eligible = ['neutral-letter', 'supportive-letter', 'supportive-report'];
      const base = baseline[0].pool;
      expect(Object.keys(base).sort()).toEqual(eligible);
      expect(Object.keys(happier[0].pool).sort()).toEqual(eligible);
      expect(happier[0].pool['supportive-letter']).toBeGreaterThan(base['supportive-letter']);
      expect(happier[0].pool['supportive-report']).toBe(base['supportive-report']);
      expect(happier[0].pool['neutral-letter']).toBe(base['neutral-letter']);
      for (const run of [...baseline, ...happier]) expect(Object.keys(run.pool).sort()).toEqual(eligible);
      happier.forEach((run, index) => {
        expect(run.decision.candidateScores).toEqual(baseline[index].decision.candidateScores);
        expect(run.decision).toMatchObject({ designId: baseline[index].decision.designId, layouts: baseline[index].decision.layouts });
        expect(run.articleSources).toEqual(baseline[index].articleSources);
      });
      expect(happier[0].decision.evidence).toContainEqual(snapshot(0, 10, {}).source);
      expect(baseline[0].decision.evidence).not.toContainEqual(snapshot(0, 10, {}).source);
      // A happy city raises the same odds; hidden or low happiness changes no draw.
      expect((await publish(campaigns[0], undefined, 2)).pool).toEqual(happier[0].pool);
      expect((await publish(campaigns[0])).pool).toEqual(base);
      expect((await publish(campaigns[0], 35, -2)).pool).toEqual(base);

      const playerStory = { ...tagged, triggers: [{ ...tagged.triggers[0], subject: 'player' as const, when: 'player.self' }] };
      expect((await publish(campaigns[0], undefined, undefined, playerStory)).decision.choiceErrors).toBeUndefined();
      const uniformVoice = { ...tagged, styles: {
        ...tagged.styles!, rules: [{ ...tagged.styles!.rules[0], match: { voice: 'general' } }],
      } };
      expect((await publish(campaigns[0], 70, undefined, uniformVoice)).decision.evidence).toEqual(baseline[0].decision.evidence);
    });

    it('should raise both stances named in a match list and leave another unchanged', async () => {
      const odds = await drawOdds(styleCatalogue(
        [{ id: 'listed', match: { stance: ['neutral', 'pro-government'] }, when: 'true', multiplier: 2 }],
        [
          { id: 'neutral', stance: 'neutral', genre: 'letter' },
          { id: 'supportive', stance: 'pro-government', genre: 'letter' },
          { id: 'critical', stance: 'government-critical', genre: 'letter' },
        ],
      ));
      expect(odds.neutral).toBeCloseTo(2 / 5);
      expect(odds.supportive).toBeCloseTo(2 / 5);
      expect(odds.critical).toBeCloseTo(1 / 5);
    });

    // The ledger story is a notable report with positive importance, tagged military by its template.
    it.each([
      ['importance', 'story.importance > 0', 'story.importance > 100'],
      ['tier', "story.tier === 'notable'", "story.tier === 'crisis'"],
      ['tags', "story.tags.includes('military')", "story.tags.includes('economy')"],
    ])('should read the story %s in a preference condition', async (_fact, holds, fails) => {
      /** Give the letter three times the weight of the report when the condition holds. */
      const letterOdds = async (when: string) => (await drawOdds(styleCatalogue(
        [{ id: 'letters', match: { genre: 'letter' }, when, multiplier: 3 }], undefined, ['military'],
      ))).letter;
      expect(await letterOdds(holds)).toBeCloseTo(3 / 4);
      expect(await letterOdds(fails)).toBeCloseTo(1 / 2);
    });
  });

  describe('reader votes', () => {
    let culture: PublishedItemRecord;
    beforeAll(async () => {
      const first = await check(fixture());
      if (first.status !== 'published') throw new Error(first.reason);
      culture = first.state.issues[0].items.find(item => item.templateIds.includes('culture'))!;
    });

    /** An earlier article in the culture story's series, or in another series when asked. */
    const earlier = (id: string, tags = culture.tags, series = culture.seriesKeys) => historyItem(id, tags, series);

    /** Rank the culture story at the same cutoff after readers voted on earlier articles. */
    async function cultureScore(items: PublishedItemRecord[], votes: PublicationState['votes'] = {}, window?: number) {
      const state = createInitialPublicationState();
      state.issues = items.map((item, index) => ({ issueId: `old-${index}`, turn: index + 1, designId: 'endless-scroll', items: [item] }));
      state.votes = votes;
      const catalogue = window === undefined ? undefined : editorialConfigSchema.parse({
        ...config, defaults: { ...config.defaults, feedback: { ...config.defaults.feedback, window } },
      });
      const result = await check(fixture(), state, catalogue);
      return result.decision.candidateScores.find(score => score.id.startsWith('culture/'))!.score;
    }

    it('should raise or lower a series by the sign of a vote, count an item once and ignore a cleared vote', async () => {
      const items = [earlier('reader-choice')];
      const plain = await cultureScore(items);
      const up = await cultureScore(items, { 'reader-choice': 1 });
      const down = await cultureScore(items, { 'reader-choice': -1 });
      expect(up).toBeGreaterThan(plain);
      expect(plain - down).toBeCloseTo(up - plain);
      expect(await cultureScore(items, { 'reader-choice': 0 })).toBe(plain);
      // The same article printed twice still carries one vote.
      const repeated = { ...items[0], issueId: 'old-1' };
      expect(await cultureScore([items[0], repeated], { 'reader-choice': 1 })).toBeCloseTo(up);
    });

    it('should cap the effect of many votes on one story at 25 points either way', async () => {
      const items = ['first', 'second', 'third'].map(id => earlier(id));
      const plain = await cultureScore(items);
      expect(await cultureScore(items, { first: 1, second: 1, third: 1 })).toBeCloseTo(plain + 25);
      expect(await cultureScore(items, { first: -1, second: -1, third: -1 })).toBeCloseTo(plain - 25);
    });

    it('should give a rare tag more weight and keep series votes outside the tag window', async () => {
      // The voted article is outside the series, so only its tag moves the culture story.
      const voted = earlier('voted', culture.tags, ['other/series']);
      const others = (tags: string[]) => ['b', 'c', 'd'].map(id => earlier(id, tags, ['other/series']));
      const rare = await cultureScore([voted, ...others(['trade'])], { voted: 1 });
      const common = await cultureScore([voted, ...others(culture.tags)], { voted: 1 });
      expect(rare).toBeGreaterThan(common);

      // With a one-item window, the vote on the older article in the series counts only through the series.
      const series = [earlier('older'), earlier('newer', ['trade'], ['other/series'])];
      const full = await cultureScore(series, { older: 1 }) - await cultureScore(series);
      const narrow = await cultureScore(series, { older: 1 }, 1) - await cultureScore(series, {}, 1);
      expect(narrow).toBeGreaterThan(0);
      expect(narrow).toBeLessThan(full);
    });
  });
});
