/**
 * Incremental framing for the DLL stream. Each read scans only the new text plus the few
 * characters that could begin a delimiter, keeps a partial frame as a list of chunks and
 * joins it once when the frame completes.
 */
export class FrameReader {
  private parts: string[] = [];
  private tail = '';

  constructor(private readonly delimiter: string) {}

  /** Consume decoded text and return every frame it completes, in order. */
  read(chunk: string): string[] {
    const frames: string[] = [];
    const input = this.tail + chunk;
    let start = 0;
    let end = input.indexOf(this.delimiter);
    while (end !== -1) {
      this.parts.push(input.slice(start, end));
      frames.push(this.parts.join(''));
      this.parts = [];
      start = end + this.delimiter.length;
      end = input.indexOf(this.delimiter, start);
    }
    // Hold back only text that could still be the start of a delimiter.
    const split = Math.max(start, input.length - this.delimiter.length + 1);
    if (split > start) this.parts.push(input.slice(start, split));
    this.tail = input.slice(split);
    return frames;
  }
}
