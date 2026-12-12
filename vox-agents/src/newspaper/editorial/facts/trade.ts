/** Track the receiver's outgoing route mix from dated national summaries. */
import type { NewspaperEvent, NewspaperSnapshot } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import { isRecord } from '../../../utils/guards.js';
import { uniqueSources } from '../shared/sources.js';
import { compareFactDates } from './event-city.js';
import { observedTeamId } from './event.js';
import { fact, reference, rowSources, windowFacts, type FactBuildContext, type FactObject, type FactWindow } from './model.js';
import type { Observation } from './timeline.js';

type Partner = { row: NewspaperSnapshot; routes: number };
type Reading = { turn: number; row: NewspaperSnapshot; total: number; unresolved: number; partners: Map<number, Partner> };

/** Match the recorder's destination labels to uniquely known identities on the snapshot date. */
function readRoutes(row: NewspaperSnapshot, context: FactBuildContext): Reading | undefined {
  const routes = row.values.OutgoingTradeRoutes;
  if (!isRecord(routes) && !(Array.isArray(routes) && routes.length === 0)) return undefined;
  const reading: Reading = { row, turn: context.turn, total: 0, unresolved: 0, partners: new Map() };
  const labels = context.players.flatMap(player => {
    const identity = context.metadata.playerIdentities?.[player.subjectID];
    if (!identity?.name) return [];
    const label = identity.major === false ? `City-State ${identity.name}` : identity.name;
    return [{ label, player }];
  });
  for (const [route, details] of Object.entries(routes)) {
    if ((route === 'Available' || route === 'Not assigned') && typeof details === 'number') continue;
    if (!isRecord(details)) return undefined;
    reading.total++;
    const destination = route.slice(route.indexOf(' => ') + 4);
    const matches = route.includes(' => ') ? labels.filter(({ label }) => destination.endsWith(` (${label})`)) : [];
    if (matches.length !== 1) {
      reading.unresolved++;
      continue;
    }
    const player = matches[0].player;
    if (player.subjectID === context.receiverId) continue;
    const partner = reading.partners.get(player.subjectID) ?? { row: player, routes: 0 };
    partner.routes++;
    reading.partners.set(player.subjectID, partner);
  }
  return reading;
}

/** Reserve dominance for a strict majority with at least two routes. */
function dominant(routes: number, total: number): boolean {
  return routes >= 2 && routes * 2 > total;
}

/** Expose route counts with the observation and each dated destination identity. */
function readingFields(reading: Reading): FactObject {
  const sources = rowSources(reading.row);
  const partners = [...reading.partners].map(([id, { row, routes }]) => {
    const citations = uniqueSources([...sources, ...rowSources(row)]);
    return {
      partner: fact(reference('player', id, reading.turn), citations),
      routes: fact(routes, citations), share: fact(routes / reading.total, citations),
      dominant: fact(dominant(routes, reading.total), citations),
    };
  });
  return {
    turn: fact(reading.turn, sources), totalRoutes: fact(reading.total, sources),
    unresolvedRoutes: fact(reading.unresolved, sources),
    partners: fact(partners, uniqueSources([...sources, ...partners.flatMap(item => item.partner.sources ?? [])])),
  };
}

/** Keep only route endings and declarations that concern this receiver and partner. */
function lossSignals(events: readonly NewspaperEvent[], id: number, context: FactBuildContext) {
  const receiver = context.receiverId;
  return events.filter(({ type, values, source }) => {
    if (type === 'PlayerTradeRouteCompleted') return values.OriginPlayerID === receiver && values.DestinationPlayerID === id;
    if (type === 'PlayerPlunderedTradeRoute') return values.OriginOwnerID === receiver && values.DestinationOwnerID === id;
    if (type !== 'DeclareWar') return false;
    const target = values.OriginatingPlayerID === receiver ? id : values.OriginatingPlayerID === id ? receiver : undefined;
    const row = target === undefined ? undefined : context.playerAt(target, source.turn);
    const team = row && observedTeamId(row, context);
    return team !== undefined && values.TargetTeamID === team;
  });
}

/** Compare successive complete route observations; event hooks only supply context for a loss. */
export function buildTradeFact(
  observations: readonly Observation[], contextAt: (turn: number) => FactBuildContext, cutoff: FactBuildContext,
) {
  const history: FactWindow['entries'][number][] = [];
  const newDominantPartners: typeof history = [];
  const lostPartners: typeof history = [];
  const signals = cutoff.events.filter(event => ['PlayerTradeRouteCompleted', 'PlayerPlunderedTradeRoute', 'DeclareWar'].includes(event.type));
  let prior: Reading | undefined;
  for (const { turn, row } of observations) {
    if (turn > cutoff.turn) break;
    const current = row && readRoutes(row, contextAt(turn));
    if (!current) {
      prior = undefined;
      continue;
    }
    const before = prior;
    prior = current;
    if (turn >= 0) history.push({ turn, field: fact(readingFields(current)) });
    if (!before || before.row.source.id === current.row.source.id) continue;
    // An unresolved route on either side could belong to the partner and mask a threshold crossing.
    if (before.unresolved || current.unresolved) continue;
    const interval = signals.filter(event => compareFactDates(event, before.row) > 0 && compareFactDates(event, current.row) <= 0);
    for (const id of new Set([...current.partners.keys(), ...before.partners.keys()])) {
      const old = before.partners.get(id);
      const now = current.partners.get(id);
      const previousRoutes = old?.routes ?? 0;
      const routes = now?.routes ?? 0;
      const gained = dominant(routes, current.total) && !dominant(previousRoutes, before.total);
      const lost = routes === 0 && previousRoutes >= 2 && previousRoutes * 3 >= before.total;
      if (!gained && !lost) continue;
      const partner = now ?? old!;
      const sources = uniqueSources([...rowSources(before.row), ...rowSources(current.row), ...rowSources(partner.row)]);
      const related = lost ? lossSignals(interval, id, cutoff) : [];
      const confirmed = uniqueSources([...sources, ...related.flatMap(rowSources)]);
      const entry = {
        turn, field: fact({
          turn: fact(turn), previousTurn: fact(before.turn),
          totalRoutes: fact(current.total), previousTotalRoutes: fact(before.total),
          partner: fact(reference('player', id, now ? turn : before.turn)),
          routes: fact(routes), share: fact(current.total ? routes / current.total : 0),
          previousRoutes: fact(previousRoutes), previousShare: fact(before.total ? previousRoutes / before.total : 0),
          ...(lost ? {
            completed: fact(related.filter(event => event.type === 'PlayerTradeRouteCompleted').length),
            plundered: fact(related.filter(event => event.type === 'PlayerPlunderedTradeRoute').length),
            warDeclared: fact(related.some(event => event.type === 'DeclareWar')),
          } : {}),
        }, confirmed),
      };
      (gained ? newDominantPartners : lostPartners).push(entry);
    }
  }
  if (!history.length) return undefined;
  return fact({
    ...(prior ? { current: fact(readingFields(prior)) } : {}), history: windowFacts(history),
    newDominantPartners: windowFacts(newDominantPartners), lostPartners: windowFacts(lostPartners),
  });
}
