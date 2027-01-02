/** Builders shared by the victory, trade, capital and city-state rule story tests. */
import { expect } from 'vitest';
import type {
  NewspaperEvent, NewspaperEvidence, NewspaperSnapshot,
} from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { createInitialPublicationState } from '../../src/newspaper/contracts/publication.js';
import { runEditorialCheck } from '../../src/newspaper/editorial/check.js';
import { buildNewspaperFacts } from '../../src/newspaper/editorial/facts/index.js';
import { withEditionBriefs } from './newspaper-briefs.js';
import { stockEditorialConfig } from './newspaper-config.js';
import { context } from './newspaper-diplomacy.js';
import { cityRow, gameEvent, playerIdentitiesFrom } from './newspaper-editorial.js';

const identities = playerIdentitiesFrom(context);
const access = { level: 'exact', source: 'party' } as const;

/** Record a national reading at the end of a turn. */
export function player(subjectID: number, turn: number, values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  return { subjectID, values, access, source: { table: 'PlayerSummaries', id: turn * 100 + subjectID, turn, createdAt: 100 * turn + 75 } };
}

/** Supply a permitted event, recorded after the turn's city readings and before its national ones. */
export function event(type: string, id: number, turn: number, values: NewspaperEvent['values']): NewspaperEvent {
  const row = gameEvent(id, type, turn, values);
  return { ...row, access, source: { ...row.source, createdAt: 100 * turn + 20 } };
}

/** Place a visible city on row 0 of the map for event links and distance calculations. */
export function city(subjectID: number, owner: number, turn: number, x: number, name: string,
  values: NewspaperSnapshot['values'] = {}): NewspaperSnapshot {
  const row = cityRow(subjectID, turn, x, owner, name, { Y: 0, ...values });
  return { ...row, access, source: { ...row.source, createdAt: 100 * turn + 10 } };
}

/** Populate the dated observations available to an editorial check for France. */
export function evidence({ players = [0, 1, 2, 10, 11].map(id => player(id, 1)), cities = [], events = [],
  from = 18, to = 20, diplomacy, victoryProgress }: {
  players?: NewspaperSnapshot[]; cities?: NewspaperSnapshot[]; events?: NewspaperEvent[]; from?: number; to?: number;
  diplomacy?: NewspaperEvidence['diplomacy']; victoryProgress?: NewspaperEvidence['victoryProgress'];
} = {}): NewspaperEvidence {
  return {
    request: { receiverPlayerID: 0, previousCheckTurn: from, cutoffTurn: to },
    players: [...new Map(players.map(row => [row.subjectID, row])).values()], cities,
    events: events.filter(row => row.source.turn > from), comparisons: { players: [], cities: [] },
    history: { fromTurn: -1, baseline: { players: [], cities: [] }, snapshots: { players, cities }, gaps: [], events },
    diplomacy, victoryProgress,
  };
}

/** Run the chosen stock rules, every rule their templates reference, and briefs to fill the issue.
 * Kept beside runStockCheck because the restoration tests carry publication state into a later check. */
export async function check(ids: string[], input: NewspaperEvidence, state = createInitialPublicationState(), briefs = 4) {
  const stock = await stockEditorialConfig();
  const templates = stock.templates.filter(template => template.triggers.some(id => ids.includes(id)));
  const triggerIds = new Set([...ids, ...templates.flatMap(template => template.triggers)]);
  const { evidence: dated, config } = withEditionBriefs(input, {
    ...stock, triggers: stock.triggers.filter(rule => triggerIds.has(rule.id)), templates,
  }, briefs);
  const result = await runEditorialCheck({
    campaignId: 'fixture', timelineId: 'stories', receiver: { playerId: 0, label: 'France' },
    evidence: dated, facts: buildNewspaperFacts(dated, { playerIdentities: identities }), config,
    context, speedMultiplier: 1, state,
  });
  expect(result.decision.choiceErrors).toBeUndefined();
  for (const rule of result.decision.triggerAudit) {
    expect([...rule.subjects, ...rule.groups].filter(entry => entry.outcome === 'error')).toEqual([]);
  }
  return result;
}

export type StoryResult = Awaited<ReturnType<typeof check>>;

/** Read a rule's successful match keys, optionally including the rated batch and its members. */
export function fired(result: StoryResult, id: string, grouped = false) {
  const rule = result.decision.triggerAudit.find(entry => entry.rule === id)!;
  return (grouped ? rule.groups : rule.subjects).filter(entry => entry.outcome === 'fired');
}

/** Find the printable story a rule handed the editor for a subject, whichever template wrote it and whether or not it fit. */
export function story(result: StoryResult, rule: string, subject?: string) {
  return result.decision.coverage?.candidates.find(entry =>
    entry.rules.includes(rule) && (subject === undefined || entry.subject === subject));
}

/** List each fired batch of a rule by its events, with the story it handed the editor. */
export function batchStories(result: StoryResult, rule: string) {
  return fired(result, rule, true).map(group => ({
    events: group.matches.map(match => match.subject),
    story: story(result, rule, group.subject),
    values: Object.fromEntries(group.expressions.map(entry => [entry.field, entry.value])),
  }));
}

/** Find the archived records of the stories that carry a rule. */
export function records(result: StoryResult, rule: string) {
  return result.state.issues[0]?.items.filter(item => item.ruleIds?.includes(rule)) ?? [];
}
