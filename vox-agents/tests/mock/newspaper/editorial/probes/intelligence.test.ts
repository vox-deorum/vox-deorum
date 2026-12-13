/** Probe stories that need our spy or diplomat abroad, and stories about espionage and elections. */
import { beforeAll, describe, expect, it } from 'vitest';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import {
  auditSubject, auditValue, candidateArticle, checkWithBriefs, headlineText, inspect, playerSource, probeCatalogue,
  probeEvent, probeEvidence, publicationCatalogue, publishedItem, singleProbe, withRules,
} from './support.js';

let spyConfig: EditorialConfig;
let diplomatConfig: EditorialConfig;
let foreignPolicyConfig: EditorialConfig;

describe('probe overlay covert presence', () => {
  beforeAll(async () => {
    spyConfig = await singleProbe('probe-spy-city-profile');
    diplomatConfig = await singleProbe('probe-inbound-diplomat');
    foreignPolicyConfig = await singleProbe('probe-foreign-policies');
  });

  it('should print a foreign city profile when our spy reports boredom there', async () => {
    const projected = probeEvidence({
      foreignCityValues: { OurSpyPresent: true, UnhappinessSources: { Culture: 3, Distress: 1 } },
    });
    const result = await checkWithBriefs(projected, publicationCatalogue(spyConfig));
    const record = publishedItem(result.state, 'probe-spy-city-profile-account');

    expect(result.status).toBe('published');
    expect(record).toBeDefined();
    expect(record!.ruleIds).toContain('probe-spy-city-profile');
    expect(record!.subject).toBe('city/11');
    expect(record!.sources).toContainEqual(projected.cities.find((city) => city.subjectID === 11)!.source);
    expect(headlineText(record!.headline)).toContain('Persepolis');
  });

  it.each([
    { label: 'an observed absence', values: { OurSpyPresent: false, UnhappinessSources: { Culture: 3 } }, outcome: 'false' },
    { label: 'no presence observation', values: { UnhappinessSources: { Culture: 3 } }, outcome: 'hidden' },
    { label: 'detail without boredom', values: { OurSpyPresent: true, UnhappinessSources: { Distress: 3 } }, outcome: 'false' },
  ])('should withhold the spy profile with $label', async ({ values, outcome }) => {
    const result = await inspect(probeEvidence({ foreignCityValues: values }), spyConfig);

    expect(candidateArticle(result, 'probe-spy-city-profile-account')).toBeUndefined();
    expect(auditSubject(result, 'probe-spy-city-profile', 'city/11')?.outcome).toBe(outcome);
  });

  it('should report an inbound diplomat only with an explicit empty post of ours', async () => {
    const projected = probeEvidence({
      playerValues: { 1: { TheirDiplomatHere: true, OurDiplomatThere: false } },
    });
    const record = candidateArticle(await inspect(projected, diplomatConfig), 'probe-inbound-diplomat-account');

    expect(record).toBeDefined();
    expect(record!.ruleIds).toContain('probe-inbound-diplomat');
    expect(record!.subject).toBe('player/1');
    expect(record!.sources).toContainEqual(playerSource(projected, 1));
  });

  it.each([
    { label: 'our own post there', values: { TheirDiplomatHere: true, OurDiplomatThere: true }, outcome: 'false' },
    { label: 'their post absent', values: { TheirDiplomatHere: false, OurDiplomatThere: false }, outcome: 'false' },
    { label: 'no inbound observation', values: { OurDiplomatThere: false }, outcome: 'hidden' },
    { label: 'no outgoing observation', values: { TheirDiplomatHere: true }, outcome: 'hidden' },
  ])('should withhold the inbound story with $label', async ({ values, outcome }) => {
    const result = await inspect(probeEvidence({ playerValues: { 1: values } }), diplomatConfig);

    expect(candidateArticle(result, 'probe-inbound-diplomat-account')).toBeUndefined();
    expect(auditSubject(result, 'probe-inbound-diplomat', 'player/1')?.outcome).toBe(outcome);
  });

  it('should brief one readable branch from the latest tier, including an ideology', async () => {
    const projected = probeEvidence({
      playerValues: { 1: {
        OurDiplomatThere: true,
        PolicyBranches: { Tradition: ['Aristocracy'], Industry: ['Free Trade'], Order: ['Workers’ Faculties'], Freedom: [] },
      } },
    });
    const record = candidateArticle(await inspect(projected, foreignPolicyConfig), 'probe-foreign-policies-account');

    expect(record).toBeDefined();
    expect(record!.ruleIds).toContain('probe-foreign-policies');
    expect(record!.subject).toBe('player/1');
    expect(headlineText(record!.body[0])).toContain('Workers’ Faculties');
    expect(headlineText(record!.body[0])).not.toMatch(/Aristocracy|Free Trade/);
  });

  it.each([10, 11])('should name exactly one policy from the latest tier at turn %i, never an earlier tier', async turn => {
    const playerValues = { 1: {
      OurDiplomatThere: true,
      PolicyBranches: { Tradition: ['Aristocracy'], Industry: ['Free Trade'], Rationalism: ['Scientific Revolution'] },
    } };
    const record = candidateArticle(await inspect(probeEvidence({ turn, playerValues }), foreignPolicyConfig), 'probe-foreign-policies-account');
    const body = headlineText(record?.body[0]);
    expect(body.match(/Free Trade|Scientific Revolution/g)).toHaveLength(1);
    expect(body).not.toContain('Aristocracy');
  });

  it.each([
    { label: 'policy branch counts', values: { OurDiplomatThere: true, PolicyBranches: { Tradition: 3, Liberty: 2 } }, outcome: 'false' },
    { label: 'empty policy lists', values: { OurDiplomatThere: true, PolicyBranches: { Tradition: [] } }, outcome: 'false' },
    { label: 'an inbound visit without our diplomat', values: { TheirDiplomatHere: true, OurDiplomatThere: false, PolicyBranches: { Tradition: ['Liberty'] } }, outcome: 'false' },
    { label: 'no outgoing observation', values: { PolicyBranches: { Tradition: ['Liberty'] } }, outcome: 'hidden' },
  ])('should withhold the policy briefing with $label', async ({ values, outcome }) => {
    const result = await inspect(probeEvidence({ playerValues: { 1: values } }), foreignPolicyConfig);

    expect(candidateArticle(result, 'probe-foreign-policies-account')).toBeUndefined();
    expect(auditSubject(result, 'probe-foreign-policies', 'player/1')?.outcome).toBe(outcome);
  });
});

