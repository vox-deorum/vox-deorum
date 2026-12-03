/** Decode the RGB and RGBA PNGs produced by Chromium's screenshot encoder. */
import { promisify } from 'node:util';
import { inflate } from 'node:zlib';

const inflateAsync = promisify(inflate);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Pick the PNG Paeth predictor nearest to left + above - upper left. */
function paeth(left: number, above: number, upperLeft: number): number {
  const leftDistance = Math.abs(above - upperLeft);
  const aboveDistance = Math.abs(left - upperLeft);
  const upperLeftDistance = Math.abs(left + above - 2 * upperLeft);
  if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) return left;
  return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

/** Undo each scanline's byte filter in place, then return the RGB(A) rows. */
export async function decodeScreenshotPng(png: Buffer, width: number, height: number): Promise<{
  channels: 3 | 4;
  rows: Buffer[];
}> {
  if (png.length < 33 || !png.subarray(0, 8).equals(pngSignature)
    || png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR') {
    throw new Error('Invalid screenshot PNG header.');
  }
  const actualWidth = png.readUInt32BE(16);
  const actualHeight = png.readUInt32BE(20);
  if (actualWidth !== width || actualHeight !== height) {
    throw new Error(`Browser capture ${actualWidth}x${actualHeight} differs from ${width}x${height}.`);
  }
  const colorType = png[25];
  if (png[24] !== 8 || (colorType !== 2 && colorType !== 6) || png[26] || png[27] || png[28]) {
    throw new Error('Unsupported screenshot PNG format: expected non-interlaced 8-bit RGB or RGBA.');
  }

  const chunks: Buffer[] = [];
  let ended = false;
  // Chromium supplies the bytes locally. Skip ancillary metadata and chunk CRCs.
  for (let offset = 33; offset + 12 <= png.length;) {
    const size = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const start = offset + 8;
    offset = start + size + 4;
    if (offset > png.length) throw new Error(`Truncated screenshot PNG chunk: ${type}.`);
    if (type === 'IDAT') chunks.push(png.subarray(start, start + size));
    else if (type === 'IEND') { ended = true; break; }
    else if (type === 'tRNS' || type === 'acTL' || ((png[start - 4] & 0x20) === 0 && type !== 'PLTE')) {
      throw new Error(`Unsupported screenshot PNG chunk: ${type}.`);
    }
  }
  if (!ended || !chunks.length) throw new Error('Screenshot PNG is missing image data or its end marker.');

  const channels = colorType === 2 ? 3 : 4;
  const rowBytes = width * channels;
  const stride = rowBytes + 1;
  const inflated = await inflateAsync(Buffer.concat(chunks), { maxOutputLength: height * stride });
  if (inflated.length !== height * stride) throw new Error('Screenshot PNG has an unexpected scanline length.');

  const rows: Buffer[] = [];
  let previous: Buffer = Buffer.alloc(rowBytes);
  for (let offset = 0; offset < inflated.length; offset += stride) {
    const row = inflated.subarray(offset + 1, offset + stride);
    switch (inflated[offset]) {
      case 0: break;
      case 1:
        for (let i = channels; i < rowBytes; i++) row[i] += row[i - channels];
        break;
      case 2:
        for (let i = 0; i < rowBytes; i++) row[i] += previous[i];
        break;
      case 3:
        for (let i = 0; i < channels; i++) row[i] += previous[i] >>> 1;
        for (let i = channels; i < rowBytes; i++) row[i] += (row[i - channels] + previous[i]) >>> 1;
        break;
      case 4:
        for (let i = 0; i < channels; i++) row[i] += previous[i];
        for (let i = channels; i < rowBytes; i++) row[i] += paeth(row[i - channels], previous[i], previous[i - channels]);
        break;
      default: throw new Error(`Unsupported screenshot PNG filter: ${inflated[offset]}.`);
    }
    rows.push(row);
    previous = row;
  }
  return { channels, rows };
}
