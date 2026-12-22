import { copyFile, mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareStandalone, readSaveMods } from '../../../src/game/standalone-config.js';
import { resolveGameSettings } from '../../../src/game/game-settings.js';
import { resolveRetention } from '../../../src/game/retention.js';
import * as layout from '../../../src/portable/layout.js';
import { resolveGameDataInputs } from '../../../src/gamedata/inputs.js';
import { snapshotGameAssets } from '../../../src/gamedata/store.js';
import type { GameSettingsConfig } from '../../../src/types/config.js';
import { gameDataSql } from '../../helpers/game-data.js';
import { createGameDataInstall, requiredModIds, writeFixture } from '../../helpers/game-data-install.js';

// The mock tier does not build VP64Server.exe.
vi.mock('node:fs/promises', async importOriginal => ({
  ...await importOriginal<typeof import('node:fs/promises')>(), access: vi.fn()
}));

let root: string;

/** Make a database in the fixture's game data snapshot, or in its exported cache for Linux. */
function createDatabase(name: string, sql: string, folder: 'snapshot' | 'cache' = 'snapshot'): void {
  const db = new Database(join(root, folder, name));
  db.exec(sql);
  db.close();
}

const requiredMods = ['d1b6328c-ff44-4b0d-aad7-c657f83610cd|152|(1) CP', '8411a7a8-dad3-4622-a18e-fcc18324c799|17|(2) VP',
  '04c67ca5-d408-4b9e-be1b-bbc00e67fd8e|1|(5) VD'];

/** The host's game data snapshot, with the save header list its build manifest gives. */
const gameData = () => ({
  dir: join(root, 'snapshot'), saveMods: requiredMods,
});

/** A .Civ5Save header listing `mods`, as the game and the server write it, followed by a body. */
function saveHeader(mods: [id: string, version: number, name: string][]): Buffer {
  const number = (value: number) => { const bytes = Buffer.alloc(4); bytes.writeUInt32LE(value); return bytes; };
  const text = (value: string) => Buffer.concat([number(Buffer.byteLength(value)), Buffer.from(value)]);
  return Buffer.concat([
    Buffer.from('CIV5'), number(8), text('1.0.3.279'), text('403694'), number(120), Buffer.from([0]),
    ...['CIVILIZATION_ROME', 'HANDICAP_PRINCE', 'ERA_ANCIENT', 'ERA_MEDIEVAL', 'GAMESPEED_STANDARD', 'WORLDSIZE_SMALL',
      'Assets\\Maps\\Communitu_79a.lua'].map(text),
    number(1), Buffer.alloc(16, 7), number(1), text('Gods and Kings'),
    number(mods.length), ...mods.flatMap(([id, version, name]) => [text(id), number(version), text(name)]),
    text(''), text(''), text('PLAYERCOLOR_ROME'), Buffer.alloc(16), text('VP 5.0'), Buffer.from('body'),
  ]);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd-config-'));
  vi.stubEnv('LOCALAPPDATA', root);
  for (const folder of ['Vox Populi 64-bit patch', 'cache', 'snapshot', 'Assets', 'Locale', 'run',
    'MODS/(1) Community Patch', 'MODS/(2) Vox Populi']) {
    await mkdir(join(root, folder), { recursive: true });
  }
  await writeFile(join(root, 'Vox Populi 64-bit patch', 'installer-folders.txt'), `mygames\t${root}\r\ngamedir\t${root}\r\n`);
  const overlay = join(root, 'snapshot/game/Assets/DLC/VoxDeorum');
  await mkdir(join(overlay, '(2) Vox Populi'), { recursive: true });
  await writeFile(join(overlay, 'VD.Civ5Pkg'), '<Priority>9999</Priority>');
  await writeFile(join(overlay, '(2) Vox Populi/Communitu_79a.lua'), 'map');
  createDatabase('Civ5DebugDatabase.db', `CREATE TABLE CustomModOptions AS SELECT 'IPC_CHANNEL' Name, 1 Value;\n${gameDataSql}`);
  createDatabase('Localization-Merged.db', "CREATE TABLE Language_en_US AS SELECT 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF' Tag");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true });
});

/** Settings for eight built-in AI seats, as the session resolves them. */
const eightSeats = (game?: GameSettingsConfig, mapScript?: string) => resolveGameSettings({
  llmPlayers: Object.fromEntries(Array.from({ length: 8 }, (_, seat) => [seat, { strategist: 'none-strategist' }])),
  game, mapScript,
});

