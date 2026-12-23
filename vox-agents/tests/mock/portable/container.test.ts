import { spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exportLinuxPackage } from '../../../src/portable/export.js';
import { validatePackage } from '../../../src/portable/validate.js';
import { buildFixture, files, readTracked } from '../../helpers/export-fixture.js';
import { mockDatabaseServer } from '../../helpers/game-data-install.js';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: vi.fn(),
}));

const repo = join(import.meta.dirname, '..', '..', '..', '..');
const linux = join(repo, 'scripts', 'linux');

let root: string;

/** Convert one Docker ignore pattern to a regular expression over relative paths. */
function dockerPattern(pattern: string): RegExp {
  let source = '^';
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        index++;
        if (pattern[index + 1] === '/') {
          index++;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += /[.+^${}()|[\]\\]/.test(char) ? `\\${char}` : char;
    }
  }
  return new RegExp(`${source}$`);
}

/** Apply a .dockerignore file to fixture paths in order, as Docker's pattern matcher does. */
function filterDockerContext(paths: string[], ignore: string): string[] {
  const rules = ignore.replace(/\r\n/g, '\n').split('\n').map(line => line.trim())
    .filter(line => line && !line.startsWith('#')).map(line => {
      const negated = line.startsWith('!');
      return { include: negated, pattern: dockerPattern(negated ? line.slice(1) : line) };
    });
  return paths.filter(path => {
    let included = true;
    for (const rule of rules) {
      if (rule.pattern.test(path)) included = rule.include;
    }
    return included;
  });
}

/** Expand a shell brace expression such as `mcp-server/{logs,archive,data}`. */
function expandBraces(token: string): string[] {
  const match = /^(.*)\{([^{}]+)\}(.*)$/.exec(token);
  if (!match) return [token];
  return match[2].split(',').flatMap(part => expandBraces(match[1] + part + match[3]));
}

/** The allowed files and excluded decoys of an exported Linux folder. */
function exportFixture(): { allowed: string[]; excluded: string[] } {
  const allowed = [
    'package.json', 'package-lock.json', 'version.json', 'patches/a.patch',
    'batch.sh', 'setup.sh', 'scripts/vox-deorum.sh', 'scripts/maintenance/archive-raw.mjs',
    'docs/developers/vox-agents/newspaper/writing.md',
    'temp/gamedata/current.json',
    'temp/gamedata/abc123/Civ5DebugDatabase.db', 'temp/gamedata/abc123/Localization-Merged.db',
    'temp/gamedata/abc123/manifest.json', 'temp/gamedata/abc123/build.log',
    'temp/vp64/release/bin/VP64Server.exe', 'temp/vp64/release/bin/CvGameCore_Expansion2.dll',
    'game/Assets/Maps/Communitu_79a.lua', 'game/Assets/DLC/VoxDeorum/VD.Civ5Pkg',
    'bridge-service/package.json', 'bridge-service/config.json', 'bridge-service/dist/index.js',
    'mcp-server/package.json', 'mcp-server/config.json', 'mcp-server/dist/index.js',
    'mcp-server/docs/strategies/flavors.json', 'mcp-server/lua/GetGameState.lua',
    'vox-agents/package.json', 'vox-agents/.env.default', 'vox-agents/configs/self-play.json',
    'vox-agents/dist/portable/validate.js', 'vox-agents/dist/portable/supervisor.js',
    'vox-agents/prompts/a.md', 'vox-agents/cache/mcp-tools.json',
    'vox-agents/scripts/StartGame.template.lua',
  ];
  const excluded = [
    'Documents/My Games/Sid Meier\'s Civilization 5/cache/Civ5DebugDatabase.db',
    'Documents/My Games/Sid Meier\'s Civilization 5/cache/Localization-Merged.db',
    'Documents/My Games/Sid Meier\'s Civilization 5/cache/Civ5ModsDatabase.db',
    'Documents/My Games/Sid Meier\'s Civilization 5/ModdedSaves/single/auto/VD-a-1.Civ5Save',
    'temp/gamedata/lock.db', 'temp/gamedata/current.json.tmp', 'temp/gamedata/build-abc/build.log',
    'temp/runs/VD-a/Civ5DebugDatabase.db', 'temp/vp64/release/bin/VP64Server.pdb',
    'temp/vp64/release/bin/server.cfg', 'temp/vp64/debug/bin/VP64Server.exe',
    '.wine/drive_c/windows/win.ini', 'logs/launcher.log', 'node_modules/a/index.js',
    'vox-agents/.env', 'vox-agents/config.json', 'vox-agents/configs/experiment.json',
    'mcp-server/archive/a.db', 'vox-agents/dist/portable/validate.js.map',
  ];
  return { allowed, excluded };
}

