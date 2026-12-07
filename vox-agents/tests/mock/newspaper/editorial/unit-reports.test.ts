import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { evaluateEditorialTerms } from '../../../../src/newspaper/editorial/check.js';
import { scaleEditorialConstants } from '../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions, loadEditorialConfig, parseEditorialConfig } from '../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { resolveCivicVocabulary } from '../../../../src/newspaper/editorial/facts/civic-terms.js';
import { evaluateTriggerRules } from '../../../../src/newspaper/editorial/rules/evaluate.js';
import { matchTemplates, substitute } from '../../../../src/newspaper/editorial/selection/templates.js';

const desk = [
  'units-lost-in-combat', 'enemy-units-lost-in-combat', 'settlers-built', 'nuclear-weapons-built',
  'religious-units-raised', 'trade-units-built', 'workers-built', 'units-built', 'land-units-built',
  'naval-units-built', 'air-units-built', 'missile-units-built', 'unique-units-built', 'unique-improvement-completed',
  'great-person-born', 'great-person-died',
];
type Event = NewspaperEvidence['events'][number];
let config: EditorialConfig;

/** Build a projected event with a unique source row. */
function event(id: number, type: string, values: Event['values'], turn = 10): Event {
  return { type, values, source: { table: 'GameEvents', id, turn, createdAt: 10 } };
}

/** Build a projected casualty with an optional recorded unit type. */
function kill(id: number, killer: number, loser: number, unit?: string, turn = 10): Event {
  return event(id, 'UnitKilledInCombat', { KillerPlayerID: killer, KilledPlayerID: loser, ...(unit && { Unit: unit }) }, turn);
}

/** Run the stock unit rules and check whether they can produce printable candidates. */
async function report(events: Event[]) {
  const players = [0, 1, 2].map(subjectID => ({
    subjectID,
    values: {},
    source: { table: 'PlayerSummaries' as const, id: subjectID, turn: 10, createdAt: 10 },
  }));
  const facts = buildNewspaperFacts({
    request: { receiverPlayerID: 0, cutoffTurn: 10, previousCheckTurn: 5, historyFromTurn: 5 },
    players, cities: [], events, comparisons: { players: [], cities: [] },
    history: {
      fromTurn: 5,
      baseline: {
        players: players.map(player => ({ ...player, source: { ...player.source, id: player.source.id + 100, turn: 5, createdAt: 5 } })),
        cities: [],
      },
      snapshots: { players: [], cities: [] }, gaps: [], events,
    },
  }, { playerIdentities: { 0: { name: 'Siam', major: true }, 1: { name: 'France', major: true }, 2: { name: 'Quebec City', major: false } } });
  const compiled = await getEditorialExpressions(config);
  const evaluated = await evaluateTriggerRules({
    rules: config.triggers, compiled, facts, constants: config.constants, speedMultiplier: 1,
  });
  expect(evaluated.audit.flatMap(rule => [...rule.subjects, ...rule.groups]).filter(item => item.outcome === 'error')).toEqual([]);
  const batch = { facts, constants: scaleEditorialConstants(config.constants, 1) };
  const terms = await evaluateEditorialTerms(compiled, batch);
  if (config.civicTerms) {
    for (const [slot, term] of resolveCivicVocabulary(facts.players[0]?.current, config.civicTerms)) {
      terms.set(`civic.${slot}`, term);
    }
  }
  const candidates = await matchTemplates(evaluated.developments, config, compiled, batch, undefined, terms);
  return Object.fromEntries(candidates.map(item => [item.ruleIds[0], item]));
}

