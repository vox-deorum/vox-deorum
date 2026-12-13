import { describe, expect, it } from 'vitest';
import type { NewspaperEvent, NewspaperEvidence, NewspaperSnapshot } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { TriggerRuleAudit } from '../../../../../src/newspaper/contracts/triggers.js';
import { createInitialPublicationState } from '../../../../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../../../../src/newspaper/editorial/check.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { relationship, snapshot as diplomacySnapshot } from '../../../../helpers/newspaper-diplomacy.js';
import { cityRow, editorialEvidence, gameEvent } from '../../../../helpers/newspaper-editorial.js';

type AuditSubject = TriggerRuleAudit['subjects'][number];
type Purchase = { gold?: boolean; faith?: boolean };

const config = await stockEditorialConfig();

/** Record one readable city observation at a fixed date, with the basic flags a stock city reports. */
function town(id: number, turn: number, x: number, owner: number, name: string,
  values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return cityRow(id, turn, x, owner, name, { IsPuppet: false, IsOccupied: false, Wonders: [], ...values });
}

/** Record the city's important-building list, leaving it unrecorded when importance is not given. */
function importance(building: string, important?: boolean): NewspaperSnapshot['values'] {
  return important === undefined ? {} : { ImportantBuildings: important ? [building] : [] };
}

/** Record one witnessed building completion at the cutoff with explicit purchase flags. */
function constructed(id: number, cityID: number, owner: number, x: number, building: string,
  options: { purchase?: Purchase; createdAt?: number } = {}): NewspaperEvent {
  const purchase = options.purchase ?? {};
  const completion = gameEvent(id, 'CityConstructed', 10, {
    OwnerID: owner, CityID: cityID, CityX: x, CityY: 2, Building: building,
    IsGoldPurchase: purchase.gold ?? false, IsFaithPurchase: purchase.faith ?? false,
  });
  return options.createdAt === undefined ? completion : { ...completion, source: { ...completion.source, createdAt: options.createdAt } };
}

/** Record one building investment, preserving the recorded activation flag. */
function invested(id: number, cityID: number, owner: number, x: number, building: string,
  activation: boolean | number = true): NewspaperEvent {
  return gameEvent(id, 'CityInvestedBuilding', 10, { PlayerID: owner, CityID: cityID, CityX: x, CityY: 2, Building: building, Invested: activation });
}

/** Record the founding that grants a city's start-era free buildings, just before its completions. */
function founded(id: number, player: number, x: number): NewspaperEvent {
  const founding = gameEvent(id, 'PlayerCityFounded', 10, { PlayerID: player, PlotX: x, PlotY: 2 });
  return { ...founding, source: { ...founding.source, createdAt: 9_999 } };
}

/** Supply a continuous visible history with one receiver and one known rival, in the Medieval Era. */
function fixture(cities: NewspaperSnapshot[], before: NewspaperSnapshot[], events: NewspaperEvent[]): NewspaperEvidence {
  const evidence = editorialEvidence({
    cities, before, events, diplomacy: [diplomacySnapshot(0, 10, [relationship(1, 'peace')])],
    players: [0, 1].map(subjectID => ({ subjectID, values: {}, source: diplomacySnapshot(subjectID, 10, []).source })),
  });
  for (const player of evidence.players) player.values = { Era: 'Medieval Era' };
  return evidence;
}

/** Build one completion in Tours, optionally as a wonder, a purchase or a notable building. */
function own(building: string,
  options: { wonders?: string[]; purchase?: Purchase; createdAt?: number; events?: NewspaperEvent[];
    important?: boolean } = {}): NewspaperEvidence {
  return fixture(
    [town(10, 10, 10, 0, 'Tours', {
      ...importance(building, options.important),
      ...(options.wonders === undefined ? {} : { Wonders: options.wonders }),
    })],
    [town(10, 5, 10, 0, 'Tours')],
    [constructed(100, 10, 0, 10, building, {
      purchase: options.purchase, createdAt: options.createdAt,
    }), ...(options.events ?? [])],
  );
}

/** Build one investment in Tours, optionally with an ordinary completion in the same report. */
function investing(building: string, activation: boolean | number = true,
  completed?: string): NewspaperEvidence {
  return fixture(
    [town(10, 10, 10, 0, 'Tours', completed === undefined ? {} : importance(completed, true))],
    [town(10, 5, 10, 0, 'Tours')],
    [
      invested(100, 10, 0, 10, building, activation),
      ...(completed === undefined ? [] : [constructed(101, 10, 0, 10, completed)]),
    ],
  );
}

/** Build one investment in a foreign city beside the receiver's capital. */
function investingAbroad(building: string): NewspaperEvidence {
  return fixture(
    [
      town(10, 10, 10, 0, 'Tours'),
      town(20, 10, 12, 1, 'Recife'),
    ],
    [town(10, 5, 10, 0, 'Tours'), town(20, 5, 12, 1, 'Recife')],
    [invested(100, 20, 1, 12, building)],
  );
}

