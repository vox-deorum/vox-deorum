import type { Selectable } from 'kysely';
import type { CityInformation, GameEvent } from '../../knowledge/schema/timed.js';
import type { NewspaperSourceReference } from '../contracts/evidence.js';
import type { NewspaperCityProjectionContext, NewspaperProjectionContext } from './projection.js';

type CityRecord = Selectable<CityInformation>;
/** Fields a city join needs, allowing the query to omit full snapshots and other receivers' access flags. */
export type NewspaperCityObservation = Pick<CityRecord, 'ID' | 'Key' | 'Turn' | 'CreatedAt' | 'Owner' | 'Name' | 'X' | 'Y' | 'IsCapital'> &
  Partial<Pick<CityRecord, keyof CityRecord & `Player${number}`>>;
type CityRow = NewspaperCityObservation;
type EventRow = Selectable<GameEvent>;
type DatedRow = Pick<CityRow, 'Turn' | 'CreatedAt'>;

/** Keep plain objects separate from arrays and other JSON values. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Capture original row identity and dates before metadata is discarded. */
export function source<T extends NewspaperSourceReference['table']>(
  table: T, row: DatedRow & { ID: number }
): NewspaperSourceReference & { table: T } {
  return { table, id: row.ID, turn: row.Turn, createdAt: row.CreatedAt };
}

/** Join supporting rows without duplicating the primary citation or another source. */
export function relatedSources(primary: NewspaperSourceReference, refs: NewspaperSourceReference[]): NewspaperSourceReference[] {
  return [...new Map(refs.map(ref => [`${ref.table}/${ref.id}`, ref])).values()]
    .filter(ref => ref.table !== primary.table || ref.id !== primary.id);
}

/** Read recorded access without the live visibility helper's missing-summary fallback. */
export function visibility(row: Record<string, unknown> | undefined, receiver: number): number | undefined {
  const level = row?.[`Player${receiver}`];
  return typeof level === 'number' ? level : undefined;
}

/** Check dated contact, treating the barbarian slot as known without a national summary. */
export function knowsPlayer(id: unknown, context: NewspaperCityProjectionContext): boolean {
  return id === 63 || (typeof id === 'number' && (visibility(context.summaries.find(row => row.Key === id), context.receiverPlayerID) ?? 0) > 0);
}

/** Compare cross-table dates. Insertion IDs cannot order a snapshot against an event. */
export function compareDates(a: DatedRow, b: DatedRow): number {
  return a.Turn - b.Turn || a.CreatedAt - b.CreatedAt;
}

/** Break a same-second tie only within one table. */
function compareRows(a: DatedRow & { ID: number }, b: DatedRow & { ID: number }): number {
  return compareDates(a, b) || a.ID - b.ID;
}

/** Require actual map coordinates, including 0 but excluding sentinel positions. */
export function plotKey(x: unknown, y: unknown): string | undefined {
  return typeof x === 'number' && Number.isSafeInteger(x) && x >= 0 && typeof y === 'number' && Number.isSafeInteger(y) && y >= 0
    ? `${x},${y}` : undefined;
}

/** Preserve every observation at a plot or sharing a city ID, newest first. */
function indexRows<K, T extends DatedRow & { ID: number }>(rows: readonly T[], keyFor: (row: T) => K | undefined): Map<K, T[]> {
  const index = new Map<K, T[]>();
  for (const row of [...rows].sort((a, b) => compareRows(b, a))) {
    const key = keyFor(row);
    if (key === undefined) continue;
    const existing = index.get(key);
    if (existing) existing.push(row);
    else index.set(key, [row]);
  }
  return index;
}

const cityIndexes = new WeakMap<readonly CityRow[], { byID: Map<number, CityRow[]>; byPlot: Map<string, CityRow[]> }>();
const lifecycleIndexes = new WeakMap<readonly EventRow[], { byPlot: Map<string, EventRow[]>; flips: Map<unknown, EventRow[]> }>();
// A query gives its dated contexts one history array, receiver, and lifecycle event set.
const activeCityIndexes = new WeakMap<readonly CityRow[], Map<number, CityRow[]>>();

