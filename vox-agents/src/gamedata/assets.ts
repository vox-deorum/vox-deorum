import { mkdir, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { readInput, scriptModIds, type GameDataInputs, type InputFile } from './inputs.js';

/** Stage the same VFS for the database scan and the game, reading only the exact assets described by its build. */
export async function snapshotGameAssets(manifest: GameDataInputs, destination: string): Promise<void> {
  const game = join(destination, 'game');
  /** Copy a manifest file, rejecting changed bytes instead of pairing them with old rules. */
  const copy = async (file: InputFile, target: string) => {
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, readInput(manifest, file));
  };
  for (const file of manifest.nativeAssets) await copy(file, join(game, file.path));
  const overlay = join(game, 'Assets', 'DLC', 'VoxDeorum');
  await mkdir(overlay, { recursive: true });
  await writeFile(join(overlay, 'VD.Civ5Pkg'), '<Priority>9999</Priority>');
  for (const mod of manifest.mods.filter(mod => scriptModIds.includes(mod.id))) {
    const scripts = mod.files.filter(file => /\.lua$/i.test(file.path));
    if (scripts.length === 0) continue;
    const folder = join(overlay, basename(mod.directory));
    await mkdir(folder, { recursive: true });
    for (const file of scripts) await copy(file, join(folder, relative(mod.directory, file.path)));
  }
}
