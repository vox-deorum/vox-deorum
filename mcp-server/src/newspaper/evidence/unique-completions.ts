/** Identify debut completions from recorded builds, including turns before the reporting window. */
import { sql, type Kysely } from 'kysely';
import type { KnowledgeDatabase } from '../../knowledge/schema/base.js';
import type { NewspaperEvent } from '../contracts/evidence.js';
import type { NewspaperGameCatalog } from './game-catalog.js';

const kinds = {
  CityTrained: { owner: 'PlayerID', unique: 'UniqueUnit', name: 'Unit', rawName: 'UnitType' },
  CityConstructed: { owner: 'OwnerID', unique: 'UniqueBuilding', name: 'Building', rawName: 'BuildingType' },
  BuildFinished: { owner: 'PlayerID', unique: 'UniqueImprovement', name: 'Improvement', rawName: 'ImprovementType' },
} as const;
type Kind = keyof typeof kinds;

/** Narrow a hook to the three kinds with unique completions. */
function isCompletion(type: string): type is Kind {
  return Object.hasOwn(kinds, type);
}

/** Match the newspaper's build and religious recruitment admission rules. */
function purchased(type: Kind, payload: Record<string, unknown>, category?: string): boolean {
  return type === 'CityTrained' ? payload.WithGold === true || payload.WithGold === 1 ||
    ((payload.WithFaith === true || payload.WithFaith === 1) && category !== 'religious') : type === 'CityConstructed' &&
    (payload.IsGoldPurchase === true || payload.IsGoldPurchase === 1 ||
      payload.IsFaithPurchase === true || payload.IsFaithPurchase === 1);
}

/** Mark the first recorded qualifying completion per type, without publishing the history used. */
export async function attachFirstUniqueCompletions(
  db: Kysely<KnowledgeDatabase>, projected: NewspaperEvent[], receiver: number, catalog: NewspaperGameCatalog,
): Promise<void> {
  const candidates = new Map(projected.flatMap(event => {
    if (!isCompletion(event.type)) return [];
    const { owner, unique, name } = kinds[event.type];
    const label = event.values[name];
    return event.values[owner] === receiver && event.values[unique] === true && typeof label === 'string' &&
      !purchased(event.type, event.values, catalog.units[label]?.category)
      ? [[event.source.id, { event, label, type: event.type }] as const] : [];
  }));
  if (!candidates.size) return;

  const types = [...new Set([...candidates.values()].map(({ type }) => type))];
  const cutoff = [...candidates.values()].reduce((end, { event }) => Math.max(end, event.source.turn), 0);
  const rows = await db.selectFrom('GameEvents').select(['ID', 'Turn', 'Type', 'Payload'])
    .where(({ or }) => or([
      ...types.map(type => sql<boolean>`Type = ${type} and json_extract(Payload, ${`$.${kinds[type].owner}`}) = ${receiver}`),
      ...(types.includes('CityTrained') ? [sql<boolean>`Type = 'UnitCreated' and json_extract(Payload, '$.PlayerID') = ${receiver}`] : []),
    ]))
    .where('Turn', '<=', cutoff).orderBy('Turn').orderBy('ID').execute();

  // Training only records a local unit ID. An unambiguous same-turn creation supplies its type.
  const births = new Map<string, unknown>();
  for (const { Turn, Type, Payload } of rows) {
    if (Type !== 'UnitCreated' || typeof Payload.UnitID !== 'number') continue;
    const key = `${Turn}/${Payload.UnitID}`;
    births.set(key, births.has(key) ? undefined : Payload.UnitType);
  }
  const wanted = new Set([...candidates.values()].map(({ event, label }) => `${event.type}/${label}`));
  const seen = new Set<string>();
  for (const { ID, Turn, Type, Payload } of rows) {
    if (!isCompletion(Type)) continue;
    const candidate = candidates.get(ID);
    const label = candidate?.label ?? (Type === 'CityTrained' ? births.get(`${Turn}/${Payload.UnitID}`) : Payload[kinds[Type].rawName]);
    if (typeof label !== 'string' || purchased(Type, Payload, catalog.units[label]?.category)) continue;
    const key = `${Type}/${label}`;
    if (!wanted.has(key) || seen.has(key)) continue;
    seen.add(key);
    if (candidate) candidate.event.values.FirstUniqueCompletion = true;
  }
}