/** Prepare a new game and return its server.cfg lines without the mod list. */
async function newGameLines(settings: ReturnType<typeof eightSeats>): Promise<string[]> {
  const { configPath } = await prepareStandalone({
    runDir: join(root, 'run'), autosaveDir: root, prefix: 'vd-id', seeds: { map: 1, sync: 2 }, settings, gameData: gameData(),
  });
  return (await readFile(configPath, 'utf8')).trim().split('\n').filter(line => !line.startsWith('save_mod='));
}

/** The new-game lines a config without game settings wrote before shared settings, for eight seats. */
const todaysGameLines = ['map_script=Assets\\Maps\\Communitu_79a.lua', 'world_size=3', 'majors=8', 'city_states=16',
  'speed=2', 'era=0', 'handicap=3', 'climate=0', 'sea_level=1', 'victories=0,1,2,3,4',
  'seed_map=1', 'exe_seed=1', 'seed_sync=2'];

it('configures a paused Standard game with private assets and the snapshot build\'s mods in the save header', async () => {
  const runDir = join(root, 'run');
  const { configPath } = await prepareStandalone({
    runDir, autosaveDir: root, prefix: 'vd-id', seeds: { map: 417, sync: 4294967295 }, settings: eightSeats(), gameData: gameData(),
  });
  const lines = (await readFile(configPath, 'utf8')).split('\n');
  expect(lines).toEqual(expect.arrayContaining(['start_paused=1', 'world_size=3', 'majors=8', 'city_states=16',
    'seed_sync=4294967295', 'autosave_prefix=vd-id', `db=${join(runDir, 'Civ5DebugDatabase.db')}`]));
  expect(lines.filter(line => line.startsWith('save_mod='))).toEqual(requiredMods.map(mod => `save_mod=${mod}`));
  expect(await readFile(join(runDir, 'game/Assets/DLC/VoxDeorum/(2) Vox Populi/Communitu_79a.lua'), 'utf8')).toBe('map');
});

/** Read tactical flags, including any duplicates, from a launch or snapshot. */
function tacticalFlags(folder: string): unknown[] {
  const db = new Database(join(root, folder, 'Civ5DebugDatabase.db'), { readonly: true });
  try {
    return db.prepare("SELECT Value FROM CustomModOptions WHERE Name GLOB 'VOX_TACTICAL_*' ORDER BY Name").pluck().all();
  } finally {
    db.close();
  }
}

it.each([0, 1])('follows slot zero to major %i and keeps the same mask on recovery', async id => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(false);
  const settings = resolveGameSettings({
    llmPlayers: {
      0: { strategist: 'none-strategist', tacticalInference: true },
      1: { strategist: 'none-strategist' },
    },
    game: { tacticalDecoder: 'outcome', civilizations: { 0: 'CIVILIZATION_ROME', 1: 'CIVILIZATION_EGYPT' } },
  }, { 0: id, 1: 1 - id });
  expect(settings.tacticalInferencePlayers).toEqual([id]);
  expect(settings.civilizations[0]).toEqual({ seat: 0, type: 'CIVILIZATION_ROME' });
  await newGameLines(settings);
  expect(tacticalFlags('run')).toEqual([2, 3, 1 << id, 1]);
  await mkdir(join(root, 'recovery'));
  await prepareStandalone({
    runDir: join(root, 'recovery'), autosaveDir: root, prefix: 'vd-id', settings, gameData: gameData(), loadSave: 'checkpoint.Civ5Save',
  });
  expect(tacticalFlags('recovery')).toEqual([2, 3, 1 << id, 1]);
  expect(tacticalFlags('snapshot')).toEqual([]);
});

it('sets only the decoder without opting anyone in', async () => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(false);
  await newGameLines(eightSeats({ tacticalDecoder: 'greedy' }));
  expect(tacticalFlags('run')).toEqual([1]);
});

