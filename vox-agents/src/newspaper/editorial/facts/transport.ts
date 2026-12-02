/** Compact transport between the fact builders and the bounded QuickJS heap. */
import type { NewspaperSourceReference } from '../../../../../mcp-server/dist/newspaper/contracts/evidence.js';
import type { DatedFact, FactSubject, NewspaperFactModel } from './index.js';
import type { FactField, FactObject, FactValue } from './model.js';

const noSources = -1;
const minSharedStringLength = 24;
type PackedField = [value: unknown, sources?: number, shared?: true];
type PackedRecord = Record<string, PackedField | number>;
type PackedFields = [sources: number, fields: PackedRecord];

interface PackedSubject {
  readonly c?: number;
  readonly history: readonly { turn: number; segment?: number; f?: number; s?: number }[];
}

interface PackedDatedFact<Id> {
  readonly id: Id;
  readonly turn: number;
  readonly f: number;
  readonly s: number;
  readonly hasDeal?: true;
}

interface FactIndex extends Omit<NewspaperFactModel, 'game' | 'cities' | 'players' | 'events' | 'pairs' | 'incidents'> {
  readonly g: number;
  readonly cities: Readonly<Record<number, PackedSubject>>;
  readonly players: Readonly<Record<number, PackedSubject>>;
  readonly pairs: Readonly<Record<string, PackedSubject>>;
  readonly events: readonly PackedDatedFact<number>[];
  readonly incidents: readonly PackedDatedFact<string>[];
  readonly sources: readonly NewspaperSourceReference[];
  readonly sourceLists: readonly (readonly number[])[];
}

export interface PackedNewspaperFacts {
  readonly index: string;
  readonly pieces: readonly string[];
}

