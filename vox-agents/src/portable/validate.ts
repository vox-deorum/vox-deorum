/**
 * @module portable/validate
 *
 * Checks that an exported Linux folder holds everything a headless game needs.
 * The exporter runs it on the staged folder before publishing, and setup.sh runs it
 * again on Linux, with `--runtime` to also load the native modules setup installed.
 */

import { createHash } from 'node:crypto';
import { access, readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  gameDataLogFile, gameDataManifestFile, gameDataPointerFile, gameplayFile, localizationFile,
  packageRoot, portableLayout, serverFiles, shippedBuildFiles, strategyFiles,
} from './layout.js';
import { checkGameDatabases } from '../game/standalone-config.js';
import type { GameDataManifest } from '../gamedata/store.js';

/** One missing or broken input, with the command or step that repairs it. */
export interface PackageProblem {
  problem: string;
  fix: string;
}

/** Repair step for a missing or inconsistent shipped build. */
export const shippedBuildFix = 'Export the folder again on Windows with npm run package:linux and copy it over.';

/** Repair step for anything wrong in a published folder. */
const reexport = shippedBuildFix;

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

/** Describe a failure for a problem entry. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run a check and turn its error into a problem. */
async function attempt(problems: PackageProblem[], fix: string, check: () => unknown): Promise<void> {
  try {
    await check();
  } catch (error) {
    problems.push({ problem: message(error), fix });
  }
}

/** A validated game data build shipped in the folder. */
export interface ShippedBuild {
  fingerprint: string;
  folder: string;
  manifest: GameDataManifest;
}

/** The shipped build plus every problem found reading it. */
export interface ShippedBuildResult {
  build?: ShippedBuild;
  problems: PackageProblem[];
}

/**
 * Read and check the shipped game data pointer, its build folder, manifest save list and Vox Deorum markers.
 * Returns the build only when every check passed.
 */
export async function loadShippedBuild(root = packageRoot, fix = reexport): Promise<ShippedBuildResult> {
  const layout = portableLayout(root);
  const problems: PackageProblem[] = [];
  const pointer = join(layout.gamedata, gameDataPointerFile);
  let fingerprint: string | undefined;
  await attempt(problems, fix, async () => {
    let text: string;
    try {
      text = await readFile(pointer, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Missing ${pointer}`);
      throw new Error(`Cannot read ${pointer}: ${message(error)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(`Cannot read ${pointer}: ${message(error)}`);
    }
    const value = (parsed as { fingerprint?: unknown } | null)?.fingerprint;
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value === '.' || value === '..') {
      throw new Error(`The game data pointer ${pointer} does not name a build fingerprint`);
    }
    fingerprint = value;
  });
  if (!fingerprint) return { problems };

  const folder = join(layout.gamedata, fingerprint);
  for (const file of shippedBuildFiles) {
    const path = join(folder, file);
    if (!await exists(path)) problems.push({ problem: `Missing ${path}`, fix });
  }

  const manifestPath = join(folder, gameDataManifestFile);
  let manifest: GameDataManifest | undefined;
  if (await exists(manifestPath)) {
    await attempt(problems, fix, async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
      } catch (error) {
        throw new Error(`Cannot read ${manifestPath}: ${message(error)}`);
      }
      if (!parsed || typeof parsed !== 'object') throw new Error(`Cannot read ${manifestPath}: not a JSON object`);
      const candidate = parsed as GameDataManifest;
      if (candidate.fingerprint !== fingerprint) {
        throw new Error(`The game data manifest in ${manifestPath} describes ${String(candidate.fingerprint)}, not ${fingerprint}`);
      }
      if (!Array.isArray(candidate.saveMods) || !candidate.saveMods.length ||
        candidate.saveMods.some(mod => typeof mod !== 'string' || !/^[^|]+\|[^|]+\|.+$/.test(mod))) {
        throw new Error(`The game data manifest in ${manifestPath} has no valid save list`);
      }
      manifest = candidate;
    });
  }

  const gameplay = join(folder, gameplayFile);
  const localization = join(folder, localizationFile);
  if (await exists(gameplay) && await exists(localization)) {
    await attempt(problems, fix, () => checkGameDatabases(gameplay, localization, fix));
  }

  if (problems.length || !manifest) return { problems };
  return { build: { fingerprint, folder, manifest }, problems };
}