it('writes the ranked decoder and tuning and keeps them on recovery', async () => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(false);
  const settings = resolveGameSettings({
    llmPlayers: {
      0: { strategist: 'none-strategist', tacticalInference: true },
      1: { strategist: 'none-strategist' },
    },
    game: { tacticalDecoder: 'outcome-ranked', tacticalCandidates: 4, tacticalTemperature: 0.75 },
  });
  await newGameLines(settings);
  expect(tacticalFlags('run')).toEqual([4, 3, 3, 1, 1, 0.75]);
  await mkdir(join(root, 'recovery'));
  await prepareStandalone({
    runDir: join(root, 'recovery'), autosaveDir: root, prefix: 'vd-id', settings, gameData: gameData(), loadSave: 'checkpoint.Civ5Save',
  });
  expect(tacticalFlags('recovery')).toEqual([4, 3, 3, 1, 1, 0.75]);
  expect(tacticalFlags('snapshot')).toEqual([]);
});

it('writes the default ranked tuning when only the decoder is set', async () => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(false);
  await newGameLines(eightSeats({ tacticalDecoder: 'outcome-ranked' }));
  expect(tacticalFlags('run')).toEqual([4, 3, 1]);
});

it('rejects a ranked decoder on portable Linux', async () => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(true);
  await expect(newGameLines(eightSeats({ tacticalDecoder: 'outcome-ranked' }))).rejects.toThrow(/game\.tacticalDecoder/);
});

it('keeps the operational loop for a native-only player comparison', async () => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(false);
  const native = { strategist: 'none-strategist', tacticalInference: false };
  const settings = resolveGameSettings({ llmPlayers: { 0: native, 1: native } });
  expect(settings.tacticalInferencePlayers).toEqual([]);
  await newGameLines(settings);
  expect(tacticalFlags('run')).toEqual([0, 0, 1]);
});

it('rejects an explicit global off switch mixed with a player choice', () => {
  expect(() => resolveGameSettings({
    llmPlayers: { 0: { strategist: 'none-strategist', tacticalInference: true } },
    game: { tacticalInference: 0 },
  })).toThrow(/tacticalInference/);
});

it.each([1, 2] as const)('applies mode %i and enables the loop on a fresh launch and recovery', async tacticalInference => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(false);
  createDatabase('Civ5DebugDatabase.db', "INSERT INTO CustomModOptions VALUES ('VOX_TACTICAL_OPERATIONAL_LOOP', 0)");
  const settings = eightSeats({ tacticalInference });
  await newGameLines(settings);
  expect(tacticalFlags('run')).toEqual([tacticalInference, 1]);
  await mkdir(join(root, 'recovery'));
  await prepareStandalone({
    runDir: join(root, 'recovery'), autosaveDir: root, prefix: 'vd-id', settings, gameData: gameData(), loadSave: 'checkpoint.Civ5Save',
  });
  expect(tacticalFlags('recovery')).toEqual([tacticalInference, 1]);
  expect(tacticalFlags('snapshot')).toEqual([0]);
});

it.each([0, 2] as const)('rejects tactical inference mode %i on portable Linux', async tacticalInference => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(true);
  await expect(newGameLines(eightSeats({ tacticalInference }))).rejects.toThrow(/game\.tacticalInference/);
});

it('keeps snapshot defaults on omission and switches off only inference for zero', async () => {
  vi.spyOn(layout, 'isPortable').mockReturnValue(false);
  createDatabase('Civ5DebugDatabase.db', "INSERT INTO CustomModOptions VALUES ('VOX_TACTICAL_INFERENCE', 2), ('VOX_TACTICAL_OPERATIONAL_LOOP', 1)");
  await newGameLines(eightSeats());
  expect(tacticalFlags('run')).toEqual([2, 1]);
  await newGameLines(eightSeats({ tacticalInference: 0 }));
  expect(tacticalFlags('run')).toEqual([0, 1]);
  expect(tacticalFlags('snapshot')).toEqual([2, 1]);
});

it('copies private databases from the snapshot, never from the desktop cache', async () => {
  // A desktop cache without Vox Deorum data would fail the VD data check if it were read.
  createDatabase('Civ5DebugDatabase.db', 'CREATE TABLE CustomModOptions(Name, Value)', 'cache');
  const runDir = join(root, 'run');
  await prepareStandalone({ runDir, autosaveDir: root, prefix: 'vd-id', seeds: { map: 1, sync: 2 }, settings: eightSeats(), gameData: gameData() });
  const copy = new Database(join(runDir, 'Civ5DebugDatabase.db'));
  copy.exec("UPDATE CustomModOptions SET Value = 0 WHERE Name = 'IPC_CHANNEL'");
  copy.close();
  const snapshot = new Database(join(root, 'snapshot', 'Civ5DebugDatabase.db'), { readonly: true });
  expect(snapshot.prepare("SELECT Value FROM CustomModOptions WHERE Name = 'IPC_CHANNEL'").pluck().get()).toBe(1);
  snapshot.close();
});

