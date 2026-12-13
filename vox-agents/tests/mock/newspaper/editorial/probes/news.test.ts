/** Probe stories about world news, great people and the culture opinion, and those that read the paper's own history. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import {
  auditSubject, candidateArticle, checkWithBriefs, headlineText, inspect, issueItem, lastIssueState, pastIssues,
  playerSource, probeCatalogue, probeConfig, probeEvent, probeEvidence, probeTemplateId, publicationCatalogue,
  publishedItem, relationship, singleProbe,
} from './support.js';

let storyConfig: EditorialConfig;
let opinionOnlyConfig: EditorialConfig;

describe('probe overlay world news', () => {
  beforeAll(async () => {
    const config = await probeConfig();
    storyConfig = await probeCatalogue(
      config.triggers.filter(rule => rule.id.startsWith('probe-')).map(rule => rule.id),
      config.templates.filter(template => template.id.startsWith('probe-')).map(template => template.id),
    );
    opinionOnlyConfig = await singleProbe('probe-culture-opinion');
  });

  it.each([
    { gold: 100, matched: true },
    { gold: 99, matched: false },
  ])('should match the treasury template at $gold gold only from the constant threshold', async ({ gold, matched }) => {
    const result = await inspect(probeEvidence({ gold }), storyConfig);
    expect(result.candidates.flatMap(story => story.templateIds).includes(probeTemplateId)).toBe(matched);
  });

  it('should keep the probes out of the default catalogue', async () => {
    const stock = await stockEditorialConfig();
    expect([...stock.triggers, ...stock.templates, ...stock.designs]
      .some((entry) => entry.id.startsWith('probe-'))).toBe(false);
  });

  describe('world news probes', () => {
    it.each([
      { tech: 'Horseback Riding', riderX: 10, published: true },
      { tech: 'Horseback Riding', riderX: 11, published: false },
      { tech: 'Horseback Riding', riderX: 10, changeAmount: -1, published: false },
      { tech: 'Printing Press', riderX: 10, published: false },
    ])('should report $tech at x=$riderX with change $changeAmount only if it qualifies', async ({ tech, riderX, changeAmount, published }) => {
      const events = [probeEvent('TeamTechResearched', {
        TeamID: 101, Tech: tech, ...(changeAmount === undefined ? {} : { ChangeAmount: changeAmount }),
      })];
      const result = await inspect(probeEvidence({ events, riderX }), storyConfig);
      expect(result.candidates.flatMap(story => story.templateIds).includes('probe-huns-riding-account')).toBe(published);
    });

    it.each([
      { branch: 'Freedom', published: true },
      { branch: 'Tradition', published: false },
    ])('should report $branch as an ideology only if it qualifies', async ({ branch, published }) => {
      const events = [probeEvent('PlayerAdoptPolicyBranch', { PlayerID: 1, Branch: branch })];
      const result = await inspect(probeEvidence({ events }), storyConfig);
      expect(result.candidates.flatMap(story => story.templateIds).includes('probe-ideology-adopted-account')).toBe(published);
    });
  });

  describe('great people probes', () => {
    it('should print a named birth abroad from only a player and a name', async () => {
      const birth = probeEvent('UnitCreated', { PlayerID: 1, Person: 'Ptolemy' });
      const projected = probeEvidence({ events: [birth] });
      const result = await checkWithBriefs(projected, publicationCatalogue(await singleProbe('probe-foreign-birth')));
      const item = publishedItem(result.state, 'probe-foreign-birth-account');

      expect(result.status).toBe('published');
      expect(item).toBeDefined();
      expect(headlineText(item!.headline)).toContain('Ptolemy');
      expect(item!.sources).toEqual(expect.arrayContaining([birth.source, playerSource(projected, 1)]));
    });

    it.each([
      { label: 'an unnamed creation abroad', values: { PlayerID: 1, Unit: 'Warrior' } },
      { label: 'a named birth at home', values: { PlayerID: 0, Person: 'Ptolemy' } },
    ])('should not report $label as a foreign birth', async ({ values }) => {
      const result = await inspect(probeEvidence({ events: [probeEvent('UnitCreated', values)] }), storyConfig);
      expect(candidateArticle(result, 'probe-foreign-birth-account')).toBeUndefined();
    });

    it.each([
      { kind: 'a named expenditure abroad', owner: 1, civilization: 'Persia', type: 'GreatPersonExpended',
        values: { PlayerID: 1, Person: 'Hypatia' } },
      { kind: 'a named expenditure at home', owner: 0, civilization: 'France', type: 'GreatPersonExpended',
        values: { PlayerID: 0, Person: 'Hypatia' } },
      { kind: 'a named combat death abroad', owner: 1, civilization: 'Persia', type: 'UnitKilledInCombat',
        values: { KillerPlayerID: 0, KilledPlayerID: 1, Person: 'Hypatia' } },
      { kind: 'a named combat death at home', owner: 0, civilization: 'France', type: 'UnitKilledInCombat',
        values: { KillerPlayerID: 1, KilledPlayerID: 0, Person: 'Hypatia' } },
      { kind: 'an unnamed final act', owner: undefined, civilization: undefined, type: 'GreatPersonExpended',
        values: { PlayerID: 1 } },
    ])('should write an obituary for $kind only when the person is named', async ({ owner, civilization, type, values }) => {
      const obituary = probeEvent(type, values);
      const projected = probeEvidence({ events: [obituary] });
      const item = candidateArticle(await inspect(projected, storyConfig), 'probe-obituary-account');
      if (owner === undefined) {
        expect(item).toBeUndefined();
        return;
      }

      expect(item).toBeDefined();
      expect(item!.ruleIds).toContain('probe-obituary');
      expect(item!.subject).toMatch(/^event\//);
      expect(headlineText(item!.headline)).toContain('Hypatia');
      expect(headlineText(item!.subheadline)).toContain('Hypatia');
      expect(headlineText(item!.subheadline)).toContain(civilization);
      expect(headlineText(item!.byline)).toContain(civilization);
      expect(item!.sources).toEqual(expect.arrayContaining([obituary.source, playerSource(projected, owner)]));
    });
  });

  describe('culture opinion probe', () => {
    it.each([
      { label: 'no cause detail', unhappiness: undefined, outcome: 'hidden' },
      { label: 'a non-numeric cause', unhappiness: { Culture: 'much' }, outcome: 'hidden' },
      { label: 'a larger other cause', unhappiness: { Culture: 2, Distress: 5 }, outcome: 'false' },
    ])('should withhold the culture opinion with $label', async ({ unhappiness, outcome }) => {
      const result = await inspect(probeEvidence({
        ownCities: [{ name: 'Paris', capital: true, unhappiness }],
      }), opinionOnlyConfig);

      expect(auditSubject(result, 'probe-culture-opinion', 'city/100')?.outcome).toBe(outcome);
    });

    it('should print the culture opinion with its subheadline and byline', async () => {
      const result = await checkWithBriefs(probeEvidence({
        ownCities: [{ name: 'Paris', capital: true, unhappiness: { Culture: 3 } }],
      }), publicationCatalogue(opinionOnlyConfig));

      expect(result.status).toBe('published');
      const record = publishedItem(result.state, 'probe-culture-opinion-account');
      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-culture-opinion');
      expect(record!.subject).toBe('city/100');
      const printed = issueItem(result, record!.id);
      expect(printed).toBeDefined();
      expect(headlineText(printed!.headline)).toContain('Paris');
      expect(headlineText(printed!.subheadline)).toContain('3');
      expect(headlineText(printed!.subheadline)).toContain('Paris');
      expect(headlineText(printed!.byline)).toContain('Paris');
    });
  });
});

let peaceConfig: EditorialConfig;
let milestoneConfig: EditorialConfig;
let quietConfig: EditorialConfig;

describe('probe overlay press history', () => {
  beforeAll(async () => {
    peaceConfig = publicationCatalogue(await probeCatalogue(
      ['probe-peace', 'probe-retraction'], ['probe-peace-account', 'probe-retraction-account'],
    ));
    milestoneConfig = publicationCatalogue(await singleProbe('probe-hundredth-issue'));
    quietConfig = publicationCatalogue(await singleProbe('probe-quiet-spell'));
  });

  describe('peace retraction probes', () => {
    /** Print the turn-10 peace story with Persia and return the resulting state. */
    async function printedPeace() {
      const peace = await checkWithBriefs(probeEvidence({ relationships: [relationship(1)] }), peaceConfig);
      expect(peace.status).toBe('published');
      return peace;
    }

    it('should retract a peace story while the printed report is recent', async () => {
      const peace = await printedPeace();
      const peaceRecord = publishedItem(peace.state, 'probe-peace-account');
      expect(peaceRecord).toBeDefined();
      expect(peaceRecord!.ruleIds).toContain('probe-peace');
      expect(peaceRecord!.subject).toBe('pair/0/1');

      const result = await checkWithBriefs(probeEvidence({
        turn: 15, previous: 10, relationships: [relationship(1, 'war')],
      }), peaceConfig, peace.state);

      expect(result.status).toBe('published');
      const record = publishedItem(result.state, 'probe-retraction-account');
      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-retraction');
      expect(record!.subject).toBe('pair/0/1');
      const printed = issueItem(result, record!.id);
      expect(printed).toBeDefined();
      expect(headlineText(printed!.headline)).toContain('Persia');
      expect(headlineText(printed!.body[0])).toContain('5');
    });

    it.each([
      { label: 'without an earlier peace story in print', earlier: false, turn: 10, previous: 5 },
      { label: 'after the printed peace story is too old', earlier: true, turn: 30, previous: 10 },
    ])('should not retract a war $label', async ({ earlier, turn, previous }) => {
      const state = earlier ? (await printedPeace()).state : createInitialPublicationState();
      const result = await checkWithBriefs(probeEvidence({
        turn, previous, relationships: [relationship(1, 'war')],
      }), peaceConfig, state);

      expect(publishedItem(result.state, 'probe-retraction-account')).toBeUndefined();
      expect(auditSubject(result, 'probe-retraction', 'pair/0/1')?.outcome).toBe('false');
    });
  });

  describe('milestone and chance probes', () => {
    it('should publish the hundredth issue only after ninety-nine issues', async () => {
      const result = await checkWithBriefs(probeEvidence(), milestoneConfig, pastIssues(99));

      expect(result.status).toBe('published');
      const record = publishedItem(result.state, 'probe-hundredth-issue-account');
      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-hundredth-issue');
      const printed = issueItem(result, record!.id);
      expect(printed).toBeDefined();
      expect(headlineText(printed!.body[0])).toContain('100');

      const early = await checkWithBriefs(probeEvidence(), milestoneConfig, pastIssues(98));
      expect(publishedItem(early.state, 'probe-hundredth-issue-account')).toBeUndefined();
      expect(auditSubject(early, 'probe-hundredth-issue', 'world')?.outcome).toBe('false');
    });

    it('should leave the quiet-spell story out when there is no issue or the gap is short', async () => {
      const never = await checkWithBriefs(probeEvidence({ turn: 30, previous: 5 }), quietConfig);
      expect(publishedItem(never.state, 'probe-quiet-spell-account')).toBeUndefined();
      expect(auditSubject(never, 'probe-quiet-spell', 'world')?.outcome).toBe('false');

      const early = await checkWithBriefs(probeEvidence(), quietConfig, lastIssueState(5));
      expect(publishedItem(early.state, 'probe-quiet-spell-account')).toBeUndefined();
      expect(auditSubject(early, 'probe-quiet-spell', 'world')?.outcome).toBe('false');
    });

    // Both campaign IDs were picked for their seeded draws: quiet-0 fails at turn 31,
    // and quiet-3 fails at turn 30 and passes at turn 31.
    it('should seed the draw by campaign and turn and let a failed draw try again at the next check', async () => {
      const unlucky = await checkWithBriefs(probeEvidence({ turn: 31, previous: 5 }), quietConfig, lastIssueState(5), 'quiet-0');
      expect(auditSubject(unlucky, 'probe-quiet-spell', 'world')?.outcome).toBe('chance');
      expect(publishedItem(unlucky.state, 'probe-quiet-spell-account')).toBeUndefined();

      // Without briefs nothing prints at turn 30, so the last issue stays at turn 5 and the
      // reporting window stays open from turn 5.
      const opened = { ...lastIssueState(5), reportingThroughTurn: 5 };
      const failed = await checkWithBriefs(probeEvidence({ turn: 30, previous: 5 }), quietConfig, opened, 'quiet-3', 0);
      expect(auditSubject(failed, 'probe-quiet-spell', 'world')?.outcome).toBe('chance');
      expect(failed.status).toBe('skipped');

      const retried = await checkWithBriefs(probeEvidence({ turn: 31, previous: 5 }), quietConfig, failed.state, 'quiet-3');
      const record = publishedItem(retried.state, 'probe-quiet-spell-account');
      expect(record).toBeDefined();
      expect(headlineText(issueItem(retried, record!.id)!.body[0])).toContain('26');
    });
  });
});
