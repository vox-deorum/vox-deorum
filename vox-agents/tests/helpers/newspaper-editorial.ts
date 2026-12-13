/** Builders shared by the newspaper editorial rule and engine tests. */
import { expect } from 'vitest';
import type { NewspaperDiplomacySnapshot, NewspaperEvidence, NewspaperEvent, NewspaperSnapshot } from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState } from '../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../src/newspaper/editorial/check.js';
import type { EditorialAccessScores } from '../../src/newspaper/editorial/config/constants.js';
import type { EditorialConfig } from '../../src/newspaper/editorial/config/schema.js';
import { buildNewspaperFacts } from '../../src/newspaper/editorial/facts/index.js';
import type { FactMetadata } from '../../src/newspaper/editorial/facts/model.js';
import type { EditorialContext } from '../../src/newspaper/editorial/shared/context.js';
import { withEditionBriefs } from './newspaper-briefs.js';
import { relationship, snapshot as diplomacySnapshot } from './newspaper-diplomacy.js';

/** Build fact identities from a context's player names, treating IDs below ten as majors. */
export function playerIdentitiesFrom(context: EditorialContext) {
  return Object.fromEntries(Object.entries(context.playerNames ?? {}).map(([id, name]) => [
    id, { name, major: Number(id) < 10, teamId: Number(id) + 100 },
  ]));
}

/** Record a readable city snapshot at a fixed place, with Y 2 unless values override it. */
export function cityRow(id: number, turn: number, x: number, owner: number, name: string,
  values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return {
    subjectID: id,
    values: { X: x, Y: 2, Name: name, OwnerID: owner, ...values },
    source: { table: 'CityInformations', id: turn * 100 + id, turn, createdAt: turn * 1000 + 5 },
  };
}

/** Record a witnessed event at the reported turn. */
export function gameEvent(id: number, type: string, turn: number, values: NewspaperEvent['values']): NewspaperEvent {
  return { type, values, source: { table: 'GameEvents', id, turn, createdAt: turn * 1000 + 1 } };
}

export interface EditorialEvidenceOptions {
  cities?: NewspaperSnapshot[];
  before?: NewspaperSnapshot[];
  events?: NewspaperEvent[];
  players?: NewspaperSnapshot[];
  diplomacy?: NewspaperDiplomacySnapshot[];
  cutoff?: number;
  previous?: number;
  receiver?: number;
}

/** Build the full evidence envelope with history, defaulting to the foreign-city-desk fixture. */
export function editorialEvidence({
  cities = [], before = [], events = [], players, diplomacy, cutoff = 10, previous = 5, receiver = 0,
}: EditorialEvidenceOptions = {}): NewspaperEvidence {
  const relations = diplomacy ?? [
    diplomacySnapshot(receiver, cutoff, [relationship(receiver + 1), relationship(receiver + 2)]),
    diplomacySnapshot(receiver + 1, cutoff, [relationship(receiver + 2)]),
  ];
  const current = players ?? [receiver, receiver + 1, receiver + 2].map(subjectID => ({
    subjectID, values: {}, source: diplomacySnapshot(subjectID, cutoff, []).source,
  }));
  const past = current.map(row => ({
    ...row, source: { ...row.source, id: row.subjectID, turn: 0, createdAt: 0 },
  }));
  return {
    request: { receiverPlayerID: receiver, previousCheckTurn: previous, cutoffTurn: cutoff, historyFromTurn: -1 },
    players: current,
    cities,
    comparisons: { players: [], cities: before },
    events,
    history: {
      fromTurn: -1,
      baseline: { cities: [], players: [] },
      snapshots: { cities: [...before, ...cities], players: [...past, ...current] },
      events,
      gaps: [],
    },
    diplomacy: { fromTurn: -1, baseline: [], history: relations, gaps: [] },
  };
}

export interface StockCheckOptions {
  playerIdentities?: FactMetadata['playerIdentities'];
  accessScores?: EditorialAccessScores;
  context?: EditorialContext;
  speedMultiplier?: number;
  briefs?: number;
}

/** Run the stock editor on fresh publication state and expose its audit and printed stories.
 * Tests that carry publication state across several checks keep their local wrapper. */
export async function runStockCheck(evidence: NewspaperEvidence, config: EditorialConfig, options: StockCheckOptions = {}) {
  const prepared = withEditionBriefs(evidence, config, options.briefs ?? 4);
  const facts = buildNewspaperFacts(prepared.evidence, { playerIdentities: options.playerIdentities },
    options.accessScores ? { accessScores: options.accessScores } : undefined);
  const result = await runEditorialCheck({
    campaignId: 'fixture', timelineId: 'stock-check', receiver: { playerId: prepared.evidence.request.receiverPlayerID, label: 'France' },
    evidence: prepared.evidence, facts, config: prepared.config, context: options.context,
    speedMultiplier: options.speedMultiplier ?? 1, state: createInitialPublicationState(),
  });
  const audit = (rule: string) => result.decision.triggerAudit.find(entry => entry.rule === rule)!;
  const fired = (rule: string) => audit(rule).subjects
    .filter(subject => subject.outcome === 'fired').map(subject => subject.subject);
  /** Find printed articles whose archived record includes this rule. */
  function stories(rule: string) {
    const ids = result.state.issues[0]?.items.filter(item => item.ruleIds?.includes(rule)).map(item => item.id);
    return result.status === 'published' ? result.issue.items.filter(item => ids?.includes(item.id)) : [];
  }
  return { result, choiceErrors: result.decision.choiceErrors ?? [], audit, fired, stories };
}

/** Find the printed story of a rule and check every name appears with no unresolved placeholder. */
export function expectStory(check: Awaited<ReturnType<typeof runStockCheck>>, rule: string, names: string[]) {
  const record = check.result.state.issues[0]?.items.find(item => item.ruleIds?.includes(rule));
  expect(record).toBeDefined();
  const item = check.result.status === 'published'
    ? check.result.issue.items.find(entry => entry.id === record?.id) : undefined;
  expect(item).toBeDefined();
  const story = JSON.stringify(item);
  for (const name of names) expect(story).toContain(name);
  expect(story).not.toContain('{{');
  return { record: record!, item: item! };
}