/** Check that the exported processing binaries match the build's recorded inputs. */
async function checkBinaries(problems: PackageProblem[], layout: ReturnType<typeof portableLayout>,
  build: ShippedBuild, fix: string): Promise<void> {
  const manifestPath = join(build.folder, gameDataManifestFile);
  if (!Array.isArray(build.manifest.binaries)) {
    problems.push({ problem: `The game data manifest in ${manifestPath} has no binary list`, fix });
    return;
  }
  const expected = new Map<string, { path: string; digest: string }>();
  for (const file of build.manifest.binaries) {
    if (!file || typeof file.path !== 'string' || typeof file.digest !== 'string') {
      problems.push({ problem: `The game data manifest in ${manifestPath} has an invalid binary entry`, fix });
      continue;
    }
    const inputPath = file.path.replaceAll('\\', '/');
    expected.set(inputPath, { path: file.path, digest: file.digest });
    const target = join(layout.bin, file.path);
    await attempt(problems, fix, async () => {
      let bytes: Buffer;
      try {
        bytes = await readFile(target);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`Missing ${target}`);
        throw new Error(`Cannot read ${target}: ${message(error)}`);
      }
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (digest !== file.digest) {
        throw new Error(`The exported server file ${target} does not match the game data build input ${inputPath}`);
      }
    });
  }
  const exported = await readdir(layout.bin, { recursive: true, withFileTypes: true }).catch(() => []);
  for (const entry of exported) {
    if (!entry.isFile() || !/\.(exe|dll)$/i.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    const relativePath = relative(layout.bin, path).replaceAll('\\', '/');
    if (!expected.has(relativePath)) {
      problems.push({
        problem: `The exported server file ${path} is not part of the game data build inputs`,
        fix,
      });
    }
  }
}

/** Check one exported folder. An empty list means it is complete. */
export async function validatePackage(root = packageRoot, fix = reexport): Promise<PackageProblem[]> {
  const layout = portableLayout(root);
  const problems: PackageProblem[] = [];
  const required = [
    ...entryPoints.map(file => join(root, file)),
    ...Object.values(serverFiles).map(file => join(layout.bin, file)),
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
        throw new Error(`Cannot read ${join(root, file)}: ${message(error)}`);
      }
    });
  }
  for (const file of ['version.txt', 'release-tag.txt']) {
    await attempt(problems, fix, async () => {
      if (!(await readFile(join(layout.dllCache, file), 'utf8')).trim()) throw new Error(`Empty ${join(layout.dllCache, file)}`);
    });
  }
  const shipped = await loadShippedBuild(root, fix);
  problems.push(...shipped.problems);
  if (shipped.build) await checkBinaries(problems, layout, shipped.build, fix);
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

/** Run every requested check and return the problems found. */
export async function checkFolder(runtime = false): Promise<PackageProblem[]> {
  return [
    ...await validatePackage(),
    ...runtime ? await validateRuntime() : [],
  ];
}

/** CLI: print every problem with its repair step and exit nonzero when any exist. */
async function main(): Promise<void> {
  const { createConsoleLogger } = await import('./console-logger.js');
  const logger = createConsoleLogger();
  const problems = await checkFolder(process.argv.includes('--runtime'));
  for (const { problem, fix } of problems) logger.error(`${problem}\n        Fix: ${fix}`);
  if (problems.length) process.exit(1);
  logger.info(`The folder at ${packageRoot} is complete.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
