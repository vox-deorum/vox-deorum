import { beforeAll, describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { evaluateEditorialTerms } from '../../../../src/newspaper/editorial/check.js';
import { scaleEditorialConstants } from '../../../../src/newspaper/editorial/config/constants.js';
import { getEditorialExpressions, parseEditorialConfig } from '../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../../../src/newspaper/editorial/facts/index.js';
import { resolveCivicVocabulary } from '../../../../src/newspaper/editorial/facts/civic-terms.js';
import { evaluateTriggerRules } from '../../../../src/newspaper/editorial/rules/evaluate.js';
import { createStoryMerger } from '../../../../src/newspaper/editorial/selection/merge.js';
import { matchTemplates, substitute, type EditorialCandidate } from '../../../../src/newspaper/editorial/selection/templates.js';
import type { ChoiceExpressionErrors } from '../../../../src/newspaper/editorial/shared/eligibility.js';
import { editorialEvidence, expectStory, gameEvent, runStockCheck } from '../../../helpers/newspaper-editorial.js';
import { stockEditorialConfig } from '../../../helpers/newspaper-config.js';

const desk = [
  'units-lost-in-combat', 'enemy-units-lost-in-combat', 'settlers-built', 'nuclear-weapons-built',
  'religious-units-raised', 'trade-units-built', 'workers-built', 'units-built', 'land-units-built',
  'naval-units-built', 'air-units-built', 'missile-units-built', 'unique-units-built', 'unique-improvement-completed',
  'great-person-born', 'great-person-died',
];
const playerIdentities = { 0: { name: 'Siam', major: true }, 1: { name: 'France', major: true }, 2: { name: 'Quebec City', major: false } };
type Event = NewspaperEvidence['events'][number];
let config: EditorialConfig;

/** Build a projected event with a unique source row. */
function event(id: number, type: string, values: Event['values'], turn = 10): Event {
  return gameEvent(id, type, turn, values);
}

/** Build a projected casualty with an optional recorded unit type. */
function kill(id: number, killer: number, loser: number, unit?: string, turn = 10, category?: string): Event {
  return event(id, 'UnitKilledInCombat', {
    KillerPlayerID: killer, KilledPlayerID: loser, ...(unit && { Unit: unit }), ...(category && { UnitCategory: category }),
  }, turn);
}

/** Run the stock unit rules and template matching on these events. */
async function candidatesFor(events: Event[]) {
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
  }, { playerIdentities });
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
  return { candidates, compiled, batch, terms };
}

/** Index the printable reports by rule, adding the batch key for category and capture combat reports. */
async function report(events: Event[]) {
  const { candidates } = await candidatesFor(events);
  return Object.fromEntries(candidates.filter(item => item.variants.length > 0).map(item => [item.ruleIds[0].endsWith('units-lost-in-combat') && item.values.key !== 'general'
    ? `${item.ruleIds[0]}:${item.values.key}` : item.ruleIds[0], item]));
}

/** Run the stock merger over every printable report, as if each one had a place on the page. */
async function roundups(events: Event[]) {
  const { candidates, compiled, batch, terms } = await candidatesFor(events);
  const errors: ChoiceExpressionErrors = new Map();
  const originals = candidates.filter(candidate => candidate.variants.length > 0);
  const merge = createStoryMerger(candidates, config, compiled, batch, errors, new Set(), terms);
  const merged = await merge?.(originals, () => true) ?? [];
  expect([...errors.values()]).toEqual([]);
  return { originals, merged };
}

/** Read the event rows retained by a story. */
function covered(story: EditorialCandidate): number[] {
  return story.sources.filter(source => source.table === 'GameEvents').map(source => source.id).sort((a, b) => a - b);
}

/** Render all eligible prose so the assertions do not depend on a random draw. */
function copy(story: EditorialCandidate): string {
  return story.variants.map(variant => substitute([variant.headline, ...variant.body].join(' '), story.values)).join(' ');
}

