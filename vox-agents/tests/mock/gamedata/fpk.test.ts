import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { packedMembers, readPackedMember } from '../../../src/gamedata/fpk.js';

/** Encode the game archive's little-endian directory integers. */
function integer(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}

it('reads only the XML members of a game resource archive', () => {
  const root = mkdtempSync(join(tmpdir(), 'gamedata-fpk-'));
  try {
    const path = join(root, 'Fixture.fpk');
    const content = Buffer.from('<LandmarkTypes/>');
    const name = Buffer.from('landmark.xml');
    const model = Buffer.from('model.gr2');
    // Directory entries include padded names, timestamps, file lengths and data offsets.
    const entry = (name: Buffer, data: Buffer, offset: number) => Buffer.concat([
      integer(name.length), name, Buffer.alloc((4 - name.length % 4) % 4 + 8, 0),
      integer(data.length), integer(offset),
    ]);
    const modelBytes = Buffer.from('unused model');
    const dataStart = 14 + entry(name, content, 0).length + entry(model, modelBytes, 0).length;
    writeFileSync(path, Buffer.concat([
      integer(6), Buffer.from('FPK_\0\0'), integer(2),
      entry(name, content, dataStart), entry(model, modelBytes, dataStart + content.length),
      content, modelBytes,
    ]));
    const members = packedMembers(path);
    expect(members.map(member => member.name)).toEqual(['landmark.xml']);
    expect(readPackedMember(path, members[0])).toEqual(content);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