it('prepares recovery with the selected scripts even after the installed mod is replaced, and the next game uses the new version', async () => {
  // Community Patch v2 is activated and v3 is installed beside it, each in its own folder with its own scripts.
  const folders = createGameDataInstall(join(root, 'install'));
  writeFixture(join(folders.userDir, 'MODS/CP v2/Lua/patch.lua'), 'v2');
  writeFixture(join(folders.userDir, 'MODS/CP v3/Lua/patch.lua'), 'v3');
  writeFixture(join(folders.userDir, 'MODS/VP/Maps/Communitu_79a.lua'), 'map');
  writeFixture(join(folders.userDir, 'MODS/VD/Lua/VoxDeorumReference.lua'), 'reference');
  const manifest = { ...await resolveGameDataInputs(folders), errors: 0 };
  const runDir = join(root, 'run');
  const dir = join(root, 'snapshot');
  await rm(join(dir, 'game'), { recursive: true });
  await snapshotGameAssets(manifest, dir);
  const options = { runDir, autosaveDir: root, prefix: 'vd-id', loadSave: join(root, 'test.Civ5Save'), gameData: { dir, saveMods: manifest.saveMods } };
  await prepareStandalone(options);
  const overlay = join(runDir, 'game/Assets/DLC/VoxDeorum');
  expect(await readFile(join(overlay, 'CP v2/Lua/patch.lua'), 'utf8')).toBe('v2');
  expect(await readFile(join(overlay, 'VP/Maps/Communitu_79a.lua'), 'utf8')).toBe('map');
  expect(await readFile(join(overlay, 'VD/Lua/VoxDeorumReference.lua'), 'utf8')).toBe('reference');
  expect((await readdir(overlay)).sort()).toEqual(['CP v2', 'VD', 'VD.Civ5Pkg', 'VP']);

  // The CP update removes v2, and VP and the base map also change in place.
  await rm(join(folders.userDir, 'MODS/CP v2'), { recursive: true });
  writeFixture(join(folders.userDir, 'MODS/VP/Maps/Communitu_79a.lua'), 'new map');
  writeFixture(join(folders.gameDir, 'Assets/Maps/Fixture.lua'), '4');
  const activations = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
  activations.prepare('UPDATE Mods SET Version = ? WHERE ModID = ?').run('3', requiredModIds[0]);
  activations.close();
  await rm(runDir, { recursive: true });
  await mkdir(runDir);
  await prepareStandalone(options);
  expect(await readFile(join(overlay, 'CP v2/Lua/patch.lua'), 'utf8')).toBe('v2');
  expect(await readFile(join(overlay, 'VP/Maps/Communitu_79a.lua'), 'utf8')).toBe('map');
  expect(await readFile(join(runDir, 'game/Assets/Maps/Fixture.lua'), 'utf8')).toBe('3');

  // A new host resolves a new manifest and stages the new files.
  const next = { ...await resolveGameDataInputs(folders), errors: 0 };
  expect(next.saveMods).toContain(`${requiredModIds[0]}|3|CP v3`);
  const nextDir = join(root, 'next-snapshot');
  await snapshotGameAssets(next, nextDir);
  for (const file of ['Civ5DebugDatabase.db', 'Localization-Merged.db']) await copyFile(join(dir, file), join(nextDir, file));
  await rm(runDir, { recursive: true });
  await mkdir(runDir);
  await prepareStandalone({ ...options, gameData: { dir: nextDir, saveMods: next.saveMods } });
  expect(await readFile(join(overlay, 'CP v3/Lua/patch.lua'), 'utf8')).toBe('v3');
  expect(await readFile(join(overlay, 'VP/Maps/Communitu_79a.lua'), 'utf8')).toBe('new map');
  expect(await readFile(join(overlay, 'VD/Lua/VoxDeorumReference.lua'), 'utf8')).toBe('reference');
  expect((await readdir(overlay)).sort()).toEqual(['CP v3', 'VD', 'VD.Civ5Pkg', 'VP']);
});

