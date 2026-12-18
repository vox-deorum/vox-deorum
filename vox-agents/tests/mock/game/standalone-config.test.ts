import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareStandalone } from '../../../src/game/standalone-config.js';

// The mock tier does not build VP64Server.exe.
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(), access: vi.fn()
}));

let root: string;

/** Make a minimal desktop cache in a private fixture. */
function createDatabase(name: string, sql: string): void {
  const db = new Database(join(root, 'cache', name));
  db.exec(sql);
  db.close();
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd-config-'));
  vi.stubEnv('LOCALAPPDATA', root);
  for (const folder of ['Vox Populi 64-bit patch', 'cache', 'Assets', 'Locale', 'run',
    'MODS/(1) Community Patch', 'MODS/(2) Vox Populi']) {
    await mkdir(join(root, folder), { recursive: true });
  }
  await writeFile(join(root, 'Vox Populi 64-bit patch', 'installer-folders.txt'), `mygames\t${root}\r\ngamedir\t${root}\r\n`);
  await writeFile(join(root, 'MODS/(2) Vox Populi/Communitu_79a.lua'), 'map');
  createDatabase('Civ5DebugDatabase.db', "CREATE TABLE CustomModOptions AS SELECT 'IPC_CHANNEL' Name, 1 Value");
  createDatabase('Localization-Merged.db', "CREATE TABLE Language_en_US AS SELECT 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF' Tag");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true });
});

it('configures a paused Standard game with private assets and only gameplay mods in the save header', async () => {
  createDatabase('Civ5ModsDatabase.db', `
    CREATE TABLE Mods(ModID, Version, Activated, Title);
    INSERT INTO Mods VALUES
      ('04c67ca5-d408-4b9e-be1b-bbc00e67fd8e',1,1,'(5) VD'),
      ('8411a7a8-dad3-4622-a18e-fcc18324c799',17,1,'(2) VP'),
      ('d1b6328c-ff44-4b0d-aad7-c657f83610cd',152,1,'(1) CP'),
      ('ui',1,1,'UI');
    CREATE TABLE ModProperties AS
      SELECT ModID, Version, 'Name' Name, Title Value FROM Mods UNION ALL
      SELECT ModID, Version, 'AffectsSavedGames', IIF(ModID='ui','0','1') FROM Mods;
  `);
  const runDir = join(root, 'run');
  const { configPath } = await prepareStandalone({ runDir, autosaveDir: root, prefix: 'vd-id', seeds: { map: 417, sync: 4294967295 } });
  const lines = (await readFile(configPath, 'utf8')).split('\n');
  expect(lines).toEqual(expect.arrayContaining(['start_paused=1', 'world_size=3', 'majors=8', 'city_states=16',
    'seed_sync=4294967295', 'autosave_prefix=vd-id', `db=${join(runDir, 'Civ5DebugDatabase.db')}`]));
  expect(lines.filter(line => line.startsWith('save_mod=')).map(line => line.split('|').at(-1)))
    .toEqual(['(1) CP', '(2) VP', '(5) VD']);
  expect(await readFile(join(runDir, 'game/Assets/DLC/VoxDeorum/(2) Vox Populi/Communitu_79a.lua'), 'utf8')).toBe('map');
});

it('lets the checkpoint supply seeds and mod metadata on reload', async () => {
  const loadSave = join(root, 'test.Civ5Save');
  const { configPath } = await prepareStandalone({ runDir: join(root, 'run'), autosaveDir: root, prefix: 'vd-id', loadSave });
  const config = await readFile(configPath, 'utf8');
  expect(config).toContain(`load_save=${loadSave}`);
  expect(config).not.toMatch(/^(save_mod|seed_sync|seed_map)=/m);
});

it('converts every absolute server path at the Wine boundary and uses the prepared game in place', async () => {
  createDatabase('Civ5ModsDatabase.db', `
    CREATE TABLE Mods(ModID, Version, Activated, Title);
    INSERT INTO Mods VALUES
      ('04c67ca5-d408-4b9e-be1b-bbc00e67fd8e',1,1,'(5) VD'),
      ('8411a7a8-dad3-4622-a18e-fcc18324c799',17,1,'(2) VP'),
      ('d1b6328c-ff44-4b0d-aad7-c657f83610cd',152,1,'(1) CP');
    CREATE TABLE ModProperties AS
      SELECT ModID, Version, 'Name' Name, Title Value FROM Mods UNION ALL
      SELECT ModID, Version, 'AffectsSavedGames', '1' FROM Mods;
  `);
  const runDir = join(root, 'run with spaces');
  await mkdir(runDir);
  const preparedGame = join(root, 'prepared game');
  const { configPath } = await prepareStandalone({
    runDir, autosaveDir: join(root, 'auto saves'), prefix: 'vd-id', seeds: { map: 1, sync: 2 }, preparedGame,
    toGamePaths: async paths => paths.map(path => `Z:${path}`),
  });
  const settings = Object.fromEntries((await readFile(configPath, 'utf8')).trim().split('\n')
    .filter(line => !line.startsWith('save_mod=')).map(line => line.split(/=(.*)/s).slice(0, 2)));
  for (const key of ['run_dir', 'game_dir', 'db', 'loc_db', 'dll', 'lua_dll', 'db_dll', 'loc_dll', 'autosave_dir', 'lua_probe']) {
    expect(settings[key], key).toMatch(/^Z:/);
  }
  expect(settings.game_dir).toBe(`Z:${preparedGame}`);
  expect(settings.map_script).toBe('Assets\\Maps\\Communitu_79a.lua');
  expect(settings.seed_map).toBe('1');
  await expect(readFile(join(runDir, 'game/Assets/DLC/VoxDeorum/VD.Civ5Pkg'))).rejects.toThrow();
});
