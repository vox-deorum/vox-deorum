import { describe, expect, it } from 'vitest';
import type { NewspaperEvidence } from '../../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { parseEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';
import type { EditorialConfig } from '../../../../../src/newspaper/editorial/config/schema.js';
import { editionBriefTemplate } from '../../../../helpers/newspaper-briefs.js';
import { stockEditorialConfig } from '../../../../helpers/newspaper-config.js';
import { context, evidence, event, relationship, snapshot, scores } from '../../../../helpers/newspaper-diplomacy.js';
import { expectStory, playerIdentitiesFrom, runStockCheck } from '../../../../helpers/newspaper-editorial.js';

/** Supply visible identities at each date, as in a replay's projected baseline. */
function withDatedVisibility(input: NewspaperEvidence, olderEvents: NewspaperEvidence['events'] = []): NewspaperEvidence {
  const visible = input.players.map(row => ({ ...row, source: { ...row.source, turn: 0, createdAt: 0 } }));
  return { ...input, history: { fromTurn: -1, baseline: { cities: [], players: [] },
    snapshots: { cities: [], players: visible }, events: [...olderEvents, ...input.events], gaps: [] } };
}

/** Evaluate a catalogue through the same check used by replay. */
function check(config: EditorialConfig, input: NewspaperEvidence, olderEvents: NewspaperEvidence['events'] = [], briefs = 4) {
  return runStockCheck(withDatedVisibility(input, olderEvents), config, {
    playerIdentities: playerIdentitiesFrom(context), context, briefs,
  });
}

describe('newspaper diplomacy trigger rules', () => {
  it('should fire a vassal story, keep the independent declaration and publish one account per incident', async () => {
    const base = await stockEditorialConfig();
    const summary = {
      id: 'war-opening', subject: 'incident', tier: 'filler', window: 'long', when: "incident.kind == 'war'",
      values: { initiator: 'incident.initiator.name' }, adjust: '25',
    };
    const config = await parseEditorialConfig({
      ...base,
      triggers: [...base.triggers.filter(rule => rule.id === 'vassals-join-war'), summary],
      templates: [
        ...base.templates.filter(template => template.id === 'vassals-join-war-account'),
        {
          id: summary.id, triggers: [summary.id], tags: ['military'], weight: { base: 1 },
          variants: [{ id: 'account', headline: '{{initiator}} opens a war',
            body: ['The declaration starts a new war.'], weight: { base: 1 } }],
        },
      ],
    });
    const current = [
      event('DeclareWar', 1, 10, 0, 1, { IsAggressor: true }),
      event('DeclareWar', 2, 10, 0, 0, { IsAggressor: true }),
      event('DeclareWar', 3, 10, 0, 1, { IsAggressor: true }),
      event('DeclareWar', 4, 10, 0, 4, { IsAggressor: false }),
      event('DeclareWar', 5, 10, 5, 10, { IsAggressor: true }),
    ];
    const observations = [
      snapshot(0, 9, [relationship(1), relationship(3, 'peace', { vassal: 'voluntary' })]),
      snapshot(1, 9, [relationship(2, 'peace', { defensivePact: true }), relationship(4, 'peace', { vassal: 'capitulated' })]),
      snapshot(2, 9, [relationship(1, 'peace', { defensivePact: true })]),
      snapshot(3, 9, [relationship(0, 'peace', { master: 'voluntary' })]),
      snapshot(4, 9, [relationship(1, 'peace', { master: 'capitulated' })]),
      snapshot(5, 9, [relationship(10)]),
      snapshot(2, 10, [relationship(0, 'war', { warScore: 0 })]), snapshot(3, 10, [relationship(1, 'war', { warScore: 0 })]),
    ];
    const input = evidence(current, observations, 10, 9);
    const older = [event('DeclareWar', 99, 7, 5, 4, { IsAggressor: true })];
    const { result, audit } = await check(config, input, older, 3);
    const vassals = audit('vassals-join-war');
    const openings = audit(summary.id);
    expect(vassals.subjects.map(subject => subject.outcome)).toEqual(['fired', 'false']);
    expect(vassals.subjects[0].expressions).toContainEqual(expect.objectContaining({
      field: 'values.vassals', value: expect.stringContaining('Iroquois'),
    }));
    expect(vassals.subjects[0].sources.filter(row => row.table === 'GameEvents').map(row => row.id))
      .toEqual(expect.arrayContaining([1, 2, 3, 4]));
    expect(openings).toMatchObject({ windowFromTurn: -1, subjectCount: 2 });
    expect(openings.subjects.every(subject => subject.outcome === 'fired')).toBe(true);
    const selected = result.decision.candidateScores.filter(score => score.selected && !score.id.startsWith(`${editionBriefTemplate.id}/`)).map(score => score.id);
    expect(selected).toHaveLength(2);
    expect(selected).toEqual(expect.arrayContaining([
      expect.stringMatching(/^vassals-join-war-account\//),
      expect.stringMatching(/^war-opening\//),
    ]));
    expect(result.state.issues[0]?.items.flatMap(item => item.seriesKeys))
      .toEqual(expect.arrayContaining([
        expect.stringContaining('["vassals-join-war","incident/war/10/1"]'),
        expect.stringContaining('["war-opening","incident/war/10/5"]'),
      ]));

    // With every stock war rule competing, the declaration and its vassal response still print as one account.
    const stock = await check(base, input, older);
    expect(stock.fired('vassals-join-war')).toEqual(['incident/war/10/1']);
    expect(stock.result.state.issues[0].items.filter(item => item.seriesKeys.some(key => key.includes('incident/war/10/1'))))
      .toHaveLength(1);
    expect(stock.result.decision.diplomacyInference).toEqual(expect.arrayContaining([
      expect.objectContaining({ incidentId: 'war/10/1', participants: expect.arrayContaining([0, 1, 3]) }),
      expect.objectContaining({ incidentId: 'war/10/5', participants: [5, 10] }),
    ]));
  });

  // A 38-turn war score history that jumps from 27 to 20 on its second turn and then holds.
  it.each([
    ['held', 'fired'],
    ['resumed', 'false'],
    ['gap', 'false'],
    ['hidden', 'hidden'],
  ] as const)('should judge a stalled war advantage when the history is %s', async (kind, outcome) => {
    const input = scores(Array.from({ length: 38 }, (_, offset): [number, number] => [
      13 + offset, offset === 0 ? 27 : kind === 'resumed' && offset === 36 ? 30 : 20,
    ]).filter(([turn]) => kind !== 'gap' || turn !== 45), 49);
    if (kind === 'hidden') delete input.diplomacy!.history.at(-1)!.relationships[0].warScore;
    const published = await check(await stockEditorialConfig(), input);
    expect(published.audit('war-advantage-stalls').subjects).toMatchObject([{ subject: 'pair/0/1', outcome }]);
    if (outcome === 'fired') expectStory(published, 'war-advantage-stalls', ['Brazil']);
  });
});
