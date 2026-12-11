import { spawn, type SpawnOptions } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { launchMockFixture } from './launch-mock-fixture.mjs';

const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const guard = new URL('../mock-isolation.mjs', import.meta.url).href;

/** Run a source CLI using local fixtures under the same isolation as the worker. */
export function spawnMockArchivist(consolePath: string, args: string[], options: SpawnOptions) {
  return launchMockFixture(() => spawn(process.execPath, [
    '--import', tsxLoader, '--import', guard, consolePath, ...args,
  ], options));
}
