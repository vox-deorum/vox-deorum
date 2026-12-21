import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { getStandaloneFolders } from '../game/standalone-config.js';
import { portableLayout, serverFiles } from '../portable/layout.js';
import { coreFiles } from './core-files.js';
import { packedMembers, readPackedMember, type PackedMember } from './fpk.js';
import { child, descendants, readXml, value, type Element } from './xml.js';

export interface GameDataFolders {
  gameDir: string;
  userDir: string;
  binDir: string;
}

export interface InputFile {
  root: keyof GameDataFolders;
  path: string;
  digest: string;
  /** Windows FILETIME as a decimal string, for core ScannedFiles only. */
  dateTime?: string;
  packed?: PackedMember;
}

interface Activation { id: string; version: string; name: string }

export interface InstalledMod {
  id: string;
  version: string;
  name: string;
  directory: string;
  manifest: InputFile;
  affectsSavedGames: boolean;
  after: string[];
  blockedDlc: { id: string; min: number; max: number }[];
  actions: InputFile[];
  files: InputFile[];
  mapEntries: InputFile[];
}

interface PackageText { language: string; name: string; description: string }

export interface InstalledPackage {
  id: string;
  version: number;
  priority: number;
  manifest: InputFile;
  active: boolean;
  firaxis: boolean;
  upgrade: boolean;
  names: PackageText[];
  actions: InputFile[];
  text: InputFile[];
  unitArt: CoreFile[];
  landmarkArt: CoreFile[];
  mapFolders: string[];
}

export interface CoreFile {
  logical: string;
  file?: InputFile;
  unscanned?: boolean;
}

export interface GameDataInputs {
  folders: GameDataFolders;
  fingerprint: string;
  builderVersion: number;
  parserVersion: string;
  sqliteVersion: string;
  /** The normalized `VD_GAMEDATA_MODS` list of an explicit build; absent for a desktop build. */
  selection?: string[];
  /** The selected mods in Mods menu or list order, with the versions chosen. */
  activated: Activation[];
  mods: InstalledMod[];
  packages: InstalledPackage[];
  saveMods: string[];
  inventory: InputFile[];
  coreSchema: InputFile;
  applicationVersion: string;
  localizationSchema: InputFile;
  packageSchema: InputFile;
  core: CoreFile[];
  baseText: InputFile[];
  userText: InputFile[];
  nativeAssets: InputFile[];
  binaries: InputFile[];
  mapScripts: string[];
  notices: string[];
}

const communityPatchId = 'd1b6328c-ff44-4b0d-aad7-c657f83610cd';
const voxPopuliId = '8411a7a8-dad3-4622-a18e-fcc18324c799';
const voxDeorumId = '04c67ca5-d408-4b9e-be1b-bbc00e67fd8e';

/** Mods whose Lua scripts a standalone game stages so its VFS can include them. */
export const scriptModIds = [communityPatchId, voxPopuliId, voxDeorumId];

/** Mods whose map entry points a standalone game offers alongside its own maps. */
const mapScriptModIds = [communityPatchId, voxPopuliId];

const requiredMods = {
  [communityPatchId]: 'Community Patch',
  [voxPopuliId]: 'Vox Populi',
  [voxDeorumId]: 'Vox Deorum',
};

/** VP - EUI Compatibility Files, whose installer leaves out the top-level LUA folders of CP and VP. */
const euiCompatibilityId = '24923240-e4fb-4bf6-8f0e-6e5b6cf4d3c2';

/** The environment setting that selects the game data mods in place of Civ V's Mods menu. */
export const modSelectionSetting = 'VD_GAMEDATA_MODS';

const expectedSelection = 'Expected comma-separated mod IDs from the mods\' .modinfo files, such as ' +
  'd1b6328c-ff44-4b0d-aad7-c657f83610cd,8411a7a8-dad3-4622-a18e-fcc18324c799,' +
  '24923240-e4fb-4bf6-8f0e-6e5b6cf4d3c2,04c67ca5-d408-4b9e-be1b-bbc00e67fd8e';

/**
 * Read the ordered mod IDs of `VD_GAMEDATA_MODS`, lowercased and trimmed. Unset or blank returns
 * null, which selects the mods enabled in Civ V's Mods menu.
 */
