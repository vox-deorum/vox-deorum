/**
 * @module portable/export
 *
 * `npm run package:linux`: write scripts/dist/vox-deorum-linux/ from this checkout's
 * compiled services, the Release standalone build and the prepared local game.
 * The folder is staged from an allowlist into an empty directory, validated, and only
 * then swapped into place, so a failed export never leaves a mixed folder behind.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cacheFiles, packageRoot, portableLayout, serverFiles, strategyFiles } from './layout.js';
import { entryPoints, validatePackage, type PackageProblem } from './validate.js';
import { checkGameDatabases, exportedScriptMods, getStandaloneFolders, saveMods, stageGameAssets } from '../game/standalone-config.js';

/** Where the game's inputs come from on the Windows machine. */
export interface ExportSources {
  /** Repository checkout holding compiled services and temp/vp64/release/bin. */
  repo: string;
  /** Installed Civ V folder with Assets and Locale. */
  gameDir: string;
  /** Civ V user folder with cache and MODS. */
  userDir: string;
}

/** Compiled service code: only the JavaScript runs; maps and declarations stay behind. */
const code = /\.js$/i;

/** Built web pages and their assets. */
const webAssets = /\.(html|css|js|json|svg|png|jpe?g|webp|gif|ico|woff2?|ttf|otf|eot|txt|md)$/i;

/**
 * Files and folders copied relative to the checkout. A folder copies only files whose name
 * matches its `files` pattern, so local secrets, logs or databases inside it never ship.
 * Optional entries may be absent.
 */
const copied: { path: string; files?: RegExp; optional?: boolean }[] = [
  { path: 'version.json' },
  { path: 'package-lock.json' },
  { path: 'patches', files: /\.patch$/i },
  { path: 'bridge-service/package.json' },
  { path: 'bridge-service/dist', files: code },
  { path: 'mcp-server/package.json' },
  { path: 'mcp-server/dist', files: code },
  { path: 'mcp-server/lua', files: /\.lua$/i },
  ...strategyFiles.map(file => ({ path: `mcp-server/docs/strategies/${file}` })),
  { path: 'vox-agents/package.json' },
  { path: 'vox-agents/dist', files: code },
  { path: 'vox-agents/dist-ui', files: webAssets, optional: true },
  { path: 'vox-agents/dist-newspaper', files: webAssets, optional: true },
  { path: 'vox-agents/prompts', files: /\.md$/i },
  { path: 'vox-agents/cache/mcp-tools.json' },
  { path: 'vox-agents/scripts/StartGame.template.lua' },
  { path: 'vox-agents/scripts/LoadGame.template.lua' },
  { path: 'vox-agents/scripts/LoadMods.template.lua' },
  { path: 'docs/developers/vox-agents/newspaper/writing.md' },
  { path: 'scripts/maintenance/archive-raw.mjs' },
];

/** Tracked defaults read from Git, so local edits and credentials never ship. Target: source. */
const tracked: Record<string, string> = {
  'bridge-service/config.json': 'bridge-service/config.json',
  'mcp-server/config.json': 'mcp-server/config.json',
  'vox-agents/.env.default': 'vox-agents/.env.default',
  'vox-agents/configs/self-play.json': 'scripts/linux/self-play.json',
};

/** Linux text files, written with LF endings whatever the checkout uses. Target: source. */
const linuxFiles: Record<string, string> = {
  'Dockerfile': 'scripts/linux/Dockerfile',
  '.dockerignore': 'scripts/linux/.dockerignore',
  'batch.sh': 'scripts/linux/batch.sh',
  'run-batch.sh': 'scripts/linux/run-batch.sh',
  'scripts/vox-deorum.sh': 'scripts/vox-deorum.sh',
  'setup.sh': 'scripts/linux/setup.sh',
};

/** The Release bundle ships only the server and the DLLs it loads; configs, logs and symbols stay behind. */
const serverBinaries = /\.(exe|dll)$/i;

/** Report whether a path exists. */
async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

/** SHA-256 of a file in hex. */
async function sha256(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex');
}

/** Name the gamecore: the pinned release tag when the digest matches, else the local digest. */
export async function releaseTag(repo: string, gamecore: string): Promise<string> {
  const digest = await sha256(gamecore);
  const pin = JSON.parse(await readFile(join(repo, 'scripts', 'dll-release-info.json'), 'utf8')) as { commit: string; sha256: string };
  return pin.sha256 === digest ? `vd-x64-${pin.commit}` : `local-${digest.slice(0, 12)}`;
}

/** Repair step for a checkout input: compiled output comes from the build, the rest from Git. */
function checkoutFix(path: string): string {
  return /(^|\/)dist(\/|$)/.test(path) ? 'npm install; npm run build:all' : `git checkout HEAD -- ${path}`;
}