it('reads the mod list of a save header in its stored form', async () => {
  const file = join(root, 'game.Civ5Save');
  await writeFile(file, saveHeader([
    ['{D1B6328C-FF44-4B0D-AAD7-C657F83610CD}', 152, '(1) Community Patch'], ['8411a7a8-dad3-4622-a18e-fcc18324c799', 17, 'Name|with bars'],
  ]));
  expect(await readSaveMods(file)).toEqual(['d1b6328c-ff44-4b0d-aad7-c657f83610cd|152|(1) Community Patch',
    '8411a7a8-dad3-4622-a18e-fcc18324c799|17|Name|with bars']);
  await writeFile(file, saveHeader([]).subarray(0, 40));
  await expect(readSaveMods(file)).rejects.toThrow(/header is cut short/);
});

it('names the snapshot, not desktop Civ V, when a game\'s copy lacks Vox Deorum data', async () => {
  createDatabase('Civ5DebugDatabase.db', "UPDATE CustomModOptions SET Value = 0 WHERE Name = 'IPC_CHANNEL'");
  const options = { runDir: join(root, 'run'), autosaveDir: root, prefix: 'vd-id', loadSave: join(root, 'test.Civ5Save') };
  const failure = prepareStandalone({ ...options, gameData: gameData() });
  await expect(failure).rejects.toThrow(`Missing Vox Deorum data in ${join(root, 'run', 'Civ5DebugDatabase.db')}. ` +
    `This game's game data snapshot in ${join(root, 'snapshot')} is damaged, so the game cannot continue. Start a new game.`);
});

it('refuses to recover a game whose snapshot is gone', async () => {
  await rm(join(root, 'snapshot'), { recursive: true });
  const loadSave = join(root, 'test.Civ5Save');
  await expect(prepareStandalone({ runDir: join(root, 'run'), autosaveDir: root, prefix: 'vd-id', loadSave, gameData: gameData() }))
    .rejects.toThrow(/game data snapshot in .*snapshot is missing or incomplete/);
  await expect(readFile(join(root, 'run', 'server.cfg'))).rejects.toThrow();
});

it('names the host in host.lua and adds the live save and capture choices only for a retained game', async () => {
  const runDir = join(root, 'run');
  const options = { runDir, autosaveDir: root, prefix: 'VD-id', seeds: { map: 1, sync: 2 }, settings: eightSeats(), gameData: gameData() };
  await prepareStandalone(options);
  expect(await readFile(join(runDir, 'host.lua'), 'utf8')).toBe('VoxDeorumHost = "VD-id"\n');
  await prepareStandalone({ ...options, retention: resolveRetention({ saves: 'none', rlRecording: true }) });
  expect(await readFile(join(runDir, 'host.lua'), 'utf8'))
    .toBe('VoxDeorumHost = "VD-id"\nVoxDeorumRetention = { saves = "none", rlRecording = true }\n');
});

it.each([true, 'dll'])('writes detailed DLL logs only for the explicit logs mode (%s)', async logs => {
  const { configPath } = await prepareStandalone({
    runDir: join(root, 'run'), autosaveDir: root, prefix: 'vd-id', seeds: { map: 1, sync: 2 },
    settings: eightSeats(), gameData: gameData(), retention: resolveRetention({ logs }),
  });
  const lines = (await readFile(configPath, 'utf8')).split('\n');
  expect(lines.includes('dll_logs=1')).toBe(logs === 'dll');
});

it('lets the checkpoint supply seeds and mod metadata on reload', async () => {
  const loadSave = join(root, 'test.Civ5Save');
  const { configPath } = await prepareStandalone({ runDir: join(root, 'run'), autosaveDir: root, prefix: 'vd-id', loadSave, gameData: gameData() });
  const config = await readFile(configPath, 'utf8');
  expect(config).toContain(`load_save=${loadSave}`);
  expect(config).not.toMatch(/^(save_mod|seed_sync|seed_map)=/m);
});

