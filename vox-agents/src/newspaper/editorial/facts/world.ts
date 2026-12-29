/** Build dated, receiver-visible world counts and obituaries. */
import type { NewspaperEvent, NewspaperSnapshot, NewspaperSourceReference } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { uniqueSources } from '../shared/sources.js';
import { plot } from './distance.js';
import { compareFactDates, eventPlot, isCapture, isFounding, recordedId } from './event-city.js';
import { fact, reference, rowSources, windowFacts, type FactBuildContext, type FactObject, type FactWindow } from './model.js';
import { worldWarSeries } from './world-wars.js';

type DatedEntries = FactWindow['entries'][number][];
type ReligionReading = { name: string | null; row: NewspaperSnapshot | NewspaperEvent };
type CivilizationReading = { turn: number; row: NewspaperSnapshot; count?: number; canInferLast: boolean };

/** Use a plot across ownership changes; a legacy city with no position can only use its own key and name. */
function religionSite(row: NewspaperSnapshot): string {
  const position = plot(row.values.X, row.values.Y);
  return position ? `${position.x}/${position.y}` : `city/${row.subjectID}/${row.values.Name ?? ''}`;
}

/** Read a recorded majority. Null means no majority; an omitted or malformed value is unknown. */
function majority(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== 'string' || !value.trim()) return undefined;
  return /^(none|no religion|pantheon(?: \(.*\))?)$/i.test(value.trim()) ? null : value.trim();
}

/** Track each city's last known majority, keeping an unconfirmed gap separate from a confirmed loss. */
function religionSeries() {
  const known = new Map<string, ReligionReading>();
  const lostFromKnownCities: DatedEntries = [];

  /** Update majorities and report only positive evidence of the last known majority ending. */
  function advance(context: FactBuildContext, events: readonly NewspaperEvent[]): FactObject {
    const visible = new Set<string>();
    const losses = new Map<string, NewspaperSourceReference[]>();
    /** Replace the old reading only with an explicit, chronologically newer observation. */
    function record(site: string, name: string | null, row: ReligionReading['row']): boolean {
      const old = known.get(site);
      if (old && compareFactDates(old.row, row) >= 0) return false;
      if (old?.name && old.name !== name)
        losses.set(old.name, [...losses.get(old.name) ?? [], ...rowSources(old.row), ...rowSources(row)]);
      known.set(site, { name, row });
      return true;
    }
    const sites = new Map<string, NewspaperSnapshot>();
    for (const city of context.cities) {
      const site = religionSite(city);
      const previous = sites.get(site);
      if (!previous || (compareFactDates(city, previous) || city.source.id - previous.source.id) > 0) sites.set(site, city);
    }
    for (const [site, city] of sites) {
      const name = majority(city.values.MajorityReligion);
      if (name === undefined) continue;
      visible.add(site);
      record(site, name, city);
    }
    for (const event of events) {
      if (event.type !== 'CityRazed' && event.type !== 'CityConvertsReligion') continue;
      const position = eventPlot(event);
      if (!position) continue;
      const site = `${position.x}/${position.y}`;
      if (event.type === 'CityRazed') {
        if (known.has(site) && record(site, null, event)) visible.add(site);
      } else {
        const name = majority(event.values.Religion);
        if (name !== undefined && record(site, name, event)) visible.add(site);
      }
    }
    const active = new Map<string, NewspaperSourceReference[]>();
    const possible = new Set<string>();
    const sources: NewspaperSourceReference[] = [];
    for (const [site, reading] of known) {
      if (reading.name) possible.add(reading.name);
      if (!visible.has(site)) continue;
      const citations = rowSources(reading.row);
      sources.push(...citations);
      if (reading.name) active.set(reading.name, [...active.get(reading.name) ?? [], ...citations]);
    }
    for (const [name, citations] of losses) {
      if (!possible.has(name)) lostFromKnownCities.push({
        turn: context.turn, field: fact({ name: fact(name), turn: fact(context.turn) }, uniqueSources(citations)),
      });
    }
    if (!sources.length) return {};
    return {
      religionsAlive: fact([...active.keys()].sort(), uniqueSources(sources)),
      religionCount: fact(active.size, uniqueSources(sources)),
    };
  }
  return { advance, lostFromKnownCities };
}