/** Keep JSON in one-byte guest strings, with surrogate pairs escaped as separate units. */
export function stringifySandboxInput(data: unknown): string {
  const json = JSON.stringify(data, (key, value: unknown) => {
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new TypeError(`Nonfinite number in editorial expression input at "${key}".`);
    return value;
  });
  return json.replace(/[^\x00-\x7f]/g, character =>
    '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
}

/** Preserve row identity, ordering and dates while storing recurring references once per check. */
export function packNewspaperFacts(model: NewspaperFactModel): PackedNewspaperFacts {
  const pieces: string[] = [];
  const sources: NewspaperSourceReference[] = [];
  const sourceIds = new Map<string, number>();
  const sourceLists: number[][] = [];
  const listIds = new Map<string, number>();
  const packedLists = new WeakMap<readonly NewspaperSourceReference[], number>();

  /** Share ordered lists as well as their individual source references. */
  function packSources(rows: readonly NewspaperSourceReference[]): number {
    const cached = packedLists.get(rows);
    if (cached !== undefined) return cached;
    const ids = rows.map(row => {
      const key = `${row.table}/${row.id}/${row.turn}/${row.createdAt}`;
      const id = sourceIds.get(key);
      if (id !== undefined) return id;
      const next = sources.length;
      sources.push({ ...row });
      sourceIds.set(key, next);
      return next;
    });
    const key = ids.join('/');
    let index = listIds.get(key);
    if (index === undefined) {
      index = sourceLists.length;
      sourceLists.push(ids);
      listIds.set(key, index);
    }
    packedLists.set(rows, index);
    return index;
  }

  /** Encode a field's citation only when it differs from the surrounding default. */
  function packField(field: FactField, inherited: number, sources = fieldSources(field)): PackedField {
    const value = packValue(field.value, sources);
    return sources === inherited ? [value] : [value, sources];
  }

  /** Get a citation list ID and reject field metadata the codec cannot preserve. */
  function fieldSources(field: FactField): number {
    for (const key of Reflect.ownKeys(field))
      if (key !== 'value' && key !== 'sources') throw new TypeError(`Unsupported newspaper fact field key: ${String(key)}`);
    return field.sources ? packSources(field.sources) : noSources;
  }

  /** Pass citations down through nested fields, leaving references and elapsed values intact. */
  function packValue(value: FactValue, inherited: number): unknown {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => packValue(item, inherited));
    const object = value as FactObject | Extract<FactValue, { $kind: string }>;
    switch (object.$kind) {
      case 'reference':
      case 'elapsed':
        return object;
      case 'window':
        return { ...object, entries: object.entries.map(({ turn, field }) => [turn, packField(field, inherited)]) };
      case 'anchoredPair':
        return { ...object, fields: packRecord(object.fields, inherited) };
      default:
        return packRecord(object as FactObject, inherited);
    }
  }

  /** Encode the ordered fields of a nested record with their inherited default. */
  function packRecord(fields: FactObject, inherited: number) {
    return Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, packField(field, inherited)]));
  }

  /** Use the most common citation list as the row default, including no citation. */
  function packFields(fields: FactObject): PackedFields {
    const entries = Object.entries(fields).map(([key, field]) => [key, field, fieldSources(field)] as const);
    const counts = new Map<number, number>();
    let common = noSources, best = 0;
    for (const [, , id] of entries) {
      const count = (counts.get(id) ?? 0) + 1;
      counts.set(id, count);
      if (count > best) { common = id; best = count; }
    }
    const packed = Object.fromEntries(entries.map(([key, field, id]) => [key, packField(field, common, id)]));
    return [common, packed];
  }

  /** Give each independently parsed row or shared value a private address. */
  function store(value: unknown): number {
    return pieces.push(stringifySandboxInput(value)) - 1;
  }

  /** Pack a timeline without dropping gaps or changing its dated subject keys. */
  function packSubjects(subjects: Readonly<Record<string, FactSubject>>): Record<string, PackedSubject> {
    return Object.fromEntries(Object.entries(subjects).map(([id, { current, history }]) => {
      const rows = [...history.map(({ fields }) => fields), current].map(fields => fields && packFields(fields));
      type Run = { fields: PackedRecord; field: PackedField; text: string; shared?: number };
      let previous = new Map<string, Run>();
      for (const row of rows) {
        const next = new Map<string, Run>();
        if (row) for (const [key, field] of Object.entries(row[1])) {
          if (typeof field === 'number') continue;
          const [value] = field;
          if (!(value !== null && typeof value === 'object') &&
              !(typeof value === 'string' && value.length >= minSharedStringLength)) continue;
          const text = stringifySandboxInput(value);
          const prior = previous.get(key);
          const run: Run = { fields: row[1], field, text };
          if (prior?.text === text) {
            if (prior.shared === undefined) {
              prior.shared = pieces.push(text) - 1;
              prior.fields[key] = sharedField(prior.field, prior.shared);
            }
            run.shared = prior.shared;
            run.fields[key] = sharedField(field, run.shared);
          }
          next.set(key, run);
        }
        previous = next;
      }
      const latest = rows.at(-1);
      return [id, {
        c: latest && store(latest),
        history: history.map(({ turn, segment, sources }, index) => ({
          turn, segment, f: rows[index] && store(rows[index]), s: sources && packSources(sources),
        })),
      }];
    }));
  }

  /** Keep the current row's citation when reusing another row's value. */
  function sharedField([, sources]: PackedField, id: number): number | PackedField {
    return sources === undefined ? id : [id, sources, true];
  }

  /** Pack dated event and incident rows using the same lazy record format. */
  function packDated<Id extends string | number>(
    items: readonly DatedFact<Id>[], events = false,
  ): PackedDatedFact<Id>[] {
    return items.map(({ id, turn, fields, sources }) => ({
      id, turn, f: store(packFields(fields)), s: packSources(sources),
      hasDeal: events && fields.deal?.value ? true : undefined,
    }));
  }

  const index: FactIndex = {
    turn: model.turn, previous: model.previous, earliestWindowTurn: model.earliestWindowTurn,
    earliestSnapshotTurn: model.earliestSnapshotTurn,
    longTurns: model.longTurns, receiverId: model.receiverId,
    g: store(packFields(model.game)),
    press: model.press,
    subjects: model.subjects,
    cities: packSubjects(model.cities),
    players: packSubjects(model.players),
    pairs: packSubjects(model.pairs),
    events: packDated(model.events, true),
    incidents: packDated(model.incidents),
    sources, sourceLists,
  };
  return { index: stringifySandboxInput(index), pieces };
}

