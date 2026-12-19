import { expressionBuilder, sql, type Expression, type Kysely, type Selectable, type SqlBool } from 'kysely';
import { syntheticEventOffset, type checkpointTables, type KnowledgeDatabase, type PlayerVisibility } from './schema/base.js';
import type { PlayerInformation } from './schema/public.js';
import { stripPublicKnowledgeMetadata } from './helpers/strip-metadata.js';

/** A read bound: the inclusive event ID, whether the caller named it, and the reload ceiling. */
export interface EventBound {
  asOf: number;
  explicit: boolean;
  ceiling: number;
}

/** Filters shared with the live event tool, with optional inclusive turn bounds. */
export interface EventReadOptions {
  Turn?: number;
  Type?: string;
  After?: number;
  Before?: number;
  PlayerID?: number;
  FromTurn?: number;
  ToTurn?: number;
  /** Keep only events within this read bound, intersected with every other filter. */
  Bound?: EventBound;
}

/** World Congress outcomes are public regardless of legacy visibility flags. */
export const resolutionResultEventType = 'ResolutionResult';

/** Widen a receiver's event read to public types, so historic rows need no rewrite. */
export function isVisibleOrPublic(playerID: number): Expression<SqlBool> {
  const eb = expressionBuilder<KnowledgeDatabase, 'GameEvents'>();
  return eb.or([eb(`Player${playerID}` as keyof PlayerVisibility, '>=', 1), eb('Type', '=', resolutionResultEventType)]);
}

/** Whether an event ID is a synthetic message's, which never advances an ordinary event cursor. */
export function isSyntheticEventId(id: number): boolean {
  return id % 1000000 >= syntheticEventOffset;
}

/**
 * Restrict an event query to a read bound: every event at or below its ID. An unbound read also
 * keeps synthetic messages below the reload ceiling, since they never advance the ordinary head.
 */
export function withinBound(bound: EventBound): Expression<SqlBool> {
  const eb = expressionBuilder<KnowledgeDatabase, 'GameEvents'>();
  const bounded = eb('ID', '<=', bound.asOf);
  if (bound.explicit) return bounded;
  const synthetic = [eb(sql<number>`ID % 1000000`, '>=', syntheticEventOffset)];
  if (Number.isFinite(bound.ceiling)) synthetic.push(eb('ID', '<', bound.ceiling));
  return eb.or([bounded, eb.and(synthetic)]);
}

/** Read events without formatting, consolidation, refresh, or connection ownership. */
export async function readEvents(db: Kysely<KnowledgeDatabase>, options: EventReadOptions = {}) {
  let query = db.selectFrom('GameEvents').selectAll();
  if (options.Bound) query = query.where(withinBound(options.Bound));
  if (options.Turn !== undefined) query = query.where('Turn', '=', options.Turn);
  if (options.After !== undefined) query = query.where('ID', '>', options.After);
  if (options.Before !== undefined) query = query.where('ID', '<=', options.Before);
  if (options.Type !== undefined) query = query.where('Type', '=', options.Type);
  if (options.PlayerID !== undefined) query = query.where(isVisibleOrPublic(options.PlayerID));
  if (options.FromTurn !== undefined) query = query.where('Turn', '>=', options.FromTurn);
  if (options.ToTurn !== undefined) query = query.where('Turn', '<=', options.ToTurn);
  return query.orderBy('ID').execute();
}

/** Read the current IsLatest row while leaving failed-read refresh to the caller. */
export async function readMutableKnowledge<T extends keyof KnowledgeDatabase>(
  db: Kysely<KnowledgeDatabase>, table: T, key: number, playerID?: number
): Promise<Selectable<KnowledgeDatabase[T]> | undefined> {
  let query = (db.selectFrom(table).selectAll() as any).where('Key', '=', key).where('IsLatest', '=', 1);
  if (playerID !== undefined) query = query.where(`Player${playerID}`, '>', 0);
  return query.executeTakeFirst();
}

/** Read existing store history in descending Version order, optionally filtering row access. */
export async function readMutableKnowledgeHistory<T extends keyof KnowledgeDatabase>(
  db: Kysely<KnowledgeDatabase>, table: T, key: number, playerID?: number
): Promise<Selectable<KnowledgeDatabase[T]>[]> {
  let query = (db.selectFrom(table).selectAll() as any).where('Key', '=', key).orderBy('Version', 'desc');
  if (playerID !== undefined) query = query.where(`Player${playerID}`, '>', 0);
  return query.execute();
}

/** Snapshot tables used by newspaper reporting. */
export type EvidenceSnapshotTable = 'PlayerSummaries' | 'CityInformations';