/**
 * List every missing checkout input: the Release server, compiled services, copied
 * resources and the tracked defaults read from HEAD. Needs no game install.
 */
export async function findCheckoutPrerequisites(repo: string, readTracked = gitShow): Promise<PackageProblem[]> {
  const problems: PackageProblem[] = [];
  const bin = portableLayout(repo).bin;
  for (const file of Object.values(serverFiles)) {
    if (!await exists(join(bin, file))) {
      problems.push({ problem: `Missing Release standalone build file ${join(bin, file)}`, fix: 'cd civ5-dll; .\\build_vd.cmd --release' });
    }
  }
  const required = [
    ...copied.filter(entry => !entry.optional).map(entry => entry.path),
    ...entryPoints.filter(path => path.includes('/dist/')),
    ...Object.values(linuxFiles),
    'package.json',
    'scripts/dll-release-info.json',
  ];
  for (const path of new Set(required)) {
    if (!await exists(join(repo, path))) problems.push({ problem: `Missing ${join(repo, path)}`, fix: checkoutFix(path) });
  }
  for (const source of Object.values(tracked)) {
    try {
      readTracked(repo, source);
    } catch {
      problems.push({ problem: `${source} is not committed; tracked defaults are read from HEAD`, fix: `git add ${source}; git commit` });
    }
  }
  return problems;
}

/** List every missing game input: the installed game, mods, VP64 manifest and the loaded mod cache. */
export async function findGamePrerequisites({ gameDir, userDir }: Omit<ExportSources, 'repo'>): Promise<PackageProblem[]> {
  const problems: PackageProblem[] = [];
  for (const folder of ['Assets', 'Locale']) {
    if (!await exists(join(gameDir, folder))) {
      problems.push({ problem: `Missing ${join(gameDir, folder)}`, fix: 'Install Civ V and Vox Populi 64-bit with the VP64 installer, which records the game folder.' });
    }
  }
  for (const folder of ['(1) Community Patch', '(2) Vox Populi']) {
    if (!await exists(join(userDir, 'MODS', folder))) {
      problems.push({ problem: `Missing mod folder ${join(userDir, 'MODS', folder)}`, fix: 'Install Vox Populi and Vox Deorum (scripts\\install.cmd).' });
    }
  }
  const manifest = join(userDir, 'MODS', '(1) Community Patch', 'VP64', 'manifest.json');
  if (!await exists(manifest)) {
    problems.push({ problem: `Missing VP64 release manifest ${manifest}`, fix: 'Install Vox Populi 64-bit with the VP64 installer.' });
  }
  const loadMods = 'Start Civ V, enable Community Patch, Vox Populi and Vox Deorum in Mods, reach the mod menu, then exit.';
  const cache = join(userDir, 'cache');
  const missing = [];
  for (const file of cacheFiles) {
    if (!await exists(join(cache, file))) missing.push(file);
  }
  if (missing.length) {
    problems.push({ problem: `Missing ${missing.join(', ')} in ${cache}`, fix: loadMods });
  } else {
    for (const check of [() => checkGameDatabases(join(cache, cacheFiles[0]), join(cache, cacheFiles[1])), () => saveMods(cache)]) {
      try {
        check();
      } catch (error) {
        problems.push({ problem: error instanceof Error ? error.message : String(error), fix: loadMods });
      }
    }
  }
  return problems;
}

/** List every missing input with the command that provides it. */
export async function findPrerequisites(sources: ExportSources, readTracked = gitShow): Promise<PackageProblem[]> {
  return [...await findCheckoutPrerequisites(sources.repo, readTracked), ...await findGamePrerequisites(sources)];
}