export function readModSelection(text = process.env[modSelectionSetting]): string[] | null {
  if (!text?.trim()) return null;
  const ids = text.split(',').map(entry => entry.trim().toLowerCase());
  ids.forEach((id, index) => {
    if (!id) throw new Error(`${modSelectionSetting} entry ${index + 1} is empty. ${expectedSelection}`);
    const first = ids.indexOf(id);
    if (first < index) throw new Error(`${modSelectionSetting} lists ${id} twice (entries ${first + 1} and ${index + 1}). Remove one.`);
  });
  return ids;
}

/** A mod's display name from its manifest, or empty when it has none. */
function modName(manifest?: Element): string {
  const properties = manifest && child(manifest, 'Properties');
  return properties ? value(properties, 'Name') : '';
}

/** Refuse a mod list without Community Patch, Vox Populi and Vox Deorum, with the fix for its source. */
function requireMods(activated: Activation[], explicit: boolean): void {
  for (const [id, name] of Object.entries(requiredMods)) {
    if (activated.some(row => row.id === id)) continue;
    throw new Error(explicit ? `${modSelectionSetting} must select ${name} (${id}). Add its ID.`
      : `${name} is not enabled in Civ V's Mods menu. Start Civ V, enable ${name} in Mods, then exit.`);
  }
}

/** The Tablet package, which desktop shows inactive and no enabled mod blocks. */
const inactivePackageId = 'CBE91AF606834326BC7758BB489E509F';

/** Normalize the separators of paths stored in the input description. */
function normalized(path: string): string {
  return path.replaceAll('\\', '/');
}

/** Compare names in the case-insensitive order of the Windows filesystem. */
function pathOrder(a: string, b: string): number {
  const x = a.toLowerCase(), y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : a < b ? -1 : a > b ? 1 : 0;
}

/** Traverse an input tree in a stable order. */
function files(root: string, optional = false): string[] {
  if (optional && !existsSync(root)) return [];
  try {
    return readdirSync(root, { withFileTypes: true }).sort((a, b) => pathOrder(a.name, b.name))
      .flatMap(entry => {
        const path = join(root, entry.name);
        return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
      });
  } catch (error) {
    throw new Error(`Cannot read ${root}. Verify the game files in Steam.`, { cause: error });
  }
}

