import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, type ChildProcess } from 'node:child_process';
import Database from 'better-sqlite3';
import { buildGameData, gameplayFile, localizationFile } from '../../../src/gamedata/build.js';
import { resolveGameDataInputs, type GameDataFolders } from '../../../src/gamedata/inputs.js';
import { ensureGameData, GameDataError, snapshotFiles } from '../../../src/gamedata/store.js';
import { coreFiles } from '../../../src/gamedata/core-files.js';
import { packageRoot, serverFiles } from '../../../src/portable/layout.js';
import {
  createGameDataInstall, mockDatabaseServer, queryRows, requiredModIds, writeFixture,
} from '../../helpers/game-data-install.js';
import { launchMockFixture } from '../../helpers/launch-mock-fixture.mjs';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn(),
}));

const voxAgentsRoot = fileURLToPath(new URL('../../..', import.meta.url));
let root: string;
let store: string;
let folders: GameDataFolders;

/** Ensure the game data for the fixture install into a fresh destination under the test root. */
function ensure(name: string) {
  return ensureGameData(join(root, name), { store, folders });
}

/** The fingerprint `current.json` points at. */
function pointer(): string {
  return JSON.parse(readFileSync(join(store, 'current.json'), 'utf8')).fingerprint;
}

/** Folders in the store: published builds and partial or failed ones. */
function storeFolders(): string[] {
  return readdirSync(store, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
}

/** Count the database-only server runs, one per build. */
function builds(): number {
  return vi.mocked(spawn).mock.calls.length;
}

/**
 * Hold the store lock from another process, as a launch building or copying would. The OS
 * releases it if the process is killed.
 */
async function holdStoreLock(): Promise<{ child: ChildProcess; exited: Promise<unknown> }> {
  const { spawn: realSpawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
  mkdirSync(store, { recursive: true });
  const script = `const Database = require('better-sqlite3');
const db = new Database(process.env.LOCK_PATH, { timeout: 0 });
db.exec('BEGIN IMMEDIATE');
process.stdout.write('locked\\n');
process.stdin.resume();
process.stdin.on('end', () => { db.exec('ROLLBACK'); db.close(); process.exit(0); });`;
  const child = launchMockFixture(() => realSpawn(process.execPath, ['-e', script], {
    cwd: voxAgentsRoot, env: { ...process.env, LOCK_PATH: join(store, 'lock.db') }, stdio: ['pipe', 'pipe', 'pipe'],
  }));
  const exited = new Promise(resolve => child.once('exit', resolve));
  await new Promise<void>((resolve, reject) => {
    let output = '';
    child.stdout!.on('data', chunk => { output += String(chunk); if (output.includes('locked')) resolve(); });
    child.stderr!.on('data', chunk => { output += String(chunk); });
    void exited.then(() => reject(new Error(`The lock holder exited early:\n${output}`)));
  });
  return { child, exited };
}

/** Whether a promise is still pending after the store has had time for several lock retries. */
async function stillPending(promise: Promise<unknown>): Promise<boolean> {
  let settled = false;
  promise.then(() => { settled = true; }, () => { settled = true; });
  await new Promise(resolve => setTimeout(resolve, 800));
  return !settled;
}

beforeEach(() => {
  const parent = join(packageRoot, 'temp');
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(join(parent, 'gamedata-store-test-'));
  store = join(root, 'store');
  folders = createGameDataInstall(join(root, 'install'));
  vi.mocked(spawn).mockReset();
  mockDatabaseServer('success');
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));

describe('game data store', () => {
  it('builds once, then copies the same build to each caller while nothing changes', async () => {
    const first = await ensure('a');
    expect(builds()).toBe(1);
    expect(readdirSync(join(root, 'a')).sort()).toEqual([...snapshotFiles].sort());
    expect(queryRows(join(root, 'a', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base', 'package', 'cp2', 'vp', 'vd'].map(Value => ({ Value })));
    expect(JSON.parse(readFileSync(join(root, 'a', 'manifest.json'), 'utf8')).fingerprint).toBe(first.fingerprint);
    expect(pointer()).toBe(first.fingerprint);
    expect(storeFolders()).toEqual([first.fingerprint]);
    expect(readdirSync(join(store, first.fingerprint)).sort()).toEqual(['build.log', ...snapshotFiles].sort());

    const second = await ensure('b');
    expect(builds()).toBe(1);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(readFileSync(join(root, 'b', gameplayFile))).toEqual(readFileSync(join(root, 'a', gameplayFile)));
  });

  it.each([
    ['a mod file', () => writeFixture(join(folders.userDir, 'MODS/VD/action.sql'), "INSERT INTO ValuesTable VALUES ('vd2')")],
    ['a user text file', () => writeFixture(join(folders.userDir, 'Text/user.xml'), '<GameData/>')],
    ['package text', () => writeFixture(join(folders.gameDir, 'Assets/DLC/Fixture/Text/en_US/text.xml'), '<GameData/>')],
    ['base game data', () => writeFixture(join(folders.gameDir, coreFiles[0]), '<GameData/>')],
    ['the Release server', () => writeFixture(join(folders.binDir, serverFiles.dll), 'rebuilt')],
    ['the mod selection', () => {
      const db = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
      db.prepare('UPDATE Mods SET Version = 3 WHERE ModID = ?').run(requiredModIds[0]);
      db.close();
    }],
  ])('rebuilds after a change to %s and prunes the older build', async (_input, change) => {
    const first = await ensure('a');
    change();
    const second = await ensure('b');
    expect(builds()).toBe(2);
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(pointer()).toBe(second.fingerprint);
    expect(storeFolders()).toEqual([second.fingerprint]);
    // The first caller's copy is its own; the change never reaches it.
    expect(JSON.parse(readFileSync(join(root, 'a', 'manifest.json'), 'utf8')).fingerprint).toBe(first.fingerprint);
  });

  it('lists the versions the build used in the save header, in name order', async () => {
    const first = await ensure('a');
    expect(first.manifest.saveMods).toEqual([
      `${requiredModIds[0]}|2|CP v2`, `${requiredModIds[2]}|1|VD`, `${requiredModIds[1]}|1|VP`,
    ]);
    rmSync(join(folders.userDir, 'MODS/CP v2'), { recursive: true });
    const second = await ensure('b');
    expect(second.manifest.saveMods[0]).toBe(`${requiredModIds[0]}|3|CP v3`);
    expect(queryRows(join(root, 'b', gameplayFile), 'SELECT Value FROM ValuesTable')).toContainEqual({ Value: 'cp3' });
    expect(JSON.parse(readFileSync(join(root, 'b', 'manifest.json'), 'utf8')).saveMods).toEqual(second.manifest.saveMods);
  });

  it('never falls back to the previous build when a rebuild fails, and keeps it in place', async () => {
    const first = await ensure('a');
    writeFixture(join(folders.userDir, 'MODS/VD/action.sql'), "INSERT INTO ValuesTable VALUES ('vd2')");
    mockDatabaseServer('failure');
    const failure = ensure('b');
    await expect(failure).rejects.toBeInstanceOf(GameDataError);
    await expect(failure).rejects.toThrow(/^Game data: The server rejected the game data.*server\.log/);
    expect(existsSync(join(root, 'b'))).toBe(false);
    expect(pointer()).toBe(first.fingerprint);
    expect(storeFolders()).toContain(first.fingerprint);
    // The failed build keeps its logs until the next successful launch.
    expect(storeFolders().filter(name => name.startsWith('build-'))).toHaveLength(1);

    mockDatabaseServer('success');
    const fixed = await ensure('c');
    expect(queryRows(join(root, 'c', gameplayFile), 'SELECT Value FROM ValuesTable')).toContainEqual({ Value: 'vd2' });
    expect(storeFolders()).toEqual([fixed.fingerprint]);
  });

  it('names the build log, not desktop Civ V, when an edited Vox Deorum file drops its data', async () => {
    const first = await ensure('a');
    writeFixture(join(folders.userDir, 'MODS/VD/action.sql'), "DELETE FROM CustomModOptions WHERE Name = 'IPC_CHANNEL'");
    const failure = ensure('b');
    await expect(failure).rejects.toBeInstanceOf(GameDataError);
    const message = await failure.catch((error: Error) => error.message);
    const build = storeFolders().find(name => name.startsWith('build-'))!;
    expect(message).toBe(`Game data: Missing Vox Deorum data in ${join(store, build, gameplayFile)}. Check that Vox Deorum's ` +
      `database files in MODS still add it (file errors, if any, are in ${join(store, build, 'build.log')}), then launch again.`);
    expect(message).not.toMatch(/Load the mods/);
    expect(readFileSync(join(store, build, 'build.log'), 'utf8')).toContain('Missing Vox Deorum data');
    expect(pointer()).toBe(first.fingerprint);
  });

  it('names a selection failure with its fix', async () => {
    const db = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
    db.prepare('UPDATE Mods SET Activated = 0 WHERE ModID = ?').run(requiredModIds[2]);
    db.close();
    await expect(ensure('a')).rejects.toThrow(/^Game data: Vox Deorum is not enabled in Civ V's Mods menu\. Start Civ V, enable Vox Deorum in Mods, then exit\.$/);
    expect(builds()).toBe(0);
  });

  it('serializes concurrent launches: one builds and the other reuses its build', async () => {
    const [a, b] = await Promise.all([ensure('a'), ensure('b')]);
    expect(builds()).toBe(1);
    expect(a.fingerprint).toBe(b.fingerprint);
    for (const name of ['a', 'b']) expect(readdirSync(join(root, name)).sort()).toEqual([...snapshotFiles].sort());
  });

  it('keeps an older build while another process copies it, then prunes it', async () => {
    const first = await ensure('a');
    writeFixture(join(folders.userDir, 'Text/user.xml'), '<GameData/>');
    const { child, exited } = await holdStoreLock();
    const launch = ensure('b');
    expect(await stillPending(launch)).toBe(true);
    expect(builds()).toBe(1);
    expect(readdirSync(join(store, first.fingerprint)).sort()).toEqual(['build.log', ...snapshotFiles].sort());
    child.stdin!.end();
    await exited;
    const second = await launch;
    expect(storeFolders()).toEqual([second.fingerprint]);
  });

  it('takes over from a builder killed before publication, ignoring its partial build', async () => {
    const { child, exited } = await holdStoreLock();
    const partial = join(store, 'build-killed');
    mkdirSync(partial);
    writeFileSync(join(partial, gameplayFile), 'half written');
    const launch = ensure('a');
    expect(await stillPending(launch)).toBe(true);
    child.kill('SIGKILL');
    await exited;
    const result = await launch;
    expect(builds()).toBe(1);
    expect(queryRows(join(root, 'a', gameplayFile), 'SELECT Value FROM ValuesTable')).toContainEqual({ Value: 'vd' });
    expect(storeFolders()).toEqual([result.fingerprint]);
  });

  it('reuses a complete build left by a crash between its rename and the pointer update', async () => {
    const first = await ensure('a');
    writeFixture(join(folders.userDir, 'MODS/VD/action.sql'), "INSERT INTO ValuesTable VALUES ('vd2')");
    const inputs = await resolveGameDataInputs(folders);
    const temporary = join(store, 'build-crashed');
    await buildGameData(inputs, temporary);
    renameSync(temporary, join(store, inputs.fingerprint));
    expect(pointer()).toBe(first.fingerprint);
    vi.mocked(spawn).mockClear();

    const second = await ensure('b');
    expect(builds()).toBe(0);
    expect(second.fingerprint).toBe(inputs.fingerprint);
    expect(pointer()).toBe(inputs.fingerprint);
    expect(queryRows(join(root, 'b', gameplayFile), 'SELECT Value FROM ValuesTable')).toContainEqual({ Value: 'vd2' });
    expect(storeFolders()).toEqual([inputs.fingerprint]);
  });

  it('rebuilds a published folder that is missing a database', async () => {
    const first = await ensure('a');
    rmSync(join(store, first.fingerprint, localizationFile));
    const second = await ensure('b');
    expect(builds()).toBe(2);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(readdirSync(join(root, 'b')).sort()).toEqual([...snapshotFiles].sort());
  });

  it('rebuilds a published folder that is missing its build log before copying a snapshot with the log', async () => {
    const first = await ensure('a');
    rmSync(join(store, first.fingerprint, 'build.log'));
    const second = await ensureGameData(join(root, 'b'), { store, folders, includeBuildLog: true });
    expect(builds()).toBe(2);
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(readdirSync(join(root, 'b')).sort()).toEqual(['build.log', ...snapshotFiles].sort());
    expect(readFileSync(join(root, 'b', 'build.log'), 'utf8')).toMatch(/Built in/);
    expect(existsSync(join(store, second.fingerprint, 'build.log'))).toBe(true);
  });
});
