/**
 * @module game/map-options
 *
 * Lists the map scripts a new game can use, read from the installed game without starting it.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MapOption } from '../types/api.js';
import { createLogger } from '../utils/logger.js';
import { mapName } from './game-settings.js';
import { getStandaloneFolders } from './standalone-config.js';

const logger = createLogger('MapOptions');

/** Maps offered when no installation is found: common base game scripts and Vox Populi's own. */
const builtInMaps = [
  'Amazon_XP', 'Arborea', 'Archipelago', 'Boreal', 'Communitu_79a', 'Continental_Drift', 'Continents',
  'ContinentsPlus', 'Donut', 'Europe', 'Four_Corners', 'Fractal', 'Frontier', 'Great_Plains_XP', 'Highlands',
  'InlandSea', 'Lakes', 'Large_Islands', 'North_vs_South', 'Pangaea', 'PangaeaPlus', 'Rainforest', 'Ring',
  'Sandstorm', 'Skirmish', 'Terra', 'West_vs_East',
];

/** Sort maps by the name a player sees. */
function byName(left: MapOption, right: MapOption): number {
  return left.name.localeCompare(right.name);
}

/** The .lua files directly in a folder, or none when it is missing. */
async function luaFiles(folder: string): Promise<string[]> {
  const files = await readdir(folder).catch(() => [] as string[]);
  return files.filter(file => /\.lua$/i.test(file));
}

/** Whether a script is a map a single player can choose. Civ V reads the same function. */
async function isPlayableMap(file: string): Promise<boolean> {
  const script = await readFile(file, 'utf8').catch(() => '');
  return /function\s+GetMapScriptInfo\b/.test(script) && !/SupportsSinglePlayer\s*=\s*false/.test(script);
}

/**
 * List the installed map scripts by name, one for each file name. A Vox Populi map gets the short
 * `Assets\Maps` path, which the launch script resolves to the mod's file by its name.
 *
 * @param folders - The game and user folders; found from the installation when omitted
 */
export async function listMaps(folders?: { gameDir: string; userDir: string }): Promise<MapOption[]> {
  const maps = new Map<string, MapOption>();
  try {
    const { gameDir, userDir } = folders ?? await getStandaloneFolders();
    const modMaps = join(userDir, 'MODS', '(2) Vox Populi', 'Mapscripts');
    const packages = await readdir(join(gameDir, 'Assets', 'DLC')).catch(() => [] as string[]);
    const sources = [
      { folder: modMaps, prefix: 'Assets\\Maps' },
      { folder: join(modMaps, 'EMP'), prefix: 'Assets\\Maps' },
      { folder: join(gameDir, 'Assets', 'Maps'), prefix: 'Assets\\Maps' },
      ...packages.sort().map(name => ({ folder: join(gameDir, 'Assets', 'DLC', name, 'Maps'), prefix: `Assets\\DLC\\${name}\\Maps` })),
    ];
    for (const { folder, prefix } of sources) {
      for (const file of await luaFiles(folder)) {
        const key = file.toLowerCase();
        if (maps.has(key) || !await isPlayableMap(join(folder, file))) continue;
        maps.set(key, { script: `${prefix}\\${file}`, name: mapName(file) });
      }
    }
  } catch (error) {
    logger.debug('No Civ V installation to read maps from; using the built-in list', error);
  }
  const found = [...maps.values()];
  return (found.length ? found : builtInMaps.map(name => ({ script: `Assets\\Maps\\${name}.lua`, name: mapName(name) }))).sort(byName);
}
