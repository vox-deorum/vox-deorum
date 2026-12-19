import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportFromCheckout, exportLinuxPackage, type ExportSources } from '../../../src/portable/export.js';
import { strategyFiles } from '../../../src/portable/layout.js';
import { validatePackage } from '../../../src/portable/validate.js';

/** The real strategy tables in this checkout, which MCP reads at run time. */
const strategies = join(import.meta.dirname, '..', '..', '..', '..', 'mcp-server', 'docs', 'strategies');

let base: string;
let sources: ExportSources;
let output: string;

/** Write a fixture file, creating its folders. */
async function put(path: string, contents: string | Buffer = 'x'): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

/** Make a SQLite fixture. */
async function database(path: string, sql: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const db = new Database(path);
  db.exec(sql);
  db.close();
}

/** Committed files as Git would return them; local edits in the checkout never ship. */
const readTracked = (_repo: string, path: string) => path.endsWith('.json') ? JSON.stringify({ tracked: path }) : `tracked ${path}\n`;

/** List every file below a folder with forward slashes. */
async function files(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter(entry => entry.isFile()).map(entry => relative(folder, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
}

/** Report whether a path exists. */
const exists = (path: string) => access(path).then(() => true, () => false);

beforeEach(async () => {
  base = await mkdtemp(join(tmpdir(), 'vd export '));
  sources = { repo: join(base, 'repo'), gameDir: join(base, 'game'), userDir: join(base, 'user') };
  output = join(base, 'repo', 'scripts', 'dist', 'vox-deorum-linux');
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

/** Build a complete checkout, game and user folder, with decoys that must not ship. */
async function prepareInputs(): Promise<void> {
  const { repo, gameDir, userDir } = sources;
  const bin = join(repo, 'temp', 'vp64', 'release', 'bin');
  for (const name of ['VP64Server.exe', 'lua51_x64.dll', 'CvGameDatabase_x64.dll', 'CvLocalization_x64.dll', 'helper.dll', 'VP64Server.pdb']) {
    await put(join(bin, name));
  }
  await put(join(bin, 'CvGameCore_Expansion2.dll'), 'gamecore');
  const digest = createHash('sha256').update('gamecore').digest('hex');
  await put(join(repo, 'scripts', 'dll-release-info.json'), JSON.stringify({ commit: 'abc', sha256: digest }));
  await put(join(repo, 'package.json'), JSON.stringify({ name: 'vox-deorum', scripts: { build: 'x', postinstall: 'patch-package' }, dependencies: { a: '1' } }));
  await put(join(repo, 'version.json'), JSON.stringify({ major: 0, minor: 15, revision: 0 }));
  for (const file of ['package-lock.json', 'patches/a.patch',
    'bridge-service/package.json', 'bridge-service/dist/index.js',
    'mcp-server/package.json', 'mcp-server/dist/index.js', 'mcp-server/lua/a.lua', 'vox-agents/dist-ui/index.html',
    'vox-agents/prompts/shared/b.md',
    'vox-agents/package.json', 'vox-agents/dist/instrumentation.js', 'vox-agents/dist/strategist/console.js',
    'vox-agents/dist/portable/supervisor.js', 'vox-agents/prompts/a.md', 'vox-agents/cache/mcp-tools.json',
    'vox-agents/scripts/StartGame.template.lua', 'vox-agents/scripts/LoadGame.template.lua', 'vox-agents/scripts/LoadMods.template.lua',
    'docs/developers/vox-agents/newspaper/writing.md', 'scripts/maintenance/archive-raw.mjs', 'scripts/linux/self-play.json']) {
    await put(join(repo, file));
  }
  for (const name of strategyFiles) {
    await put(join(repo, 'mcp-server', 'docs', 'strategies', name), await readFile(join(strategies, name)));
  }
  await put(join(repo, 'scripts', 'vox-deorum.sh'), '#!/usr/bin/env bash\r\necho launch\r\n');
  for (const name of ['Dockerfile', '.dockerignore', 'batch.sh', 'run-batch.sh']) await put(join(repo, 'scripts', 'linux', name), 'fixture\r\n');
  await put(join(repo, 'scripts', 'linux', 'setup.sh'), '#!/usr/bin/env bash\r\necho setup\r\n');
  // Decoys: secrets, local overrides, progress and old session data.
  for (const file of ['vox-agents/.env', 'vox-agents/config.json', 'vox-agents/configs/experiment.json',
    'vox-agents/configs/self-play.seating.json', 'vox-agents/telemetry/game.db', 'mcp-server/archive/a.db',
    'node_modules/a/index.js', 'vox-agents/node_modules/b/index.js',
    // Inside folders that ship: local server settings, secrets, logs and old session data.
    'temp/vp64/release/bin/server.cfg', 'temp/vp64/release/bin/.env', 'temp/vp64/release/bin/VP64Server.log',
    'temp/vp64/release/bin/game.db', 'vox-agents/prompts/.env', 'vox-agents/prompts/notes.log',
    'mcp-server/lua/session.db', 'mcp-server/dist/.env', 'mcp-server/dist/index.js.map', 'patches/local.txt',
    'vox-agents/dist-ui/.env', 'vox-agents/dist-ui/server.log']) {
    await put(join(repo, file), 'OPENAI_API_KEY=secret');
  }
  await put(join(repo, 'bridge-service', 'config.json'), '{"local": true}');
  await put(join(output, 'stale.txt'), 'old');

  await put(join(gameDir, 'Assets', 'Maps', 'Map.lua'));
  await put(join(gameDir, 'Assets', 'Art', 'texture.dds'));
  await put(join(gameDir, 'Locale', 'text.dat'));
  await put(join(userDir, 'MODS', '(1) Community Patch', 'Core.lua'));
  await put(join(userDir, 'MODS', '(1) Community Patch', 'VP64', 'manifest.json'), JSON.stringify({ release: 'Release-5.0.1' }));
  await put(join(userDir, 'MODS', '(2) Vox Populi', 'Communitu_79a.lua'));
  const cache = join(userDir, 'cache');
  await database(join(cache, 'Civ5DebugDatabase.db'), "CREATE TABLE CustomModOptions AS SELECT 'IPC_CHANNEL' Name, 1 Value");
  await database(join(cache, 'Localization-Merged.db'), "CREATE TABLE Language_en_US AS SELECT 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF' Tag");
  await database(join(cache, 'Civ5ModsDatabase.db'), `
    CREATE TABLE Mods(ModID, Version, Activated, Title);
    INSERT INTO Mods VALUES
      ('04c67ca5-d408-4b9e-be1b-bbc00e67fd8e',1,1,'(5) VD'),
      ('8411a7a8-dad3-4622-a18e-fcc18324c799',17,1,'(2) VP'),
      ('d1b6328c-ff44-4b0d-aad7-c657f83610cd',152,1,'(1) CP');
    CREATE TABLE ModProperties AS
      SELECT ModID, Version, 'Name' Name, Title Value FROM Mods UNION ALL
      SELECT ModID, Version, 'AffectsSavedGames', '1' FROM Mods;
  `);
  await put(join(cache, 'Other.db'));
}

describe('exportLinuxPackage', () => {
  it('names each missing prerequisite with the command that fixes it', async () => {
    const problems = await exportLinuxPackage(sources, output, readTracked);
    const text = problems.map(entry => `${entry.problem} => ${entry.fix}`).join('\n');
    expect(text).toMatch(/VP64Server\.exe => cd civ5-dll; \.\\build_vd\.cmd --release/);
    expect(text).toMatch(/strategist[\\/]console\.js => npm install; npm run build:all/);
    expect(text).toMatch(/Civ5DebugDatabase\.db.* => Start Civ V/);
    expect(text).toMatch(/manifest\.json => Install Vox Populi 64-bit/);
    expect(await exists(output)).toBe(false);
  });

  it('lists checkout and Release problems together when the game install cannot be found', async () => {
    const noInstall = () => Promise.reject(new Error('installer-folders.txt not found'));
    const problems = await exportFromCheckout(sources.repo, output, noInstall, readTracked);
    const text = problems.map(entry => `${entry.problem} => ${entry.fix}`).join('\n');
    expect(text).toMatch(/installer-folders\.txt not found => Install Vox Populi 64-bit/);
    expect(text).toMatch(/VP64Server\.exe => cd civ5-dll; \.\\build_vd\.cmd --release/);
    expect(text).toMatch(/strategist[\\/]console\.js => npm install; npm run build:all/);
    expect(text).toMatch(/flavors\.json => git checkout HEAD -- mcp-server\/docs\/strategies\/flavors\.json/);
    expect(await exists(output)).toBe(false);
  });

  it('names a missing runtime resource and an uncommitted default before staging', async () => {
    await prepareInputs();
    await rm(join(sources.repo, 'mcp-server', 'docs', 'strategies', 'military.json'));
    await rm(join(sources.repo, 'vox-agents', 'prompts'), { recursive: true });
    const uncommitted = (repo: string, path: string) => {
      if (path.endsWith('self-play.json')) throw new Error('not in HEAD');
      return readTracked(repo, path);
    };
    const problems = await exportLinuxPackage(sources, output, uncommitted);
    const text = problems.map(entry => `${entry.problem} => ${entry.fix}`).join('\n');
    expect(text).toMatch(/military\.json => git checkout HEAD -- mcp-server\/docs\/strategies\/military\.json/);
    expect(text).toMatch(/prompts => git checkout HEAD -- vox-agents\/prompts/);
    expect(text).toMatch(/scripts\/linux\/self-play\.json is not committed.* => git add scripts\/linux\/self-play\.json/);
    expect(problems).toHaveLength(3);
    expect(await readFile(join(output, 'stale.txt'), 'utf8')).toBe('old');
  });

  it('ships every strategy table MCP reads, and setup validation rejects a damaged one', async () => {
    // A new table in mcp-server/docs/strategies must be added to strategyFiles.
    expect((await readdir(strategies)).filter(name => name.endsWith('.json')).sort()).toEqual([...strategyFiles].sort());
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    for (const name of strategyFiles) {
      const shipped = await readFile(join(output, 'mcp-server', 'docs', 'strategies', name), 'utf8');
      expect(shipped, name).toBe(await readFile(join(strategies, name), 'utf8'));
    }
    const flavors = JSON.parse(await readFile(join(output, 'mcp-server', 'docs', 'strategies', 'flavors.json'), 'utf8'));
    expect(Object.keys(flavors).length).toBeGreaterThan(0);
    await writeFile(join(output, 'mcp-server', 'docs', 'strategies', 'flavors.json'), '{"Offense": ');
    await rm(join(output, 'mcp-server', 'docs', 'strategies', 'economic.json'));
    const problems = (await validatePackage(output)).map(entry => entry.problem).join('\n');
    expect(problems).toMatch(/flavors\.json/);
    expect(problems).toMatch(/economic\.json/);
  });

  it('publishes a complete folder from the allowlist and replaces stale output', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    const shipped = await files(output);
    expect(shipped).toEqual(expect.arrayContaining([
      'setup.sh', 'Dockerfile', '.dockerignore', 'batch.sh', 'run-batch.sh',
      'scripts/vox-deorum.sh', 'scripts/maintenance/archive-raw.mjs', 'package.json', 'package-lock.json',
      'patches/a.patch', 'vox-agents/dist/portable/supervisor.js', 'vox-agents/configs/self-play.json', 'vox-agents/.env.default',
      'mcp-server/docs/strategies/event-categories.json', 'temp/vp64/release/bin/VP64Server.exe', 'temp/vp64/release/bin/helper.dll',
      'game/Assets/Maps/Map.lua', 'game/Locale/text.dat', 'game/Assets/DLC/VoxDeorum/VD.Civ5Pkg',
      'game/Assets/DLC/VoxDeorum/(2) Vox Populi/Communitu_79a.lua', 'scripts/.dll-cache/version.txt',
      'temp/vp64/release/bin/lua51_x64.dll', 'mcp-server/lua/a.lua', 'mcp-server/dist/index.js',
      'vox-agents/prompts/a.md', 'vox-agents/prompts/shared/b.md', 'vox-agents/dist-ui/index.html',
    ]));
    for (const decoy of ['stale.txt', 'vox-agents/.env', 'vox-agents/config.json', 'vox-agents/configs/experiment.json',
      'vox-agents/configs/self-play.seating.json', 'vox-agents/telemetry/game.db', 'mcp-server/archive/a.db',
      'temp/vp64/release/bin/VP64Server.pdb', 'game/Assets/Art/texture.dds',
      'temp/vp64/release/bin/server.cfg', 'temp/vp64/release/bin/.env', 'temp/vp64/release/bin/VP64Server.log',
      'temp/vp64/release/bin/game.db', 'vox-agents/prompts/.env', 'vox-agents/prompts/notes.log',
      'mcp-server/lua/session.db', 'mcp-server/dist/.env', 'mcp-server/dist/index.js.map', 'patches/local.txt',
      'vox-agents/dist-ui/.env', 'vox-agents/dist-ui/server.log']) {
      expect(shipped, decoy).not.toContain(decoy);
    }
    expect(shipped.some(file => file.includes('node_modules'))).toBe(false);
    for (const file of shipped) {
      expect(await readFile(join(output, file), 'utf8'), file).not.toContain('secret');
    }
    const cache = 'Documents/My Games/Sid Meier\'s Civilization 5/cache/';
    expect(shipped.filter(file => file.startsWith(cache)).sort())
      .toEqual(['Civ5DebugDatabase.db', 'Civ5ModsDatabase.db', 'Localization-Merged.db'].map(name => cache + name));
    expect(JSON.parse(await readFile(join(output, 'bridge-service', 'config.json'), 'utf8'))).toEqual({ tracked: 'bridge-service/config.json' });
    expect(JSON.parse(await readFile(join(output, 'package.json'), 'utf8')).scripts).toEqual({ postinstall: 'patch-package' });
    expect(await readFile(join(output, 'setup.sh'), 'utf8')).toBe('#!/usr/bin/env bash\necho setup\n');
    expect(await readFile(join(output, 'scripts', 'vox-deorum.sh'), 'utf8')).not.toContain('\r');
    expect(await readFile(join(output, 'scripts', '.dll-cache', 'version.txt'), 'utf8')).toBe('5.0.1\n');
    expect(await readFile(join(output, 'scripts', '.dll-cache', 'release-tag.txt'), 'utf8')).toBe('vd-x64-abc\n');
    expect(await exists(`${output}.staging`)).toBe(false);
  });

  it('records the checkout commit in the shipped version file for machines without Git', async () => {
    await prepareInputs();
    expect(await exportLinuxPackage(sources, output, readTracked, () => 'abc1234')).toEqual([]);
    expect(JSON.parse(await readFile(join(output, 'version.json'), 'utf8')))
      .toEqual({ major: 0, minor: 15, revision: 0, commit: 'abc1234' });
  });

  it('names a local gamecore by its digest when it is not the pinned release', async () => {
    await prepareInputs();
    await put(join(sources.repo, 'temp', 'vp64', 'release', 'bin', 'CvGameCore_Expansion2.dll'), 'local build');
    expect(await exportLinuxPackage(sources, output, readTracked)).toEqual([]);
    const digest = createHash('sha256').update('local build').digest('hex').slice(0, 12);
    expect(await readFile(join(output, 'scripts', '.dll-cache', 'release-tag.txt'), 'utf8')).toBe(`local-${digest}\n`);
  });

  it('keeps the previous folder when the staged one fails validation', async () => {
    await prepareInputs();
    const broken = (repo: string, path: string) => path.endsWith('self-play.json') ? '{' : readTracked(repo, path);
    const problems = await exportLinuxPackage(sources, output, broken);
    expect(problems.map(entry => entry.problem).join('\n')).toMatch(/self-play\.json/);
    expect(await readFile(join(output, 'stale.txt'), 'utf8')).toBe('old');
    expect(await exists(`${output}.staging`)).toBe(false);
  });
});