let espionageConfig: EditorialConfig;

describe('probe overlay espionage and elections', () => {
  beforeAll(async () => {
    espionageConfig = await probeCatalogue(
      ['probe-espionage-tech', 'probe-spy-loss', 'probe-defender-report', 'probe-election-influence'],
      ['probe-espionage-tech-account', 'probe-spy-loss-account', 'probe-defender-report-account',
        'probe-election-influence-account'],
    );
  });

  describe('technology theft', () => {
    it('should write a likely source-side gain with its original evidence', async () => {
      const theft = probeEvent('EspionageResult', {
        Perspective: 'source', SpyResult: 'Detected', SourcePlayerID: 0, TargetPlayerID: 1,
        CityX: 10, CityY: 0, CityName: 'Persepolis', Tech: 'Steam Power',
      });
      theft.relatedSources = [{ table: 'GameEvents', id: 102, turn: 8, createdAt: 8000 }];
      const record = candidateArticle(await inspect(probeEvidence({ events: [theft] }), espionageConfig), 'probe-espionage-tech-account');

      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-espionage-tech');
      expect(record!.subject).toBe('event/101');
      expect(record!.sources).toEqual(expect.arrayContaining([theft.source, ...theft.relatedSources]));
      expect(headlineText(record!.body[0])).toContain('Steam Power');
      expect(headlineText(record!.body[0])).toContain('Persepolis');
    });

    it('should fall back to a generic city when the operation has no recorded name', async () => {
      const theft = probeEvent('EspionageResult', {
        Perspective: 'source', SpyResult: 'Undetected', SourcePlayerID: 0, TargetPlayerID: 1,
        CityX: 10, CityY: 0, Tech: 'Steam Power',
      });
      const record = candidateArticle(await inspect(probeEvidence({ events: [theft] }), espionageConfig), 'probe-espionage-tech-account');

      expect(record).toBeDefined();
      expect(headlineText(record!.body[0])).toContain('Steam Power');
      expect(headlineText(record!.body[0])).not.toMatch(/\{\{|\bundefined\b/);
    });

    it('should leave an unnamed technology out of the theft story', async () => {
      const attempt = probeEvent('EspionageResult', {
        Perspective: 'source', SpyResult: 'Detected', SourcePlayerID: 0, TargetPlayerID: 1,
      });
      const result = await inspect(probeEvidence({ events: [attempt] }), espionageConfig);

      expect(candidateArticle(result, 'probe-espionage-tech-account')).toBeUndefined();
      expect(auditSubject(result, 'probe-espionage-tech', 'event/101')?.outcome).toBe('false');
    });
  });

  describe('spy loss', () => {
    it.each(['Killed', 'KilledNotIdentified'])('should report %s without a city name', async (outcome) => {
      const loss = probeEvent('EspionageResult', {
        Perspective: 'source', SpyResult: outcome, SourcePlayerID: 0, TargetPlayerID: 1,
      });
      const result = await inspect(probeEvidence({ events: [loss] }), espionageConfig);
      const record = candidateArticle(result, 'probe-spy-loss-account');

      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-spy-loss');
      expect(auditSubject(result, 'probe-spy-loss', 'event/101')?.outcome).toBe('fired');
      expect(record!.sources).toContainEqual(loss.source);
      expect(headlineText(record!.body[0])).not.toMatch(/\{\{|\bundefined\b/);
    });

    it('should report the loss and the technology gain from one operation', async () => {
      const loss = probeEvent('EspionageResult', {
        Perspective: 'source', SpyResult: 'Killed', SourcePlayerID: 0, TargetPlayerID: 1,
        CityName: 'Persepolis', Tech: 'Steam Power',
      });
      const result = await inspect(probeEvidence({ events: [loss] }), espionageConfig);

      expect(result.candidates.flatMap(candidate => candidate.templateIds)).toEqual(expect.arrayContaining([
        'probe-spy-loss-account', 'probe-espionage-tech-account',
      ]));
      expect(auditSubject(result, 'probe-spy-loss', 'event/101')?.outcome).toBe('fired');
      expect(auditSubject(result, 'probe-espionage-tech', 'event/101')?.outcome).toBe('fired');
    });
  });

  describe('defender reports', () => {
    it.each([
      ['Detected', 'spotted'],
      ['KilledNotIdentified', 'killed'],
    ])('should bind %s as %s without needing a source or city', async (outcome, word) => {
      const report = probeEvent('EspionageResult', { Perspective: 'target', SpyResult: outcome, TargetPlayerID: 0 });
      const { developments } = await inspect(probeEvidence({ turn: 8, events: [report] }), await probeCatalogue(['spy-detected-at-home'], []));
      expect(developments).toHaveLength(1);
      const [development] = developments;
      expect(development.values).toMatchObject({ result: word });
      expect(development.sources).toContainEqual(report.source);
      expect(development.values).not.toHaveProperty('culprit');
    });

    it('should name a resolved source and cite its player row', async () => {
      const report = probeEvent('EspionageResult', {
        Perspective: 'target', SpyResult: 'Identified', SourcePlayerID: 1, TargetPlayerID: 0,
        CityName: 'Paris', CityX: 0, CityY: 0,
      });
      const projected = probeEvidence({ events: [report] });
      const record = candidateArticle(await inspect(projected, espionageConfig), 'probe-defender-report-account');

      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-defender-report');
      expect(record!.sources).toEqual(expect.arrayContaining([report.source, playerSource(projected, 1)]));
      expect(headlineText(record!.body[0])).toContain('Persia');
      expect(headlineText(record!.body[0])).toContain('Paris');
    });

    it('should keep an anonymous source generic without a player citation', async () => {
      const report = probeEvent('EspionageResult', {
        Perspective: 'target', SpyResult: 'KilledNotIdentified', TargetPlayerID: 0,
      });
      const projected = probeEvidence({ events: [report] });
      const record = candidateArticle(await inspect(projected, espionageConfig), 'probe-defender-report-account');

      expect(record).toBeDefined();
      expect(record!.sources).not.toContainEqual(playerSource(projected, 1));
      expect(headlineText(record!.body[0])).not.toContain('Persia');
      expect(headlineText(record!.body[0])).not.toMatch(/\{\{|\bundefined\b/);
    });
  });

  describe('election influence', () => {
    it.each([
      { type: 'ElectionResultSuccess', change: 12, cityState: 'Geneva' },
      { type: 'ElectionResultFailure', change: -8, cityState: undefined },
      { type: 'ElectionResultSuccess', change: 0, cityState: 'Geneva' },
    ])('should report a $type change of $change only when it is not zero', async ({ type, change, cityState }) => {
      const election = probeEvent(type, {
        PlayerID: 0, InfluenceChange: change, ...(cityState === undefined ? {} : { CityState: cityState }),
      });
      const result = await inspect(probeEvidence({ events: [election] }), espionageConfig);
      const record = candidateArticle(result, 'probe-election-influence-account');
      if (change === 0) {
        expect(record).toBeUndefined();
        expect(auditSubject(result, 'probe-election-influence', 'event/101')?.outcome).toBe('false');
        return;
      }

      expect(record).toBeDefined();
      expect(record!.ruleIds).toContain('probe-election-influence');
      expect(auditValue(result, 'probe-election-influence', 'event/101', 'values.change')?.value).toBe(change);
      expect(record!.sources).toContainEqual(election.source);
      expect(headlineText(record!.body[0])).toContain(String(change));
      expect(headlineText(record!.body[0])).not.toMatch(/\{\{|\bundefined\b/);
      if (cityState) expect(headlineText(record!.body[0])).toContain(cityState);
    });
  });

  describe('delayed reports', () => {
    /** Build a defender report recorded at its operation on turn 8 and reported on turn 9. */
    const delayed = () => probeEvent('EspionageResult', {
      Perspective: 'target', SpyResult: 'Identified', SourcePlayerID: 1, TargetPlayerID: 0,
      CityName: 'Paris', CityX: 10, CityY: 0,
    }, 101, 8, 9);

    /**
     * Rules that read the report's turn and the receiver's and Persepolis's event timelines.
     * The `-timeline` rules find the report by type at any date; the `-dated` rules need turn 9.
     */
    const isReport = "entry.type === 'EspionageResult'";
    const timelineRules = [
      { id: 'report-turn', subject: 'event', event: 'EspionageResult', tier: 'filler', when: 'true', values: { reported: 'event.turn' } },
      { id: 'receiver-timeline', subject: 'world', tier: 'filler', when: `self.events.some(entry => ${isReport})` },
      { id: 'city-timeline', subject: 'city', tier: 'filler', when: `city.id === 11 && city.events.some(entry => ${isReport})` },
      { id: 'receiver-dated', subject: 'world', tier: 'filler', when: `self.events.some(entry => ${isReport} && entry.turn === 9)` },
      { id: 'city-dated', subject: 'city', tier: 'filler', when: `city.id === 11 && city.events.some(entry => ${isReport} && entry.turn === 9)` },
    ];

    it('should expose the report turn while citing the original row date', async () => {
      const report = delayed();
      const result = await inspect(probeEvidence({ turn: 9, previous: 5, events: [report] }), withRules(espionageConfig, timelineRules));
      const development = result.developments.find(entry => entry.definitionId === 'report-turn');

      expect(development?.values).toMatchObject({ reported: 9 });
      expect(development?.sources).toContainEqual(report.source);
    });

    it('should keep the report out of rules, timelines and stories before its report turn', async () => {
      const report = delayed();
      const result = await inspect(probeEvidence({ turn: 8, previous: 5, events: [report] }), withRules(espionageConfig, timelineRules));

      expect(auditSubject(result, 'report-turn', 'event/101')).toBeUndefined();
      expect(auditSubject(result, 'receiver-timeline', 'world')?.outcome).toBe('false');
      expect(auditSubject(result, 'city-timeline', 'city/11')?.outcome).toBe('false');
      expect(auditSubject(result, 'probe-defender-report', 'event/101')).toBeUndefined();
      expect(result.candidates.some(candidate => candidate.sources.some(source => source.id === report.source.id))).toBe(false);
    });

    it('should treat a delayed report as new even when its operation is outside the reporting window', async () => {
      const report = probeEvent('EspionageResult', {
        Perspective: 'target', SpyResult: 'KilledNotIdentified', TargetPlayerID: 0,
      }, 101, 8, 9);
      const result = await inspect(probeEvidence({ turn: 9, previous: 8, events: [report] }), espionageConfig);

      expect(candidateArticle(result, 'probe-defender-report-account')).toBeDefined();
      expect(auditSubject(result, 'probe-defender-report', 'event/101')?.outcome).toBe('fired');
    });

    it('should use the report turn in city and player event timelines', async () => {
      const projected = probeEvidence({ turn: 9, previous: 5, events: [delayed()] });
      const city = projected.cities.find((row) => row.subjectID === 11)!;
      projected.history!.snapshots.cities = [
        { ...city, source: { table: 'CityInformations', id: 301, turn: 8, createdAt: 8000 } },
        ...projected.history!.snapshots.cities,
      ];
      const result = await inspect(projected, withRules(espionageConfig, timelineRules));

      expect(auditSubject(result, 'receiver-dated', 'world')?.outcome).toBe('fired');
      expect(auditSubject(result, 'city-dated', 'city/11')?.outcome).toBe('fired');
    });
  });
});