describe('stock unit reports', () => {
  beforeAll(async () => {
    const stock = await stockEditorialConfig();
    config = await parseEditorialConfig({
      ...stock,
      triggers: stock.triggers.filter(rule => desk.includes(rule.id)),
      templates: stock.templates.filter(template => template.triggers.some(rule => desk.includes(rule))),
    });
  });

  it('should print a singleton with its known type and actual event date, including a nonmajor opponent', async () => {
    const reportById = await report([kill(1, 2, 0, 'Explorer')]);
    const candidate = reportById['units-lost-in-combat'];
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

  it('should keep captures out of the loss roster and name both opponents of a mixed report', async () => {
    const reportById = await report([
      event(1, 'UnitCaptured', { NewOwnerID: 0, OldOwnerID: 2, WasKilled: false, CaptureType: 'Combat', Unit: 'Worker' }),
      kill(3, 1, 0), kill(4, 63, 0, 'Warrior'),
      kill(5, 0, 2, 'Scout'), kill(6, 0, 1, 'Great Admiral'), kill(7, 0, 1, 'Warrior'),
    ]);
    const outgoing = reportById['enemy-units-lost-in-combat'];
    expect(outgoing.values.count).toBe(3);
    expect(outgoing.values).not.toHaveProperty('opponent');
    expect(outgoing.values.opponents).toContain('Quebec City');
    expect(outgoing.values.opponents).toContain('France');
    expect(outgoing.values.roster).toMatch(/^Great Admiral/);
    expect(outgoing.values.roster).not.toContain('Worker');
    const capture = reportById['enemy-units-lost-in-combat:capture/1'];
    expect(capture.templateIds).toEqual(['enemy-units-lost-in-combat-captured-account']);
    expect(capture.values.count).toBe(1);
    expect(capture.values.roster).toContain('Worker');
    expect(covered(capture)).toEqual([1]);
    const incoming = reportById['units-lost-in-combat'];
    expect(incoming.values.count).toBe(2);
    expect(incoming.values.roster).toContain('Warrior');
  });

  it('should list at most three unit types in the roster, tallying repeats', async () => {
    const reportById = await report([
      kill(1, 1, 0, 'Warrior'), kill(2, 1, 0, 'Warrior'), kill(3, 1, 0, 'Archer'), kill(4, 1, 0, 'Spearman'),
      kill(5, 1, 0, 'Great General'), kill(6, 1, 0),
    ]);
    const candidate = reportById['units-lost-in-combat'];
    expect(candidate.values.count).toBe(6);
    const roster = String(candidate.values.roster);
    expect(roster.indexOf('Great General')).toBe(0);
    expect(roster).toMatch(/Warrior[^,]*2/);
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
    for (const [rule, unit, suffix] of [['units-lost-in-combat', 'Worker', ''], ['enemy-units-lost-in-combat', 'Settler', ':capture/3']]) {
      const candidate = reportById[rule + suffix];
      expect(candidate.values).toMatchObject({ count: 1, capture: true, unit, opponent: 'France', observedTurn: 10 });
      expect(candidate.templateIds).toEqual([rule + '-captured-account']);
    }
  });

  it('should link the shared opponent to its civilization when no unit could be named', async () => {
    const check = await runStockCheck(editorialEvidence({ events: [kill(1, 0, 1), kill(2, 0, 1)] }), config, { playerIdentities });
    const { item } = expectStory(check, 'enemy-units-lost-in-combat', ['France']);
    expect([...item.headline, ...item.body.flat()]).toContainEqual(expect.objectContaining({
      type: 'link', text: 'France', target: { type: 'civilization', civilizationId: '1' },
    }));
  });

  it.each([
    [1, 63, ['France', 'barbarian'], false],
    [1, 3, ['France'], true],
    [3, 3, [], true],
  ])('should name the known owners among %s and %s and describe the rest generically', async (first, second, names, generic) => {
    const reports = await report([kill(1, 0, first, 'Worker'), kill(2, 0, second, 'Warrior')]);
    const candidate = reports['enemy-units-lost-in-combat'];
    const opponents = candidate.values.opponents;
    expect(typeof opponents).toBe('string');
    for (const name of names) expect(opponents).toContain(name);
    for (const name of ['France', 'barbarian'].filter(name => !names.includes(name))) expect(opponents).not.toContain(name);
    // An unknown owner keeps a description of its own once the known names are taken out.
    const rest = names.reduce((label, name) => label.replace(name, ''), opponents as string).replace(/\band\b|,/g, '');
    if (generic) expect(rest).toMatch(/[a-z]/i);
    // Every authored variant of the multi-loss report stays available whatever mix of owners it names.
    const template = config.templates.find(template => template.id === 'enemy-units-lost-in-combat-account')!;
    expect(candidate.templateIds).toEqual([template.id]);
    expect(candidate.variants.map(variant => variant.id).sort()).toEqual(template.variants.map(variant => variant.id).sort());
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

  it('should reserve dedicated stories while ordinary production shares a reporting batch', async () => {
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
      ['units-built', [], [8, 9, 10, 17, 18]],
      ['naval-units-built', ['Frigate', 'Submarine'], [15, 16]],
      ['unique-units-built', ['Longbowman'], [19]],
    ] as const;
    expect(Object.keys(reports).sort()).toEqual(expected.map(([id]) => id).sort());
    for (const [id, labels, sourceIds] of expected) {
      const candidate = reports[id];
      expect(candidate.values.count).toBe(sourceIds.length);
      expect(covered(candidate)).toEqual(sourceIds);
      for (const label of labels) expect(copy(candidate)).toContain(label);
    }
    expect(reports['nuclear-weapons-built'].importance).toBeGreaterThan(reports['units-built'].importance);
  });

  it.each(['production', 'loss', 'kill'] as const)('should split %s batches by majority, repetition and fallback', async (desk) => {
    const general = desk === 'production' ? 'units-built' : desk === 'loss' ? 'units-lost-in-combat' : 'enemy-units-lost-in-combat';
    /** Identify the category story in this desk's result. */
    const idFor = (role: string) => role === 'general' ? general : desk === 'production' ? `${role}-units-built` : `${general}:${role}`;
    for (const [categories, buckets] of [
      [['land', 'land', 'other'], [['land', 2, 3]]],
      [['land', 'land', 'naval', 'naval'], [['land', 2, 2], ['naval', 2, 2]]],
      [['land', 'land', 'land', 'naval', 'naval', 'air'], [['land', 3, 3], ['naval', 2, 2], ['general', 1, 1]]],
      [['land', 'naval', 'air'], [['general', 3, 3]]],
      [['air'], [['air', 1, 1]]],
    ] as const) {
      const events = categories.map((UnitCategory, index) => desk === 'production'
        ? event(index + 1, 'CityTrained', { PlayerID: 0, WithGold: false, WithFaith: false, Unit: `Unit ${index + 1}`, UnitCategory })
        : kill(index + 1, desk === 'loss' ? 1 : 0, desk === 'loss' ? 0 : 1, `Unit ${index + 1}`, 10, UnitCategory));
      const reports = await report(events);
      expect(Object.keys(reports).sort()).toEqual(buckets.map(([role]) => idFor(role)).sort());
      const sources = [];
      for (const [role, leadCount, count] of buckets) {
        const story = reports[idFor(role)];
        expect(story.values).toMatchObject({ leadCount, count });
        const copy = story.variants.map(variant => substitute(variant.body.join(' '), story.values)).join(' ');
        expect(copy).not.toMatch(/\{\{/);
        if (leadCount < count) {
          expect(story.values.extraLine).toContain('Unit 3');
          expect(story.values.leadRoster).not.toContain('Unit 3');
          expect(copy).toContain('Unit 3');
        } else expect(story.values.extraLine).toBe('');
        sources.push(...covered(story));
      }
      expect(sources.sort((a, b) => a - b)).toEqual(events.map(item => item.source.id));
    }
  });

  it('should report unique losses on both sides outside the ordinary combat batches', async () => {
    const ours = kill(1, 1, 0, 'Longbowman');
    Object.assign(ours.values, { UnitCategory: 'land', UniqueUnit: true });
    const enemy = kill(4, 0, 1, 'Longbowman');
    Object.assign(enemy.values, { UnitCategory: 'land', UniqueUnit: true });
    const reports = await report([ours, kill(2, 1, 0, 'Worker'), enemy, event(3, 'UnitCaptured', {
      NewOwnerID: 0, OldOwnerID: 1, WasKilled: false, Unit: 'Ship of the Line', UnitCategory: 'naval', UniqueUnit: true,
    })]);
    expect(reports['units-lost-in-combat:unique'].values).toMatchObject({ count: 1, leadRoster: 'Longbowman' });
    expect(reports['enemy-units-lost-in-combat:unique'].values).toMatchObject({ count: 1, leadRoster: 'Longbowman' });
    expect(reports['enemy-units-lost-in-combat:capture/3'].values).toMatchObject({ count: 1, leadRoster: 'Ship of the Line (captured)' });
    expect(reports['units-lost-in-combat'].values).toMatchObject({ count: 1, roster: 'Worker' });
    expect(Object.keys(reports)).toHaveLength(4);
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
    expect(covered(candidate)).toEqual([1, 2]);
    expect(candidate.variants.some(variant => substitute(variant.body.join(' '), candidate.values).includes('Terrace Farm'))).toBe(true);
  });

  it('should rank a unique debut above repeats without permanently giving unique units extra weight', async () => {
    const built = { PlayerID: 0, WithGold: false, WithFaith: false, UnitCategory: 'land' };
    const unit = event(1, 'CityTrained', { ...built, Unit: 'Longbowman', UniqueUnit: true });
    const farm = event(2, 'BuildFinished', { PlayerID: 0, Improvement: 'Terrace Farm', UniqueImprovement: true });
    const normal = await report([unit, farm, event(3, 'CityTrained', { ...built, Unit: 'Archer' })]);
    const debut = await report([unit, farm].map(row => ({ ...row, values: { ...row.values, FirstUniqueCompletion: true } })));
    const later = await report([unit, farm, event(3, 'CityTrained', { ...built, Unit: 'Archer' })]);
    expect(normal['unique-units-built'].importance).toBe(normal['land-units-built'].importance);
    for (const id of ['unique-units-built', 'unique-improvement-completed']) {
      expect(debut[id].importance).toBeGreaterThan(normal[id].importance);
      // A later check of the same builds without the debut flag ranks them as before.
      expect(later[id].importance).toBe(normal[id].importance);
    }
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

  describe('battle loss roundups', () => {
    it('should combine both sides against the same known opponent with both rosters', async () => {
      const { originals, merged } = await roundups([
        kill(1, 1, 0, 'Warrior', 10, 'land'), kill(2, 0, 1, 'Archer', 10, 'land'), kill(3, 0, 1, 'Spearman', 10, 'land'),
        event(4, 'UnitCaptured', { NewOwnerID: 0, OldOwnerID: 1, WasKilled: false, Unit: 'Worker' }),
      ]);
      // The capture keeps its own report.
      expect(originals.filter(story => covered(story).includes(4))).toHaveLength(1);
      expect(merged).toHaveLength(1);
      const [story] = merged;
      expect(story.mergedCandidateIds).toHaveLength(2);
      expect(covered(story)).toEqual([1, 2, 3]);
      for (const name of ['France', 'Warrior', 'Archer', 'Spearman']) expect(copy(story)).toContain(name);
    });

    it('should keep separate reports for different groups of our losses when there are no enemy losses', async () => {
      const { originals, merged } = await roundups([
        kill(1, 1, 0, 'Warrior', 10, 'land'), kill(2, 1, 0, 'Archer', 10, 'land'),
        kill(3, 1, 0, 'Galley', 10, 'naval'), kill(4, 1, 0, 'Trireme', 10, 'naval'),
      ]);
      expect(originals.map(covered).sort()).toEqual([[1, 2], [3, 4]]);
      expect(merged).toEqual([]);
    });

    it.each([false, true])('should keep reports apart when opponents differ or are mixed (mixed: %s)', async mixed => {
      const { originals, merged } = await roundups([
        kill(1, 1, 0, 'Warrior', 10, 'land'), kill(2, 0, 2, 'Archer', 10, 'land'),
        ...(mixed ? [kill(3, 0, 1, 'Spearman', 10, 'land')] : []),
      ]);
      expect(originals).toHaveLength(2);
      expect(merged).toEqual([]);
    });
  });
});