/** Build one investment in Tours and the same building's completion in Recife. */
function investingAcrossCities(building: string): NewspaperEvidence {
  return fixture(
    [
      town(10, 10, 10, 0, 'Tours'),
      town(20, 10, 12, 1, 'Recife'),
    ],
    [town(10, 5, 10, 0, 'Tours'), town(20, 5, 12, 1, 'Recife')],
    [invested(100, 10, 0, 10, building), constructed(101, 20, 1, 12, building)],
  );
}

/** Build one completion in a foreign city at the given distance from Tours. */
function foreign(building: string, x = 12, purchase: Purchase = {}, important?: boolean,
  values: NewspaperSnapshot['values'] = {}): NewspaperEvidence {
  return fixture(
    [
      town(10, 10, 10, 0, 'Tours'),
      town(20, 10, x, 1, 'Recife', { ...importance(building, important), ...values }),
    ],
    [town(10, 5, 10, 0, 'Tours'), town(20, 5, x, 1, 'Recife')],
    [constructed(100, 20, 1, x, building, { purchase })],
  );
}

/**
 * Run the shipped editor and expose every trigger audit record. These tests read only the audit, so they skip the
 * fixture briefs and pass the stock catalogue as loaded, which lets every check reuse its compiled rules.
 */
async function check(evidence: NewspaperEvidence) {
  const facts = buildNewspaperFacts(evidence, { playerIdentities: {
    0: { name: 'France', major: true, teamId: 100 },
    1: { name: 'Brazil', major: true, teamId: 101 },
  } }, { accessScores: config.constants.access });
  const result = await runEditorialCheck({
    campaignId: 'fixture', timelineId: 'building-news', receiver: { playerId: 0, label: 'France' },
    evidence, facts, config, speedMultiplier: 1, state: createInitialPublicationState(),
  });
  expect(result.decision.choiceErrors ?? []).toEqual([]);
  const audit = (id: string) => result.decision.triggerAudit.find(rule => rule.rule === id)!;
  return { audit, coverage: result.decision.coverage! };
}

/** Read an audited event subject for a rule. */
function subject(audit: TriggerRuleAudit, id = 100): AuditSubject {
  return audit.subjects.find(record => record.subject === `event/${id}`)!;
}

/** Read one authored placeholder from an audited subject. */
function placeholder(record: AuditSubject, field: string) {
  return record.expressions.find(expression => expression.field === field)?.value;
}

