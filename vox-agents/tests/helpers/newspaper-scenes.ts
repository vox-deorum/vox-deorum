/** Dated scenes shared by the world, foreign relations and economy story tests. */
import { expect } from 'vitest';
import { eventReportTurn, type NewspaperDiplomacySnapshot, type NewspaperEvent, type NewspaperSnapshot } from '../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { relationship, snapshot } from './newspaper-diplomacy.js';
import { check, evidence, fired, player, type StoryResult } from './newspaper-rule-stories.js';

type Relationship = NewspaperDiplomacySnapshot['relationships'][number];
/** One pair's state, written from the first player's side with an optional entry from the second player's side. */
export type Tie = readonly [first: number, second: number, state: Relationship['state'], extra?: Partial<Relationship>, reverse?: Partial<Relationship>];

/** What the paper could see on one turn. Unlisted pairs among the players are at peace. */
export interface Day {
  turn: number;
  players?: Record<number, NewspaperSnapshot['values']>;
  ties?: readonly Tie[];
  cities?: NewspaperSnapshot[];
}

/** Turn dated scenes into evidence whose diplomacy shares its rows with the national readings. */
export function scene(days: readonly Day[], events: NewspaperEvent[] = [], from = days.at(-2)!.turn) {
  const rows: NewspaperSnapshot[] = [], cities: NewspaperSnapshot[] = [], history: NewspaperDiplomacySnapshot[] = [];
  for (const { turn, players = { 0: {}, 1: {}, 2: {} }, ties = [], cities: seen = [] } of days) {
    const ids = Object.keys(players).map(Number);
    cities.push(...seen);
    for (const id of ids) {
      const row = player(id, turn, players[id]);
      rows.push(row);
      const relationships = ids.filter(other => other !== id).map(other => {
        const tie = ties.find(([a, b]) => a === id && b === other);
        const mirrored = ties.find(([a, b]) => a === other && b === id);
        // A complete recorded list states every absent denunciation.
        return relationship(other, tie?.[2] ?? mirrored?.[2] ?? 'peace',
          { denouncedThem: false, ...(tie ? tie[3] : mirrored?.[4]) });
      });
      history.push({ ...snapshot(id, turn, relationships), source: row.source });
    }
  }
  const to = days.at(-1)!.turn;
  const input = evidence({ players: rows, cities, events, from, to,
    diplomacy: { fromTurn: 0, baseline: [], history, gaps: [] } });
  // The cutoff query keeps each player's last row, including one eliminated earlier.
  return { ...input, players: [...new Map(rows.map(row => [row.subjectID, row])).values()],
    cities: cities.filter(row => row.source.turn === to) };
}

/** Repeat one scene on every turn of a span, as the recorder does. */
export function daily(first: number, last: number, day: Omit<Day, 'turn'>): Day[] {
  return Array.from({ length: last - first + 1 }, (_, index) => ({ ...day, turn: first + index }));
}

/** Read the values a rule bound for its only match, whether or not the rule groups its matches. */
export function bound(result: StoryResult, rule: string) {
  const grouped = fired(result, rule, true);
  if (grouped.length) {
    expect(grouped).toHaveLength(1);
    return grouped[0].matches[0].values;
  }
  const matches = fired(result, rule);
  expect(matches).toHaveLength(1);
  return Object.fromEntries(matches[0].expressions.filter(({ field }) => field.startsWith('values.'))
    .map(({ field, value }) => [field.slice('values.'.length), value]));
}

/** Read the only story a rule printed: its template and link targets. Any variant must fill its placeholders. */
export function printedStory(result: StoryResult, rule: string) {
  // Carried-over state keeps earlier issues, so look only at the one this check published.
  const items = result.status === 'published' ? result.issue.items : [];
  const archived = result.state.issues.flatMap(issue => issue.items)
    .filter(entry => entry.ruleIds?.includes(rule) && items.some(item => item.id === entry.id));
  expect(archived).toHaveLength(1);
  const [record] = archived;
  const item = items.find(entry => entry.id === record.id);
  const text = [item!.headline, ...item!.body].map(parts => parts.map(part => part.text).join('')).join(' ');
  expect(text).not.toMatch(/\{\{|undefined|null|NaN/);
  return { templates: record.templateIds, targets: [...item!.headline, ...item!.body.flat()].flatMap(part => part.target ?? []) };
}

/** Load history from a turn as the evidence query does: that turn's rows are the baseline, and events start on the next one. */
export function rememberFrom(turn: number, input: ReturnType<typeof scene>) {
  /** Split dated rows into each subject's last row up to that turn and everything after it. */
  const split = <T extends { subjectID: number; source: { turn: number } }>(rows: readonly T[]) => ({
    baseline: [...new Map(rows.filter(row => row.source.turn <= turn).map(row => [row.subjectID, row])).values()],
    kept: rows.filter(row => row.source.turn > turn),
  });
  const players = split(input.history!.snapshots.players), cities = split(input.history!.snapshots.cities);
  const diplomacy = split(input.diplomacy!.history);
  return { ...input,
    history: { ...input.history!, fromTurn: turn, baseline: { players: players.baseline, cities: cities.baseline },
      snapshots: { players: players.kept, cities: cities.kept }, events: input.history!.events.filter(row => eventReportTurn(row) > turn) },
    diplomacy: { ...input.diplomacy!, fromTurn: turn, baseline: diplomacy.baseline, history: diplomacy.kept } };
}

/** Run one rule on a scene and list what fired. */
export async function firing(rule: string, input: ReturnType<typeof scene>) {
  return fired(await check([rule], input), rule).map(entry => entry.subject);
}