/** Index a query's city observations once for both kinds of joins. */
function cityIndex(rows: readonly CityRow[] | undefined) {
  if (!rows) return undefined;
  const cached = cityIndexes.get(rows);
  if (cached) return cached;
  const index = { byID: indexRows(rows, row => row.Key), byPlot: indexRows(rows, row => plotKey(row.X, row.Y)) };
  cityIndexes.set(rows, index);
  return index;
}

/** Use only the recorded plot of a lifecycle event. CityFlipped refers to its old owner's ID. */
function lifecycleIndex(rows: readonly EventRow[] | undefined) {
  if (!rows) return undefined;
  const cached = lifecycleIndexes.get(rows);
  if (cached) return cached;
  const index = {
    byPlot: indexRows(rows, ({ Type, Payload }) => Type === 'PlayerCityFounded' || Type === 'UnitCityFounded' ? plotKey(Payload.PlotX, Payload.PlotY) :
      Type === 'CityCaptureComplete' || Type === 'CityRazed' ? plotKey(Payload.CityX, Payload.CityY) : undefined),
    flips: indexRows(rows, ({ Type, Payload }) => Type === 'CityFlipped' ? Payload.CityID : undefined)
  };
  lifecycleIndexes.set(rows, index);
  return index;
}

/** Require a permitted city observation even when it is only used to join a plot. */
function canReadCity(row: CityRow, context: NewspaperCityProjectionContext): boolean {
  const level = visibility(row, context.receiverPlayerID);
  return level === 1 || level === 2;
}

/** Check the city key, owner and plot together; a key alone does not establish continuity. */
export function sameRecordedCity(a: CityRow, b: CityRow): boolean {
  return a.Key === b.Key && a.X === b.X && a.Y === b.Y && a.Owner === b.Owner;
}

/** Check whether a recorded lifecycle event, seen or not, breaks this city assignment. */
export function cityStillAtPlot(row: CityRow, turn: number, context: NewspaperCityProjectionContext): boolean {
  const plot = plotKey(row.X, row.Y);
  if (plot === undefined) return false;
  const lifecycle = lifecycleIndex(context.cityLifecycle);
  const owner = context.players.find(player => player.Civilization === row.Owner)?.Key;
  return !(lifecycle?.byPlot.get(plot)?.some(event => event.Turn <= turn &&
    (event.Type === 'CityCaptureComplete' || event.Type === 'CityRazed' ? compareDates(event, row) >= 0 : compareDates(event, row) > 0)) ||
    lifecycle?.flips.get(row.Key)?.some(event => event.Turn <= turn &&
      event.Payload.OldOwnerID === owner && compareDates(event, row) >= 0));
}

/** Find the final live observation on each plot before checking visibility or city labels. */
export function citiesAtTurn(turn: number, context: NewspaperCityProjectionContext): readonly CityRow[] {
  const history = context.cityHistory;
  const index = cityIndex(history);
  if (!history || !index) return [];
  const dates = activeCityIndexes.get(history) ?? new Map<number, CityRow[]>();
  activeCityIndexes.set(history, dates);
  const cached = dates.get(turn);
  if (cached) return cached;
  const cities: CityRow[] = [];
  for (const rows of index.byPlot.values()) {
    let latest: CityRow | undefined;
    // Snapshots use the last insertion on a turn. Event joins still use recorded timestamps.
    for (const row of rows) {
      if (row.Turn > turn) continue;
      if (latest && row.Turn < latest.Turn) break;
      if (!latest || row.ID > latest.ID) latest = row;
    }
    if (latest && cityStillAtPlot(latest, turn, context)) cities.push(latest);
  }
  dates.set(turn, cities);
  return cities;
}

/** Join the founding hook to a live city observed at that plot on the founding turn. */
export function foundedCity(event: EventRow, context: NewspaperCityProjectionContext): CityRow | undefined {
  const { PlotX, PlotY, PlayerID } = event.Payload;
  if (plotKey(PlotX, PlotY) === undefined) return undefined;
  return citiesAtTurn(event.Turn, context).find(row => row.Turn === event.Turn && row.CreatedAt >= event.CreatedAt &&
    row.X === PlotX && row.Y === PlotY && cityOwner(row, context)?.id === PlayerID);
}