/** Trusted guest code. The returned facades remain private to one check's fact runtime. */
export const unpackFactSource = `
function unpackFacts(wire, readPiece) {
  const lists = wire.sourceLists.map(list => list.map(id => wire.sources[id]));
  const records = new Map();
  const sharedValues = new Map();
  const cacheLimit = 256;

  // Keep recently loaded values packed so that each row can restore its own citations.
  function readShared(id) {
    const cached = sharedValues.get(id);
    if (cached !== undefined) return cached;
    const value = JSON.parse(readPiece(id));
    if (sharedValues.size >= cacheLimit) sharedValues.delete(sharedValues.keys().next().value);
    sharedValues.set(id, value);
    return value;
  }

  // Restore the exact sources of each field, including exceptions with no citation.
  function unpackField([value, sources], inherited) {
    const id = sources ?? inherited;
    const field = { value: unpackValue(value, id) };
    if (id !== -1) field.sources = lists[id];
    return field;
  }

  // Restore nested records and the field wrappers in dated windows and anchored pairs.
  function unpackValue(value, inherited) {
    if (value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(item => unpackValue(item, inherited));
    switch (value.$kind) {
      case 'reference':
      case 'elapsed':
        return value;
      case 'window':
        return { ...value, entries: value.entries.map(([turn, field]) => ({ turn, field: unpackField(field, inherited) })) };
      case 'anchoredPair':
        return { ...value, fields: unpackRecord(value.fields, inherited) };
      default:
        return unpackRecord(value, inherited);
    }
  }

  // Keep recorded names in their original order, including any field named sources.
  function unpackRecord(fields, inherited) {
    return Object.fromEntries(Object.keys(fields).map(key => [key, unpackField(fields[key], inherited)]));
  }

  // Keep hot rows for repeated snapshot and rank lookups without inflating the entire archive.
  function unpackFields(key) {
    if (key === undefined) return undefined;
    const cached = records.get(key);
    if (cached !== undefined) return cached;
    const [common, packed] = JSON.parse(readPiece(key));
    const fields = Object.fromEntries(Object.keys(packed).map(name => {
      const field = packed[name];
      // Expand shared values with this row's citations.
      const expanded = typeof field === 'number' ? [readShared(field)] :
        field[2] ? [readShared(field[0]), field[1]] : field;
      return [name, unpackField(expanded, common)];
    }));
    if (records.size >= cacheLimit) records.delete(records.keys().next().value);
    records.set(key, fields);
    return fields;
  }

  const row = {
    get fields() { return unpackFields(this.f); },
    get sources() { return lists[this.s]; },
  };
  const subject = {
    get current() { return unpackFields(this.c); },
  };

  // Give dated rows shared lazy getters without changing the parsed wire.
  function unpackRow(item) {
    return Object.assign(Object.create(row), item);
  }
  // Keep every timeline date and gap available for dynamic reads.
  function unpackSubjects(subjects) {
    return Object.fromEntries(Object.entries(subjects).map(([id, item]) =>
      [id, Object.assign(Object.create(subject), { c: item.c, history: item.history.map(unpackRow) })]));
  }
  return {
    turn: wire.turn, previous: wire.previous, earliestWindowTurn: wire.earliestWindowTurn,
    earliestSnapshotTurn: wire.earliestSnapshotTurn,
    longTurns: wire.longTurns, receiverId: wire.receiverId,
    get game() { return unpackFields(wire.g); },
    press: wire.press,
    subjects: wire.subjects,
    cities: unpackSubjects(wire.cities),
    players: unpackSubjects(wire.players),
    pairs: unpackSubjects(wire.pairs),
    events: wire.events.map(unpackRow),
    incidents: wire.incidents.map(unpackRow),
  };
}
`;
