import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { packedMembers, readPackedMember } from '../../../src/gamedata/fpk.js';

/** Encode an unsigned little-endian directory integer. */
function integer(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

interface ArchiveMember {
  name: string;
  data: Buffer;
}

/** Build a version-six archive from the documented header, padded directory entries and payloads. */
function archive(members: ArchiveMember[]) {
  const header = Buffer.concat([integer(6), Buffer.from('FPK_\0\0'), integer(members.length)]);
  /** Encoded directory entry size: name length, name, padding and four integers. */
  const entrySize = (name: string) =>
    4 + Buffer.byteLength(name) + (4 - Buffer.byteLength(name) % 4) % 4 + 16;
  let offset = header.length + members.reduce((sum, member) => sum + entrySize(member.name), 0);
  const entries = members.map(member => {
    const entry = { name: member.name, length: member.data.length, offset };
    offset += member.data.length;
    return entry;
  });
  const directory = entries.map(entry => {
    const name = Buffer.from(entry.name);
    const padding = Buffer.alloc((4 - name.length % 4) % 4, 0x7f);
    // The eight metadata bytes hold a file time and a reserved word.
    return Buffer.concat([
      integer(name.length), name, padding, integer(1274827636), integer(0),
      integer(entry.length), integer(entry.offset),
    ]);
  });
  return { bytes: Buffer.concat([header, ...directory, ...members.map(member => member.data)]), entries };
}

const content = {
  landmark: Buffer.from('<LandmarkTypes/>'),
  model: Buffer.from('unused model'),
  settings: Buffer.from('<Settings/>'),
  short: Buffer.from('<a/>'),
  texture: Buffer.from('unused texture'),
};
const fixture = archive([
  { name: 'landmark.xml', data: content.landmark },
  { name: 'models.gr2', data: content.model },
  { name: 'Settings.XML', data: content.settings },
  { name: 'a.xml', data: content.short },
  { name: 'texture.dds', data: content.texture },
]);
const single = archive([{ name: 'short.xml', data: content.short }]);
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'gamedata-fpk-'));
  writeFileSync(join(root, 'valid.fpk'), fixture.bytes);
  writeFileSync(join(root, 'version.fpk'), Buffer.concat([integer(5), Buffer.from('FPK_\0\0'), integer(0)]));
  writeFileSync(join(root, 'magic.fpk'), Buffer.concat([integer(6), Buffer.from('FPKX\0\0'), integer(0)]));
  writeFileSync(join(root, 'short-header.fpk'), Buffer.concat([integer(6), Buffer.from('FPK_')]));
  writeFileSync(join(root, 'short-entry.fpk'), Buffer.concat([
    integer(6), Buffer.from('FPK_\0\0'), integer(1), integer(4), Buffer.from('ab'),
  ]));
  writeFileSync(join(root, 'short-member.fpk'), single.bytes.subarray(0, single.bytes.length - 2));
});

afterAll(() => { rmSync(root, { recursive: true, force: true }); });

it('lists only XML members and reads their bytes', () => {
  const path = join(root, 'valid.fpk');
  const expected = fixture.entries.filter(entry => ['landmark.xml', 'Settings.XML', 'a.xml'].includes(entry.name));
  const members = packedMembers(path);
  expect(members).toEqual(expected);
  expect(members.map(member => readPackedMember(path, member))).toEqual([
    content.landmark, content.settings, content.short,
  ]);
});

it('rejects packages with an unsupported version or magic', () => {
  expect(() => packedMembers(join(root, 'version.fpk'))).toThrow();
  expect(() => packedMembers(join(root, 'magic.fpk'))).toThrow();
});

it('rejects a truncated directory', () => {
  expect(() => packedMembers(join(root, 'short-header.fpk'))).toThrow();
  expect(() => packedMembers(join(root, 'short-entry.fpk'))).toThrow();
});

it('rejects a truncated member', () => {
  const path = join(root, 'short-member.fpk');
  expect(() => readPackedMember(path, single.entries[0])).toThrow();
});