/**
 * Find majors left out of the newest national summaries at a date. The recorder summarizes every
 * living major together, so a missing one was eliminated unless a gap explains it.
 */
function leftOutMajors({ evidence, players }: FactBuildContext, isMajor: (id: number) => boolean): Set<number> {
  const { history } = evidence;
  if (!history) return new Set();
  const newest = Math.max(...players.map(row => row.source.turn));
  const unread = new Set(history.gaps.filter(gap => gap.table === 'PlayerSummaries').map(gap => gap.subjectID));
  return new Set(players.filter(row => row.source.turn < newest && isMajor(row.subjectID) && !unread.has(row.subjectID))
    .map(row => row.subjectID));
}

/** Track met majors by national city counts and dated evidence of a city changing hands. */
function civilizationSeries(cutoff: FactBuildContext) {
  const observed = new Map<number, CivilizationReading>();
  const lost = new Map<number, { row: NewspaperEvent | NewspaperSnapshot; sources: NewspaperSourceReference[] }>();
  const obituaries: DatedEntries = [];
  const majors = new Map<number, boolean>();
  for (const row of [...cutoff.evidence.diplomacy?.baseline ?? [], ...cutoff.evidence.diplomacy?.history ?? []])
    if (row.source.turn <= cutoff.turn) majors.set(row.subjectID, row.isMajor);

  /** Read the major designation only for a player with a visible observation. */
  function isMajor(id: number): boolean {
    return cutoff.metadata.playerIdentities?.[id]?.major ?? majors.get(id) ?? (id < 22);
  }

  /** Fold national counts and city events in recorded order, then check which majors still have cities. */
  function advance(context: FactBuildContext, events: readonly NewspaperEvent[]) {
    const { turn } = context;
    const visible = new Set(context.players.map(row => row.subjectID));
    const dailyObituaries = new Map<number, DatedEntries[number]>();
    const updates = context.players.filter(row => isMajor(row.subjectID) && observed.get(row.subjectID)?.row !== row);
    /** Store a loss with the earlier met player's identity even when its next summary never arrived. */
    function lose(id: number, old: CivilizationReading, row: NewspaperSnapshot | NewspaperEvent) {
      const sources = uniqueSources([...rowSources(old.row), ...rowSources(row)]);
      lost.set(id, { row, sources });
      const name = cutoff.metadata.playerIdentities?.[id]?.name;
      if (name) dailyObituaries.set(id, { turn, field: fact({
        turn: fact(turn), player: fact(reference('player', id, old.turn)), name: fact(name),
      }, sources) });
    }
    const changes = [...updates, ...events.filter(event => isCapture(event) || isFounding(event) ||
      event.type === 'CityRazed' || event.type === 'PlayerLiberated')];
    // A same-timestamp count may contradict a loss, but cannot establish the count before it.
    changes.sort((a, b) => compareFactDates(a, b) || Number('subjectID' in a) - Number('subjectID' in b) || a.source.id - b.source.id);
    for (const row of changes) {
      if ('subjectID' in row) {
        const id = row.subjectID;
        const old = observed.get(id);
        const count = recordedId(row.values.Cities);
        if (count === 0 && old?.count && !lost.has(id)) lose(id, old, row);
        const last = lost.get(id);
        if (count && last && compareFactDates(row, last.row) >= 0) {
          lost.delete(id);
          dailyObituaries.delete(id);
        }
        observed.set(id, { row, turn, count, canInferLast: count === 1 });
      } else {
        const from = recordedId(row.type === 'CityRazed' ? row.values.PlayerID : row.values.OldOwnerID);
        const to = recordedId(row.type === 'PlayerLiberated' ? row.values.LiberatedPlayerID :
          isFounding(row) ? row.values.PlayerID : row.values.NewOwnerID);
        if (from !== undefined && from !== to) {
          const old = observed.get(from);
          if (old?.canInferLast && turn - old.row.source.turn <= 1 && compareFactDates(old.row, row) < 0 && !lost.has(from))
            lose(from, old, row);
        }
        // A gain invalidates the old one-city count until the recorder provides a fresh count.
        if (to !== undefined && to !== from) {
          const old = observed.get(to);
          if (old) old.canInferLast = false;
        }
      }
    }
    obituaries.push(...dailyObituaries.values());
    for (const id of observed.keys()) if (!visible.has(id)) observed.delete(id);
    const living = [...observed].filter(([id, row]) => row.count && !lost.has(id));
    const sources = uniqueSources([
      ...[...observed.values()].filter(row => row.count !== undefined).flatMap(({ row }) => rowSources(row)),
      ...[...lost.values()].flatMap(reading => reading.sources),
    ]);
    const fields: FactObject = sources.length ? {
      civilizationsAlive: fact(living.map(([id]) => reference('player', id, turn)), sources),
      civilizationCount: fact(living.length, sources),
    } : {};
    return fields;
  }
  /** List the majors not known to be eliminated at the last date, including one whose city count is unknown. */
  function living(): FactObject {
    const rows = [...observed].filter(([id, reading]) => reading.count !== 0 && !lost.has(id));
    return rows.length ? { livingMajors: fact(rows.map(([id]) => reference('player', id)),
      uniqueSources(rows.flatMap(([, { row }]) => rowSources(row)))) } : {};
  }
  /** Read evidence that a previously met major had lost its last city by this date. */
  function lastCityLoss(id: number) { return lost.get(id)?.row.source; }
  return { advance, obituaries, lastCityLoss, living, isMajor };
}