/** Every file and parent folder in the filtered image, plus node_modules from npm ci. */
function imagePathSet(filtered: string[]): Set<string> {
  const paths = new Set<string>(filtered);
  for (const path of filtered) {
    const parts = path.split('/');
    for (let index = 1; index < parts.length; index++) paths.add(parts.slice(0, index).join('/'));
  }
  paths.add('node_modules');
  return paths;
}

/** Build a complete real mock export under the test root and return its folder. */
async function realExport(): Promise<string> {
  const base = join(root, 'real');
  const sources = await buildFixture(base);
  const output = join(base, 'export');
  expect(await exportLinuxPackage(sources, output, readTracked, () => 'abc')).toEqual([]);
  return output;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd container '));
  vi.mocked(spawn).mockReset();
  mockDatabaseServer('success');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('container image context', () => {
  it('includes the shipped pointer, exact build files and server binaries, and excludes desktop caches and local state', async () => {
    const ignore = await readFile(join(linux, '.dockerignore'), 'utf8');
    const { allowed, excluded } = exportFixture();
    const kept = filterDockerContext([...allowed, ...excluded], ignore);
    expect(kept.sort()).toEqual([...allowed].sort());
  });

  it('validates a filtered real mock export and checks the shipped build in setup and the image', async () => {
    const ignore = await readFile(join(linux, '.dockerignore'), 'utf8');
    const dockerfile = (await readFile(join(linux, 'Dockerfile'), 'utf8')).replace(/\r\n/g, '\n');
    const setup = await readFile(join(linux, 'setup.sh'), 'utf8');
    const exported = await realExport();
    const filtered = filterDockerContext(await files(exported), ignore);
    const imagePaths = imagePathSet(filtered);

    const lines = dockerfile.split('\n');
    for (const line of lines) {
      if (!line.startsWith('COPY ') || line.includes('--from=')) continue;
      const tokens = line.slice(5).trim().split(/\s+/);
      const sources = tokens.slice(0, -1);
      for (const source of sources) {
        if (source === '.') continue;
        if (source.includes('*')) {
          const pattern = dockerPattern(source);
          expect(filtered.some(path => pattern.test(path)), source).toBe(true);
        } else {
          expect(imagePaths.has(source.replace(/\/$/, '')), source).toBe(true);
        }
      }
    }
    const copyAll = lines.findIndex(line => line.trim() === 'COPY . .');
    const validateImage = lines.findIndex(line => line.includes('node vox-agents/dist/portable/validate.js --runtime'));
    expect(copyAll).toBeGreaterThan(-1);
    expect(validateImage).toBeGreaterThan(copyAll);
    // VDRL's Puma workers run their W&B tracker in /opt/vd-python, which the image installs apart from the export.
    const trackerRuntime = lines.findIndex(line => line.includes('/opt/vd-python') && line.includes('wandb'));
    expect(trackerRuntime).toBeGreaterThan(-1);
    expect(trackerRuntime).toBeLessThan(copyAll);

    const image = join(root, 'image');
    await mkdir(image, { recursive: true });
    for (const path of filtered) {
      const destination = join(image, path);
      await mkdir(dirname(destination), { recursive: true });
      await copyFile(join(exported, path), destination);
    }
    expect(await validatePackage(image)).toEqual([]);

    expect(setup).toContain('say "4/4 Checking the folder"');
    const setupCheck = setup.indexOf('node vox-agents/dist/portable/validate.js --runtime');
    expect(setupCheck).toBeGreaterThan(setup.indexOf('say "4/4 Checking the folder"'));
    expect(setup).not.toMatch(/Civ5ModsDatabase|Documents\/.*cache/);
  });

  it('copies the shipped temp folder and builds a private worker layout when the image has no Documents tree', async () => {
    const ignore = await readFile(join(linux, '.dockerignore'), 'utf8');
    const script = (await readFile(join(linux, 'batch.sh'), 'utf8')).replace(/\r\n/g, '\n');
    const { allowed, excluded } = exportFixture();
    const filtered = filterDockerContext([...allowed, ...excluded], ignore);
    const imagePaths = imagePathSet(filtered);
    expect([...imagePaths].some(path => path === 'Documents' || path.startsWith('Documents/'))).toBe(false);

    const copyMatch = /^cp -R \/opt\/vd\/\{([^}]+)\}\s+\.$/m.exec(script);
    expect(copyMatch).not.toBeNull();
    const copies = copyMatch![1].split(',').map(entry => entry.trim());
    expect(copies).toEqual(['bridge-service', 'mcp-server', 'vox-agents', 'scripts', 'temp', 'version.json', 'package.json']);
    expect(script).not.toContain('/opt/vd/Documents');
    for (const source of copies) expect(imagePaths.has(source), source).toBe(true);

    const linkMatch = /^ln -s \/opt\/vd\/\{([^}]+)\}\s+\.$/m.exec(script);
    expect(linkMatch).not.toBeNull();
    const links = linkMatch![1].split(',').map(entry => entry.trim());
    expect(links).toEqual(['node_modules', 'game', 'docs']);
    for (const source of links) expect(imagePaths.has(source), source).toBe(true);

    const userdirMatch = /^userdir="([^"]+)"$/m.exec(script);
    expect(userdirMatch?.[1]).toBe("Documents/My Games/Sid Meier's Civilization 5");
    const userdir = userdirMatch![1];
    const mkdirUser = script.indexOf('mkdir -p "$userdir"');
    const loopStart = script.indexOf('for path in');
    expect(mkdirUser).toBeGreaterThan(-1);
    expect(mkdirUser).toBeLessThan(loopStart);

    const loopMatch = /for path in([\s\S]*?); do([\s\S]*?)done/.exec(script);
    expect(loopMatch).not.toBeNull();
    const header = loopMatch![1].replace(/\n/g, ' ').replace(/\\/g, '').replace(/"/g, '');
    const tokens = header.split(/\s+/).filter(Boolean);
    const mutable = tokens.flatMap(expandBraces).map(token => token.replace('$userdir', userdir));
    expect(mutable).toEqual(['logs', 'bridge-service/logs', 'mcp-server/logs', 'mcp-server/archive', 'mcp-server/data',
      'vox-agents/logs', 'vox-agents/telemetry', 'temp/runs',
      `${userdir}/ModdedSaves`, `${userdir}/VoxDeorumRL`]);
    const body = loopMatch![2];
    expect(body).toContain('if [[ -n $name ]]');
    expect(body).toContain('mkdir -p "$path"');
    expect(body).toMatch(/mkdir -p "\$out\/\$path"[\s\S]*ln -s "\$out\/\$path" "\$path"/);

    expect(script).toContain('if ! mountpoint -q /results || [[ ! -w /results ]]');
    expect(script).toContain('out=$(mktemp -d /results/batch.XXXXXXXX)');
    expect(script).toContain('experiment="/results/$name"');
    expect(script).toContain('mkdir -p "$experiment" || [[ ! -w $experiment ]]');
    expect(script).toContain('export VD_AUTOPLAY_DIR="$experiment"');
    expect(script).toMatch(/mkdir -p vox-agents\/configs[\s\S]*cp -- "\$config" "vox-agents\/configs\/\$config_name"/);
    expect(script).toContain('cp version.json "$out/"');
  });
});
