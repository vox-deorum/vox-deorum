import Database from 'better-sqlite3';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

/** The ordered XML shape, independent of the parser's internal representation. */
export interface Element {
  name: string;
  attributes: Record<string, string>;
  children: Element[];
  text: string;
}

type OrderedNode = { [key: string]: OrderedNode[] | string | Record<string, string> };
const parser = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '',
  parseTagValue: false, parseAttributeValue: false, trimValues: false,
});

/** Parse an XML document while keeping duplicate and interleaved operations in order. */
export function readXml(source: string): Element {
  const valid = XMLValidator.validate(source);
  if (valid !== true) throw new Error(valid.err.msg);
  /** Convert the ordered parser nodes to elements. */
  function elements(nodes: OrderedNode[]): Element[] {
    return nodes.flatMap(node => {
      const name = Object.keys(node).find(key => ![':@', '#text'].includes(key) && !key.startsWith('?'));
      if (!name) return [];
      const content = node[name] as OrderedNode[];
      return [{
        name, attributes: Object.fromEntries(Object.entries((node[':@'] || {}) as Record<string, string>)
          .map(([key, val]) => [key, val.replaceAll('\f', '\r')])),
        children: elements(content),
        text: content.map(item => item['#text'] ?? '').join('').replaceAll('\f', '\r').replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ''),
      }];
    });
  }
  // The desktop reader preserves carriage returns in text. Protect them with an
  // otherwise invalid XML whitespace character while the parser normalizes lines.
  const roots = elements(parser.parse(source.replaceAll('\r', '\f')));
  if (roots.length !== 1) throw new Error('Expected one XML document element');
  return roots[0];
}

/** Find the direct child of an element. */
export function child(node: Element, name: string): Element | undefined {
  return node.children.find(item => item.name === name);
}

/** Read a child's text. */
export function value(node: Element, name: string): string {
  return child(node, name)?.text ?? '';
}

/** Collect descendants of a manifest in document order. */
export function descendants(node: Element, name: string): Element[] {
  return node.children.flatMap(item => item.name === name ? [item] : descendants(item, name));
}

/** Quote SQLite identifiers from the data files. */
export function ident(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"';
}

/** Read a row's attributes and child values. */
export function fields(node: Element): Record<string, string> {
  return { ...node.attributes, ...Object.fromEntries(node.children.map(item => [item.name, item.text])) };
}

/** Match the XML database reader's conversion of boolean values. */
function scalar(text: string, type?: string, defaultValue = false): string | number | null {
  if (text === '' || /^null$/i.test(text)) return null;
  // The XML loader recognizes booleans in numeric row fields, but a column
  // declared as `bool` retains its literal default (e.g. Notifications.Urgent).
  if (type && (defaultValue ? /^boolean$/i : /^(bool(ean)?|int(eger)?)$/i).test(type)) {
    if (/^true$/i.test(text)) return 1;
    if (/^false$/i.test(text)) return 0;
  }
  return text;
}

/** Remove orphan rows referring to a named parent column, as requested by core XML. */
function deleteMissingReferences(db: Database.Database, parent: string, column: string): void {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all() as string[];
  for (const table of tables) {
    const references = db.pragma(`foreign_key_list(${ident(table)})`) as { table: string; from: string; to: string }[];
    for (const reference of references) {
      if (reference.table !== parent || reference.to !== column) continue;
      const field = ident(reference.from);
      db.exec(`DELETE FROM ${ident(table)} WHERE ${field} IS NOT NULL AND ${field} NOT IN (SELECT ${ident(column)} FROM ${ident(parent)})`);
    }
  }
}

/** Create a table described by Civ V XML column definitions. */
function defineTable(db: Database.Database, node: Element): void {
  const columns = node.children.filter(item => item.name === 'Column');
  const primary = columns.filter(item => item.attributes.primarykey === 'true');
  const definitions = columns.map(({ attributes: a }) => {
    const parts = [ident(a.name), a.type];
    if (a.primarykey === 'true' && primary.length === 1) parts.push('PRIMARY KEY');
    if (a.autoincrement === 'true') parts.push('AUTOINCREMENT');
    if (a.notnull === 'true') parts.push('NOT NULL');
    if (a.unique === 'true') parts.push('UNIQUE');
    if (a.default !== undefined) {
      const v = scalar(a.default, a.type, true);
      parts.push('DEFAULT', v === null || typeof v === 'number' || /^null$/i.test(v) ? String(v) : "'" + v.replaceAll("'", "''") + "'");
    }
    if (a.reference) parts.push('REFERENCES', a.reference);
    return parts.join(' ');
  });
  if (primary.length > 1) definitions.push('PRIMARY KEY (' + primary.map(item => ident(item.attributes.name)).join(', ') + ')');
  db.exec(`CREATE TABLE ${ident(node.attributes.name)} (${definitions.join(', ')})`);
}