/** Hash the exact bytes of an input file or an ordered inventory. */
function digest(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/** Give a source-specific repair when an installed input is unreadable. */
function unreadable(root: keyof GameDataFolders, path: string, cause: unknown): Error {
  const fix = root === 'binDir' ? 'Rebuild the Release server: cd civ5-dll; .\\build_vd.cmd --release'
    : root === 'gameDir' ? 'Verify the game files in Steam.' : 'Reinstall the mod or restore the user text file.';
  return new Error(`Cannot read ${path}. ${fix}`, { cause });
}

/** Read one input, rejecting a changed source instead of silently consuming it. */
export function readInput(inputs: Pick<GameDataInputs, 'folders'>, file: InputFile): Buffer {
  const path = join(inputs.folders[file.root], file.path);
  let bytes: Buffer;
  try {
    bytes = file.packed ? readPackedMember(path, file.packed) : readFileSync(path);
  } catch (error) {
    throw unreadable(file.root, path, error);
  }
  if (digest(bytes) !== file.digest) throw new Error(`Game data input changed: ${path}. Resolve the inputs again.`);
  return bytes;
}

/** Read Civ V's activated IDs and versions, in its mod database order. */
function activations(userDir: string): Activation[] {
  const path = join(userDir, 'cache', 'Civ5ModsDatabase.db');
  let rows: Activation[];
  try {
    const db = new Database(path, { readonly: true, fileMustExist: true });
    try {
      rows = db.prepare(`SELECT lower(m.ModID) AS id, CAST(m.Version AS TEXT) AS version,
        coalesce(n.Value, m.ModID) AS name FROM Mods m
        LEFT JOIN ModProperties n ON m.ModID = n.ModID AND m.Version = n.Version AND n.Name = 'Name'
        WHERE m.Activated ORDER BY m.RowID`).all() as Activation[];
    } finally { db.close(); }
  } catch (error) {
    throw new Error(`Cannot read ${path}. Start Civ V, enable the mods and exit.`, { cause: error });
  }
  return rows;
}

/**
 * Resolve the current installed files exactly once, without using desktop data caches. With a
 * `selection` of mod IDs (by default from `VD_GAMEDATA_MODS`), the listed mods come from the
 * installed manifests and Civ V's mod database is never opened; null selects the Mods menu's mods.
 */
export async function resolveGameDataInputs(folders?: GameDataFolders,
  selection: string[] | null = readModSelection()): Promise<GameDataInputs> {
  if (!folders) folders = { ...await getStandaloneFolders(), binDir: portableLayout().bin };
  folders = { gameDir: resolve(folders.gameDir), userDir: resolve(folders.userDir), binDir: resolve(folders.binDir) };
  const inventory = new Map<string, InputFile>();
  const notices: string[] = [];
  /** Record a file's bytes and any metadata consumed by the builder. */
  function record(root: keyof GameDataFolders, path: string, scanned = false, packed?: PackedMember): InputFile {
    const logical = normalized(relative(folders![root], path));
    const key = root + ':' + logical + (packed ? ':' + packed.name : '');
    let entry = inventory.get(key);
    if (!entry) {
      try {
        entry = { root, path: logical, digest: digest(packed ? readPackedMember(path, packed) : readFileSync(path)), packed };
        inventory.set(key, entry);
      } catch (error) {
        throw unreadable(root, path, error);
      }
    }
    if (scanned) entry.dateTime = packed ? '0' : String(statSync(path, { bigint: true }).mtimeNs / 100n + 116444736000000000n);
    return entry;
  }
  const modRoot = join(folders.userDir, 'MODS');
  // Desktop mode reads the Mods menu before the installed mods, so its errors keep their order.
  const menu = selection ? undefined : activations(folders.userDir);
  if (menu) requireMods(menu, false);
  const modFiles = files(modRoot, true);
  const candidates = modFiles.filter(file => /\.modinfo$/i.test(file)).map(path => {
    let source: string;
    try { source = readFileSync(path, 'utf8'); }
    catch (error) { throw unreadable('userDir', path, error); }
    const manifest = readXml(source);
    return { path, manifest, id: manifest.attributes.id?.toLowerCase(), version: manifest.attributes.version };
  });
  /** The installed copies of a mod, highest version first, then in folder order. */
  const installed = (id: string) => candidates.filter(candidate => candidate.id === id && /^\d+$/.test(candidate.version))
    .sort((a, b) => Number(b.version) - Number(a.version) ||
      pathOrder(normalized(relative(modRoot, a.path)), normalized(relative(modRoot, b.path))));
  const activated = menu ?? selection!.map((id, index) => {
    const best = installed(id)[0];
    if (!best) throw new Error(`${modSelectionSetting} entry ${index + 1}: no installed mod has ID "${id}" in ${modRoot}. ${expectedSelection}`);
    return { id, version: best.version, name: modName(best.manifest) || id };
  });
  if (selection) requireMods(activated, true);
  const selected = activated.map(active => {
    const matches = installed(active.id);
    const chosen = matches.find(item => item.version === active.version) ?? matches[0];
    if (!chosen) throw new Error(`Enabled mod ${active.name} is missing from ${modRoot}. Reinstall the mod or disable it in Civ V.`);
    if (matches.filter(item => item.version === chosen.version).length > 1)
      notices.push(`Multiple copies of ${active.name} v${chosen.version}: using ${normalized(relative(modRoot, chosen.path))}`);
    if (chosen.version !== active.version) notices.push(`${active.name}: activated v${active.version}, using installed v${chosen.version}`);
    const directory = dirname(chosen.path);
    const manifest = record('userDir', chosen.path);
    const xml = readXml(readInput({ folders }, manifest).toString('utf8'));
    const properties = child(xml, 'Properties')!;
    const name = value(properties, 'Name');
    if (selection) {
      // Civ V refuses to enable a mod without its dependencies; a reference only orders mods both selected.
      for (const dependency of child(xml, 'Dependencies')?.children.filter(item => item.name === 'Mod') ?? []) {
        const id = dependency.attributes.id.toLowerCase();
        if (selection.includes(id)) continue;
        const label = dependency.attributes.title || modName(installed(id)[0]?.manifest) || id;
        throw new Error(`${modSelectionSetting}: ${name} depends on ${label === id ? id : `${label} (${id})`}, ` +
          `which the list does not select. Add its ID to ${modSelectionSetting}.`);
      }
    }
    const after = ['Dependencies', 'References'].flatMap(key => child(xml, key)?.children
      .filter(item => item.name === 'Mod').map(item => item.attributes.id.toLowerCase()) ?? []);
    const blockedDlc = (child(xml, 'Blocks')?.children ?? []).filter(item => item.name === 'Dlc')
      .map(item => ({
        id: item.attributes.id.replace(/[{}-]/g, '').toUpperCase(),
        min: Number(item.attributes.minversion ?? 0), max: Number(item.attributes.maxversion ?? 2147483647),
      }));
    const actions = descendants(xml, 'OnModActivated').flatMap(node => node.children
      .filter(item => item.name === 'UpdateDatabase').map(item => record('userDir', join(directory, item.text))));
    const contents = files(directory);
    if (selection) {
      // Desktop installs may lack declared files Civ V never loads, but an explicit list names exact
      // copies. The EUI installer intentionally leaves out the top-level LUA folders of CP and VP.
      const euiOmits = selection.includes(euiCompatibilityId) && [communityPatchId, voxPopuliId].includes(active.id);
      const present = new Set(contents.map(path => normalized(relative(directory, path)).toLowerCase()));
      for (const file of child(xml, 'Files')?.children.filter(item => item.name === 'File') ?? []) {
        const logical = normalized(file.text).toLowerCase();
        if (present.has(logical) || (euiOmits && logical.split('/')[0] === 'lua')) continue;
        throw unreadable('userDir', join(directory, normalized(file.text)), new Error(`${chosen.path} declares a missing file`));
      }
    }
    return {
      id: active.id, version: chosen.version, name, manifest,
      directory: normalized(relative(folders!.userDir, directory)), after, blockedDlc, actions,
      affectsSavedGames: value(properties, 'AffectsSavedGames') === '1',
      // Vox Deorum's scripts are staged for includes only, so its map script stays out of map selection.
      mapEntries: mapScriptModIds.includes(active.id) ? descendants(xml, 'EntryPoint')
        .filter(node => node.attributes.type === 'MapScript' && /\.lua$/i.test(node.attributes.file))
        .map(node => record('userDir', join(directory, normalized(node.attributes.file)))) : [],
      files: contents.map(path => record('userDir', path))
    };
  });
  const mods: InstalledMod[] = [];
  const remaining = [...selected];
  while (remaining.length) {
    // Among eligible mods, use the Mods menu's RowID order or the explicit list order. The standard
    // desktop CP/VP/EUI/VD comparison verifies the dependency chain, not independent ties.
    const index = remaining.findIndex(mod => !mod.after.some(id => remaining.some(other => other.id === id)));
    if (index < 0) {
      if (!selection) throw new Error('Selected mods have a circular dependency or reference');
      const unresolved = remaining.map(mod => `${mod.name} (${mod.id})`).join(', ');
      throw new Error(`${modSelectionSetting}: a circular dependency or reference blocks loading ${unresolved}. ` +
        'Correct the dependencies or references, or remove a conflicting optional mod from the list.');
    }
    mods.push(...remaining.splice(index, 1));
  }
  const saveMods = mods.filter(mod => mod.affectsSavedGames).sort((a, b) => pathOrder(a.name, b.name))
    .map(mod => `${mod.id}|${mod.version}|${mod.name}`);

  const game = folders.gameDir;
  const gameFiles = [...files(join(game, 'Assets')), ...files(join(game, 'Locale'), true)];
  const archives = new Map<string, { path: string; member: PackedMember }>();
  for (const path of files(join(game, 'Resource/Common'), true).filter(path => /\.fpk$/i.test(path))) {
    for (const member of packedMembers(path)) archives.set(member.name.toLowerCase(), { path, member });
  }
  /** Resolve a legacy XML file shipped inside a Resource/Common archive. */
  function packedFile(name: string): InputFile | undefined {
    const entry = archives.get(basename(name).toLowerCase());
    return entry && record('gameDir', entry.path, true, entry.member);
  }
  const packagePaths = gameFiles.filter(path => /\.civ5pkg$/i.test(path));
  const packageRoots = packagePaths.map(path => {
    const manifest = record('gameDir', path);
    const xml = readXml(readInput({ folders }, manifest).toString('utf8'));
    const id = value(xml, 'GUID').replace(/[{}-]/g, '').toUpperCase();
    const version = Number(value(xml, 'Version') || 1);
    const active = id !== inactivePackageId &&
      !mods.some(mod => mod.blockedDlc.some(block => block.id === id && version >= block.min && version <= block.max));
    return { path, xml, manifest, id, version, active, directory: dirname(path), priority: Number(value(xml, 'Priority') || 0) };
  });
  const overlays = packageRoots.filter(pkg => pkg.active).sort((a, b) => b.priority - a.priority);
  const packages: InstalledPackage[] = packageRoots.map(({ xml, manifest, id, version, active, directory, priority }) => {
    const memberFiles = gameFiles.filter(file => normalized(file).startsWith(normalized(directory) + '/'));
    /** Resolve a package manifest filename within this package. */
    function matches(name: string): string[] {
      return memberFiles.filter(file => basename(file).toLowerCase() === name.toLowerCase()).sort(pathOrder);
    }
    /** Read a required package entry. */
    function action(name: string): InputFile {
      const file = matches(name)[0];
      if (!file) throw new Error(`Missing ${name} in ${directory}. Verify the game files in Steam.`);
      const logical = relative(join(game, 'Assets'), file);
      const override = overlays.map(pkg => join(pkg.directory, logical)).find(path => existsSync(path));
      return record('gameDir', override ?? file);
    }
    /** Resolve optional engine art entries, which may be absent from the installed release. */
    function art(tag: string): CoreFile[] {
      return descendants(xml, tag).filter(node => node.text).map(node => {
        const file = matches(node.text)[0];
        return { logical: node.text, file: file ? record('gameDir', file, true) : packedFile(node.text) };
      });
    }
    const firaxis = !!value(xml, 'SteamApp');
    const names = (child(xml, 'Name')?.children ?? []).map(node => ({
      language: node.attributes.language, name: node.text,
      description: child(xml, 'Description')?.children.find(item => item.attributes.language === node.attributes.language)?.text ?? ''
    }));
    return {
      id, version, priority, manifest, active, firaxis,
      upgrade: value(xml, 'Upgrade') === '1' || value(xml, 'SteamApp') === '99999',
      names, actions: active ? descendants(xml, 'GameData').filter(node => node.text).map(node => action(node.text)) : [],
      text: active ? descendants(xml, 'TextData').flatMap(node => matches(node.text).map(file => record('gameDir', file))) : [],
      unitArt: art('UnitArtDefines'), landmarkArt: art('LandmarkDefines'),
      mapFolders: descendants(xml, 'MapDirectory').map(node => normalized(relative(game, join(directory, node.text)))),
    };
  });
  const coreSchema = record('gameDir', join(game, 'Assets/SQL/Civ5EngineDatabaseSchema.sql'));
  const gameExecutable = record('gameDir', join(game, 'CivilizationV.exe'));
  // The engine records its version resource in ApplicationInfo. Read it from
  // the installed executable, since desktop's cache may describe an older build.
  const versionString = /FileVersion\0+(\d+),\s*(\d+),\s*(\d+),\s*(\d+),\s*\((\d+)\)/.exec(
    readInput({ folders }, gameExecutable).toString('utf16le'));
  if (!versionString) throw new Error(`Cannot read the game version in ${join(game, gameExecutable.path)}. Verify the game files in Steam.`);
  const applicationVersion = `${versionString.slice(1, 5).join('.')} (${versionString[5]})`;
  const localizationSchema = record('gameDir', join(game, 'Assets/SQL/Civ5LocalizationDatabaseSchema.sql'));
  const packageSchema = record('gameDir', join(game, 'Assets/SQL/Civ5DlcLocalizationDatabaseSchema.sql'));
  /** Find the effective core source by logical path, with expansion overrides. */
  function coreSource(logical: string, optional = false): CoreFile {
    const overlays = packages.filter(pkg => pkg.active).sort((a, b) => b.priority - a.priority);
    const paths = [...overlays.map(pkg => join(game, dirname(pkg.manifest.path), logical.replace(/^Assets\//, ''))), join(game, logical)];
    const path = paths.find(path => existsSync(path));
    const file = path ? record('gameDir', path, true) : packedFile(logical);
    if (!file && !optional) throw new Error(`Missing ${logical}. Verify the game files in Steam.`);
    return { logical, file };
  }
  const core = [
    ...['Civ5ArtDefines_UnitMembers.xml', 'Civ5ArtDefines_Units.xml', 'Civ5ArtDefines_UnitMemberTemplates.xml']
      .map(name => coreSource('Assets/Units/' + name)),
    ...packages.flatMap(pkg => pkg.unitArt),
    ...['Civ5ArtDefines_Landmarks.xml', 'Civ5ArtDefines_LandmarkTypes.xml'].map(name => coreSource('Assets/Buildings/' + name, true)),
    ...packages.flatMap(pkg => pkg.landmarkArt),
    ...coreFiles.map(path => coreSource(path)),
    ...['Features', 'Improvements', 'Resources', 'Terrain', 'Units']
      .map(name => ({ ...coreSource('Assets/StrategicView/Civ5ArtDefines_SV_' + name + '.xml', true), unscanned: true })),
  ];
  const baseText = files(join(game, 'Assets/Gameplay/XML/NewText')).filter(path => /\.xml$/i.test(path))
    .map(path => record('gameDir', path));
  const userText = files(join(folders.userDir, 'Text'), true).filter(path => /\.(xml|sql)$/i.test(path))
    .map(path => record('userDir', path));
  const nativeAssets = gameFiles.filter(path => /\.(lua|civ5pkg|dat)$/i.test(path)).map(path => record('gameDir', path));
  const mapDirs = ['Assets/Maps', ...packages.filter(pkg => pkg.active).flatMap(pkg => pkg.mapFolders)];
  const mapScripts = [...new Set(mapDirs.flatMap(dir => gameFiles.filter(path => {
    const file = normalized(relative(game, path));
    return file.startsWith(dir + '/') && /\.lua$/i.test(file);
  }).map(path => normalized(relative(game, path)).replaceAll('/', '\\'))))];
  // PreGame looks up defaults by the exact path used in the headless config.
  for (const mod of mods) for (const file of mod.mapEntries) {
    const alias = 'Assets\\Maps\\' + basename(file.path);
    if (!mapScripts.includes(alias)) mapScripts.push(alias);
  }
  const binaries = [...new Set([...Object.values(serverFiles).map(name => join(folders!.binDir, name)),
    ...files(folders.binDir, true).filter(path => /\.dll$/i.test(path))])].map(path => record('binDir', path));
  const require = createRequire(import.meta.url);
  const parserDir = dirname(require.resolve('fast-xml-parser'));
  const parserVersion = JSON.parse(readFileSync(join(parserDir, '../package.json'), 'utf8')).version as string;
  const versionDb = new Database(':memory:');
  const sqliteVersion = versionDb.prepare('SELECT sqlite_version()').pluck().get() as string;
  versionDb.close();
  // Only an explicit build records its list. JSON drops an undefined field, so desktop
  // descriptions and their fingerprints stay as they were before explicit selection existed.
  const description = {
    builderVersion: 2, parserVersion, sqliteVersion, selection: selection ?? undefined, activated, mods, packages, saveMods,
    inventory: [...inventory.values()], coreSchema, applicationVersion, localizationSchema, packageSchema, core, baseText, userText,
    nativeAssets, binaries, mapScripts, notices,
  };
  return { folders, ...description, fingerprint: digest(JSON.stringify(description)) };
}

/**
 * Detect any change in bytes, source membership or chosen versions before publication. The inputs
 * resolve again with the recorded selection, never with the environment of this moment.
 */
export async function verifyGameDataInputs(inputs: GameDataInputs): Promise<void> {
  const current = await resolveGameDataInputs(inputs.folders, inputs.selection ?? null);
  if (current.fingerprint !== inputs.fingerprint) throw new Error('Game data inputs changed during the build. Resolve the inputs again.');
}