/** Select each subject's final row by turn then insertion ID, before applying permissions. */
export async function readSnapshotsAtCutoff<T extends EvidenceSnapshotTable>(
  db: Kysely<KnowledgeDatabase>, table: T, cutoffTurn: number
): Promise<Selectable<KnowledgeDatabase[T]>[]> {
  const ids = sql<number>`(select ID from (
    select ID, row_number() over (partition by "Key" order by Turn desc, ID desc) as position
    from ${sql.table(table)} where Turn <= ${cutoffTurn}
  ) where position = 1)`;
  return (db.selectFrom(table).selectAll() as any).where('ID', 'in', ids).orderBy('Key').execute();
}

/** Read bounded comparison versions, retaining only the final insertion for each subject and turn. */
export async function readSnapshotRange<T extends EvidenceSnapshotTable>(
  db: Kysely<KnowledgeDatabase>, table: T, fromTurn: number, toTurn: number
): Promise<Selectable<KnowledgeDatabase[T]>[]> {
  const ids = sql<number>`(select max(ID) from ${sql.table(table)}
    where Turn >= ${fromTurn} and Turn <= ${toTurn} group by "Key", Turn)`;
  return (db.selectFrom(table).selectAll() as any).where('ID', 'in', ids).orderBy('Turn').orderBy('ID').execute();
}

/** A checkpoint section that succeeded: the event that recorded it and that event's turn. */
export interface SelectedSection {
  eventId: number;
  turn: number;
}

/** The turn in an event ID, such as 100 for 100000042. */
const idTurn = (id: number): number => Math.floor(id / 1000000);

/**
 * The newest successful section for one subject at or before a bound. A valid empty section
 * counts; a missing, malformed or failed one never does, whatever rows it left behind.
 */
export async function selectSection(
  db: Kysely<KnowledgeDatabase>, section: string, subject: number, asOf: number
): Promise<SelectedSection | undefined> {
  if (asOf < 0) return undefined;
  const row = await db.selectFrom('CheckpointSections').select('EventID')
    .where('Section', '=', section).where('Subject', '=', subject).where('EventID', '<=', asOf)
    .orderBy('EventID', 'desc').limit(1).executeTakeFirst();
  return row ? { eventId: row.EventID, turn: idTurn(row.EventID) } : undefined;
}

/**
 * The newest event at or before a bound where two sections both succeeded, such as victory
 * progress with the summaries that decide its visibility, so they fall back together.
 */
export async function selectSectionPair(
  db: Kysely<KnowledgeDatabase>, first: [string, number], second: [string, number], asOf: number
): Promise<SelectedSection | undefined> {
  if (asOf < 0) return undefined;
  const row = await db.selectFrom('CheckpointSections as first')
    .innerJoin('CheckpointSections as second', join => join
      .onRef('second.EventID', '=', 'first.EventID')
      .on('second.Section', '=', second[0])
      .on('second.Subject', '=', second[1]))
    .select('first.EventID as EventID')
    .where('first.Section', '=', first[0]).where('first.Subject', '=', first[1]).where('first.EventID', '<=', asOf)
    .orderBy('first.EventID', 'desc').limit(1).executeTakeFirst();
  return row ? { eventId: row.EventID, turn: idTurn(row.EventID) } : undefined;
}

/** The completion record of one turn end, if it was recorded. */
export async function readCheckpointRecord(db: Kysely<KnowledgeDatabase>, eventId: number) {
  return db.selectFrom('TurnCheckpoints').selectAll().where('EventID', '=', eventId).executeTakeFirst();
}

/** Tables whose rows name the checkpoint that recorded them. */
export type CheckpointTable = typeof checkpointTables[number];

/**
 * Rows one checkpoint recorded in a table, in insertion order, optionally narrowed to one column
 * value such as a player. Callers apply each row's recorded access. A key recorded twice under
 * the same checkpoint keeps its newest row.
 */
export async function readCheckpointRows<T extends CheckpointTable>(
  db: Kysely<KnowledgeDatabase>, table: T, eventId: number, where?: { column: string; value: number }
): Promise<Selectable<KnowledgeDatabase[T]>[]> {
  let query = (db.selectFrom(table).selectAll() as any).where('CheckpointEventID', '=', eventId);
  if (where) query = query.where(where.column, '=', where.value);
  const rows = await query.orderBy('ID').execute() as any[];
  if (rows.length === 0 || !('Key' in rows[0])) return rows;
  const newest = new Map<number, any>();
  for (const row of rows) newest.set(row.Key, row);
  return [...newest.values()].sort((a, b) => a.ID - b.ID);
}

/**
 * The public identities MCP recorded for the game's players, without asking the game. The store
 * records them when it opens and again when intake meets a player it has no identity for.
 */
export async function readStoredIdentities(db: Kysely<KnowledgeDatabase>, asOf?: number): Promise<Selectable<PlayerInformation>[]> {
  let query = db.selectFrom('PlayerInformations').selectAll();
  if (asOf !== undefined) query = query.where('ReportFromEventID', '<=', asOf);
  const rows = await query.orderBy('Key').execute();
  return rows.map(row => stripPublicKnowledgeMetadata(row as any) as Selectable<PlayerInformation>);
}