/** Apply GameData operations in document order, including interleaved updates and deletes. */
export function applyXml(db: Database.Database, root: Element, packageId?: string): void {
  if (root.name !== 'GameData') throw new Error(`Unsupported XML root ${root.name}`);
  for (const table of root.children) {
    if (table.name === 'Table') {
      defineTable(db, table);
      continue;
    }
    if (table.name === 'Index') {
      const columns = table.children.map(column => ident(column.attributes.name));
      db.exec(`CREATE ${table.attributes.unique === 'true' ? 'UNIQUE ' : ''}INDEX ${ident(table.attributes.name)} ON ${ident(table.attributes.table)} (${columns.join(', ')})`);
      continue;
    }
    if (table.name === 'DeleteMissingReferences') {
      deleteMissingReferences(db, table.attributes.table, table.attributes.column);
      continue;
    }
    const name = ident(table.name);
    const info = db.prepare(`PRAGMA table_info(${name})`).all() as { name: string; type: string; pk: number }[];
    const types = new Map(info.map(column => [column.name.toLowerCase(), column.type]));
    const statements = new Map<string, Database.Statement>();
    /** Execute a statement sharing preparations across rows of the same shape. */
    const run = (sql: string, params: unknown[]) => {
      let statement = statements.get(sql);
      if (!statement) {
        statement = db.prepare(sql);
        statements.set(sql, statement);
      }
      statement.run(...params);
    };
    /** Convert the fields using the destination column types. */
    const params = (data: Record<string, string>) => Object.entries(data).map(([key, val]) => scalar(val, types.get(key.toLowerCase())));
    /** Construct an equality predicate for all Where attributes or child elements. */
    const where = (data: Record<string, string>) => Object.keys(data).length
      ? ' WHERE ' + Object.keys(data).map(key => ident(key) + ' = ?').join(' AND ') : '';
    for (const op of table.children) {
      if (op.name === 'Row' || op.name === 'Replace' || op.name === 'InsertOrAbort') {
        const data = fields(op);
        // DLC civilizations and leaders carry the GUID of their originating package.
        if (packageId && ['Civilizations', 'Leaders'].includes(table.name) && data.PackageID === undefined)
          data.PackageID = packageId;
        const keys = Object.keys(data);
        const command = op.name === 'Replace' ? 'INSERT OR REPLACE' : 'INSERT';
        try {
          run(keys.length ? `${command} INTO ${name} (${keys.map(ident).join(',')}) VALUES (${keys.map(() => '?').join(',')})`
            : `${command} INTO ${name} DEFAULT VALUES`, params(data));
        } catch (error) {
          // InsertOrAbort skips a conflicting row without advancing AUTOINCREMENT,
          // unlike INSERT OR IGNORE.
          if (op.name !== 'InsertOrAbort' || !(error instanceof Database.SqliteError) || !error.code.startsWith('SQLITE_CONSTRAINT')) throw error;
        }
      } else if (op.name === 'Update') {
        const set = child(op, 'Set');
        if (!set) throw new Error(`Update without Set in ${table.name}`);
        const filter = child(op, 'Where');
        const data = fields(set), predicate = filter ? fields(filter) : {};
        run(`UPDATE ${name} SET ${Object.keys(data).map(key => ident(key) + ' = ?').join(',')}${where(predicate)}`,
          [...params(data), ...params(predicate)]);
      } else if (op.name === 'Delete') {
        const filter = child(op, 'Where');
        const predicate = fields(filter ?? op);
        run(`DELETE FROM ${name}${where(predicate)}`, params(predicate));
      } else {
        throw new Error(`Unsupported XML operation ${op.name} in ${table.name}`);
      }
    }
  }
}