/** Build a world reading per loaded turn and windowed lists of dated losses. */
export function buildWorldFact(contextAt: (turn: number) => FactBuildContext, cutoff: FactBuildContext) {
  const { history, request } = cutoff.evidence;
  const start = Math.max(0, history?.fromTurn ?? Math.min(cutoff.turn, request.previousCheckTurn + 1));
  const wars = worldWarSeries(start, cutoff);
  const religions = religionSeries();
  const civilizations = civilizationSeries(cutoff);
  const eventsByTurn = new Map<number, NewspaperEvent[]>();
  for (const event of cutoff.events) {
    const turn = event.source.turn;
    if (turn < start || turn > cutoff.turn || (event.reportTurn !== undefined && event.reportTurn !== turn)) continue;
    const events = eventsByTurn.get(turn) ?? [];
    events.push(event);
    eventsByTurn.set(turn, events);
  }
  const readings: DatedEntries = [];
  let current: FactObject = {};
  for (let turn = start; turn <= cutoff.turn; turn++) {
    const dated = contextAt(turn);
    // An eliminated civilization stays out until a new summary brings it back.
    const leftOut = leftOutMajors(dated, civilizations.isMajor);
    const context = { ...dated, players: dated.players.filter(row => !leftOut.has(row.subjectID)) };
    const events = eventsByTurn.get(turn) ?? [];
    const state = {
      ...civilizations.advance(context, events), ...religions.advance(context, events),
      ...wars.advance(context, events, civilizations.lastCityLoss),
    };
    current = { turn: fact(turn), ...state };
    if (Object.keys(state).length) readings.push({ turn, field: fact(current) });
  }
  if (!readings.length) return undefined;
  return fact({
    ...current, ...civilizations.living(), history: windowFacts(readings),
    ...(wars.firstWarSeen ? { firstWarSeen: wars.firstWarSeen } : {}),
    religionsLostFromKnownCities: windowFacts(religions.lostFromKnownCities),
    civilizationObituaries: windowFacts(civilizations.obituaries),
  });
}
