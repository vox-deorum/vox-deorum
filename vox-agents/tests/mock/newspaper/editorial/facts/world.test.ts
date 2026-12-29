import { describe, expect, it } from 'vitest';
import {
  newspaperAnonymousSubject, type NewspaperDiplomacySnapshot, type NewspaperEvent, type NewspaperEvidence, type NewspaperSnapshot,
} from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { buildNewspaperFacts } from '../../../../../src/newspaper/editorial/facts/index.js';
import { compileEditorialExpressions } from '../../../../../src/newspaper/editorial/shared/expressions.js';

const access = { level: 'coarse', source: 'met' } as const;
const identity = { playerIdentities: {
  0: { name: 'Rome', teamId: 0, major: true }, 1: { name: 'Egypt', teamId: 1, major: true },
  2: { name: 'Greece', teamId: 2, major: true }, 3: { name: 'Unmet Persia', teamId: 3, major: true },
} };

/** Make a dated visible major-power summary. */
function player(id: number, turn: number, count: number): NewspaperSnapshot {
  return {
    access, subjectID: id, values: { Cities: count },
    source: { table: 'PlayerSummaries', id: turn * 10 + id, turn, createdAt: turn * 10 + 5 },
  };
}

/** Make a dated majority observation for a visible city. */
function city(id: number, turn: number, religion: string | null): NewspaperSnapshot {
  return {
    access, subjectID: id, values: { X: id, Y: 0, OwnerID: 0, Name: `City ${id}`, MajorityReligion: religion },
    source: { table: 'CityInformations', id: turn * 10 + id, turn, createdAt: turn * 10 + 5 },
  };
}

/** Make a permitted event carrying only the supplied subjects. */
function event(turn: number, id: number, type: string, values: NewspaperEvent['values']): NewspaperEvent {
  return { type, access, values, source: { table: 'GameEvents', id, turn, createdAt: turn * 10 + 1 } };
}

/** Record one directed diplomatic observation without exposing raw relations. */
function report(row: NewspaperSnapshot, opponent: number, state: 'war' | 'peace'): NewspaperDiplomacySnapshot {
  return {
    source: row.source, subjectID: row.subjectID, teamID: row.subjectID, isMajor: true,
    relationships: [{ targetPlayerID: opponent, targetTeamID: opponent, state }],
  };
}

/** Supply baseline and cutoff observations plus the permitted history between them. */
function evidence(baseline: NewspaperEvidence['comparisons'], updates: NewspaperEvidence['comparisons'], events: NewspaperEvent[] = []) {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: 18, cutoffTurn: 20 },
    players: [...new Map([...baseline.players, ...updates.players].map(row => [row.subjectID, row])).values()],
    cities: [...new Map([...baseline.cities, ...updates.cities].map(row => [row.subjectID, row])).values()],
    comparisons: { players: [], cities: [] }, events,
    history: { fromTurn: 18, baseline, snapshots: updates, gaps: [] as NonNullable<NewspaperEvidence['history']>['gaps'], events },
  } satisfies NewspaperEvidence;
}

/** Resolve world facts through the production runner, including window selection and source collection. */
async function read(input: NewspaperEvidence, expressions: string[]) {
  const runner = await compileEditorialExpressions(expressions.map(source => ({ rule: 'world-facts', field: 'values.fact', source })));
  const facts = buildNewspaperFacts(input, identity);
  const [[[...results]]] = await runner.evaluate({ facts, groups: [{ subjects: [{}], expressions: expressions.map((_, i) => i) }] });
  return { results, facts };
}

