/** A disposable local catalogue folder shared by the catalogue loading tests. */
import path from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { afterEach, beforeEach } from 'vitest';
import { loadEditorialConfig } from '../../../../../src/newspaper/editorial/config/load.js';

/** Create a fresh overlay folder for each test and remove it afterwards. */
export function useCatalogueOverlay() {
  let directory = '';
  beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'vd-catalogue-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  /** Write raw text at a catalogue path, creating its section folder when needed. */
  async function writeText(filename: string, text: string): Promise<void> {
    const target = path.join(directory, filename);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, text);
  }

  return {
    /** The current test's overlay folder. */
    directory: () => directory,
    writeText,
    /** Write one JSON overlay document at its catalogue path. */
    write: (filename: string, value: unknown) => writeText(filename, `${JSON.stringify(value, null, 2)}\n`),
    /** Load the stock catalogue with this overlay over it. */
    load: () => loadEditorialConfig(directory),
  };
}
