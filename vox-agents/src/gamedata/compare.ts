import Database from 'better-sqlite3';
import { win32 } from 'node:path';
import { ident } from './xml.js';

export interface TableDifference {
  table: string;
  reason: string;
  accepted: boolean;
}

const mapTables = ['MapScripts', 'MapScriptOptions', 'MapScriptOptionPossibleValues', 'MapScriptRequiredDLC'];

/** Encode a SQLite value without losing large integers, NULLs or binary values. */
function cell(value: unknown): unknown {
  if (typeof value === 'bigint') return ['number', value.toString()];
  if (typeof value === 'number') return ['number', value.toString()];
  if (Buffer.isBuffer(value)) return ['blob', value.toString('base64')];
  return value;
}

/** Compare the columns and row multisets, disregarding column and row order. */
export function compareDatabases(actual: string, desktop: string, kind: 'core' | 'gameplay' | 'localization'): TableDifference[] {
  const a = new Database(actual, { readonly: true, fileMustExist: true });
  const b = new Database(desktop, { readonly: true, fileMustExist: true });
  try {
    /** List the database's tables and views. */
    const tables = (db: Database.Database) => db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table','view') ORDER BY name").pluck().all() as string[];
    /** List a table's column names in canonical order. */
    const columns = (db: Database.Database, table: string) =>
      (db.pragma(`table_info(${ident(table)})`) as { name: string }[]).map(item => item.name).sort();
    const at = tables(a), bt = tables(b);
    const differences: TableDifference[] = [];
    for (const table of [...new Set([...at, ...bt])].sort()) {
      // SQLite versions produce different planner estimates and samples even
      // when all the underlying data agrees. Keep sqlite_sequence in the check.
      const statistics = table === 'sqlite_stat1' || table === 'sqlite_stat4';
      const accepted = statistics || (kind === 'localization' && table === 'ScannedFiles');
      if (!at.includes(table) || !bt.includes(table)) {
        differences.push({ table, reason: at.includes(table) ? 'missing on desktop' : 'missing in build', accepted: statistics });
        continue;
      }
      const ac = columns(a, table), bc = columns(b, table);
      if (JSON.stringify(ac) !== JSON.stringify(bc)) {
        differences.push({ table, reason: 'different columns', accepted: statistics });
        continue;
      }
      const query = `SELECT ${ac.map(ident).join(',')} FROM ${ident(table)}`;
      const multiset = new Map<string, number>();
      let ignored = 0;
      /** Count row differences, omitting only desktop's absolute mod map paths. */
      function count(db: Database.Database, change: number) {
        for (const row of db.prepare(query).safeIntegers().raw().iterate() as Iterable<unknown[]>) {
          const filename = String(row[ac.indexOf('FileName')]);
          if (kind === 'gameplay' && change === -1 && mapTables.includes(table) &&
              win32.isAbsolute(filename) && /[\\/]MODS[\\/]/i.test(filename)) {
            ignored++;
            continue;
          }
          const key = JSON.stringify(row.map(cell));
          const next = (multiset.get(key) ?? 0) + change;
          if (next) multiset.set(key, next);
          else multiset.delete(key);
        }
      }
      count(a, 1);
      count(b, -1);
      if (ignored) differences.push({ table, reason: `${ignored} desktop mod-map rows`, accepted: true });
      if (multiset.size) {
        const counts = [...multiset.values()];
        differences.push({ table, reason: `${counts.reduce((sum, n) => sum + Math.max(n, 0), 0)} build-only rows, ${counts.reduce((sum, n) => sum + Math.max(-n, 0), 0)} desktop-only rows`, accepted });
      }
    }
    return differences;
  } finally {
    a.close();
    b.close();
  }
}
