/**
 * The real build worker against a fixture game install with the player's VP64 folder. The main
 * thread makes the build with a faked server, so the worker has a finished one to reuse.
 */

import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { processManager } from '../../../src/agents/runtime/process-manager.js';
import { buildGameOptions } from '../../../src/game/game-options.js';
import { voxDeorumMods, type GameDataFolders } from '../../../src/gamedata/inputs.js';
import { ensureGameData } from '../../../src/gamedata/store.js';
import { packageRoot, serverFiles } from '../../../src/portable/layout.js';
import { createGameDataInstall, euiCompatibilityId, installMod, requiredModIds, writeFixture } from '../../helpers/game-data-install.js';
import { buildMapsSql, optionNames, optionTablesSql } from '../../helpers/game-options-data.js';

vi.mock('node:child_process', async importOriginal => ({
  ...await importOriginal<typeof import('node:child_process')>(), spawn: vi.fn(),
}));

let root: string;
let store: string;
let folders: GameDataFolders;

beforeEach(() => {
  const parent = join(packageRoot, 'temp');
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(join(parent, 'game-options-test-'));
  store = join(root, 'store');
  folders = createGameDataInstall(join(root, 'install'));
  installMod(folders, 'EUI', euiCompatibilityId, 1, requiredModIds[1], '');
  renameSync(join(folders.binDir, serverFiles.dll), join(folders.binDir, 'CvGameCore_Expansion2_x64.dll'));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});

it('reads the options of a finished build, made with the installed gamecore and mods Civ V has not enabled', async () => {
  const text = new Map(optionNames.filter(([language]) => language === 'en_US').map(([, tag, name]) => [tag, name]));
  writeFixture(join(folders.gameDir, 'Assets/Gameplay/XML/NewText/en_US/options.xml'), `<GameData><Language_en_US>${
    [...text].map(([tag, name]) => `<Row Tag="${tag}" Text="${name}"/>`).join('')}</Language_en_US></GameData>`);
  rmSync(join(folders.userDir, 'cache'), { recursive: true });
  let gamecore = '';
  vi.mocked(spawn).mockImplementation(((_executable: string, [, config]: string[]) => {
    const settings = Object.fromEntries(readFileSync(config, 'utf8').trim().split('\n').map(line => line.split('=') as [string, string]));
    gamecore = basename(settings.dll);
    expect(readFileSync(settings.dll, 'utf8')).toBe('binary');
    const db = new Database(settings.db);
    db.exec(`${optionTablesSql} ${buildMapsSql}`);
    db.close();
    writeFixture(join(settings.run_dir, 'database-built-v1.ok'), '');
    const server = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    queueMicrotask(() => server.emit('close', 0));
    return server;
  }) as unknown as typeof spawn);
  await ensureGameData(join(root, 'copy'), { store, folders, selection: voxDeorumMods });
  expect(gamecore).toBe('CvGameCore_Expansion2_x64.dll');

  const options = await buildGameOptions({ store, folders });
  expect(options.maps.map(map => map.name)).toEqual(['Boreal for VP', 'Highlands for VP', 'Shuffle']);
  expect(options.civilizations.map(civilization => civilization.name)).toContain('The Zulus');
});

it('gives the reason when the game files cannot be read', async () => {
  rmSync(join(folders.userDir, 'MODS'), { recursive: true });
  await expect(buildGameOptions({ store, folders })).rejects.toThrow(/missing from .*MODS/);
});

it('stops at shutdown while another copy of Vox Deorum holds the store', async () => {
  mkdirSync(store, { recursive: true });
  const other = new Database(join(store, 'lock.db'));
  other.exec('BEGIN IMMEDIATE');
  try {
    const register = vi.spyOn(processManager, 'register');
    // The worker's log reaches this thread's output, and says when it waits for the store.
    vi.stubEnv('LOG_LEVEL', 'info');
    const output = vi.spyOn(process.stdout, 'write');
    const build = buildGameOptions({ store, folders }).then(() => 'built', (error: Error) => error.message);
    await vi.waitFor(() => expect(output.mock.calls.join('')).toMatch(/waiting/), { timeout: 10_000 });
    await register.mock.calls[0][1]();
    expect(await build).toMatch(/aborted/);
  } finally {
    other.close();
  }
});
