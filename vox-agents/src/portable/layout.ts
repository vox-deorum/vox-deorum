/**
 * @module portable/layout
 *
 * One folder layout shared by the Windows exporter, Linux setup, the Linux launcher and
 * the standalone host. Every path is resolved from the installed code, so the folder can
 * move and the launcher can be called from any directory.
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** Package or checkout root: vox-agents/{src,dist}/portable sits three levels below it. */
export const packageRoot = resolve(import.meta.dirname, '../../..');

/** Linux and WSL run the standalone server under Wine from the exported folder. */
export function isPortable(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== 'win32';
}

/** Set by the Linux launcher once it holds the package lock and has reaped stale games. */
export const launcherOwnershipKey = 'VOX_DEORUM_LAUNCHER';

/** Set on every service the launcher starts to the package root; a later launch finds leftovers by it. */
export const packageMarkerKey = 'VOX_DEORUM_PACKAGE';

/** Set on every service to its workspace name, such as vox-agents. */
export const serviceMarkerKey = 'VOX_DEORUM_SERVICE';

/** Name of the Civ V per-user folder under Documents. */
export const civ5UserFolder = join('My Games', "Sid Meier's Civilization 5");

/** Select the checkout binaries built by build_vd.py, independently of the shipped layout. */
export function releaseBin(root = packageRoot): string {
  return process.env.VD_BUILD_DIR ? resolve(process.env.VD_BUILD_DIR, 'release', 'bin') : portableLayout(root).bin;
}

/** Paths inside the exported folder for a given root. */
export function portableLayout(root = packageRoot) {
  const documents = join(root, 'Documents');
  const userDir = join(documents, civ5UserFolder);
  return {
    root,
    documents,
    userDir,
    bin: join(root, 'temp', 'vp64', 'release', 'bin'),
    game: join(root, 'game'),
    gamedata: join(root, 'temp', 'gamedata'),
    prefix: join(root, '.wine'),
    runs: join(root, 'temp', 'runs'),
    logs: join(root, 'logs'),
    dllCache: join(root, 'scripts', '.dll-cache'),
    configs: join(root, 'vox-agents', 'configs'),
  };
}

/** The Civ V user folder MCP and the host share: DB_DOCUMENTS_PATH wins, else the package's Documents. */
export function portableUserDir(root = packageRoot): string {
  const documents = process.env.DB_DOCUMENTS_PATH ? resolve(process.env.DB_DOCUMENTS_PATH) : portableLayout(root).documents;
  return join(documents, civ5UserFolder);
}

/** Server binaries the host passes to VP64; all come from one Release build. */
export const serverFiles = {
  executable: 'VP64Server.exe',
  dll: 'CvGameCore_Expansion2.dll',
  lua_dll: 'lua51_x64.dll',
  db_dll: 'CvGameDatabase_x64.dll',
  loc_dll: 'CvLocalization_x64.dll',
} as const;

/** The gamecore in an installed VP64 folder, where the proxy beside that folder has the usual name. */
const installedGamecore = 'CvGameCore_Expansion2_x64.dll';

/** Name the server binaries of a folder, which is either a build's output or an installed VP64 folder. */
export function serverFilesIn(folder: string): Record<keyof typeof serverFiles, string> {
  return existsSync(join(folder, installedGamecore)) ? { ...serverFiles, dll: installedGamecore } : serverFiles;
}

/** Strategy tables MCP reads from mcp-server/docs/strategies (and Vox Agents reads event-categories.json). */
export const strategyFiles = [
  'economic.json', 'event-categories.json', 'flavors.json', 'grand-flavor.json', 'grand-strategy.json', 'military.json',
] as const;

/** The exported game data build lives under `temp/gamedata` with one pointer and one build folder. */
export const gameDataPointerFile = 'current.json';
export const gameDataManifestFile = 'manifest.json';
export const gameDataLogFile = 'build.log';
export const gameplayFile = 'Civ5DebugDatabase.db';
export const localizationFile = 'Localization-Merged.db';

/** The four files of one complete shipped game data build. */
export const shippedBuildFiles = [gameplayFile, localizationFile, gameDataManifestFile, gameDataLogFile] as const;
