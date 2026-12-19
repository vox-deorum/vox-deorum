import type Database from 'better-sqlite3';
import { child, ident, value, type Element } from './xml.js';

/** Convert the engine's legacy art XML structures to their gameplay table rows. */
export function loadArt(db: Database.Database, roots: Element[]): void {
  const templates = new Map(roots.filter(root => root.name === 'UnitMemberTemplates')
    .flatMap(root => root.children.map(item => [value(item, 'Type'), child(item, 'Combat')!] as const)));

  /** Insert only fields represented in the engine schema, including single-precision art values. */
  function insert(table: string, row: Record<string, string | number | undefined>): void {
    const info = db.pragma(`table_info(${ident(table)})`) as { name: string; type: string }[];
    const names = info.map(column => column.name);
    const values = info.map(({ name, type }) => {
      const val = row[name];
      if (table === 'ArtDefine_Landmarks' && ['Model', 'Tech'].includes(name) && !val) return null;
      if (val === undefined) return type === 'TEXT' ? '' : null;
      if (type === 'FLOAT') return Math.fround(parseFloat(String(val)));
      if (type === 'INTEGER' || type === 'INT') return /^true$/i.test(String(val)) ? 1 : /^false$/i.test(String(val)) ? 0 : parseInt(String(val), 10);
      return val;
    });
    db.prepare(`INSERT OR REPLACE INTO ${ident(table)} (${names.map(ident).join(',')}) VALUES (${names.map(() => '?').join(',')})`).run(...values);
  }

  /** Map prefixed legacy numeric fields to column names. */
  function artFields(node: Element): Record<string, string> {
    // The legacy reader takes the first occurrence of each child, even when
    // the same field occurs twice (as in the siege tower's MoveRadius).
    const fields = { ...node.attributes, ...Object.fromEntries([...node.children].reverse().map(item => [item.name, item.text])) };
    return Object.fromEntries(Object.entries(fields).map(([name, val]) =>
      [/^[fbi][A-Z]/.test(name) ? name.slice(1) : name, val]));
  }

  /** Expand a combat template before applying the unit's overrides. */
  function combat(node: Element): { row: Record<string, string>; weapons: Record<string, string>[][] } {
    const parent = templates.get(value(node, 'Defaults'));
    const inherited = parent ? combat(parent) : { row: {}, weapons: [] };
    const row = { ...inherited.row, ...artFields(node) };
    for (const name of ['EnableActions', 'DisableActions']) {
      row[name] = [inherited.row[name], value(node, name)].filter(Boolean).join(' ');
    }
    const weapons = inherited.weapons.map(entries => [...entries]);
    node.children.filter(item => item.name === 'Weapon').forEach((weapon, index) => {
      const nested = weapon.children.filter(item => item.name === 'Weapon');
      const entries = weapons[index] ?? [];
      (nested.length ? nested : [weapon]).forEach((entry, subIndex) => {
        entries[subIndex] = { ...entries[subIndex], ...artFields(entry) };
      });
      weapons[index] = entries;
    });
    return { row, weapons };
  }

  for (const root of roots) {
    if (root.name === 'UnitArtInfos') {
      for (const item of root.children) {
        const data = artFields(item);
        insert('ArtDefine_UnitInfos', data);
        db.prepare('DELETE FROM ArtDefine_UnitInfoMemberInfos WHERE UnitInfoType = ?').run(data.Type);
        for (const member of item.children.filter(node => node.name === 'UnitMemberArt')) {
          insert('ArtDefine_UnitInfoMemberInfos', {
            UnitInfoType: data.Type, UnitMemberInfoType: value(member, 'MemberType'), NumMembers: value(member, 'MemberCount')
          });
        }
      }
    } else if (root.name === 'UnitMemberArtInfos') {
      for (const item of root.children) {
        const data = artFields(item);
        insert('ArtDefine_UnitMemberInfos', { ...data, Model: data.Granny });
        const node = child(item, 'Combat');
        if (node) {
          const { row, weapons } = combat(node);
          insert('ArtDefine_UnitMemberCombats', { ...row, UnitMemberType: data.Type });
          weapons.forEach((entries, index) => {
            entries.forEach((entry, subIndex) => {
              insert('ArtDefine_UnitMemberCombatWeapons', { ...entry, UnitMemberType: data.Type, Index: index, SubIndex: subIndex });
            });
          });
        }
      }
    } else if (root.name === 'LandmarkTypes') {
      for (const group of root.children) {
        for (const item of group.children) {
          insert('ArtDefine_LandmarkTypes', { Type: item.text, LandmarkType: group.name.replace(/Types$/, ''), FriendlyName: item.attributes.friendly });
        }
      }
    } else if (root.name === 'LandmarkArtInfos') {
      for (const item of root.children) {
        const data = artFields(item);
        // The optional technology column is NULL rather than an empty art tag.
        insert('ArtDefine_Landmarks', { Era: 'Any', State: 'Any', Scale: 1, TerrainContour: 0, ...data, Model: data.FXSXML });
      }
    } else if (/^SV\w+ArtInfos$/.test(root.name)) {
      for (const item of root.children) {
        const type = value(item, 'Type');
        const tile = type.startsWith('ART_DEF_TERRAIN_') ? 'Terrain' : root.name.slice(2, -8);
        insert('ArtDefine_StrategicView', { StrategicViewType: type, TileType: tile, Asset: value(item, 'Asset') });
      }
    } else if (root.name !== 'UnitMemberTemplates') {
      throw new Error(`Unsupported art XML root ${root.name}`);
    }
  }
}
