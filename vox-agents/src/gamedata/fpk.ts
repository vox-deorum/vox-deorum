import { closeSync, openSync, readSync } from 'node:fs';

export interface PackedMember {
  name: string;
  offset: number;
  length: number;
}

/** Read an uncompressed member of a Firaxis package without reading the models and textures. */
export function readPackedMember(path: string, member: PackedMember): Buffer {
  const fd = openSync(path, 'r');
  try {
    const bytes = Buffer.alloc(member.length);
    if (readSync(fd, bytes, 0, bytes.length, member.offset) !== bytes.length)
      throw new Error(`Truncated package member ${member.name} in ${path}`);
    return bytes;
  } finally { closeSync(fd); }
}

/** Read the version-six FPK directory used by the game's Resource/Common archives. */
export function packedMembers(path: string): PackedMember[] {
  const fd = openSync(path, 'r');
  try {
    let position = 0;
    /** Read the next field of the directory. */
    function read(length: number): Buffer {
      const bytes = Buffer.alloc(length);
      if (readSync(fd, bytes, 0, length, position) !== length)
        throw new Error(`Truncated package directory in ${path}`);
      position += length;
      return bytes;
    }
    /** Read a little-endian directory integer. */
    const integer = () => read(4).readUInt32LE();
    if (integer() !== 6 || read(6).toString('ascii') !== 'FPK_\0\0')
      throw new Error(`Unsupported game resource package ${path}`);
    const count = integer();
    const members: PackedMember[] = [];
    for (let i = 0; i < count; i++) {
      const nameLength = integer();
      const name = read(nameLength).toString('utf8');
      // The filename is padded to four bytes, followed by eight bytes of metadata.
      position += (4 - nameLength % 4) % 4 + 8;
      const length = integer(), offset = integer();
      if (/\.xml$/i.test(name)) members.push({ name, length, offset });
    }
    return members;
  } finally { closeSync(fd); }
}