/** Read a file as committed at HEAD, ignoring local edits. */
export function gitShow(repo: string, path: string): string {
  return execFileSync('git', ['-C', repo, 'show', `HEAD:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** The checkout's short HEAD commit, or undefined outside a Git checkout. */
export function gitCommit(repo: string): string | undefined {
  try {
    return execFileSync('git', ['-C', repo, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Copy every package input into an empty staging folder. */
export async function stagePackage(sources: ExportSources, stage: string, readTracked = gitShow, readCommit = gitCommit): Promise<void> {
  const { repo, gameDir, userDir } = sources;
  const layout = portableLayout(stage);
  for (const { path, files, optional } of copied) {
    const source = join(repo, path);
    if (optional && !await exists(source)) continue;
    await cp(source, join(stage, path), {
      recursive: true,
      filter: async item => !files || (await stat(item)).isDirectory() || files.test(basename(item)),
    });
  }

  // The exported folder has no Git, so it reads the checkout's commit from its version file.
  const version = JSON.parse(await readFile(join(repo, 'version.json'), 'utf8')) as Record<string, unknown>;
  await writeFile(join(stage, 'version.json'), JSON.stringify({ ...version, commit: readCommit(repo) }, null, 2) + '\n');

  // The root manifest keeps workspaces and runtime dependencies; development scripts stay behind.
  const manifest = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8')) as Record<string, unknown>;
  manifest.scripts = { postinstall: 'patch-package' };
  await writeFile(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');

  for (const [target, source] of Object.entries(tracked)) {
    await mkdir(dirname(join(stage, target)), { recursive: true });
    await writeFile(join(stage, target), readTracked(repo, source));
  }
  for (const [target, source] of Object.entries(linuxFiles)) {
    await mkdir(dirname(join(stage, target)), { recursive: true });
    await writeFile(join(stage, target), (await readFile(join(repo, source), 'utf8')).replace(/\r\n/g, '\n'), { mode: 0o755 });
  }

  const bin = portableLayout(repo).bin;
  await mkdir(layout.bin, { recursive: true });
  for (const entry of await readdir(bin, { withFileTypes: true })) {
    if (entry.isFile() && serverBinaries.test(entry.name)) await copyFile(join(bin, entry.name), join(layout.bin, entry.name));
  }

  await stageGameAssets(gameDir, exportedScriptMods.map(folder => join(userDir, 'MODS', folder)), layout.game);
  await mkdir(layout.cache, { recursive: true });
  for (const file of cacheFiles) await copyFile(join(userDir, 'cache', file), join(layout.cache, file));

  const vp = JSON.parse(await readFile(join(userDir, 'MODS', '(1) Community Patch', 'VP64', 'manifest.json'), 'utf8')) as { release: string };
  await mkdir(layout.dllCache, { recursive: true });
  await writeFile(join(layout.dllCache, 'version.txt'), vp.release.replace(/^Release-/, '') + '\n');
  await writeFile(join(layout.dllCache, 'release-tag.txt'), await releaseTag(repo, join(bin, serverFiles.dll)) + '\n');
}

/** Stage, validate and publish the folder. Returns the problems that stopped it, if any. */
export async function exportLinuxPackage(sources: ExportSources, output: string, readTracked = gitShow, readCommit = gitCommit): Promise<PackageProblem[]> {
  const prerequisites = await findPrerequisites(sources, readTracked);
  if (prerequisites.length) return prerequisites;
  const stage = `${output}.staging`;
  await rm(stage, { recursive: true, force: true });
  await mkdir(stage, { recursive: true });
  try {
    await stagePackage(sources, stage, readTracked, readCommit);
    const problems = await validatePackage(stage, 'This is an exporter fault; report it with the message above.');
    if (problems.length) return problems;
    // Keep the previous folder until the new one is in place.
    const previous = `${output}.previous`;
    await rm(previous, { recursive: true, force: true });
    if (await exists(output)) await rename(output, previous);
    try {
      await rename(stage, output);
    } catch (error) {
      if (await exists(previous)) await rename(previous, output);
      throw error;
    }
    await rm(previous, { recursive: true, force: true });
    return [];
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** Describe a thrown error as one problem with its repair step. */
function failure(error: unknown, fix: string): PackageProblem[] {
  return [{ problem: error instanceof Error ? error.message : String(error), fix }];
}

/**
 * Export from a checkout, finding the game through the VP64 installer record. When the
 * game cannot be found, still list everything the checkout itself lacks.
 */
export async function exportFromCheckout(repo: string, output: string,
  findFolders: () => Promise<Omit<ExportSources, 'repo'>> = getStandaloneFolders, readTracked = gitShow): Promise<PackageProblem[]> {
  let folders: Omit<ExportSources, 'repo'>;
  try {
    folders = await findFolders();
  } catch (error) {
    return [
      ...failure(error, 'Install Vox Populi 64-bit with its installer so %LOCALAPPDATA%\\Vox Populi 64-bit patch\\installer-folders.txt exists, then retry.'),
      ...await findCheckoutPrerequisites(repo, readTracked),
    ];
  }
  try {
    return await exportLinuxPackage({ repo, ...folders }, output, readTracked);
  } catch (error) {
    return failure(error, 'Fix the cause named above, then run npm run package:linux again.');
  }
}

/** CLI entry point used by `npm run package:linux`. */
async function main(): Promise<void> {
  const { createConsoleLogger } = await import('./console-logger.js');
  const logger = createConsoleLogger();
  const output = join(packageRoot, 'scripts', 'dist', 'vox-deorum-linux');
  const problems = await exportFromCheckout(packageRoot, output);
  for (const { problem, fix } of problems) logger.error(`${problem}\n        Fix: ${fix}`);
  if (problems.length) process.exit(1);
  logger.info(`Wrote ${output}. Copy this whole folder to Linux or WSL and run: bash setup.sh`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
