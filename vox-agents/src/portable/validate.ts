/**
 * @module portable/validate
 *
 * Checks that an exported Linux folder holds everything a headless game needs.
 * The exporter runs it on the staged folder before publishing, and setup.sh runs it
 * again on Linux, with `--runtime` to also load the native modules setup installed. Setup
 * runs it with `--wine32` alone before the C++ runtime installer, which needs 32-bit Wine.
 */

import { access, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cacheFiles, packageRoot, portableLayout, serverFiles, strategyFiles } from './layout.js';
import { checkGameDatabases, saveMods } from '../game/standalone-config.js';
import { checkWine32, wineEnvironment } from './wine.js';

/** One missing or broken input, with the command or step that repairs it. */
export interface PackageProblem {
  problem: string;
  fix: string;
}

/** Repair step for anything wrong in a published folder. */
const reexport = 'Export the folder again on Windows with npm run package:linux and copy it over.';

/** Compiled entry points the launcher starts. */
export const entryPoints = [
  'bridge-service/dist/index.js',
  'mcp-server/dist/index.js',
  'vox-agents/dist/instrumentation.js',
  'vox-agents/dist/strategist/console.js',
  'vox-agents/dist/portable/supervisor.js',
  'scripts/maintenance/archive-raw.mjs',
  'scripts/vox-deorum.sh',
  'setup.sh',
  'package.json',
  'package-lock.json',
  'version.json',
];

/** JSON files the services parse. MCP silently treats a missing strategy table as empty, so each must be here. */
const jsonFiles = [
  'bridge-service/config.json', 'mcp-server/config.json', 'vox-agents/configs/self-play.json',
  ...strategyFiles.map(file => `mcp-server/docs/strategies/${file}`),
];

/** Report whether a path exists. */
async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

/** Look for a file name anywhere below a folder, as the server resolves map scripts. */
async function containsFile(folder: string, name: string): Promise<boolean> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.some(entry => entry.isFile() && entry.name.toLowerCase() === name.toLowerCase());
}

/** Run a check and turn its error into a problem. */
async function attempt(problems: PackageProblem[], fix: string, check: () => unknown): Promise<void> {
  try {
    await check();
  } catch (error) {
    problems.push({ problem: error instanceof Error ? error.message : String(error), fix });
  }
}

/** Check one exported folder. An empty list means it is complete. */
export async function validatePackage(root = packageRoot, fix = reexport): Promise<PackageProblem[]> {
  const layout = portableLayout(root);
  const problems: PackageProblem[] = [];
  const required = [
    ...entryPoints.map(file => join(root, file)),
    ...Object.values(serverFiles).map(file => join(layout.bin, file)),
    ...cacheFiles.map(file => join(layout.cache, file)),
    join(layout.game, 'Assets', 'DLC', 'VoxDeorum', 'VD.Civ5Pkg'),
    join(layout.dllCache, 'version.txt'),
    join(layout.dllCache, 'release-tag.txt'),
  ];
  for (const file of required) {
    if (!await exists(file)) problems.push({ problem: `Missing ${file}`, fix });
  }
  if (!await containsFile(layout.game, 'Communitu_79a.lua')) {
    problems.push({ problem: `Missing the default map script Communitu_79a.lua under ${layout.game}`, fix });
  }
  for (const file of jsonFiles) {
    await attempt(problems, fix, async () => {
      try {
        JSON.parse(await readFile(join(root, file), 'utf8'));
      } catch (error) {
        throw new Error(`Cannot read ${join(root, file)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }
  for (const file of ['version.txt', 'release-tag.txt']) {
    await attempt(problems, fix, async () => {
      if (!(await readFile(join(layout.dllCache, file), 'utf8')).trim()) throw new Error(`Empty ${join(layout.dllCache, file)}`);
    });
  }
  if (cacheFiles.every(file => problems.every(entry => !entry.problem.endsWith(file)))) {
    await attempt(problems, fix, () => checkGameDatabases(join(layout.cache, cacheFiles[0]), join(layout.cache, cacheFiles[1])));
    await attempt(problems, fix, () => saveMods(layout.cache));
  }
  return problems;
}

/** Load each native or patched runtime module that setup installed. */
export async function validateRuntime(): Promise<PackageProblem[]> {
  const problems: PackageProblem[] = [];
  const fix = 'Run bash setup.sh again with a working internet connection.';
  await attempt(problems, fix, async () => {
    const { default: Database } = await import('better-sqlite3');
    new Database(':memory:').prepare('SELECT 1').get();
  });
  await attempt(problems, fix, async () => {
    const { DuckDBInstance } = await import('@duckdb/node-api');
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    await connection.run('SELECT 1');
    connection.closeSync();
    instance.closeSync();
  });
  for (const name of ['ai-sdk-provider-claude-code', 'yazl']) {
    await attempt(problems, fix, () => import(name));
  }
  return problems;
}

/** CLI: print every problem with its repair step and exit nonzero when any exist. */
async function main(): Promise<void> {
  const { createConsoleLogger } = await import('./console-logger.js');
  const logger = createConsoleLogger();
  const wine32 = process.argv.includes('--wine32');
  const problems = wine32 ? [await checkWine32(wineEnvironment())].filter(entry => entry !== undefined) : [
    ...await validatePackage(),
    ...process.argv.includes('--runtime') ? await validateRuntime() : [],
  ];
  for (const { problem, fix } of problems) logger.error(`${problem}\n        Fix: ${fix}`);
  if (problems.length) process.exit(1);
  logger.info(wine32 ? 'Wine runs 32-bit programs.' : `The folder at ${packageRoot} is complete.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
