/** Listing the installed map scripts from a fixture installation. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { listMaps } from '../../../src/game/map-options.js';

const playable = 'function GetMapScriptInfo()\n  return { Name = "x" }\nend';
let root: string;

/** Write one fixture file below the root. */
async function file(path: string, content = playable) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), content);
}

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'vd-maps-')); });
afterEach(() => rm(root, { recursive: true, force: true }));

it('lists playable maps of the game, its DLC and Vox Populi once each, by name', async () => {
  await file('game/Assets/Maps/Continents.lua');
  await file('game/Assets/Maps/Continental_Drift.lua');
  await file('game/Assets/Maps/Helper.lua', 'function Shared() end');
  await file('game/Assets/Maps/Online.lua', 'function GetMapScriptInfo() return { SupportsSinglePlayer = false } end');
  await file('game/Assets/Maps/Earth.Civ5Map');
  await file('game/Assets/DLC/DLC_SP_Maps/Maps/Small_World.lua');
  await file('user/MODS/(2) Vox Populi/Mapscripts/Communitu_79a.lua');
  await file('user/MODS/(2) Vox Populi/Mapscripts/continental_drift.lua');
  await file('user/MODS/(2) Vox Populi/Mapscripts/EMP/PangaeaPlus.lua');
  await file('user/MODS/(5) Vox Deorum/Mapscripts/Vox_Deorum.lua');

  const maps = await listMaps({ gameDir: join(root, 'game'), userDir: join(root, 'user') });

  expect(maps.map(map => map.name.toLowerCase())).toEqual(['communitu 79a', 'continental drift', 'continents', 'pangaea plus', 'small world']);
  expect(maps.find(map => map.name === 'Communitu 79a')?.script).toBe('Assets\\Maps\\Communitu_79a.lua');
  expect(maps.find(map => map.name === 'Small World')?.script).toBe('Assets\\DLC\\DLC_SP_Maps\\Maps\\Small_World.lua');
});

it('offers a built-in list with Communitu when the installation has no maps', async () => {
  const maps = await listMaps({ gameDir: join(root, 'missing'), userDir: join(root, 'missing') });
  expect(maps.map(map => map.script)).toContain('Assets\\Maps\\Communitu_79a.lua');
});
