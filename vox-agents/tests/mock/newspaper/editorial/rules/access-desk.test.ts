import { describe, expect, it } from 'vitest';
import type {
  NewspaperAccess, NewspaperEvent, NewspaperEvidence,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { context, evidence, relationship, snapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { expectStory, playerIdentitiesFrom, runStockCheck } from '../../../../helpers/newspaper-editorial.js';
import { eligibleConditions } from './copy-conditions.js';

const anonymous = { anonymous: true };
const met: NewspaperAccess = { level: 'rumor', source: 'met' };
const stock = await stockEditorialConfig();

/** Record an admitted event on turn 9 with its access grade. */
function event(type: string, id: number, values: NewspaperEvent['values'], access: NewspaperEvent['access'] = met): NewspaperEvent {
  return { type, values, access, source: { table: 'GameEvents', id, turn: 9, createdAt: 9000 + id } };
}

/**
 * Publish one check for France (0) with Brazil (1) and India (2) met. Every foreign civilization reads as met only
 * unless `grades` says otherwise, and the stock catalogue supplies the access scores.
 */
function publish(events: NewspaperEvent[], grades: Record<number, NewspaperAccess> = {},
  configure: (config: EditorialConfig) => EditorialConfig = config => config) {
  const input = evidence(events, [snapshot(0, 10, [relationship(1), relationship(2), relationship(10)])]);
  const players = input.players.map(row => ({
    ...row, access: row.subjectID === 0 ? { level: 'exact', source: 'party' } as const : grades[row.subjectID] ?? met,
  }));
  const projected: NewspaperEvidence = {
    ...input, players,
    history: {
      fromTurn: -1, baseline: { players: [], cities: [] },
      snapshots: { cities: [], players: players.map(row => ({ ...row, source: { ...row.source, id: row.source.id + 1, turn: 0, createdAt: 0 } })) },
      events: input.events, gaps: [],
    },
  };
  return runStockCheck(projected, configure(stock), {
    playerIdentities: playerIdentitiesFrom(context), accessScores: stock.constants.access, context,
  });
}

type Published = Awaited<ReturnType<typeof publish>>;

/** Read the importance a stock rule gave one subject. */
function importance({ audit }: Published, rule: string, subject: string) {
  return audit(rule).subjects.find(entry => entry.subject === subject)!.importance!;
}

/** Find the printed story of a stock rule with its text and chosen style. */
function printed(published: Published, rule: string) {
  const { item } = expectStory(published, rule, []);
  return { item, text: JSON.stringify(item), style: published.result.decision.selectedStyles?.[item.id] };
}

/** Use one recognizable phrase for unmet civilizations. */
const phrase = (config: EditorialConfig) => ({ ...config, defaults: { ...config.defaults, anonymousNames: ['a POWER BEYOND THE MAPS'] } });

describe('stock access desk', () => {
  describe('teasers', () => {
    it('should report a distant wonder as a rumor without naming its builder', async () => {
      const wonder = event('CityConstructed', 1, { OwnerID: anonymous, Building: 'Great Library' }, { level: 'rumor', source: 'unmet' });
      const published = await publish([wonder]);
      expect(published.fired('distant-wonder-rumor')).toEqual(['event/1']);
      expect(published.fired('foreign-building-completed')).toEqual([]);
      const { text, style } = printed(published, 'distant-wonder-rumor');
      expect(text).toContain('Great Library');
      expect(style?.voice).toBe('rumor');
    });

    it('should leave a nuclear teaser to the rumor desk and keep named detonations on the ordinary one', async () => {
      const published = await publish([
        event('NuclearDetonation', 1, { PlayerID: anonymous, PlotX: 3, PlotY: 3 }, { level: 'rumor', source: 'unmet' }),
        event('NuclearDetonation', 2, { PlayerID: 1, PlotX: 3, PlotY: 3 }),
      ]);
      expect(published.fired('distant-nuclear-rumor')).toEqual(['event/1']);
      expect(published.fired('nuclear-detonation')).toEqual(['event/2']);
    });

    it('should report a distant capital and a distant religion from their teasers', async () => {
      const unmet = { level: 'rumor', source: 'unmet' } as const;
      const published = await publish([
        event('CityCaptureComplete', 1, { OldOwnerID: anonymous, NewOwnerID: anonymous, IsCapital: true }, unmet),
        event('ReligionFounded', 2, { PlayerID: anonymous, Religion: 'Sikhism' }, unmet),
      ]);
      expect(published.fired('distant-capital-falls-rumor')).toEqual(['event/1']);
      expect(published.fired('distant-religion-rumor')).toEqual(['event/2']);
    });
  });

  describe('mixed events', () => {
    it('should name a met city-state and print a generic phrase for the unmet civilization it joined', async () => {
      const defection = event('SetAlly', 1, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: anonymous },
        { level: 'exact', source: 'party' });
      const published = await publish([defection], {}, phrase);
      expect(published.fired('city-state-ally-defects')).toEqual(['event/1']);
      expectStory(published, 'city-state-ally-defects', ['Geneva', 'POWER BEYOND THE MAPS']);
    });
  });

  describe('war and peace with an unmet civilization', () => {
    /** List every rule, other than the fixture briefs, that fired for any subject. */
    const firedRules = ({ result }: Published) => result.decision.triggerAudit
      .filter(entry => entry.rule !== 'fixture-edition-brief' &&
        [...entry.subjects, ...entry.groups].some(subject => subject.outcome === 'fired'))
      .map(entry => entry.rule);

    it.each([
      ['a met civilization declares war', { OriginatingPlayerID: 1, TargetTeamID: anonymous, IsAggressor: true }],
      ['an unmet civilization declares war on a met team', { OriginatingPlayerID: anonymous, TargetTeamID: 101, IsAggressor: true }],
    ] as const)('should print one story when %s, naming only the met side', async (_case, values) => {
      const published = await publish([event('DeclareWar', 1, values)], {}, phrase);
      expect(firedRules(published)).toEqual(['war-with-unknown-power']);
      const { text } = printed(published, 'war-with-unknown-power');
      expect(text).toContain('Brazil');
      expect(text).toContain('POWER BEYOND THE MAPS');
      // Player 14 is the unmet civilization in the shared fixture names.
      expect(text).not.toContain(context.playerNames!['14']);
      expect(published.result.state.issues[0].items.filter(item => item.ruleIds?.includes('war-with-unknown-power'))).toHaveLength(1);
    });

    it.each([
      ['an identified declarer', true, "declarer === 'known'"],
      ['no declarer', false, "declarer === 'none'"],
    ] as const)('should offer the war copy written for %s', async (_case, IsAggressor, declarer) => {
      const sight = { level: 'exact', source: 'sight' } as const;
      const published = await publish([event('DeclareWar', 1,
        { OriginatingPlayerID: 1, TargetTeamID: anonymous, IsAggressor }, sight)]);
      const { item } = expectStory(published, 'war-with-unknown-power', ['Brazil']);
      // Only the stock copy for this reading of who started the war can be drawn, beside copy that does not say.
      const readings = eligibleConditions(published.result, stock, item.id).filter(when => when.includes('declarer'));
      expect(readings).toEqual([declarer]);
    });

    it('should report a met civilization taking an unseen capital from an unmet one without naming the city', async () => {
      const capture = event('CityCaptureComplete', 1, {
        OldOwnerID: anonymous, NewOwnerID: 1, IsCapital: true, IsConquest: true, CityX: 30, CityY: 0,
      }, { ...met, city: { level: 'rumor', source: 'unrevealed' } });
      const published = await publish([capture], {}, phrase);
      expect(published.fired('foreign-capital-falls')).toEqual(['event/1']);
      const { text } = printed(published, 'foreign-capital-falls');
      expect(text).toContain('Brazil');
      expect(text).toContain('POWER BEYOND THE MAPS');
      expect(text).not.toContain(context.playerNames!['14']);
    });

    it('should print peace with an unmet civilization', async () => {
      const published = await publish([event('MakePeace', 1, { OriginatingPlayerID: 1, TargetTeamID: anonymous })], {}, phrase);
      expect(firedRules(published)).toEqual(['peace-with-unknown-power']);
      expectStory(published, 'peace-with-unknown-power', ['POWER BEYOND THE MAPS']);
    });

    it('should leave a war between two met civilizations to the ordinary war desk', async () => {
      const published = await publish([event('DeclareWar', 1, { OriginatingPlayerID: 1, TargetTeamID: 102, IsAggressor: true })]);
      expect(published.fired('war-with-unknown-power')).toEqual([]);
    });
  });

  describe('newly admitted national events', () => {
    it.each([
      ['anarchy-begins', event('PlayerAnarchyBegins', 1, { PlayerID: 1, IsEntering: true, Duration: 3 }), ['Brazil']],
      ['state-religion-adopted', event('PlayerStateReligionChanged', 1, { PlayerID: 1, OldReligion: 'Buddhism', NewReligion: 'Islam' }), ['Brazil', 'Islam']],
      ['globe-circumnavigated', event('CircumnavigatedGlobe', 1, { TeamID: 101 }), ['Brazil']],
      ['foreign-policy-branch-opened', event('PlayerAdoptPolicyBranch', 1, { PlayerID: 1, Branch: 'Tradition' }), ['Brazil', 'Tradition']],
    ] as const)('should print %s', async (rule, admitted, names) => {
      expectStory(await publish([admitted]), rule, [...names]);
    });

    it('should report our own anarchy as our news', async () => {
      const published = await publish([event('PlayerAnarchyBegins', 1, { PlayerID: 0, IsEntering: true, Duration: 2 }, { level: 'exact', source: 'party' })]);
      expect(published.fired('anarchy-begins')).toEqual(['event/1']);
    });

    it('should leave an ideology to the ideology desk rather than the branch desk', async () => {
      const published = await publish([event('PlayerAdoptPolicyBranch', 1, { PlayerID: 1, Branch: 'Order' })]);
      expect(published.fired('foreign-policy-branch-opened')).toEqual([]);
    });
  });

  describe('foreign agreements', () => {
    it('counts shipments only for resource clauses, in each party’s own order', async () => {
      const trade = event('DealMade', 1, {
        FromPlayerID: 1, ToPlayerID: 2, FromGives: ['3 Gold per Turn', '1 Pearls'], ToGives: ['2 Iron'],
        TradedItems: [
          { FromPlayerID: 1, ItemType: 'GoldPerTurn' },
          { FromPlayerID: 2, ItemType: 'Resources' },
          { FromPlayerID: 1, ItemType: 'Resources' },
        ],
      }, { ...met, terms: met });
      const { audit } = await publish([trade]);
      const value = (field: string) => audit('foreign-treaty-obtained').subjects[0].expressions
        .find(expression => expression.field === field)?.value;
      // Gold per turn keeps its own label; each resource clause keeps its count and becomes shipments.
      expect(value('values.fromGives')).toMatch(/^3 Gold per Turn, 1 \w+ of Pearls$/);
      expect(value('values.toGives')).toMatch(/^2 \w+ of Iron$/);
    });

    /** Record a deal between Brazil and India with one clause from each side. */
    const deal = (id: number, item: string) => event('DealMade', id, {
      FromPlayerID: 1, ToPlayerID: 2, FromGives: [item], ToGives: [item],
      TradedItems: [{ FromPlayerID: 1, ItemType: item }, { FromPlayerID: 2, ItemType: item }],
    }, { ...met, terms: met });

    it('should report a foreign research agreement and defensive pact on their own desks', async () => {
      const research = await publish([deal(1, 'ResearchAgreement')]);
      expect(research.fired('foreign-research-agreement')).toEqual(['event/1']);
      expect(research.fired('foreign-treaty-obtained')).toEqual([]);
      expectStory(research, 'foreign-research-agreement', ['India']);
      const pact = await publish([deal(2, 'DefensivePact')]);
      expect(pact.fired('foreign-defensive-pact-deal')).toEqual(['event/2']);
      expectStory(pact, 'foreign-defensive-pact-deal', ['Brazil']);
    });

    it('should not print the amounts of a treaty whose terms are known only by rumor', async () => {
      const trade = event('DealMade', 1, {
        FromPlayerID: 1, ToPlayerID: 2, FromGives: ['300 Gold'], ToGives: ['Open Borders'],
        TradedItems: [{ FromPlayerID: 1, ItemType: 'Gold' }, { FromPlayerID: 2, ItemType: 'OpenBorders' }],
      }, { ...met, terms: met });
      expect(printed(await publish([trade]), 'foreign-treaty-obtained').text).not.toContain('300');
    });
  });

  describe('access scores', () => {
    it('should keep the rule score of our own news whatever we know of the other party', async () => {
      const ally = event('SetAlly', 1, { MinorPlayerID: 10, OldAllyPlayerID: 0, NewAllyPlayerID: 1 },
        { level: 'exact', source: 'party' });
      const rumored = await publish([ally]);
      const reported = await publish([ally], { 1: { level: 'exact', source: 'diplomat', points: 900 } });
      expect(importance(rumored, 'city-state-ally-defects', 'event/1'))
        .toBe(importance(reported, 'city-state-ally-defects', 'event/1'));
    });

    it('should rank poorly sourced foreign news below news our diplomat reports', async () => {
      const adoption = event('PlayerAdoptPolicy', 1, { PlayerID: 1, Policy: 'Aristocracy' });
      const rumored = await publish([adoption]);
      const diplomat = { level: 'exact', source: 'diplomat', points: 900 } as const;
      const reported = await publish([{ ...adoption, access: diplomat }], { 1: diplomat });
      expect(importance(rumored, 'foreign-policy-adopted', 'event/1'))
        .toBeLessThan(importance(reported, 'foreign-policy-adopted', 'event/1'));
    });

    it('should ignore a lost technology', async () => {
      const lost = await publish([event('TeamTechResearched', 1, { TeamID: 101, Tech: 'Writing', ChangeAmount: -1 })]);
      const gained = await publish([event('TeamTechResearched', 1, { TeamID: 101, Tech: 'Writing', ChangeAmount: 1 })]);
      const rules = ['nearby-team-gains-technology', 'nearby-team-gains-known-technology'];
      for (const rule of rules) expect(lost.fired(rule)).toEqual([]);
      expect(rules.flatMap(rule => gained.fired(rule))).toEqual(['event/1']);
    });
  });

  describe('rumor wrapper', () => {
    /** Replace the stock wrapper lines with one known line, set the switch and drop rumor-voice variants. */
    const wrapper = (enabled: boolean) => (config: EditorialConfig) => ({
      ...config,
      defaults: { ...config.defaults, rumorWrapper: enabled, rumorWrappers: ['WRAPPER LINE.'] },
      templates: config.templates.map(template => template.mode === 'authored'
        ? { ...template, variants: template.variants.filter(variant => variant.voice !== 'rumor') }
        : template),
    });
    const branch = event('PlayerAdoptPolicyBranch', 1, { PlayerID: 1, Branch: 'Tradition' });

    it('should open a rumor story without a rumor variant with a wrapper line', async () => {
      const { record, item } = expectStory(await publish([branch], {}, wrapper(true)), 'foreign-policy-branch-opened', []);
      // The article record keeps how the story was told for the replay audit.
      expect(record).toMatchObject({ accessLevel: 'rumor', rumorWrapper: true });
      expect(item.body[0].map(node => 'text' in node ? node.text : '').join('')).toMatch(/^WRAPPER LINE\. \S/);
    });

    it('should leave the copy alone when the switch is off or the story is better known', async () => {
      const off = expectStory(await publish([branch], {}, wrapper(false)), 'foreign-policy-branch-opened', []);
      expect(JSON.stringify(off.item)).not.toContain('WRAPPER LINE.');
      expect(off.record).toMatchObject({ accessLevel: 'rumor', rumorWrapper: false });
      const diplomat = { level: 'exact', source: 'diplomat', points: 900 } as const;
      const known = printed(await publish([{ ...branch, access: diplomat }], { 1: diplomat }, wrapper(true)),
        'foreign-policy-branch-opened');
      expect(known.text).not.toContain('WRAPPER LINE.');
    });
  });
});
