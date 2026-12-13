/** Behavioral checks for authored selection across checks: bonuses, printed memory, repeats and the schedule. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createInitialPublicationState, editorialDecisionRecordSchema, publicationStateSchema } from '../../../../src/newspaper/contracts/publication.js';
import { getEditorialExpressions } from '../../../../src/newspaper/editorial/config/load.js';
import { editorialConfigSchema, type EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { matchTemplates } from '../../../../src/newspaper/editorial/selection/templates.js';
import { check, development, engineConfig, fixture, historyItem, snapshot, withBriefs } from '../../../helpers/newspaper-engine.js';
import { newspaperPageProblems } from '../../../helpers/newspaper-invariants.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

let config: EditorialConfig;

describe('editorial engine selection history', () => {
  beforeAll(async () => {
    config = await engineConfig();
  });

  it("should raise a passed-over template's bonus until it prints", async () => {
    const catalogue = editorialConfigSchema.parse({
      ...config,
      defaults: { ...config.defaults, sections: 0, seriesWeight: 0, noveltyBonus: 0, varietyBonus: 0 },
      triggers: [...config.triggers.map(rule => rule.id === 'culture' ?
        { ...rule, adjust: 'player.culturePerTurn > 11 ? 5 : 4' } : rule), {
        id: 'front-brief', subject: 'event', event: 'PlayerAdoptPolicyBranch', when: 'true', tier: 'routine', adjust: '6.5',
      }],
      templates: [...config.templates, {
        ...config.templates[1], id: 'unprintable', variants: [],
      }, {
        id: 'front-brief', triggers: ['front-brief'], tags: [],
        variants: [{ id: 'brief', headline: 'A council update', body: ['The council met today.'] }],
      }],
    });
    /** Two culture stories face four slightly higher-ranked briefs at each cutoff. */
    function edition(turn: number) {
      const evidence = fixture(turn, turn - 5, 0);
      evidence.players.push(snapshot(2, turn, { CulturePerTurn: 10 }));
      evidence.events = Array.from({ length: 4 }, (_, index) => ({
        type: 'PlayerAdoptPolicyBranch',
        values: { PlayerID: 0, Branch: 'Progress' },
        source: { table: 'GameEvents', id: turn * 10 + index, turn, createdAt: turn * 1000 + index },
      }));
      return evidence;
    }
    // The briefs outrank culture by one and a half points, so two missed checks lift it onto the front.
    let state = createInitialPublicationState();
    for (const turn of [10, 15, 20]) {
      const result = await check(edition(turn), state, catalogue, 'branch', 'campaign', 0);
      expect(result.status).toBe('published');
      const culture = result.state.issues.at(-1)?.items.filter(item => item.templateIds.includes('culture'));
      expect(culture?.length).toBe(turn < 20 ? 0 : 1);
      state = result.state;
    }
  });

  it('should let rules and choices read only the articles printed before this check', async () => {
    const firstCatalogue = editorialConfigSchema.parse({
      ...config,
      triggers: [
        config.triggers[0],
        { id: 'roundup', subject: 'player', tier: 'filler', when: 'press.issues === 1 && printed("ledger") === null',
          group: { by: '"news"' }, adjust: 'press.lastIssueTurn + count + 20' },
        { id: 'unused', subject: 'world', tier: 'filler', when: 'true' },
      ],
      templates: [
        config.templates[0],
        { id: 'roundup', triggers: ['roundup'], tags: [], weight: { base: 1 },
          variants: [{ id: 'roundup', headline: 'The roundup',
            body: ['Coverage of {{count}} players.'], weight: { base: 1 } }] },
      ],
    });
    const legacy = createInitialPublicationState();
    legacy.issues.push({ issueId: 'old', turn: 1, designId: 'endless-scroll', items: [historyItem('old-article', [])] });
    const first = await check(fixture(), legacy, firstCatalogue);
    expect(first.status).toBe('published');
    expect(first.decision.triggerAudit.find(({ rule }) => rule === 'unused')?.subjects[0].outcome).toBe('fired');
    expect(first.state.issues.at(-1)?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ ruleIds: ['ledger'], subject: 'player/0' }),
      expect.objectContaining({ ruleIds: ['roundup'], subject: 'group/player/"news"' }),
    ]));

    const memory = 'press.issues === 2 && press.lastIssueTurn === 10 && printed("ledger", self)?.turn === 10 && ' +
      'printed("ledger", self).count === 1 && printed("ledger", players[1]) === null && ' +
      'printed("roundup")?.count === 1 && printed("roundup", self) === null && ' +
      'printed("unused") === null && printed("observed") === null';
    const secondCatalogue = editorialConfigSchema.parse({
      ...config,
      triggers: [{ id: 'follow-up', subject: 'player', tier: 'routine', when: ['player.self', 'player.is.hasPrinted'] }],
      constants: { ...config.constants, shortcuts: { ...config.constants.shortcuts,
        player: { ...config.constants.shortcuts.player, hasPrinted: memory } } },
      templates: [{ id: 'follow-up', triggers: ['follow-up'], tags: [], weight: { base: 1 },
        when: `${memory} && printed("ledger", subject)?.turn === 10 && printed("ledger", "player/0") === null`,
        variants: [{ id: 'follow-up', when: memory, headline: 'A second report',
          body: ['More news.'], weight: { base: 1 } }] }],
      designs: config.designs.map(design => ({ ...design, when: memory })),
    });
    const restored = publicationStateSchema.parse(JSON.parse(JSON.stringify(first.state)));
    const second = await check(fixture(15, 10), restored, secondCatalogue, 'branch', 'campaign', 4);
    if (second.status !== 'published') throw new Error(second.reason);
    expect(second.state.issues.at(-1)?.items.some(item => item.ruleIds?.includes('follow-up'))).toBe(true);
    expect(restored.issues).toHaveLength(2);
  });

  it('should archive runtime choice errors without printing failed stories or disrupting other coverage', async () => {
    const revised = editorialConfigSchema.parse({
      ...config,
      templates: [
        { ...config.templates[0], when: '(() => { throw new Error("template failure"); })()' },
        { ...config.templates[0], id: 'failed-variant', variants: [
          { ...config.templates[0].variants[0], when: '(() => { throw new Error("variant failure"); })()' },
        ] },
        config.templates[1],
      ],
    });
    const result = await check(fixture(), createInitialPublicationState(), revised, 'branch', 'campaign', 4);
    expect(result.status).toBe('published');
    if (result.status !== 'published') throw new Error('Expected unrelated coverage to publish.');
    expect(result.state.issues[0].items.some(item => item.templateIds.includes('culture'))).toBe(true);
    const expectedErrors = [
      { choice: 'template ledger', field: 'when', message: 'template failure' },
      { choice: 'template failed-variant / variant ledger', field: 'when', message: 'variant failure' },
    ];
    expect(editorialDecisionRecordSchema.parse(result.decision).choiceErrors).toEqual(expectedErrors);
    const publicIssue = JSON.stringify(result.issue);
    expect(publicIssue).not.toContain('template failure');
    expect(publicIssue).not.toContain('variant failure');

    const noStories = await check(fixture(), createInitialPublicationState(), { ...revised, templates: revised.templates.slice(0, 2) });
    expect(noStories.status).toBe('skipped');
    expect(noStories.decision.choiceErrors).toEqual(expectedErrors);
  });

  it('should print a settler departure from the stock template and choose only an eligible authored variant', async () => {
    const stock = await stockEditorialConfig();
    const revised = editorialConfigSchema.parse({
      ...stock,
      templates: [{
        id: 'pioneer-departure', triggers: ['settler-departure'], tags: ['home'],
        when: 'city.id === 10 && values.lost === 2 && period.to === 10',
        weight: { base: 1 },
        variants: [
          { id: 'unavailable', when: 'false', weight: { base: 10000 },
            headline: '{{city.name}} welcomes new residents', body: ['Several families have arrived.'] },
          { id: 'departure', when: 'lost > 0', weight: { base: 1 },
            headline: 'Pioneers depart {{city.name}}', body: ['The settlement counts {{lost}} fewer residents.'] },
        ],
      }],
    });
    const evidence = fixture();
    const past = {
      subjectID: 10, values: { Name: 'Tours', OwnerID: 0, X: 10, Y: 0, Population: 8 },
      source: { table: 'CityInformations' as const, id: 101, turn: 5, createdAt: 5002 },
    };
    const city = {
      ...past, values: { ...past.values, Population: 6, FoodPerTurn: 2 },
      source: { ...past.source, id: 102, turn: 10, createdAt: 10002 },
    };
    const training = {
      type: 'CityTrained', values: { PlayerID: 0, CityID: 10, CityX: 10, CityY: 0, Unit: 'Pioneer' },
      source: { table: 'GameEvents' as const, id: 103, turn: 7, createdAt: 7008 },
    };
    evidence.cities.push(city);
    evidence.comparisons.cities.push(past);
    evidence.events.push(training);
    evidence.request.historyFromTurn = -1;
    evidence.history = {
      fromTurn: -1, baseline: { cities: [], players: [] },
      snapshots: { cities: [past, city], players: evidence.players }, events: [training], gaps: [],
    };
    const stockResult = await check(evidence, createInitialPublicationState(), stock, 'branch', 'campaign', 4);
    expect(stockResult.status).toBe('published');
    if (stockResult.status !== 'published') return;
    const stockItem = stockResult.state.issues[0].items.find(item => item.templateIds.includes('settler-departure-account'));
    if (!stockItem) throw new Error('The stock settler story did not print.');
    expect(stock.templates.find(template => template.id === 'settler-departure-account')?.variants.map(variant => variant.id))
      .toContain(stockResult.decision.selectedVariants[stockItem.id]);
    expect(stockResult.decision.triggerAudit.find(rule => rule.rule === 'settler-departure')?.subjects)
      .toContainEqual(expect.objectContaining({ subject: 'city/10', outcome: 'fired' }));

    const result = await check(evidence, createInitialPublicationState(), revised, 'branch', 'campaign', 4);
    expect(result.status).toBe('published');
    if (result.status !== 'published') return;
    const record = result.state.issues[0].items.find(item => item.templateIds.includes('pioneer-departure'));
    if (!record) throw new Error('The settler departure story did not print.');
    const article = result.issue.items.find(item => item.id === record.id)!;
    expect(result.decision.selectedVariants[article.id]).toBe('departure');
    expect(article.headline).toContainEqual({ type: 'text', text: 'Tours' });
    expect(article.body[0]).toContainEqual({ type: 'text', text: '2' });
    expect(result.decision.evidence).toEqual(expect.arrayContaining([past.source, city.source, training.source]));
  });

  it('should exclude unauthored and LLM-only templates', async () => {
    const parsed = editorialConfigSchema.parse({ ...config, templates: [
      ...config.templates, { ...config.templates[0], id: 'model', mode: 'llmOnly' }, { ...config.templates[0], id: 'missing', variants: [] },
      { ...config.templates[0], id: 'balance', triggers: ['balance'] },
    ] });
    const candidates = await matchTemplates([
      development('ledger', 'player/0', 90), development('balance', 'player/0', 80), development('culture', 'player/1', 10),
    ], parsed, await getEditorialExpressions(parsed), { facts: buildNewspaperFacts(fixture()) });
    expect(candidates.map(candidate => candidate.templateIds[0])).toEqual(['ledger', 'culture', 'balance']);
  });

  it('should publish reproducibly and preserve choices across branches with distinct identities', async () => {
    const state = createInitialPublicationState();
    const before = structuredClone(state);
    const first = await check(fixture(), state);
    const same = await check(fixture(), state);
    const branch = await check(fixture(), state, config, 'comparison');
    expect(first).toEqual(same);
    expect(state).toEqual(before);
    expect(first.status).toBe('published');
    expect(branch.status).toBe('published');
    if (first.status !== 'published' || branch.status !== 'published') return;
    expect(publicationStateSchema.parse(first.state)).toEqual(first.state);
    expect(first.issue.items.map(item => [item.headline, item.body])).toEqual(branch.issue.items.map(item => [item.headline, item.body]));
    expect(first.issue.pages.map(page => page.layout)).toEqual(branch.issue.pages.map(page => page.layout));
    const firstItem = first.state.issues[0].items.find(item => item.templateIds.includes('ledger'))!;
    const branchItem = branch.state.issues[0].items.find(item => item.templateIds.includes('ledger'))!;
    expect(firstItem.id).not.toBe(branchItem.id);
    expect(firstItem.headline).toContainEqual({ type: 'text', text: '20' });
    expect(first.decision.seed).toBe(branch.decision.seed);
    expect(first.decision.evidence).toEqual(expect.arrayContaining(fixture().players.map(player => player.source)));
  });

  it('should publish independent rules about the same subject as separate series', async () => {
    const revised = editorialConfigSchema.parse({ ...config, templates: [...config.templates,
      { ...config.templates[0], id: 'balance', triggers: ['balance'],
        variants: [{ id: 'surplus', headline: 'Surplus', body: ['{{amount}} remained.'], weight: { base: 1 } }] },
    ] });
    const result = await check(fixture(), createInitialPublicationState(), revised);
    expect(result.status).toBe('published');
    expect(result.state.issues[0].items.map(item => item.templateIds[0])).toEqual(expect.arrayContaining(['ledger', 'balance']));
    const keys = result.state.issues[0].items.flatMap(item => item.seriesKeys);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('should keep an unprinted rule eligible and spend the repeat of a printed rule', async () => {
    const withSupport = withBriefs(config, 4);
    const revised: EditorialConfig = {
      ...withSupport,
      triggers: withSupport.triggers.map(rule =>
        rule.id === 'fixture-brief-3' ? { ...rule, repeat: 'once' } : rule),
      templates: [...withSupport.templates, { ...config.templates[0], id: 'balance', triggers: ['balance'],
        variants: [{ ...config.templates[0].variants[0], id: 'surplus', headline: 'Surplus', body: ['{{amount}} remained.'] }] }],
    };
    const result = await check(fixture(), createInitialPublicationState(), revised, 'branch', 'campaign', 0);
    if (result.status !== 'published') throw new Error(result.reason);
    expect(newspaperPageProblems(result.issue)).toEqual([]);
    const printed = result.state.issues[0].items;
    expect(printed.length).toBeGreaterThan(0);
    expect(printed.flatMap(item => item.templateIds)).not.toContain('fixture-brief-3');
    expect(printed.flatMap(item => item.templateIds)).toContain('ledger');
    expect(Object.keys(result.state.series).some(key => key.includes('fixture-brief-3'))).toBe(false);
    expect(Object.keys(result.decision.selectedStyles ?? {})).toEqual(printed.map(item => item.id));
    expect(result.state.reportingThroughTurn).toBe(10);

    const next = await check(fixture(15, 10), result.state, revised, 'branch', 'campaign', 0);
    const nextOutcome = (id: string) => next.decision.triggerAudit.find(entry => entry.rule === id)?.subjects[0]?.outcome;
    expect(nextOutcome('fixture-brief-3')).toBe('fired');
    expect(nextOutcome('ledger')).toBe('repeat');
  });

  it('should keep invalid evidence from changing the checkpoint', async () => {
    const state = createInitialPublicationState();
    const before = structuredClone(state);
    const evidence = fixture();
    evidence.players.push(snapshot(5, 11, {}));
    await expect(check(evidence, state)).rejects.toThrow();
    expect(state).toEqual(before);
  });

  it('should decay series through a skipped check and link a later report to authored prose', async () => {
    const first = await check(fixture());
    expect(first.status).toBe('published');
    if (first.status !== 'published') return;
    const earlier = first.state.issues[0].items.find(item => item.templateIds[0] === 'ledger')!;
    const key = earlier.seriesKeys[0];
    const skipped = await check(fixture(15, 10, 0), first.state);
    expect(skipped.status).toBe('skipped');
    expect(skipped.state.lastCheckTurn).toBe(15);
    expect(skipped.state.templateBonuses['fixture-brief-0']).toBe(1);
    expect(skipped.state.series[key].importance).toBeGreaterThan(0);
    expect(skipped.state.series[key].importance).toBeLessThan(first.state.series[key].importance);
    const later = await check(fixture(20, 10, 35), skipped.state, config, 'branch', 'campaign', 4);
    expect(later.status).toBe('published');
    if (later.status !== 'published') return;
    expect(later.issue.items.find(item => item.seriesKeys.includes(key))?.earlierReport).toMatchObject({
      target: { issueId: earlier.issueId, itemId: earlier.id }, summary: [earlier.headline],
    });
    await expect(check(fixture(20, 15), later.state)).rejects.toThrow('must follow');
  });

  it('should keep the reporting window and trigger state open if no breaking front is eligible', async () => {
    const first = await check(fixture(10, 5, 0), undefined, config, 'branch', 'campaign', 4);
    expect(first.status).toBe('published');
    const preserved = structuredClone(first.state);
    const unprintable = editorialConfigSchema.parse({
      ...config,
      designs: config.designs.map(design => ({ ...design, when: 'self.gold < 100' })),
    });
    const evidence = fixture(20, 10, 150);
    const skipped = await check(evidence, first.state, unprintable, 'branch', 'campaign', 4);
    expect(skipped.status).toBe('skipped');
    expect(skipped.decision.designSelection).toMatchObject({ reason: 'no-eligible', candidates: [] });
    expect(skipped.state.reportingThroughTurn).toBe(first.state.reportingThroughTurn);
    expect(skipped.state.triggerRepeats).toEqual(first.state.triggerRepeats);
    expect(first.state).toEqual(preserved);
    const retried = await check(evidence, first.state, config, 'branch', 'campaign', 4);
    expect(retried.status).toBe('published');
    expect(retried.state.lastCheckTurn).toBe(20);
  });
});