describe('newspaper world history facts', () => {
  it('should count a war once, record its first sighting and remove it after peace', async () => {
    const egypt = player(1, 18, 2);
    const greece = player(2, 18, 3);
    const warEgypt = player(1, 19, 2);
    const warGreece = player(2, 19, 3);
    const hiddenWar = event(18, 100, 'DeclareWar', { OriginatingPlayerID: 1, TargetTeamID: newspaperAnonymousSubject });
    const peace = event(20, 101, 'MakePeace', { OriginatingPlayerID: 2, TargetTeamID: 1 });
    const input: NewspaperEvidence = {
      ...evidence({ players: [egypt, greece], cities: [] }, { players: [warEgypt, warGreece], cities: [] }, [hiddenWar, peace]),
      diplomacy: { fromTurn: 18, baseline: [report(egypt, 2, 'peace')], gaps: [],
        history: [report(warEgypt, 2, 'war'), report(warGreece, 1, 'war')] },
    };
    const { results } = await read(input, [
      'game.world.history.map(s => s.activeWarCount).join(",")', 'game.world.activeWars.length',
      'game.world.firstWarSeen.turn', '[game.world.firstWarSeen.a.name, game.world.firstWarSeen.b.name].join(",")',
    ]);
    expect(results.map(result => result.value)).toEqual(['1,0', 0, 19, 'Egypt,Greece']);
    expect(results[2].sources).toEqual(expect.arrayContaining([warEgypt.source]));
    expect(results[2].sources).not.toContainEqual(hiddenWar.source);
  });

  it('should recognize a visible declaration and peace between summaries', async () => {
    const players = [player(0, 18, 2), player(1, 18, 2)];
    const call = event(19, 104, 'DeclareWar', { OriginatingPlayerID: 1, TargetTeamID: 0 });
    const peace = event(19, 105, 'MakePeace', { OriginatingPlayerID: 0, TargetTeamID: 1 });
    const input = evidence({ players, cities: [] }, { players: [], cities: [] }, [call, peace]);
    const { results } = await read(input, ['game.world.firstWarSeen.turn', 'game.world.activeWarCount']);
    expect(results.map(result => result.value)).toEqual([19, 0]);
    expect(results[0].sources).toContainEqual(call.source);
  });

  it('should report the loss of a religion from known cities when the last majority changes or is razed', async () => {
    const first = city(1, 18, 'Buddhism');
    const second = city(2, 18, 'Buddhism');
    const converted = city(1, 19, 'Islam');
    const raze = event(20, 108, 'CityRazed', { PlayerID: 0, CityX: 2, CityY: 0 });
    const input = evidence({ players: [], cities: [first, second] }, { players: [], cities: [converted] }, [raze]);
    input.cities = [converted];
    input.history.gaps.push({ table: 'CityInformations', subjectID: 2, turn: 20 });
    const { results } = await read(input, [
      'game.world.history.map(s => s.religionCount).join(",")', 'game.world.religionsAlive.join(",")',
      'game.world.religionsLostFromKnownCities.map(s => [s.name, s.turn].join(",")).join(";")',
    ]);
    expect(results.map(result => result.value)).toEqual(['2,1', 'Islam', 'Buddhism,20']);
    expect(results[2].sources).toEqual([second.source, raze.source]);

    input.events = [];
    input.history.events = [];
    expect((await read(input, ['game.world.religionsLostFromKnownCities.length'])).results[0].value).toBe(0);
  });

  it('should name only a met civilization whose last city loss the evidence supports', async () => {
    const rome = player(0, 18, 2);
    const egypt = player(1, 19, 1);
    const greece = player(2, 19, 1);
    const capture = event(20, 110, 'CityCaptureComplete', { OldOwnerID: 1, NewOwnerID: 0 });
    const hidden = event(20, 111, 'CityCaptureComplete', { OldOwnerID: newspaperAnonymousSubject, NewOwnerID: 0 });
    const noDatedContact = event(20, 112, 'CityCaptureComplete', { OldOwnerID: 3, NewOwnerID: 0 });
    const input = evidence({ players: [rome], cities: [] }, { players: [player(0, 19, 2), egypt, greece], cities: [] }, [capture, hidden, noDatedContact]);
    const { results, facts } = await read(input, [
      'game.world.history.map(s => s.civilizationCount).join(",")', 'game.world.civilizationsAlive.map(p => p.name).join(",")',
      'game.world.civilizationObituaries.map(s => [s.name, s.turn, s.player.id].join(",")).join(";")',
    ]);
    expect(results.map(result => result.value)).toEqual(['3,2', 'Rome,Greece', 'Egypt,20,1']);
    expect(results[2].sources).toEqual(expect.arrayContaining([egypt.source, capture.source]));
    expect(JSON.stringify(facts.game.world)).not.toContain('Unmet Persia');
  });

  it('should list the majors not known to be eliminated', async () => {
    const [rome, egypt, greece] = [player(0, 20, 2), player(1, 12, 1), { ...player(2, 20, 1), values: {} }];
    const input = evidence({ players: [egypt], cities: [] }, { players: [rome, greece], cities: [] });
    const living = 'game.world.livingMajors.map(p => p.name).join(",")';
    // Egypt's last summary is older than the loaded history. Greece only lacks a readable count.
    expect((await read(input, [living])).results[0].value).toBe('Rome,Greece');
    input.history.gaps.push({ table: 'PlayerSummaries', subjectID: 1, turn: 19 });
    expect((await read(input, [living])).results[0].value).toBe('Egypt,Rome,Greece');

    const capture = event(20, 120, 'CityCaptureComplete', { OldOwnerID: 1, NewOwnerID: 0 });
    const fallen = evidence({ players: [player(1, 19, 1), player(2, 19, 1)], cities: [] }, { players: [rome, player(2, 20, 0)], cities: [] }, [capture]);
    expect((await read(fallen, [living])).results[0].value).toBe('Rome');
  });

  it('should require a prior positive count and should not infer a loss from a stale one-city count', async () => {
    const egypt = player(1, 18, 1);
    const greece = player(2, 18, 2);
    const zero = player(2, 20, 0);
    const capture = event(20, 114, 'CityCaptureComplete', { OldOwnerID: 1, NewOwnerID: 0 });
    const input = evidence({ players: [egypt, greece], cities: [] }, { players: [zero, player(0, 20, 0)], cities: [] }, [capture]);
    const { results } = await read(input, ['game.world.civilizationObituaries.map(s => s.name).join(",")']);
    expect(results[0].value).toBe('Greece');
    expect(results[0].sources).toEqual([greece.source, zero.source]);
  });
});