/** Check whether a global object ID was allocated by this player. */
function hasOwnerEncodedCityKey(key: number, owner: number): boolean {
  const idsPerPlayer = 1 << 17;
  return Math.floor(key / idsPerPlayer) === owner + 1 && key % idsPerPlayer > 0;
}

/** Resolve a city-state by its recorded transfer or a known name supported by its history or key. */
export function cityOwner(row: CityRow, context: NewspaperCityProjectionContext): { id: number; event?: EventRow } | undefined {
  if (!canReadCity(row, context)) return undefined;
  if (row.Owner !== 'City-States') {
    const owners = context.players.filter(player => (player.IsMajor === 1 || player.Key === 63) && player.Civilization === row.Owner);
    return owners.length === 1 && knowsPlayer(owners[0].Key, context) ? { id: owners[0].Key } : undefined;
  }

  const plot = plotKey(row.X, row.Y);
  if (plot === undefined) return undefined;
  const earlier = cityIndex(context.cityHistory)?.byPlot.get(plot) ?? [];
  const boundary = earlier.find(other => compareRows(other, row) < 0 &&
    (!canReadCity(other, context) || other.Owner !== 'City-States' || other.Key !== row.Key));
  const lifecycle = lifecycleIndex(context.cityLifecycle)?.byPlot.get(plot) ?? [];
  const anchor = lifecycle.find(event => compareDates(event, row) <= 0);
  if (anchor && (!boundary || compareDates(anchor, boundary) > 0)) {
    if (compareDates(anchor, row) === 0 || anchor.Type === 'CityRazed') return undefined;
    const id = anchor.Type === 'CityCaptureComplete' ? anchor.Payload.NewOwnerID : anchor.Payload.PlayerID;
    if (typeof id !== 'number' || id === 63 || !knowsPlayer(id, context) || !context.canReadLifecycle?.(anchor) ||
      !context.players.some(player => player.Key === id && player.IsMajor === 0)) return undefined;
    return { id, event: anchor };
  }
  const names = context.players.filter(player => player.IsMajor === 0 && player.Key !== 63 && player.Civilization === row.Name);
  if (names.length !== 1 || !knowsPlayer(names[0].Key, context)) return undefined;
  const id = names[0].Key;
  // A fresh visible row can re-establish ownership after fog when its owner-coded city key and name agree.
  return !boundary || hasOwnerEncodedCityKey(row.Key, id) ? { id } : undefined;
}

/** Identify the transfer by its two parties and the city's new ID, even if the prior occupier is unknown. */
export function liberationHandover(liberation: EventRow, context: NewspaperProjectionContext) {
  const { CityID, LiberatingPlayerID, LiberatedPlayerID } = liberation.Payload;
  if (typeof CityID !== 'number' || CityID < 0 || !knowsPlayer(LiberatingPlayerID, context) ||
    !knowsPlayer(LiberatedPlayerID, context)) return undefined;

  // The handover hook runs after the city receives its new owner and ID. Its plot metadata
  // gives the ID at the time of the transfer.
  const matches = context.turnEvents?.filter(event => {
    const { OldOwnerID, NewOwnerID, IsConquest, City } = event.Payload;
    return event.Type === 'CityCaptureComplete' && event.Turn === liberation.Turn && compareRows(event, liberation) < 0 &&
      OldOwnerID === LiberatingPlayerID && NewOwnerID === LiberatedPlayerID && (IsConquest === false || IsConquest === 0) &&
      (City as { CityID?: unknown } | undefined)?.CityID === CityID;
  });
  return matches?.length === 1 && context.canReadLifecycle?.(matches[0]) ? matches[0] : undefined;
}

