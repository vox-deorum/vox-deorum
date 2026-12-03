/** Verify the DDS guard that runs before a newspaper bundle can publish textures. */
import { describe, expect, it } from "vitest";
import { crc32, deflateSync } from 'node:zlib';

import { encodeBgraDds, validateDds } from "../../../../src/newspaper/export/dds.js";

/** Pack one PNG chunk, including its checksum. */
function pngChunk(name: string, data: Buffer): Buffer {
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write(name, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  return chunk;
}

/** Build a tiny PNG with a different scanline filter on each row. */
function createPng(colorType: number, scanlines: string[]): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(3);
  header.writeUInt32BE(scanlines.length, 4);
  header[8] = 8;
  header[9] = colorType;
  const compressed = deflateSync(Buffer.from(scanlines.join(''), 'hex'));
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), pngChunk('IHDR', header),
    pngChunk('IDAT', compressed.subarray(0, 5)), pngChunk('IDAT', compressed.subarray(5)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

describe('newspaper PNG to BGRA DDS', () => {
  it.each([
    { colorType: 2, filtered: ['000510f028f005ffe920', '0150ff10aa1123ce74d7', '02781440b51011b01596',
      '039608ea45ddb2f4a5ec', '04c6621b640eb69473a2'], bgra: ['f01005ff05f028ff20e9ffff',
      '10ff50ff3310faff0a84c8ff', '5013c8ff4420afffa09978ff', '1211faffddf519ffaa6c3cff', '2d73c0ff93037dff357611ff'] },
    { colorType: 6, filtered: ['000510f00028f00564ffe920ff', '0150ff1020aa112332ce74d7e9', '0278144080b51011c5b01596d1',
      '039608ea8845ddb20af4a5ec22', '04c6621b18640eb6819473a202'], bgra: ['f010050005f0286420e9ffff',
      '10ff50203310fa520a84c83b', '5013c8a04420af17a099780c', '1211fad8ddf51981aa6c3c68', '2d73c0f093037d0235761104'] },
  ])('should decode all five filters for PNG color type $colorType', async ({ colorType, filtered, bgra }) => {
    const dds = await encodeBgraDds(createPng(colorType, filtered), 3, 5);
    expect(validateDds(dds, 3, 5).format).toBe('B8G8R8A8_UNORM');
    expect(dds.subarray(128)).toEqual(Buffer.from(bgra.join(''), 'hex'));
  });

  it('should reject grayscale PNG and mismatched capture dimensions', async () => {
    await expect(encodeBgraDds(createPng(0, ['001b2c3d']), 3, 1)).rejects.toThrow();
    await expect(encodeBgraDds(createPng(2, ['000510f028f005ffe920']), 6, 1)).rejects.toThrow();
  });
});

/** Build one legacy DDS header and exact BC1 payload for the requested dimensions. */
function createDds(width: number, height: number, fourCc = 0x31545844): Buffer {
  const payloadBytes = Math.ceil(width / 4) * Math.ceil(height / 4) * 8;
  const buffer = Buffer.alloc(128 + payloadBytes);
  buffer.writeUInt32LE(0x20534444, 0);
  buffer.writeUInt32LE(124, 4);
  buffer.writeUInt32LE(0x1 | 0x2 | 0x4 | 0x1000 | 0x80000, 8);
  buffer.writeUInt32LE(height, 12);
  buffer.writeUInt32LE(width, 16);
  buffer.writeUInt32LE(payloadBytes, 20);
  buffer.writeUInt32LE(0, 24);
  buffer.writeUInt32LE(1, 28);
  buffer.writeUInt32LE(32, 76);
  buffer.writeUInt32LE(0x4, 80);
  buffer.writeUInt32LE(fourCc, 84);
  buffer.writeUInt32LE(0x1000, 108);
  buffer.writeUInt32LE(0, 112);
  return buffer;
}

describe("newspaper DDS validation", () => {
  it("should accept a legacy BC1 texture with the expected dimensions", () => {
    const info = validateDds(createDds(8, 4), 8, 4);
    expect(info).toEqual({ width: 8, height: 4, format: "BC1_UNORM", payloadBytes: 16 });
  });

  it("should reject truncated headers and payloads", () => {
    expect(() => validateDds(Buffer.alloc(100))).toThrow();

    const truncatedPayload = createDds(8, 8).subarray(0, 140);
    expect(() => validateDds(truncatedPayload)).toThrow();
  });

  it("should reject DX10 headers", () => {
    expect(() => validateDds(createDds(8, 8, 0x30315844))).toThrow();
  });

  it("should reject dimensions that differ from the bundle contract", () => {
    expect(() => validateDds(createDds(8, 4), 8, 5)).toThrow();
    expect(() => validateDds(createDds(8, 4), 9, 4)).toThrow();
  });

  it("should reject extra or missing payload bytes", () => {
    const valid = createDds(8, 4);
    expect(() => validateDds(Buffer.concat([valid, Buffer.alloc(1)]))).toThrow();
    expect(() => validateDds(valid.subarray(0, valid.length - 1))).toThrow();
  });
});
