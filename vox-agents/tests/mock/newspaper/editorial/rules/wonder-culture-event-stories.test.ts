import { beforeAll, describe, expect, it } from 'vitest';
import {
  newspaperAnonymousSubject, type NewspaperEvent, type NewspaperSnapshot,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';

import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { withEditionBriefs } from '../../../../helpers/newspaper-briefs.js';
import { evidence, relationship, snapshot } from '../../replay/support/newspaper-diplomacy.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';

const ruleIds = [
  'our-wonder-completed', 'foreign-wonder-completed', 'enemy-wonder-nearby', 'our-national-wonder-completed',
  'foreign-building-completed', 'world-wonder-race-lost', 'our-great-work-created', 'great-works-added', 'great-person-expended', 'natural-wonder-discovered',
  'natural-wonder-first-discovered', 'our-team-loses-technology', 'state-religion-dropped',
  'city-celebration-ends', 'scripted-event-choice',
];
let config: Awaited<ReturnType<typeof loadEditorialConfig>>;

/** Make an admitted event as the editor would receive it from the evidence service. */
function event(type: string, values: NewspaperEvent['values'], turn = 10, id = 100): NewspaperEvent {
  return { type, values, source: { table: 'GameEvents', id, turn, createdAt: turn * 1000 + 2 } };
}

/** Record a city observation, with an optional second city for the same owner. */
function city(owner: number, turn: number, values: NewspaperSnapshot['values'] = {}, id = 10 + owner): NewspaperSnapshot {
  return {
    subjectID: id,
    values: { X: 2 * id - 10, Y: 2, OwnerID: owner, Name: owner === 0 ? 'Tours' : 'Recife', Wonders: [], ...values },
    source: { table: 'CityInformations', id: turn * 100 + id, turn, createdAt: turn * 1000 + 1 },
  };
}

/** Make a building completion on the plot and under the owner of its city. */
function construction(owner: number, building: string, flags: NewspaperEvent['values'] = {}, turn = 10): NewspaperEvent {
  return event('CityConstructed', {
    OwnerID: owner, CityID: 10 + owner, CityX: 10 + owner * 2, CityY: 2, Building: building,
    IsGoldPurchase: false, IsFaithPurchase: false, ...flags,
  }, turn);
}

/** Run the stock rules and copy with dated contact and enough page space for the test story. */
async function check(events: NewspaperEvent[], cities: NewspaperSnapshot[] = [],
  earlier: NewspaperSnapshot[] = [], options: { met?: boolean; war?: boolean; only?: string } = {}) {
  const relations = options.met === false ? [] : [relationship(1, options.war ? 'war' : 'peace')];
  const observations = [5, 10].flatMap(turn => [
    snapshot(0, turn, relations),
    ...(options.met === false ? [] : [snapshot(1, turn, [relationship(0, options.war ? 'war' : 'peace')])]),
  ]);
  const playerRows = observations.map(row => ({
    subjectID: row.subjectID, values: { Era: 'Ancient Era' }, source: row.source,
  }));
  const projected = {
    ...evidence(events, observations), players: playerRows.filter(row => row.source.turn === 10), cities,
    history: {
      fromTurn: 5, baseline: { cities: [], players: [] },
      snapshots: { cities: [...earlier, ...cities], players: playerRows }, events, gaps: [],
    },
  };
  const input = withEditionBriefs(projected, options.only ? {
    ...config, triggers: config.triggers.filter(rule => rule.id === options.only),
    templates: config.templates.filter(template => template.triggers.includes(options.only!)),
  } : config);
  const facts = buildNewspaperFacts(input.evidence, { playerIdentities: {
    0: { name: 'France', major: true, teamId: 100 },
    1: { name: 'Brazil', major: true, teamId: 101 },
  } }, { accessScores: input.config.constants.access });
  const result = await runEditorialCheck({ campaignId: 'fixture', timelineId: 'stories', receiver: { playerId: 0, label: 'France' },
    ...input, facts, speedMultiplier: 1, state: createInitialPublicationState() });
  expect(result.decision.choiceErrors ?? []).toEqual([]);
  /** Read the audit entry for one rule and subject. */
  function audit(rule: string, subject = 'event/100') {
    return result.decision.triggerAudit.find(entry => entry.rule === rule)?.subjects.find(entry => entry.subject === subject);
  }
  return {
    /** Find the templates published for the specified field report. */
    templates(rule: string) {
      return result.state.issues.at(-1)?.items.filter(entry => entry.ruleIds.includes(rule)).flatMap(entry => entry.templateIds) ?? [];
    },
    /** Read the editor's outcome for one rule and subject. */
    outcome(rule: string, subject?: string) {
      return audit(rule, subject)?.outcome;
    },
    /** Read one value supplied by a successful rule. */
    value(rule: string, name: string, subject?: string) {
      return audit(rule, subject)?.expressions.find(entry => entry.field === `values.${name}`)?.value;
    },
    /** Find the printed article by the rule that supplied it. */
    article(rule: string) {
      const item = result.state.issues.at(-1)?.items.find(entry => entry.ruleIds.includes(rule));
      return result.issue?.items.find(entry => entry.id === item?.id);
    },
  };
}

describe('batch 4A newspaper stories', () => {
  beforeAll(async () => {
    const stock = await stockEditorialConfig();
    config = { ...stock, triggers: stock.triggers.filter(rule => ruleIds.includes(rule.id)),
      templates: stock.templates.filter(template => template.triggers.some(id => ruleIds.includes(id))) };
  });

  describe('wonder completions', () => {
    it('should report a national wonder at home and keep it out of the world wonder report', async () => {
      const story = await check([construction(0, 'National Epic', { NationalWonder: true })],
        [city(0, 10, { Wonders: ['National Epic'] })], [city(0, 5)]);
      expect(story.outcome('our-national-wonder-completed')).toBe('fired');
      expect(story.outcome('our-wonder-completed')).toBe('false');
      expect(JSON.stringify(story.article('our-national-wonder-completed'))).toContain('National Epic');
    });

    it('should report a cataloged world wonder even before it appears in the city list', async () => {
      const story = await check([construction(0, 'Petra', { WorldWonder: true })], [city(0, 10)], [city(0, 5)]);
      expect(story.outcome('our-wonder-completed')).toBe('fired');
      expect(story.outcome('our-national-wonder-completed')).toBe('false');
    });

    it.each([false, true])('should distinguish foreign wonders with war set to %s', async war => {
      const listed = [city(0, 10), city(1, 10, { Wonders: ['National Epic'] })];
      const earlier = [city(0, 5), city(1, 5)];
      const options = { war };
      const chosen = war ? 'enemy-wonder-nearby' : 'foreign-wonder-completed';
      const other = war ? 'foreign-wonder-completed' : 'enemy-wonder-nearby';
      const national = await check([construction(1, 'National Epic', { NationalWonder: true })], listed, earlier, options);
      expect(national.outcome(chosen, 'city/11')).toBe('false');
      expect(national.outcome('our-national-wonder-completed')).toBe('false');
      const world = await check([construction(1, 'Petra', { WorldWonder: true })],
        [city(0, 10), city(1, 10)], earlier, options);
      expect(world.outcome(chosen, 'city/11')).toBe('fired');
      expect(world.outcome(other, 'city/11')).toBe('false');
      const legacy = await check([construction(1, 'National Epic')], listed, earlier, options);
      expect(legacy.outcome(chosen, 'city/11')).toBe('fired');
      const snapshotOnly = await check([], listed, earlier, options);
      expect(snapshotOnly.outcome(chosen, 'city/11')).toBe('fired');
    });

    it('should leave a cataloged foreign national wonder out of ordinary building news', async () => {
      const story = await check([construction(1, 'National Epic', { NationalWonder: true })],
        [city(0, 10), city(1, 10)], [city(0, 5), city(1, 5)]);
      expect(story.outcome('foreign-building-completed')).toBe('false');
    });

    it('should use the legacy list only when neither wonder flag is present', async () => {
      const listed = [city(0, 10, { Wonders: ['Petra'] })];
      const earlier = [city(0, 5)];
      const legacy = await check([construction(0, 'Petra')], listed, earlier);
      const explicit = await check([construction(0, 'Petra', { WorldWonder: false })], listed, earlier);
      expect(legacy.outcome('our-wonder-completed')).toBe('fired');
      expect(explicit.outcome('our-wonder-completed')).toBe('false');
    });
  });

  describe('wonder races', () => {
    const rule = 'world-wonder-race-lost';

    it.each([false, true])('should report a dated production match with the builder anonymous: %s', async anonymous => {
      const completion = anonymous ? {
        ...event('CityConstructed', { OwnerID: newspaperAnonymousSubject, Building: 'Petra', WorldWonder: true }, 9),
        access: { level: 'rumor', source: 'unmet' } as const,
      } : construction(1, 'Petra', { WorldWonder: true }, 9);
      const story = await check([completion], [city(0, 10, { CurrentProduction: 'Market' })],
        [city(0, 5, { CurrentProduction: 'Library' }), city(0, 8, { CurrentProduction: 'Petra' })],
        { met: !anonymous, only: rule });
      expect(story.outcome(rule, 'city/10')).toBe('fired');
      const printed = story.article(rule);
      expect(printed?.observedTurn).toBe(9);
      const article = JSON.stringify(printed);
      expect(article).toContain('Petra');
      expect(article).toContain('Tours');
      if (anonymous) {
        const text = article.toLowerCase();
        expect(text).not.toContain('brazil');
        expect(config.defaults.anonymousNames.some(name => text.includes(name.toLowerCase()))).toBe(true);
      } else {
        expect(article).toContain('Brazil');
      }
    });

    it('should skip a different project, a national wonder, and our own completion', async () => {
      const earlier = [city(0, 8, { CurrentProduction: 'Petra' })];
      for (const completion of [
        construction(1, 'Oracle', { WorldWonder: true }, 9),
        construction(1, 'Petra', { NationalWonder: true }, 9),
        construction(0, 'Petra', { WorldWonder: true }, 9),
      ]) {
        const story = await check([completion], [city(0, 10)], earlier, { only: rule });
        expect(story.outcome(rule, 'city/10')).toBe('false');
      }
    });

    it('should skip production that started after the rival completed the wonder', async () => {
      const story = await check([construction(1, 'Petra', { WorldWonder: true }, 9)],
        [city(0, 10, { CurrentProduction: 'Petra' })], [city(0, 8, { CurrentProduction: 'Market' })], { only: rule });
      expect(story.outcome(rule, 'city/10')).toBe('false');
    });
  });

  describe('culture, discovery, and science', () => {
    it('should report only our own named great work', async () => {
      const rule = 'our-great-work-created';
      const story = await check([
        event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' }),
        event('GreatWorkCreated', { PlayerID: 1, GreatWork: 'The Aeneid' }, 10, 101),
        event('GreatWorkCreated', { PlayerID: 0 }, 10, 102),
      ]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.outcome(rule, 'event/101')).toBe('false');
      expect(story.outcome(rule, 'event/102')).toBe('false');
      expect(JSON.stringify(story.article(rule))).toContain('The Odyssey');
    });

    it('should give a named creation precedence over the same increase in the city count', async () => {
      const created = 'our-great-work-created', added = 'great-works-added';
      const before = city(0, 5, { GreatWorkCount: 0 });
      const after = city(0, 10, { GreatWorkCount: 1 });
      const work = event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' });
      const overlap = await check([work], [after], [before]);
      expect(overlap.article(created)).toBeDefined();
      expect(overlap.article(added)).toBeUndefined();

      const unnamed = await check([event('GreatWorkCreated', { PlayerID: 0 })], [after], [before]);
      expect(unnamed.outcome(created)).toBe('false');
      expect(unnamed.value(added, 'added', 'city/10')).toBe(1);

      const earlierGain = await check([work], [after], [before, city(0, 9, { GreatWorkCount: 1 })]);
      expect(earlierGain.outcome(created)).toBe('fired');
      expect(earlierGain.value(added, 'added', 'city/10')).toBe(1);
    });

    it('should still report one addition when a named work and an artifact go to different cities', async () => {
      const added = 'great-works-added';
      const story = await check([event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' })], [
        city(0, 10, { GreatWorkCount: 1 }),
        city(0, 10, { Name: 'Lyon', GreatWorkCount: 1 }, 12),
      ], [city(0, 5, { GreatWorkCount: 0 }), city(0, 5, { Name: 'Lyon', GreatWorkCount: 0 }, 12)]);
      expect(story.article('our-great-work-created')).toBeDefined();
      expect(story.article(added)).toBeDefined();
      expect(story.value(added, 'added', 'city/10')).toBe(0);
      expect(story.value(added, 'added', 'city/12')).toBe(1);
    });

    it('should report one named creation instead of the matching great person expenditure', async () => {
      const created = 'our-great-work-created', expended = 'great-person-expended';
      const story = await check([
        event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' }),
        event('GreatPersonExpended', { PlayerID: 0, Person: 'Homer' }, 10, 101),
        event('GreatPersonExpended', { PlayerID: 1, Person: 'Ptolemy' }, 10, 102),
        event('GreatPersonExpended', { PlayerID: 0, Person: 'Hypatia' }, 9, 103),
      ]);
      expect(story.article(created)).toBeDefined();
      expect(story.outcome(expended, 'event/101')).toBe('false');
      expect(story.outcome(expended, 'event/102')).toBe('fired');
      expect(story.outcome(expended, 'event/103')).toBe('fired');
    });

    it.each([
      ['Great General', 'Sun Tzu', 'great-general-expended-domestic-account'],
      ['Khan', 'Subutai', 'great-general-expended-domestic-account'],
      ['InDuna', 'Mnyamana', 'great-general-expended-domestic-account'],
      ['Great Admiral', 'Yi Sun-sin', 'great-admiral-expended-domestic-account'],
    ])('should give %s its own template even when a Great Work appears on the same turn', async (unit, person, template) => {
      const rule = 'great-person-expended';
      const story = await check([
        event('GreatPersonExpended', { PlayerID: 0, Unit: unit, Person: person }),
        event('GreatWorkCreated', { PlayerID: 0, GreatWork: 'The Odyssey' }, 10, 101),
      ], [], [], { only: rule });
      expect(story.templates(rule)).toEqual([template]);
      expect(JSON.stringify(story.article(rule))).toContain(person);
    });

    it('should leave civilian expenditures in the general account', async () => {
      const rule = 'great-person-expended';
      const story = await check([
        event('GreatPersonExpended', { PlayerID: 0, Unit: 'Great Scientist', Person: 'Hypatia' }),
      ], [], [], { only: rule });
      expect(story.templates(rule)).toEqual(['great-person-expended-account']);
    });

    it('should reserve first discovery for our team and keep the general report for later discoveries', async () => {
      const first = 'natural-wonder-first-discovered';
      const general = 'natural-wonder-discovered';
      const story = await check([
        event('NaturalWonderDiscovered', { TeamID: 100, Feature: 'Krakatoa', IsFirst: 1 }),
        event('NaturalWonderDiscovered', { TeamID: 100, Feature: 'Old Faithful', IsFirst: false }, 10, 101),
        event('NaturalWonderDiscovered', { TeamID: 101, Feature: 'Uluru', IsFirst: true }, 10, 102),
      ]);
      expect(story.outcome(first)).toBe('fired');
      expect(story.outcome(general)).toBe('false');
      expect(story.outcome(first, 'event/101')).toBe('false');
      expect(story.outcome(general, 'event/101')).toBe('fired');
      expect(story.outcome(first, 'event/102')).toBe('false');
      expect(JSON.stringify(story.article(first))).toContain('Krakatoa');
    });

    it('should report a technology lost by our team and disregard gains and foreign losses', async () => {
      const rule = 'our-team-loses-technology';
      const story = await check([
        event('TeamTechResearched', { TeamID: 100, Tech: 'Writing', ChangeAmount: -1 }),
        event('TeamTechResearched', { TeamID: 100, Tech: 'Mining', ChangeAmount: 1 }, 10, 101),
        event('TeamTechResearched', { TeamID: 101, Tech: 'Pottery', ChangeAmount: -1 }, 10, 102),
      ]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.outcome(rule, 'event/101')).toBe('false');
      expect(story.outcome(rule, 'event/102')).toBe('false');
      expect(JSON.stringify(story.article(rule))).toContain('Writing');
    });
  });

  describe('religion and civic news', () => {
    it.each([0, 1])('should report secularization by known player %s', async player => {
      const rule = 'state-religion-dropped';
      const story = await check([
        event('PlayerSecularizes', { PlayerID: player, StateReligion: 'Taoism', IsSecularizing: true }),
        event('PlayerSecularizes', { PlayerID: player, StateReligion: 'Taoism', IsSecularizing: false }, 10, 101),
        event('PlayerSecularizes', { PlayerID: 2, StateReligion: 'Taoism', IsSecularizing: true }, 10, 102),
      ]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.outcome(rule, 'event/101')).toBe('false');
      expect(story.outcome(rule, 'event/102')).toBe('false');
      expect(JSON.stringify(story.article(rule))).toContain('Taoism');
    });

    it('should report a named celebration ending only for the receiver', async () => {
      const rule = 'city-celebration-ends';
      const story = await check([
        event('CityEndsWLTKD', { OwnerID: 0, CityName: 'Tours', CityX: 10, CityY: 2 }),
        event('CityEndsWLTKD', { OwnerID: 1, CityName: 'Recife' }, 10, 101),
        event('CityEndsWLTKD', { OwnerID: 0 }, 10, 102),
      ], [city(0, 10)]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.outcome(rule, 'event/101')).toBe('false');
      expect(story.outcome(rule, 'event/102')).toBe('false');
      const article = story.article(rule);
      expect([...article!.headline, ...article!.body.flat()]).toContainEqual(expect.objectContaining({
        type: 'link', text: 'Tours', target: { type: 'city', cityId: '10' },
      }));
    });

    it('should print our risky city choice as a decision', async () => {
      const rule = 'scripted-event-choice';
      const story = await check([event('CityEventChoiceActivated', {
        PlayerID: 0, ChoiceName: 'Fund the Brigade', CityName: 'Tours', MayFail: true,
      })]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.value(rule, 'choice')).toBe('Fund the Brigade');
      expect(story.value(rule, 'eventLabel')).toContain('Tours');
      expect(story.article(rule)?.observedTurn).toBe(10);
    });

    it('should report an admitted world choice and reject unmet or risky foreign choices', async () => {
      const rule = 'scripted-event-choice';
      const story = await check([
        event('EventChoiceActivated', { PlayerID: 1, ChoiceName: 'Open the Granaries' }),
        event('EventChoiceActivated', { PlayerID: 2, ChoiceName: 'Private Choice' }, 10, 101),
        event('EventChoiceActivated', { PlayerID: 1, ChoiceName: 'Risky Choice', MayFail: true }, 10, 102),
      ]);
      expect(story.outcome(rule)).toBe('fired');
      expect(story.outcome(rule, 'event/101')).toBe('false');
      expect(story.outcome(rule, 'event/102')).toBe('false');
      const article = JSON.stringify(story.article(rule));
      expect(article).toContain('Brazil');
      expect(article).toContain('Open the Granaries');
    });
  });
});
