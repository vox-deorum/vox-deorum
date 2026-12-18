/**
 * @module tests/helpers/hold-database-process
 *
 * Start {@link ./hold-database.ts} as a separate Vox Agents process, so cleanup tests in either
 * workspace can hold a database open across a process boundary with the real reader code.
 */

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchMockFixture } from './launch-mock-fixture.mjs';

const voxAgentsRoot = fileURLToPath(new URL('../..', import.meta.url));
const script = fileURLToPath(new URL('./hold-database.ts', import.meta.url));

/** A database held open by another process. */
export interface HeldDatabase {
  /** Close the reader's connection and wait for its process to exit. */
  release: () => Promise<void>;
}

/**
 * Open `file` in a new Vox Agents process through a supported reader and wait until it has read.
 *
 * @param mode - `replay` for the newspaper's Recorded replay, `telemetry` for the telepathist and telemetry viewer
 */
export async function holdDatabase(mode: 'replay' | 'telemetry', file: string): Promise<HeldDatabase> {
  // The holder is a local test fixture that reads one temporary file, so mock isolation allows it.
  const child = launchMockFixture(() => spawn(process.execPath, ['--import', 'tsx', script, mode, file], {
    cwd: voxAgentsRoot,
    stdio: ['pipe', 'pipe', 'pipe'],
  }));
  const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
  let output = '';
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (chunk) => {
      output += String(chunk);
      if (/^ready$/m.test(output)) resolve();
    });
    child.stderr.on('data', (chunk) => { output += String(chunk); });
    child.once('error', reject);
    void exited.then(code => reject(new Error(`The database holder exited with ${code} before it was ready:\n${output}`)));
  });
  return {
    release: async () => {
      child.stdin.end();
      await exited;
    },
  };
}