describe('stock unit reports', () => {
  beforeAll(async () => {
    const stock = await loadEditorialConfig();
    config = await parseEditorialConfig({
      ...stock,
      triggers: stock.triggers.filter(rule => desk.includes(rule.id)),
      templates: stock.templates.filter(template => template.triggers.some(rule => desk.includes(rule))),
    });
  });

  it('should print a singleton with its known type and actual event date, including a nonmajor opponent', async () => {
    const reportById = await report([kill(1, 2, 0, 'Explorer')]);
    const candidate = reportById['units-lost-in-combat'];
    expect(candidate.importance).toBe(57);
    const copy = candidate.variants.map(variant => substitute(variant.body.join(' '), candidate.values));
    expect(copy.some(text => text.includes('Explorer') && text.includes('Quebec City') && text.includes('turn 10'))).toBe(true);
  });

  it('should give a named Great Person a separate obituary and keep the combat total accurate', async () => {
    const named = kill(2, 1, 0, 'Great Scientist');
    named.values.Person = 'Hypatia';
    const reports = await report([kill(1, 1, 0, 'Warrior'), named, kill(3, 1, 0, 'Great Admiral')]);

    expect(reports['units-lost-in-combat'].values.count).toBe(3);
    const obituary = reports['great-person-died'];
    expect(obituary.templateIds).toContain('great-person-died-account');
    expect(obituary.values).toMatchObject({ person: 'Hypatia', civilization: 'Siam', killer: 'France', ours: true });
    expect(obituary.sources).toEqual(expect.arrayContaining([named.source]));
  });

  it('should group each side once and list a Great Person first in the roster of a mixed group', async () => {
    const reportById = await report([
      kill(1, 0, 2, 'Worker'), kill(2, 0, 1, 'Great Admiral'),
      kill(3, 1, 0), kill(4, 63, 0, 'Warrior'),
    ]);
    expect(Object.keys(reportById).sort()).toEqual(['enemy-units-lost-in-combat', 'units-lost-in-combat']);
    const outgoing = reportById['enemy-units-lost-in-combat'];
    expect(outgoing.values.count).toBe(2);
    expect(outgoing.values).not.toHaveProperty('opponent');
    expect(outgoing.importance).toBe(64);
    expect(String(outgoing.values.roster).indexOf('Great Admiral')).toBe(0);
    expect(outgoing.variants.map(variant => substitute(variant.body.join(' '), outgoing.values)).join(' '))
      .toContain('Worker');
    const incoming = reportById['units-lost-in-combat'];
    expect(incoming.values.count).toBe(2);
    expect(incoming.values.roster).toContain('Warrior');
  });

  it('should list at most three unit types in the roster, tallying repeats and summarizing the rest', async () => {
    const reportById = await report([
      kill(1, 1, 0, 'Warrior'), kill(2, 1, 0, 'Warrior'), kill(3, 1, 0, 'Archer'), kill(4, 1, 0, 'Spearman'),
      kill(5, 1, 0, 'Great General'), kill(6, 1, 0),
    ]);
    const candidate = reportById['units-lost-in-combat'];
    expect(candidate.values.count).toBe(6);
    const roster = String(candidate.values.roster);
    expect(roster.indexOf('Great General')).toBe(0);
    expect(roster).toContain('Warrior ×2');
    expect(roster).toContain('2 others');
    const named = ['Great General', 'Warrior', 'Archer', 'Spearman'].filter(name => roster.includes(name));
    expect(named).toHaveLength(3);
  });

  it.each([[false, true], [0, 1]])('should report live captures on both sides and omit lethal captures (%s / %s)', async (live, lethal) => {
    const reportById = await report([
      event(1, 'UnitCaptured', { NewOwnerID: 1, OldOwnerID: 0, WasKilled: live, CaptureType: 'Combat', Unit: 'Worker' }),
      event(2, 'UnitCaptured', { NewOwnerID: 1, OldOwnerID: 0, WasKilled: lethal, CaptureType: 'Combat', Unit: 'Warrior' }),
      event(3, 'UnitCaptured', { NewOwnerID: 0, OldOwnerID: 1, WasKilled: live, CaptureType: 'Combat', Unit: 'Settler' }),
      event(4, 'UnitCaptured', { NewOwnerID: 0, OldOwnerID: 1, WasKilled: lethal, CaptureType: 'Combat', Unit: 'Archer' }),
    ]);
    for (const [rule, unit] of [['units-lost-in-combat', 'Worker'], ['enemy-units-lost-in-combat', 'Settler']]) {
      const candidate = reportById[rule];
      expect(candidate.values).toMatchObject({ count: 1, capture: true, unit, opponent: 'France', observedTurn: 10 });
    }
  });

  it('should still print a roster with a shared opponent when no unit could be named', async () => {
    const reportById = await report([kill(1, 0, 1), kill(2, 0, 1)]);
    const candidate = reportById['enemy-units-lost-in-combat'];
    expect(candidate.values).toMatchObject({ count: 2, opponent: 'France' });
    expect(candidate.values.roster).toEqual(expect.any(String));
    expect(candidate.variants).toHaveLength(1);
    const copy = substitute(candidate.variants[0].body.join(' '), candidate.values);
    for (const fact of ['France', '2', String(candidate.values.roster)]) expect(copy).toContain(fact);
  });

  it.each([
    [[9], 9],
    [[9, 9], 9],
    [[9, 10], undefined],
  ] as const)('should expose the observation date for group member turns %j only when shared', async (turns, observedTurn) => {
    const reportById = await report(turns.map((turn, index) => kill(index + 1, 1, 0, 'Explorer', turn)));
    const candidate = reportById['units-lost-in-combat'];
    expect(candidate.period.to).toBe(10);
    expect(candidate.values.observedTurn).toBe(observedTurn);
  });

  it('should print separate stories for military domains, unique units and other roles', async () => {
    const defaults = { PlayerID: 0, WithGold: false, WithFaith: false };
    const reports = await report([
      event(1, 'CityTrained', { ...defaults, Unit: 'Pioneer', UnitCategory: 'civilian' }),
      event(2, 'CityTrained', { ...defaults, Unit: 'Colonist' }),
      event(3, 'CityTrained', { ...defaults, Unit: 'Nuclear Missile' }),
      event(4, 'CityTrained', { ...defaults, Unit: 'Missionary', WithFaith: 1 }),
      event(5, 'CityTrained', { ...defaults, Unit: 'Cargo Ship' }),
      event(6, 'CityTrained', { ...defaults, Unit: 'Work Boat' }),
      event(7, 'CityTrained', { ...defaults, Unit: 'Crawler Crew', UnitCategory: 'worker' }),
      event(8, 'CityTrained', { ...defaults, Unit: 'Archer', UnitCategory: 'land' }),
      event(9, 'CityTrained', { ...defaults, Unit: 'Survey Party', UnitCategory: 'other' }),
      event(10, 'CityTrained', { ...defaults, Unit: 'Great Admiral' }),
      event(11, 'CityTrained', { ...defaults }),
      event(12, 'CityTrained', { ...defaults, Unit: 'Caravan', WithGold: true }),
      event(13, 'CityTrained', { ...defaults, Unit: 'Warrior', WithFaith: true }),
      event(14, 'CityTrained', { ...defaults, PlayerID: 1, Unit: 'Worker' }),
      event(15, 'CityTrained', { ...defaults, Unit: 'Frigate', UnitCategory: 'naval' }),
      event(16, 'CityTrained', { ...defaults, Unit: 'Submarine', UnitCategory: 'naval' }),
      event(17, 'CityTrained', { ...defaults, Unit: 'Triplane', UnitCategory: 'air' }),
      event(18, 'CityTrained', { ...defaults, Unit: 'Rocket Missile', UnitCategory: 'missile' }),
      event(19, 'CityTrained', { ...defaults, Unit: 'Longbowman', UnitCategory: 'land', UniqueUnit: true }),
    ]);
    const expected = [
      ['settlers-built', ['Pioneer', 'Colonist'], [1, 2]],
      ['nuclear-weapons-built', ['Nuclear Missile'], [3]],
      ['religious-units-raised', ['Missionary'], [4]],
      ['trade-units-built', ['Cargo Ship'], [5]],
      ['workers-built', ['Work Boat', 'Crawler Crew'], [6, 7]],
      ['units-built', ['Survey Party', 'Great Admiral'], [9, 10]],
      ['land-units-built', ['Archer'], [8]],
      ['naval-units-built', ['Frigate', 'Submarine'], [15, 16]],
      ['air-units-built', ['Triplane'], [17]],
      ['missile-units-built', ['Rocket Missile'], [18]],
      ['unique-units-built', ['Longbowman'], [19]],
    ] as const;
    expect(Object.keys(reports).sort()).toEqual(expected.map(([id]) => id).sort());
    for (const [id, labels, sourceIds] of expected) {
      const candidate = reports[id];
      expect(candidate.values.count).toBe(sourceIds.length);
      expect(candidate.sources.filter(source => source.table === 'GameEvents').map(source => source.id).sort((a, b) => a - b))
        .toEqual(sourceIds);
      const copy = candidate.variants.map(variant => substitute(variant.body.join(' '), candidate.values)).join(' ');
      for (const label of labels) expect(copy).toContain(label);
    }
    expect(reports['nuclear-weapons-built'].importance).toBeGreaterThan(reports['units-built'].importance);
  });

  it('should group completed unique improvements of the same type without including ordinary builds', async () => {
    const finished = { PlayerID: 0, Improvement: 'Terrace Farm', UniqueImprovement: true };
    const reports = await report([
      event(1, 'BuildFinished', { ...finished, PlotX: 1, PlotY: 2 }),
      event(2, 'BuildFinished', { ...finished, PlotX: 2, PlotY: 2 }),
      event(3, 'BuildFinished', { PlayerID: 0, Improvement: 'Farm', PlotX: 3, PlotY: 2 }),
    ]);
    expect(Object.keys(reports)).toEqual(['unique-improvement-completed']);
    const candidate = reports['unique-improvement-completed'];
    expect(candidate.values).toMatchObject({ count: 2, improvement: 'Terrace Farm' });
    expect(candidate.sources.filter(source => source.table === 'GameEvents').map(source => source.id).sort()).toEqual([1, 2]);
    expect(candidate.variants.some(variant => substitute(variant.body.join(' '), candidate.values).includes('Terrace Farm'))).toBe(true);
  });

  it.each([
    ['Great General', 'Sun Tzu', 'other', false],
    ['Great Prophet', 'Zoroaster', 'religious', true],
  ])('should cover a named %s through the existing birth story only once', async (unit, person, category, withFaith) => {
    const created = event(1, 'UnitCreated', { PlayerID: 0, UnitID: 17, Unit: unit, Person: person });
    const trained = event(2, 'CityTrained', {
      PlayerID: 0, UnitID: 17, Unit: unit, UnitCategory: category, WithGold: false, WithFaith: withFaith,
    });
    const reportById = await report([created, trained]);
    expect(Object.keys(reportById)).toEqual(['great-person-born']);
    expect(reportById['great-person-born'].values).toMatchObject({ person, unit });
  });
});