it('converts every absolute server path at the Wine boundary and copies game files from the snapshot', async () => {
  const runDir = join(root, 'run with spaces');
  await mkdir(runDir);
  const { configPath } = await prepareStandalone({
    runDir, autosaveDir: join(root, 'auto saves'), prefix: 'vd-id', seeds: { map: 1, sync: 2 }, settings: eightSeats(),
    gameData: gameData(), toGamePaths: async paths => paths.map(path => `Z:${path}`),
  });
  const lines = (await readFile(configPath, 'utf8')).trim().split('\n');
  expect(lines.filter(line => line.startsWith('save_mod=')).map(line => line.split('|').at(-1))).toEqual(['(1) CP', '(2) VP', '(5) VD']);
  const settings = Object.fromEntries(lines.filter(line => !line.startsWith('save_mod=')).map(line => line.split(/=(.*)/s).slice(0, 2)));
  for (const key of ['run_dir', 'game_dir', 'db', 'loc_db', 'dll', 'lua_dll', 'db_dll', 'loc_dll', 'autosave_dir', 'lua_probe']) {
    expect(settings[key], key).toMatch(/^Z:/);
  }
  expect(settings.game_dir).toBe(`Z:${join(runDir, 'game')}`);
  expect(settings.map_script).toBe('Assets\\Maps\\Communitu_79a.lua');
  expect(settings.seed_map).toBe('1');
  expect(await readFile(join(runDir, 'game/Assets/DLC/VoxDeorum/VD.Civ5Pkg'), 'utf8')).toBe('<Priority>9999</Priority>');
});

it('writes the same new-game lines as before for a config without game settings, in the same order', async () => {
  const lines = await newGameLines(eightSeats());
  expect(lines.slice(lines.indexOf('map_script=Assets\\Maps\\Communitu_79a.lua'))).toEqual(todaysGameLines);
});

it('writes the same lines for a top-level mapScript as for the same game.mapScript', async () => {
  const top = await newGameLines(eightSeats(undefined, 'Assets/Maps/Continents.lua'));
  expect(top).toContain('map_script=Assets\\Maps\\Continents.lua');
  expect(top.filter(line => !line.startsWith('map_script='))).toEqual(
    (await newGameLines(eightSeats())).filter(line => !line.startsWith('map_script=')));
  expect(await newGameLines(eightSeats({ mapScript: 'Assets/Maps/Continents.lua' }))).toEqual(top);
});

it('writes every configured setting as the game database ID, and a civilization only for configured seats', async () => {
  const lines = await newGameLines(eightSeats({
    mapSize: 'Large', cityStates: 3, difficulty: 'Immortal', speed: 'Quick', era: 'Classical', climate: 'Tropical',
    seaLevel: 'High', victories: ['Domination'], civilizations: { 0: 'CIVILIZATION_ENGLAND', 7: 'CIVILIZATION_ROME' },
  }));
  expect(lines).toEqual(expect.arrayContaining(['world_size=4', 'city_states=3', 'handicap=6', 'speed=3', 'era=1',
    'climate=1', 'sea_level=2', 'victories=2', 'slot0_civ=5', 'slot7_civ=30', 'majors=8']));
  expect(lines.filter(line => /^slot\d+_civ=/.test(line))).toHaveLength(2);
});

it('uses the chosen size for the default city-state count', async () => {
  expect(await newGameLines(eightSeats({ mapSize: 'Huge' }))).toEqual(expect.arrayContaining(['world_size=5', 'city_states=24']));
});

it.each([
  ['CIVILIZATION_RMOE', 'game.civilizations[1]: CIVILIZATION_RMOE is unknown'],
  ['CIVILIZATION_MINOR', 'game.civilizations[1]: CIVILIZATION_MINOR is not a playable major civilization'],
  ['CIVILIZATION_HUMAN_ONLY', 'game.civilizations[1]: CIVILIZATION_HUMAN_ONLY cannot be played by the AI'],
  ['CIVILIZATION_LEADERLESS', 'game.civilizations[1]: CIVILIZATION_LEADERLESS has no leader'],
  ['CIVILIZATION_BROKEN_LINK', 'game.civilizations[1]: CIVILIZATION_BROKEN_LINK has no leader'],
])('refuses %s before writing server.cfg', async (type, message) => {
  await expect(newGameLines(eightSeats({ civilizations: { 1: type } }))).rejects.toThrow(message);
  await expect(readFile(join(root, 'run', 'server.cfg'))).rejects.toThrow();
});

it('names the field when the game data lacks a type key', async () => {
  createDatabase('Civ5DebugDatabase.db', "DELETE FROM HandicapInfos WHERE Type = 'HANDICAP_DEITY'");
  await expect(newGameLines(eightSeats({ difficulty: 'Deity' }))).rejects.toThrow('game.difficulty: HANDICAP_DEITY is not in the game data');
});
