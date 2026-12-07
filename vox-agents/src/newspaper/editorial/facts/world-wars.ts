/** Record wars from permitted dated relationship summaries and war or peace calls. */
import type {
  NewspaperDiplomacySnapshot, NewspaperEvent, NewspaperSourceReference,
} from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { diplomacyPairKey } from '../diplomacy/diplomacy-facts.js';
import { uniqueSources } from '../shared/sources.js';
import { recordedId } from './event-city.js';
import { observedTeamId } from './event.js';
import { fact, reference, rowSources, type FactBuildContext, type FactField, type FactObject } from './model.js';

type WarReading = {
  a: number; b: number; state: 'war' | 'peace' | 'unknown'; sources: NewspaperSourceReference[];
};

/** Keep one current state per unordered pair and the earliest supported war in the loaded evidence. */
export function worldWarSeries(start: number, cutoff: FactBuildContext) {
  const rowsByTurn = new Map<number, NewspaperDiplomacySnapshot[]>();
  const { diplomacy } = cutoff.evidence;
  for (const row of [...(diplomacy?.baseline ?? []), ...(diplomacy?.history ?? [])]) {
    if (row.source.turn > cutoff.turn) continue;
    const turn = Math.max(start, row.source.turn);
    const rows = rowsByTurn.get(turn) ?? [];
    rows.push(row);
    rowsByTurn.set(turn, rows);
  }
  const pairs = new Map<string, WarReading>();
  const previousTargets = new Map<number, Set<number>>();
  let lastSources: NewspaperSourceReference[] = [];
  let first: FactField | undefined;

  /** Expose only players with a readable dated identity at this turn. */
  function warFact(reading: WarReading, turn: number) {
    return fact({
      a: fact(reference('player', reading.a, turn)), b: fact(reference('player', reading.b, turn)), turn: fact(turn),
    }, reading.sources);
  }

  /** Fold one day's observations and keep last known wars between players still readable. */
  function advance(
    context: FactBuildContext, events: readonly NewspaperEvent[],
    lastCityLoss: (id: number) => NewspaperSourceReference | undefined,
  ): FactObject {
    const { turn } = context;
    const visible = new Set(context.players.map(row => row.subjectID));
    const readings = new Map<string, WarReading[]>();
    const sources: NewspaperSourceReference[] = [];
    /** Admit a reading only for two dated known players and canonicalize its endpoints. */
    function note(a: number, b: number, state: WarReading['state'], citations: NewspaperSourceReference[]) {
      if (a === b || !visible.has(a) || !visible.has(b)) return;
      const key = diplomacyPairKey(a, b);
      const series = readings.get(key) ?? [];
      series.push({ a: Math.min(a, b), b: Math.max(a, b), state, sources: citations });
      readings.set(key, series);
    }
    /** A last-city loss ends a carried war unless newer evidence still reports fighting. */
    function laterLoss({ a, b, sources: [source] }: WarReading): NewspaperSourceReference | undefined {
      return [lastCityLoss(a), lastCityLoss(b)].find(loss => loss &&
        (source.turn < loss.turn || source.turn === loss.turn && source.createdAt <= loss.createdAt));
    }
    const reports = rowsByTurn.get(turn) ?? [];
    // The baseline may contain several dates; only the latest row per observer describes its end.
    const latest = [...new Map([...reports].sort((a, b) => a.source.turn - b.source.turn || a.source.id - b.source.id)
      .map(row => [row.subjectID, row])).values()];
    for (const row of latest) {
      if (!visible.has(row.subjectID)) continue;
      sources.push(row.source);
      const targets = new Set(row.relationships.map(relation => relation.targetPlayerID));
      for (const relation of row.relationships) note(row.subjectID, relation.targetPlayerID, relation.state, [row.source]);
      for (const old of previousTargets.get(row.subjectID) ?? [])
        if (!targets.has(old)) note(row.subjectID, old, 'unknown', [row.source]);
      previousTargets.set(row.subjectID, targets);
    }
    for (const event of events) {
      if (event.type !== 'DeclareWar' && event.type !== 'MakePeace') continue;
      const actor = recordedId(event.values.OriginatingPlayerID);
      const team = recordedId(event.values.TargetTeamID);
      if (actor === undefined || team === undefined || !visible.has(actor)) continue;
      for (const target of context.players) {
        if (target.subjectID === actor || observedTeamId(target, context) !== team) continue;
        const citations = [...rowSources(event), ...rowSources(target)];
        sources.push(...citations);
        note(actor, target.subjectID, event.type === 'DeclareWar' ? 'war' : 'peace', citations);
      }
    }
    for (const [key, pair] of pairs) {
      const loss = laterLoss(pair);
      if (loss) sources.push(...pair.sources, loss);
      if (loss || !visible.has(pair.a) || !visible.has(pair.b)) pairs.delete(key);
    }
    for (const [key, series] of readings) {
      // Final snapshots only override a call if strictly later. Contradictory tied summaries are unknown.
      series.sort(({ sources: [a] }, { sources: [b] }) => a.turn - b.turn || a.createdAt - b.createdAt ||
        Number(a.table === 'GameEvents') - Number(b.table === 'GameEvents') || a.id - b.id);
      for (const [index, reading] of series.entries()) {
        const source = reading.sources[0];
        const following = series[index + 1];
        const next = following?.sources[0];
        if (source.table === 'PlayerSummaries' && next?.turn === source.turn && next.createdAt === source.createdAt) {
          if (following && next.table === 'PlayerSummaries') {
            if (following.state !== reading.state) following.state = 'unknown';
            following.sources = uniqueSources([...following.sources, ...reading.sources]);
          }
          continue;
        }
        if (reading.state === 'war' && !first) first = warFact(reading, turn);
        const loss = laterLoss(reading);
        if (loss) {
          sources.push(loss);
          continue;
        }
        if (reading.state === 'war') pairs.set(key, reading);
        else pairs.delete(key);
      }
    }
    if (sources.length) lastSources = uniqueSources(sources);
    if (!lastSources.length) return {};
    const wars = [...pairs.values()].map(reading => warFact(reading, turn));
    const citations = uniqueSources([...lastSources, ...wars.flatMap(war => war.sources ?? [])]);
    return {
      activeWars: fact(wars.map(war => war.value), citations), activeWarCount: fact(wars.length, citations),
    };
  }
  return { advance, get firstWarSeen() { return first; } };
}
