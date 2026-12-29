/**
 * @module tests/helpers/export-fixture
 *
 * A complete Windows checkout, Civ V install and user folder for Linux export tests, with
 * decoys that must not ship and mod scripts in selected and unselected mod folders.
 */

import { createHash } from 'node:crypto';
import { cp, copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import Database from 'better-sqlite3';
import type { ExportSources } from '../../src/portable/export.js';
import { serverFiles, strategyFiles } from '../../src/portable/layout.js';
import { createGameDataInstall } from './game-data-install.js';

/** The real strategy tables in this checkout, which MCP reads at run time. */
export const strategies = join(import.meta.dirname, '..', '..', '..', 'mcp-server', 'docs', 'strategies');

/** Write a fixture file, creating its folders. */
export async function put(path: string, contents: string | Buffer = 'x'): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

/** Make a SQLite fixture. */
export async function database(path: string, sql: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(sql);
  db.close();
}

/** List every file below a folder with forward slashes, sorted. */
export async function files(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile())
    .map(entry => relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/')).sort();
}

/** Committed files as Git would return them; local edits in the checkout never ship. */
export const readTracked = (_repo: string, path: string) => path.endsWith('.json')
  ? JSON.stringify({ tracked: path }) : `tracked ${path}\n`;

/** Paths of one fixture base, in the same layout as the real checkout and install. */
function sources(base: string): ExportSources {
  const install = join(base, 'install');
  return { repo: join(base, 'repo'), gameDir: join(install, 'game'), userDir: join(install, 'user') };
}

/** Write the fixture tree under `base` and return its package paths. */
export async function buildFixture(base: string): Promise<ExportSources> {
  const install = createGameDataInstall(join(base, 'install'));
  const { repo, gameDir, userDir } = sources(base);
  const bin = join(repo, 'temp', 'vp64', 'release', 'bin');
  await mkdir(bin, { recursive: true });
  for (const name of Object.values(serverFiles)) await copyFile(join(install.binDir, name), join(bin, name));
  await put(join(bin, 'CvGameCore_Expansion2.dll'), 'gamecore');
  await put(join(bin, 'helper.dll'), 'helper');
  await put(join(bin, 'VP64Server.pdb'));
  // The real Release output also holds the save utility and its symbols, which the server never loads.
  await put(join(bin, 'civ5save.exe'), 'save tool');
  await put(join(bin, 'civ5save.pdb'));
  const digest = createHash('sha256').update('gamecore').digest('hex');
  await put(join(repo, 'scripts', 'dll-release-info.json'), JSON.stringify({ commit: 'abc', sha256: digest }));
  await put(join(repo, 'package.json'), JSON.stringify({ name: 'vox-deorum', scripts: { build: 'x', postinstall: 'patch-package' }, dependencies: { a: '1' } }));
  await put(join(repo, 'version.json'), JSON.stringify({ major: 0, minor: 15, revision: 0 }));
  for (const file of ['package-lock.json', 'patches/a.patch',
    'bridge-service/package.json', 'bridge-service/dist/index.js',
    'mcp-server/package.json', 'mcp-server/dist/index.js', 'mcp-server/lua/a.lua', 'vox-agents/dist-ui/index.html',
    'vox-agents/prompts/shared/b.md',
    'vox-agents/package.json', 'vox-agents/dist/instrumentation.js', 'vox-agents/dist/strategist/console.js',
    'vox-agents/dist/portable/supervisor.js', 'vox-agents/dist/portable/validate.js',
    'vox-agents/prompts/a.md', 'vox-agents/cache/mcp-tools.json',
    'vox-agents/scripts/StartGame.template.lua', 'vox-agents/scripts/LoadGame.template.lua', 'vox-agents/scripts/LoadMods.template.lua',
    'vox-agents/scripts/KeepModsActive.lua',
    'docs/developers/vox-agents/newspaper/writing.md', 'scripts/maintenance/archive-raw.mjs', 'scripts/linux/self-play.json']) {
    await put(join(repo, file));
  }
  for (const name of strategyFiles) {
    await put(join(repo, 'mcp-server', 'docs', 'strategies', name), await readFile(join(strategies, name)));
  }
  await put(join(repo, 'scripts', 'vox-deorum.sh'), '#!/usr/bin/env bash\r\necho launch\r\n');
  for (const name of ['Dockerfile', '.dockerignore', 'batch.sh', 'run-batch.sh']) await put(join(repo, 'scripts', 'linux', name), 'fixture\r\n');
  await put(join(repo, 'scripts', 'linux', 'setup.sh'), '#!/usr/bin/env bash\r\necho setup\r\n');
  // Decoys: secrets, local overrides, progress, old session data, store leftovers and run data.
  for (const file of ['vox-agents/.env', 'vox-agents/config.json', 'vox-agents/configs/experiment.json',
    'vox-agents/configs/self-play.seating.json', 'vox-agents/telemetry/game.db', 'mcp-server/archive/a.db',
    'node_modules/a/index.js', 'vox-agents/node_modules/b/index.js',
    // Inside folders that ship: local server settings, secrets, logs and old session data.
    'temp/vp64/release/bin/server.cfg', 'temp/vp64/release/bin/.env', 'temp/vp64/release/bin/VP64Server.log',
    'temp/vp64/release/bin/game.db', 'vox-agents/prompts/.env', 'vox-agents/prompts/notes.log',
    'mcp-server/lua/session.db', 'mcp-server/dist/.env', 'mcp-server/dist/index.js.map', 'patches/local.txt',
    'vox-agents/dist-ui/.env', 'vox-agents/dist-ui/server.log',
    'temp/runs/VD-decoy/Civ5DebugDatabase.db', 'temp/gamedata/old-build/Civ5DebugDatabase.db']) {
    await put(join(repo, file), 'OPENAI_API_KEY=secret');
  }
  await put(join(repo, 'bridge-service', 'config.json'), '{"local": true}');

  await put(join(gameDir, 'Assets', 'Art', 'texture.dds'));
  await put(join(gameDir, 'Locale', 'text.dat'));
  // The activated mods live in differently named folders, while canonical folders hold only decoy scripts.
  await put(join(userDir, 'MODS', 'CP v2', 'Lua', 'Core.lua'), 'selected cp v2');
  await put(join(userDir, 'MODS', 'CP v3', 'Lua', 'Core.lua'), 'unselected cp v3');
  await put(join(userDir, 'MODS', 'VP', 'Maps', 'Communitu_79a.lua'), 'selected map');
  await put(join(userDir, 'MODS', 'VD', 'Lua', 'VoxDeorumReference.lua'), 'selected reference');
  await put(join(userDir, 'MODS', '(1) Community Patch', 'Core.lua'), 'canonical cp decoy');
  await put(join(userDir, 'MODS', '(2) Vox Populi', 'Communitu_79a.lua'), 'canonical map decoy');
  await put(join(userDir, 'MODS', '(5) Vox Deorum', 'Lua', 'VoxDeorumReference.lua'), 'canonical reference decoy');
  await put(join(userDir, 'MODS', '(1) Community Patch', 'VP64', 'manifest.json'), JSON.stringify({ release: 'Release-5.0.1' }));
  // The desktop cache describes the mods but must never ship.
  const cache = join(userDir, 'cache');
  await database(join(cache, 'Civ5DebugDatabase.db'), "CREATE TABLE CustomModOptions AS SELECT 'IPC_CHANNEL' Name, 1 Value");
  await database(join(cache, 'Localization-Merged.db'), "CREATE TABLE Language_en_US AS SELECT 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF' Tag");
  await put(join(cache, 'Other.db'));
  return sources(base);
}

let template: Promise<string> | undefined;
let templateRoot: string | undefined;

/** Build the shared immutable fixture once per test file. */
function fixtureTemplate(): Promise<string> {
  template ??= (async () => {
    const root = templateRoot = await mkdtemp(join(tmpdir(), 'vd-export-template-'));
    await buildFixture(root);
    return root;
  })();
  return template;
}

/** Copy the shared immutable package inputs into a test's private base, including its output tree. */
export async function prepareExportFixture(base: string): Promise<ExportSources> {
  const root = await fixtureTemplate();
  await cp(root, base, { recursive: true });
  return sources(base);
}

/** Remove the shared fixture template after the test file using it finishes. */
export async function cleanupExportFixtureTemplate(): Promise<void> {
  template = undefined;
  if (templateRoot) await rm(templateRoot, { recursive: true, force: true });
  templateRoot = undefined;
}