/** Find the conquest that gave the liberator the city, using its recorded handover to identify the plot. */
export function liberationConquest(handover: EventRow, context: NewspaperProjectionContext) {
  const { OldOwnerID: LiberatingPlayerID, NewOwnerID: LiberatedPlayerID } = handover.Payload;
  const plot = plotKey(handover.Payload.CityX, handover.Payload.CityY);
  if (plot === undefined) return undefined;

  // Stop at the last change, even if it was hidden. An intervening transfer, razing, or founding
  // makes an older conquest insufficient evidence for the city that was handed back.
  const capture = lifecycleIndex(context.cityLifecycle)?.byPlot.get(plot)?.find(event => compareRows(event, handover) < 0);
  if (capture?.Type !== 'CityCaptureComplete') return undefined;
  const { OldOwnerID, NewOwnerID, IsConquest } = capture.Payload;
  if (NewOwnerID !== LiberatingPlayerID || (IsConquest !== true && IsConquest !== 1) ||
    OldOwnerID === LiberatingPlayerID || OldOwnerID === LiberatedPlayerID || !context.canReadLifecycle?.(capture) ||
    !knowsPlayer(OldOwnerID, context)) return undefined;
  return capture;
}

/** Join a city within its recorded owner, date and lifetime. Leave simultaneous or competing observations unresolved. */
export function cityAtEvent(event: EventRow, id: unknown, ownerID: unknown, context: NewspaperCityProjectionContext,
  routeLabel?: string):
  { row: CityRow; ownerEvent?: EventRow } | undefined {
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 0 || !knowsPlayer(ownerID, context)) return undefined;
  const cities = cityIndex(context.cityHistory);
  const rows = cities?.byID.get(id) ?? [];
  const lifecycle = lifecycleIndex(context.cityLifecycle);
  const seen = new Set<string>();
  let found: { row: CityRow; ownerEvent?: EventRow } | undefined;
  for (const row of rows) {
    if (compareDates(row, event) > 0) continue;
    const plot = plotKey(row.X, row.Y);
    if (plot === undefined) return undefined;
    if (seen.has(plot)) continue;
    seen.add(plot);
    // A witnessed route also identifies the city-state and names its endpoint. Both labels
    // must agree with a permitted observation of that city ID.
    const namedEndpoint = routeLabel !== undefined && row.Name === routeLabel && row.Owner === 'City-States' &&
      canReadCity(row, context) &&
      context.players.some(player => player.Key === ownerID && player.IsMajor === 0 && player.Civilization === routeLabel);
    const owner = cityOwner(row, context);
    if (owner && owner.id !== ownerID) continue;
    const newer = cities?.byPlot.get(plot)?.find(other => compareDates(other, event) <= 0);
    if (newer && compareRows(newer, row) > 0) {
      if (!canReadCity(newer, context) || compareDates(newer, event) === 0) return undefined;
      continue;
    }
    const change = lifecycle?.byPlot.get(plot)?.find(change => compareRows(change, event) < 0 &&
      compareDates(change, row) >= 0);
    const flip = lifecycle?.flips.get(id)?.find(flip => flip.Payload.OldOwnerID === ownerID && compareRows(flip, event) < 0 &&
      compareDates(flip, row) >= 0);
    if (change || flip) {
      if ((change && compareDates(change, row) === 0) || (flip && compareDates(flip, row) === 0)) return undefined;
      continue;
    }
    if (found || (!owner && !namedEndpoint) || compareDates(row, event) === 0) return undefined;
    found = { row, ownerEvent: owner?.event };
  }
  return found;
}

/** Join the last observation at a hook's plot without borrowing a later city or a reused ID. */
export function cityAtEventPlot(event: EventRow, x: unknown, y: unknown, ownerID: unknown, context: NewspaperCityProjectionContext) {
  const key = plotKey(x, y);
  if (key === undefined) return undefined;
  const row = cityIndex(context.cityHistory)?.byPlot.get(key)?.find(city => compareDates(city, event) <= 0);
  const joined = row && cityAtEvent(event, row.Key, ownerID, context);
  return joined?.row.X === x && joined?.row.Y === y ? joined : undefined;
}