describe('stock building news', () => {
  it('should rate Walls higher during war and a Monument lower in the Industrial Era', async () => {
    const wallsAtPeace = subject((await check(own('Walls'))).audit('city-defense-completed'));
    const wartime = own('Walls');
    wartime.diplomacy!.history = [diplomacySnapshot(0, 10, [relationship(1, 'war')])];
    const wallsAtWar = subject((await check(wartime)).audit('city-defense-completed'));

    const early = own('Monument');
    const late = own('Monument', { important: true });
    early.players[0].values.Era = 'Ancient Era';
    late.players[0].values.Era = 'Industrial Era';
    const earlyMonument = subject((await check(early)).audit('building-completed'));
    const lateMonument = subject((await check(late)).audit('building-completed'));

    for (const story of [wallsAtPeace, wallsAtWar, earlyMonument, lateMonument])
      expect(story.outcome).toBe('fired');
    expect(wallsAtWar.importance).toBeGreaterThan(wallsAtPeace.importance!);
    expect(earlyMonument.importance).toBeGreaterThan(lateMonument.importance!);
    expect(wallsAtWar.importance).toBeGreaterThan(lateMonument.importance!);
  });

  it('should report a completed regular building at home with its city', async () => {
    const { audit } = await check(own('Granary', { important: true }));
    const completed = subject(audit('building-completed'));
    expect(completed).toMatchObject({ outcome: 'fired' });
    expect(placeholder(completed, 'values.building')).toBe('Granary');
    expect(completed.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: 'GameEvents', id: 100 }),
      expect.objectContaining({ table: 'CityInformations', turn: 10 }),
    ]));
    expect(subject(audit('building-purchased'))).toMatchObject({ outcome: 'false' });
    expect(subject(audit('foreign-building-completed'))).toMatchObject({ outcome: 'false' });
  });

  it('should report a unique building through its own rule instead of the regular building rule', async () => {
    const evidence = own('Coffee House', { important: true });
    evidence.events[0].values.UniqueBuilding = true;
    const { audit } = await check(evidence);
    const completed = subject(audit('unique-building-completed'));
    expect(completed.outcome).toBe('fired');
    expect(placeholder(completed, 'values.building')).toBe('Coffee House');
    expect(subject(audit('building-completed')).outcome).toBe('false');
    const regular = await check(own('Granary', { important: true }));
    expect(completed.importance).toBe(subject(regular.audit('building-completed')).importance);
    expect(subject(regular.audit('unique-building-completed')).outcome).toBe('false');
    evidence.events[0].values.FirstUniqueCompletion = true;
    const debut = subject((await check(evidence)).audit('unique-building-completed'));
    expect(debut.importance).toBeGreaterThan(completed.importance!);
  });

  it.each([
    ['gold', { gold: true }],
    ['faith', { faith: true }],
  ] as const)('should report a regular building bought with %s separately', async (currency, purchase) => {
    const { audit } = await check(own('Market', { purchase, important: true }));
    expect(subject(audit('building-completed'))).toMatchObject({ outcome: 'false' });
    const purchased = subject(audit('building-purchased'));
    expect(purchased).toMatchObject({ outcome: 'fired', tier: 'filler' });
    expect(placeholder(purchased, 'values.building')).toBe('Market');
    expect(placeholder(purchased, 'values.currency')).toBe(currency);
  });

  it.each([false, undefined])('should let a Faith purchase compete when building importance is %s', async important => {
    const faith = { faith: true };
    for (const [evidence, rule] of [
      [own('Mandir', { important, purchase: faith }), 'building-purchased'],
      [foreign('Mandir', 12, faith, important), 'foreign-building-purchased'],
    ] as const) {
      const { audit, coverage } = await check(evidence);
      expect(subject(audit(rule)).outcome).toBe('fired');
      expect(coverage.candidates).toContainEqual(expect.objectContaining({ template: `${rule}-account` }));
    }

    const gold = await check(own('Mandir', { important, purchase: { gold: true } }));
    const ordinary = await check(own('Mandir', { important }));
    const blocked = important === false ? 'false' : 'hidden';
    expect(subject(gold.audit('building-purchased')).outcome).toBe(blocked);
    expect(subject(ordinary.audit('building-completed')).outcome).toBe(blocked);
  });

  it.each([
    ['an activation', true, 'fired'],
    ['a legacy numeric activation', 1, 'fired'],
    ['a deactivation', false, 'false'],
    ['a legacy numeric deactivation', 0, 'false'],
  ] as const)('should report only %s of a building investment, with its city', async (_label, activation, outcome) => {
    const { audit } = await check(investing('Monument', activation));
    const investment = subject(audit('building-investment-made'));
    expect(investment).toMatchObject({ outcome });
    if (outcome !== 'fired') return;
    expect(investment.tier).toBe('filler');
    expect(placeholder(investment, 'values.building')).toBe('Monument');
    expect(investment.sources).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: 'GameEvents', id: 100 }),
      expect.objectContaining({ table: 'CityInformations', turn: 10 }),
    ]));
  });

  it('should leave an investment in a foreign city unreported', async () => {
    const { audit } = await check(investingAbroad('Library'));
    expect(subject(audit('building-investment-made'))).toMatchObject({ outcome: 'false' });
  });

  it('should let a same-building completion in another city leave the investment reported', async () => {
    const { audit } = await check(investingAcrossCities('Market'));
    expect(subject(audit('building-investment-made'))).toMatchObject({ outcome: 'fired' });
  });

  it('should leave an invested building to its ordinary completion in the same report', async () => {
    const { audit } = await check(investing('Market', true, 'Market'));
    expect(subject(audit('building-investment-made'))).toMatchObject({ outcome: 'false' });
    expect(subject(audit('building-completed'), 101)).toMatchObject({ outcome: 'fired' });

    const different = await check(investing('Library', true, 'Market'));
    expect(subject(different.audit('building-investment-made'))).toMatchObject({ outcome: 'fired' });
  });

  it('should leave fortifications to the existing defense report', async () => {
    const { audit } = await check(own('Walls'));
    expect(subject(audit('building-completed'))).toMatchObject({ outcome: 'false' });
    expect(subject(audit('building-purchased'))).toMatchObject({ outcome: 'false' });
    expect(subject(audit('city-defense-completed'))).toMatchObject({ outcome: 'fired' });
  });

  it('should leave a completion without an importance decision to the audit', async () => {
    const unknown = await check(own('Library'));
    expect(subject(unknown.audit('building-completed'))).toMatchObject({ outcome: 'hidden' });

    const declined = await check(own('Library', { important: false }));
    expect(subject(declined.audit('building-completed'))).toMatchObject({ outcome: 'false' });
  });

  it('should treat any non-wonder building as notable in the Ancient Era and require a yes later', async () => {
    /** Complete one building in Tours during the given era. */
    const during = (era: string, building: string, options: Parameters<typeof own>[1] = {}) => {
      const evidence = own(building, options);
      evidence.players[0].values.Era = era;
      return check(evidence);
    };
    expect(subject((await during('Ancient', 'Monument')).audit('building-completed')))
      .toMatchObject({ outcome: 'fired' });
    expect(subject((await during('Ancient Era', 'Well', { purchase: { gold: true } })).audit('building-purchased')))
      .toMatchObject({ outcome: 'fired' });
    expect(subject((await during('Classical', 'Monument', { important: false })).audit('building-completed')))
      .toMatchObject({ outcome: 'false' });

    const wonder = await during('Ancient Era', 'Stonehenge', { wonders: ['Stonehenge'], important: true });
    expect(subject(wonder.audit('building-completed'))).toMatchObject({ outcome: 'false' });
    expect(subject(wonder.audit('our-wonder-completed'))).toMatchObject({ outcome: 'fired' });
  });

  /** Read the rated completion of an important University in distant Recife. */
  const distantUniversity = async (change: (evidence: NewspaperEvidence) => void = () => {}) => {
    const evidence = foreign('University', 40, {}, true);
    change(evidence);
    return subject((await check(evidence)).audit('foreign-building-completed'));
  };

  it('should report a distant foreign important completion', async () => {
    const distant = await distantUniversity();
    expect(distant).toMatchObject({ outcome: 'fired', tier: 'filler' });
    expect(placeholder(distant, 'values.building')).toBe('University');
    expect(placeholder(distant, 'values.owner')).toBe('Brazil');
  });

  it.each([
    ['our spy in the city', (evidence: NewspaperEvidence) => {
      const spy = { level: 'exact', source: 'spy', points: 400 } as const;
      evidence.events[0].access = { ...spy, city: spy };
    }],
    ['a war with its owner', (evidence: NewspaperEvidence) => {
      evidence.diplomacy!.history = [diplomacySnapshot(0, 10, [relationship(1, 'war')])];
    }],
  ] as const)('should rate a distant foreign completion higher with %s', async (_case, change) => {
    const raised = await distantUniversity(change);
    expect(raised.outcome).toBe('fired');
    expect(raised.importance).toBeGreaterThan((await distantUniversity()).importance!);
  });

  it('should report a nearby foreign regular completion with its civilization', async () => {
    const { audit } = await check(foreign('Library', 12, {}, true));
    expect(subject(audit('building-completed'))).toMatchObject({ outcome: 'false' });
    expect(subject(audit('building-purchased'))).toMatchObject({ outcome: 'false' });
    const completed = subject(audit('foreign-building-completed'));
    expect(completed).toMatchObject({ outcome: 'fired', tier: 'filler' });
    expect(placeholder(completed, 'values.building')).toBe('Library');
    expect(placeholder(completed, 'values.owner')).toBe('Brazil');
  });

  it.each([
    ['gold', { gold: true }],
    ['faith', { faith: true }],
  ] as const)('should distinguish a witnessed nearby foreign purchase with %s from construction', async (currency, purchase) => {
    const { audit } = await check(foreign('Library', 12, purchase, true));
    const bought = subject(audit('foreign-building-purchased'));
    expect(bought.outcome).toBe('fired');
    expect(placeholder(bought, 'values.owner')).toBe('Brazil');
    expect(placeholder(bought, 'values.currency')).toBe(currency);
    expect(subject(audit('foreign-building-completed')).outcome).toBe('false');
    expect(subject(audit('building-purchased')).outcome).toBe('false');
  });

  it('should report a distant foreign Gold purchase only when building importance is known', async () => {
    const distantPurchase = await check(foreign('Library', 40, { gold: true }, true));
    expect(subject(distantPurchase.audit('foreign-building-purchased')).outcome).toBe('fired');

    const unknownPurchase = await check(foreign('Library', 12, { gold: true }));
    expect(subject(unknownPurchase.audit('foreign-building-purchased'))).toMatchObject({ outcome: 'hidden' });
  });

  it.each([
    ['an ordinary completion', 'building-completed', () => own('Monument', {
      createdAt: 10_007, important: true, events: [founded(90, 0, 10)],
    })],
    ['a nearby foreign completion', 'foreign-building-completed', () => fixture(
      [town(10, 10, 10, 0, 'Tours'), town(20, 10, 12, 1, 'Recife', importance('Library', true))],
      [town(10, 5, 10, 0, 'Tours'), town(20, 5, 12, 1, 'Recife')],
      [founded(90, 1, 12), constructed(100, 20, 1, 12, 'Library', { createdAt: 10_007 })],
    )],
  ] as const)('should not report a same-turn founding freebie as %s', async (_case, rule, evidence) => {
    const { audit } = await check(evidence());
    expect(subject(audit(rule))).toMatchObject({ outcome: 'false' });
  });
});
