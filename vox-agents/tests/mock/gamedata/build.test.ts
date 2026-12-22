import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { coreFiles } from '../../../src/gamedata/core-files.js';
import { buildGameData, gameplayFile, localizationFile, postProcess } from '../../../src/gamedata/build.js';
import { resolveGameDataInputs, type GameDataFolders } from '../../../src/gamedata/inputs.js';
import { compareDatabases } from '../../../src/gamedata/compare.js';
import { serverFiles, packageRoot } from '../../../src/portable/layout.js';
import {
  createGameDataInstall, euiCompatibilityId as eui, installMod, mockDatabaseServer as mockServer, queryRows as rows,
  requiredModIds as ids, writeFixture as write, type ModOptions,
} from '../../helpers/game-data-install.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

let root: string;
let folders: GameDataFolders;

/** Install another mod in this test's fixture. */
function mod(directory: string, id: string, version: number, after: string | undefined, sql: string, options?: ModOptions) {
  installMod(folders, directory, id, version, after, sql, options);
}

/** Select mods through VD_GAMEDATA_MODS. */
function select(...list: string[]) {
  vi.stubEnv('VD_GAMEDATA_MODS', list.join(','));
}

/** Change the activation rows Civ V's Mods menu keeps in the fixture's mod database. */
function activations(sql: string) {
  const db = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
  db.exec(sql);
  db.close();
}

/** Create the fixture game install for a build or selection test. */
function installFixture() {
  folders = createGameDataInstall(root);
  mockServer('success');
}

beforeEach(() => {
  const parent = join(packageRoot, 'temp');
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(join(parent, 'gamedata-test-'));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe('game data build', () => {
  beforeEach(installFixture);

  it('selects the activated version, then the highest installed version and uses it throughout the build', async () => {
    const first = await resolveGameDataInputs(folders);
    await buildGameData(first, join(root, 'first'));
    expect(first.mods.map(m => m.id)).toEqual(ids);
    expect(rows(join(root, 'first', gameplayFile), 'SELECT Value FROM ValuesTable')).toEqual(['base','package','cp2','vp','vd'].map(Value => ({ Value })));
    expect(rows(join(root, 'first', localizationFile), "SELECT Text FROM Language_en_US WHERE Tag='mod'")).toEqual([{ Text: 'attached' }]);
    expect(rows(join(root, 'first', gameplayFile), 'SELECT Type,PackageID FROM Civilizations ORDER BY Type'))
      .toEqual([{ Type: 'base', PackageID: null }, { Type: 'dlc', PackageID: 'AAA' }]);
    expect(rows(join(root, 'first', gameplayFile), 'SELECT Type,PackageID FROM Leaders'))
      .toEqual([{ Type: 'dlc-leader', PackageID: 'AAA' }]);
    const manifest = JSON.parse(readFileSync(join(root, 'first/manifest.json'), 'utf8'));
    expect(manifest.fingerprint).toBe(first.fingerprint);
    expect(manifest.saveMods).toContain(`${ids[0]}|2|CP v2`);
    rmSync(join(folders.userDir, 'MODS/CP v2'), { recursive: true });
    const second = await resolveGameDataInputs(folders);
    expect(second.fingerprint).not.toBe(first.fingerprint);
    await buildGameData(second, join(root, 'second'));
    expect(rows(join(root, 'second', gameplayFile), 'SELECT Value FROM ValuesTable')).toContainEqual({ Value: 'cp3' });
    expect(second.saveMods).toContain(`${ids[0]}|3|CP v3`);
    const fallbackNotice = second.notices.find(notice => /activated v2.*installed v3/i.test(notice));
    expect(fallbackNotice).toBeTruthy();
    expect(readFileSync(join(root, 'second/build.log'), 'utf8')).toContain(fallbackNotice);
    const secondManifest = JSON.parse(readFileSync(join(root, 'second/manifest.json'), 'utf8'));
    expect(secondManifest.fingerprint).toBe(second.fingerprint);
    expect(secondManifest.saveMods).toEqual(second.saveMods);
  });

  it('breaks equal-version installation ties by relative path and eligible mod ties by activation RowID', async () => {
    mod('CP v20', ids[0], 2, undefined, "INSERT INTO ValuesTable VALUES ('wrong copy')");
    const vpManifest = join(folders.userDir, 'MODS/VP/test.modinfo');
    write(vpManifest, readFileSync(vpManifest, 'utf8').replaceAll('Dependencies', 'References'));
    mod('Z', 'z', 1, undefined, "UPDATE ValuesTable SET Value='Z' WHERE Value='vd'");
    mod('A', 'a', 1, undefined, "UPDATE ValuesTable SET Value='A' WHERE Value='Z'");
    const db = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
    db.exec("INSERT INTO Mods(ModID,Version,Activated) VALUES ('z','1',1),('a','1',1)");
    db.close();
    const inputs = await resolveGameDataInputs(folders);
    expect(inputs.mods.map(m => m.id)).toEqual([...ids, 'z', 'a']);
    expect(inputs.mods[0].directory).toBe('MODS/CP v2');
    const multipleCopiesNotice = inputs.notices.find(notice => /multiple copies/i.test(notice));
    expect(multipleCopiesNotice).toBeTruthy();
    await buildGameData(inputs, join(root, 'ordered'));
    expect(rows(join(root, 'ordered', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','package','cp2','vp','A'].map(Value => ({ Value })));
    expect(readFileSync(join(root, 'ordered/build.log'), 'utf8')).toContain(multipleCopiesNotice);
  });

  it('rejects changed sources and fingerprints changes to schema, Lua includes and binaries', async () => {
    let inputs = await resolveGameDataInputs(folders);
    for (const path of [
      join(folders.gameDir, 'Assets/SQL/Civ5EngineDatabaseSchema.sql'),
      join(folders.gameDir, 'Assets/Gameplay/Lua/include.lua'),
      join(folders.binDir, serverFiles.executable),
      join(folders.binDir, serverFiles.dll),
    ]) {
      write(path, readFileSync(path, 'utf8') + '\n');
      const next = await resolveGameDataInputs(folders);
      expect(next.fingerprint).not.toBe(inputs.fingerprint);
      inputs = next;
    }
    write(join(folders.gameDir, coreFiles[0]), '<GameData/>');
    await expect(buildGameData(inputs, join(root, 'changed'))).rejects.toThrow(/input changed/i);
  });

  it('rejects changed inputs before publishing the manifest and refuses a non-empty build folder', async () => {
    const inputs = await resolveGameDataInputs(folders);
    mockServer('success', () => write(join(folders.userDir, 'Text/new.xml'), '<GameData/>'));
    const folder = join(root, 'changed-membership');
    await expect(buildGameData(inputs, folder)).rejects.toThrow(/inputs changed/i);
    expect(() => readFileSync(join(folder, 'manifest.json'))).toThrow();
    await expect(buildGameData(inputs, folder)).rejects.toThrow(/must be empty/i);
  });

  it('does not use stale gameplay, localization or map caches', async () => {
    for (const file of ['Civ5CoreDatabase.db', gameplayFile, localizationFile]) {
      const db = new Database(join(folders.userDir, 'cache', file));
      db.exec("CREATE TABLE ValuesTable(Value TEXT); INSERT INTO ValuesTable VALUES ('stale DLC'); CREATE TABLE ModTable(Stale); CREATE TABLE MapScripts(FileName,DefaultValue); INSERT INTO MapScripts VALUES('stale',99); CREATE TABLE LocalizedText(Tag,Text); INSERT INTO LocalizedText VALUES('stale','stale')");
      db.close();
    }
    const first = await resolveGameDataInputs(folders);
    await buildGameData(first, join(root, 'first'));
    expect(rows(join(root, 'first', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','package','cp2','vp','vd'].map(Value => ({ Value })));
    expect(rows(join(root, 'first', gameplayFile), 'SELECT DefaultValue FROM MapScripts')).toEqual([{ DefaultValue: 3 }]);
    expect(rows(join(root, 'first', gameplayFile), "SELECT name FROM sqlite_master WHERE type='table' AND name='ModTable'")).toEqual([]);
    expect(rows(join(root, 'first', localizationFile), "SELECT Tag FROM LocalizedText WHERE Tag='stale'")).toEqual([]);
    for (const file of ['Civ5CoreDatabase.db', gameplayFile, localizationFile]) rmSync(join(folders.userDir, 'cache', file));
    const withoutCaches = await resolveGameDataInputs(folders);
    expect(withoutCaches.fingerprint).toBe(first.fingerprint);
    write(join(folders.gameDir, coreFiles[0]), '<GameData><ValuesTable><Row Value="fresh"/></ValuesTable></GameData>');
    write(join(folders.gameDir, 'Assets/DLC/Fixture/Text/en_US/text.xml'), '<GameData><Language_en_US><Row Tag="dlc" Text="fresh"/></Language_en_US></GameData>');
    write(join(folders.gameDir, 'Assets/Maps/Fixture.lua'), '7');
    rmSync(join(folders.userDir, 'Text/user.xml'));
    const second = await resolveGameDataInputs(folders);
    await buildGameData(second, join(root, 'second'));
    const gameplay = join(root, 'second', gameplayFile), localization = join(root, 'second', localizationFile);
    expect(rows(gameplay, 'SELECT Value FROM ValuesTable')).toEqual(['fresh','package','cp2','vp','vd'].map(Value => ({ Value })));
    expect(rows(gameplay, 'SELECT DefaultValue FROM MapScripts')).toEqual([{ DefaultValue: 7 }]);
    expect(rows(localization, "SELECT Tag,Text FROM Language_en_US WHERE Tag IN ('user','dlc','stale')")).toEqual([{ Tag: 'dlc', Text: 'fresh' }]);
  });

  it('scans mod maps under the headless path, including overrides but excluding helper Lua', async () => {
    const vp = join(folders.userDir, 'MODS/VP');
    const manifest = join(vp, 'test.modinfo');
    write(manifest, readFileSync(manifest, 'utf8').replace('</Mod>', `<EntryPoints>
      <EntryPoint type="MapScript" file="Mapscripts/Extra/Drift.lua"/>
      <EntryPoint type="MapScript" file="Mapscripts/Fixture.lua"/>
      <EntryPoint type="InGameUIAddin" file="Mapscripts/Helper.lua"/>
    </EntryPoints></Mod>`));
    write(join(vp, 'Mapscripts/Extra/Drift.lua'), '5');
    write(join(vp, 'Mapscripts/Fixture.lua'), '8');
    write(join(vp, 'Mapscripts/Helper.lua'), '9');
    const vd = join(folders.userDir, 'MODS/VD');
    const vdManifest = join(vd, 'test.modinfo');
    write(vdManifest, readFileSync(vdManifest, 'utf8').replace('</Mod>', `<EntryPoints>
      <EntryPoint type="MapScript" file="Mapscripts/Vox_Deorum.lua"/>
    </EntryPoints></Mod>`));
    write(join(vd, 'Mapscripts/Vox_Deorum.lua'), '6');
    const dlc = join(folders.gameDir, 'Assets/DLC/Fixture/Test.Civ5Pkg');
    write(dlc, readFileSync(dlc, 'utf8').replace('</Civ5Package>', '<MapDirectory>Maps</MapDirectory></Civ5Package>'));
    write(join(folders.gameDir, 'Assets/DLC/Fixture/Maps/fixture.lua'), '1');
    const inputs = await resolveGameDataInputs(folders);
    // Vox Deorum's map script stays out of map selection even though its Lua folder is staged.
    expect(inputs.mods.find(m => m.id === ids[2])?.mapEntries).toEqual([]);
    await buildGameData(inputs, join(root, 'built'));
    expect(rows(join(root, 'built', gameplayFile), 'SELECT * FROM MapScripts ORDER BY FileName')).toEqual([
      { FileName: 'Assets\\DLC\\Fixture\\Maps\\fixture.lua', DefaultValue: 8 },
      { FileName: 'Assets\\Maps\\Drift.lua', DefaultValue: 5 },
      { FileName: 'Assets\\Maps\\Fixture.lua', DefaultValue: 8 },
    ]);
  });

  it('rejects a native server that reports usage, omits the marker or exits with failure', async () => {
    const inputs = await resolveGameDataInputs(folders);
    for (const mode of ['usage', 'no-marker', 'failure'] as const) {
      mockServer(mode);
      await expect(postProcess(inputs, root, resolve(root, gameplayFile), resolve(root, localizationFile)), mode)
        .rejects.toThrow(mode === 'failure' ? /server\.log/ : /build_vd\.cmd --release/);
    }
  });

  it('names the inactive or missing required mod and missing game file', async () => {
    const missingFile = join(folders.gameDir, coreFiles[0]);
    const source = readFileSync(missingFile, 'utf8');
    rmSync(missingFile);
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/Verify the game files in Steam/);
    write(missingFile, source);
    rmSync(join(folders.userDir, 'MODS/CP v2'), { recursive: true });
    rmSync(join(folders.userDir, 'MODS/CP v3'), { recursive: true });
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/MODS.*Reinstall/);
    const db = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
    db.prepare('UPDATE Mods SET Activated=0 WHERE ModID=?').run(ids[0]);
    db.close();
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/Community Patch.*not enabled/);
  });

  it('explains how to recover from a missing or unreadable selection database or missing Release binary', async () => {
    const path = join(folders.userDir, 'cache/Civ5ModsDatabase.db');
    const selection = readFileSync(path);
    rmSync(path);
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/Civ5ModsDatabase\.db.*Start Civ V/);
    write(path, 'not a database');
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/Civ5ModsDatabase\.db.*Start Civ V/);
    writeFileSync(path, selection);
    rmSync(join(folders.binDir, serverFiles.executable));
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/server\.exe.*build_vd\.cmd --release/i);
  });

  it('uses active package overlays and respects a selected mod blocking a DLC', async () => {
    const game = folders.gameDir;
    write(join(game, 'Assets/DLC/ExpansionX/Expansion.Civ5Pkg'),
      '<Civ5Package><GUID>{BBB}</GUID><SteamApp>2</SteamApp><Priority>200</Priority></Civ5Package>');
    write(join(game, 'Assets/DLC/ExpansionX/DLC/Fixture/action.xml'),
      '<GameData><ValuesTable><Row Value="overlay"/></ValuesTable></GameData>');
    const inputs = await resolveGameDataInputs(folders);
    await buildGameData(inputs, join(root, 'overlay'));
    expect(rows(join(root, 'overlay', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','overlay','cp2','vp','vd'].map(Value => ({ Value })));
    const manifest = join(folders.userDir, 'MODS/VP/test.modinfo');
    write(manifest, readFileSync(manifest, 'utf8').replace('</Mod>', '<Blocks><Dlc id="AAA" minversion="1" maxversion="1"/></Blocks></Mod>'));
    const blocked = await resolveGameDataInputs(folders);
    await buildGameData(blocked, join(root, 'blocked'));
    expect(blocked.packages.find(pkg => pkg.id === 'AAA')?.active).toBe(false);
    expect(rows(join(root, 'blocked', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','cp2','vp','vd'].map(Value => ({ Value })));
    expect(rows(join(root, 'blocked', gameplayFile), "SELECT IsActive FROM DownloadableContent WHERE PackageID='AAA'"))
      .toEqual([{ IsActive: 0 }]);
    expect(rows(join(root, 'blocked', localizationFile), "SELECT Text FROM Language_en_US WHERE Tag='dlc'")).toEqual([]);
  });

  it('records a failing action file and runs subsequent actions', async () => {
    write(join(folders.userDir, 'MODS/VP/action.sql'), "INSERT INTO ValuesTable VALUES ('before-error'); INSERT INTO Missing VALUES(1)");
    const inputs = await resolveGameDataInputs(folders);
    await buildGameData(inputs, join(root, 'failure'));
    expect(rows(join(root, 'failure', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','package','cp2','before-error','vd'].map(Value => ({ Value })));
    expect(readFileSync(join(root, 'failure/build.log'), 'utf8')).toContain('MODS/VP/action.sql');
    expect(JSON.parse(readFileSync(join(root, 'failure/manifest.json'), 'utf8')).errors).toBe(1);
  });
});

describe('database comparison', () => {
  it('compares rows as multisets, ignores column order and accepts only map and statistics differences', () => {
    const a = join(root, 'a.db'), b = join(root, 'b.db');
    const da = new Database(a), db = new Database(b);
    da.exec("CREATE TABLE MapScripts(FileName, Value); CREATE TABLE Fact(a,b); INSERT INTO Fact VALUES(1,2)");
    db.exec("CREATE TABLE MapScripts(Value, FileName); CREATE TABLE Fact(b,a); INSERT INTO Fact VALUES(2,1),(2,1); INSERT INTO MapScripts VALUES(1,'D:/MODS/other.lua')");
    for (const database of [da, db]) {
      database.exec('CREATE TABLE Auto(ID INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO Auto DEFAULT VALUES; CREATE INDEX TestIndex ON Fact(a); ANALYZE');
    }
    db.exec("UPDATE sqlite_sequence SET seq=2; UPDATE sqlite_stat1 SET stat='100 10' WHERE idx='TestIndex'; DROP TABLE sqlite_stat4");
    da.close(); db.close();
    const differences = compareDatabases(a, b, 'gameplay');
    expect(differences).toEqual([
      expect.objectContaining({ table: 'Fact', accepted: false }),
      expect.objectContaining({ table: 'MapScripts', accepted: true }),
      expect.objectContaining({ table: 'sqlite_sequence', accepted: false }),
      expect.objectContaining({ table: 'sqlite_stat1', accepted: true }),
      expect.objectContaining({ table: 'sqlite_stat4', accepted: true }),
    ]);
    expect(differences.find(diff => diff.table === 'Fact')?.reason).toMatch(/0.*build-only.*1.*desktop-only/);
  });

  it('accepts only the documented cache and desktop map-path differences and rejects structural differences', () => {
    const a = join(root, 'boundary-a.db'), b = join(root, 'boundary-b.db');
    const da = new Database(a), db = new Database(b);
    da.exec(`CREATE TABLE ScannedFiles(Path, DateTime); INSERT INTO ScannedFiles VALUES('a',1);
      CREATE TABLE OnlyBuild(x); CREATE TABLE Different(x);
      CREATE TABLE MapScripts(FileName); INSERT INTO MapScripts VALUES('D:/MODS/build/map.lua');
      CREATE TABLE Other(FileName);
      CREATE TABLE MapScriptOptionPossibleValues(FileName); CREATE TABLE MapScriptOptions(FileName);
      CREATE TABLE MapScriptRequiredDLC(FileName);`);
    db.exec(`CREATE TABLE ScannedFiles(Path, DateTime); INSERT INTO ScannedFiles VALUES('b',2);
      CREATE TABLE OnlyDesktop(x); CREATE TABLE Different(y);
      CREATE TABLE MapScripts(FileName); INSERT INTO MapScripts VALUES('Assets/MODS/local.lua'),('D:/Maps/local.lua');
      CREATE TABLE Other(FileName); INSERT INTO Other VALUES('D:/MODS/plugin.lua');
      CREATE TABLE MapScriptOptionPossibleValues(FileName); INSERT INTO MapScriptOptionPossibleValues VALUES('D:/MODS/map.lua');
      CREATE TABLE MapScriptOptions(FileName); INSERT INTO MapScriptOptions VALUES('D:/MODS/map.lua');
      CREATE TABLE MapScriptRequiredDLC(FileName); INSERT INTO MapScriptRequiredDLC VALUES('D:/MODS/map.lua');`);
    da.close(); db.close();
    const differences = compareDatabases(a, b, 'gameplay');
    expect(differences).toEqual([
      expect.objectContaining({ table: 'Different', accepted: false }),
      expect.objectContaining({ table: 'MapScriptOptionPossibleValues', accepted: true }),
      expect.objectContaining({ table: 'MapScriptOptions', accepted: true }),
      expect.objectContaining({ table: 'MapScriptRequiredDLC', accepted: true }),
      expect.objectContaining({ table: 'MapScripts', accepted: false }),
      expect.objectContaining({ table: 'OnlyBuild', accepted: false }),
      expect.objectContaining({ table: 'OnlyDesktop', accepted: false }),
      expect.objectContaining({ table: 'Other', accepted: false }),
      expect.objectContaining({ table: 'ScannedFiles', accepted: false }),
    ]);
    expect(differences.find(diff => diff.table === 'MapScripts')?.reason).toMatch(/\b1 build-only\b.*\b2 desktop-only\b/);
    expect(differences.every(diff => diff.reason.length > 0)).toBe(true);
    expect(compareDatabases(a, b, 'localization')).toContainEqual(
      expect.objectContaining({ table: 'ScannedFiles', accepted: true }));
  });
});

describe('explicit mod selection', () => {
  const selectionDb = () => join(folders.userDir, 'cache/Civ5ModsDatabase.db');
  beforeEach(installFixture);

  it('builds the highest installed versions of the listed mods whatever the activation database holds', async () => {
    select(...ids);
    const inputs = await resolveGameDataInputs(folders);
    expect(inputs.selection).toEqual(ids);
    expect(inputs.mods.map(m => [m.directory, m.version])).toEqual([['MODS/CP v3', '3'], ['MODS/VP', '1'], ['MODS/VD', '1']]);
    expect(inputs.activated).toEqual([
      { id: ids[0], version: '3', name: 'CP v3' }, { id: ids[1], version: '1', name: 'VP' }, { id: ids[2], version: '1', name: 'VD' },
    ]);
    expect(inputs.notices).toEqual([]);
    activations(`UPDATE Mods SET Activated=0 WHERE ModID='${ids[0]}'`);
    expect((await resolveGameDataInputs(folders)).fingerprint).toBe(inputs.fingerprint);
    activations("UPDATE Mods SET Activated=0; INSERT INTO Mods(ModID,Version,Activated) VALUES ('other','1',1)");
    expect((await resolveGameDataInputs(folders)).fingerprint).toBe(inputs.fingerprint);
    write(selectionDb(), 'not a database');
    expect((await resolveGameDataInputs(folders)).fingerprint).toBe(inputs.fingerprint);
    rmSync(selectionDb());
    expect((await resolveGameDataInputs(folders)).fingerprint).toBe(inputs.fingerprint);
    // IDs compare without regard to case, and spaces around them are ignored.
    vi.stubEnv('VD_GAMEDATA_MODS', ` ${ids[0].toUpperCase()} ,${ids[1]}, ${ids[2]} `);
    expect((await resolveGameDataInputs(folders)).fingerprint).toBe(inputs.fingerprint);

    await buildGameData(inputs, join(root, 'explicit'));
    expect(rows(join(root, 'explicit', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','package','cp3','vp','vd'].map(Value => ({ Value })));
    const manifest = JSON.parse(readFileSync(join(root, 'explicit/manifest.json'), 'utf8'));
    expect(manifest.fingerprint).toBe(inputs.fingerprint);
    expect(manifest.selection).toEqual(ids);
    expect(manifest.activated.map((m: { id: string }) => m.id)).toEqual(ids);
    expect(manifest.saveMods).toEqual([`${ids[0]}|3|CP v3`, `${ids[2]}|1|VD`, `${ids[1]}|1|VP`]);
  });

  it('chooses the first folder among copies of the highest version and reports that choice', async () => {
    mod('A CP', ids[0], 3, undefined, 'SELECT 1');
    select(...ids);
    const inputs = await resolveGameDataInputs(folders);
    expect(inputs.mods[0].directory).toBe('MODS/A CP');
    expect(inputs.notices).toEqual([expect.stringMatching(/multiple.*v3.*A CP\//i)]);
  });

  it('orders a listed reference first and identifies unresolved mods if references form a cycle', async () => {
    mod('Alpha', 'a', 1, undefined, 'SELECT 1', { references: ['b'] });
    mod('Beta', 'b', 1, undefined, 'SELECT 1');
    select(...ids, 'a', 'b');
    expect((await resolveGameDataInputs(folders)).mods.map(m => m.id)).toEqual([...ids, 'b', 'a']);

    mod('Beta', 'b', 1, undefined, 'SELECT 1', { references: ['a'] });
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(
      /VD_GAMEDATA_MODS.*circular.*Alpha.*Beta.*correct.*references.*remove.*optional/i);
  });

  it('loads dependencies and references first, then follows the list order, fingerprinting each order', async () => {
    mod('X', 'x', 1, undefined, "UPDATE ValuesTable SET Value='X' WHERE Value='vp'", { references: ['not-installed'] });
    const orders = [[...ids], [ids[2], ids[1], ids[0]], [ids[0], 'x', ids[1], ids[2]], [...ids, 'x']];
    const results = [];
    for (const order of orders) {
      select(...order);
      results.push(await resolveGameDataInputs(folders));
    }
    expect(results.map(inputs => inputs.mods.map(m => m.id))).toEqual([ids, ids, [ids[0], 'x', ids[1], ids[2]], [...ids, 'x']]);
    expect(new Set(results.map(inputs => inputs.fingerprint)).size).toBe(orders.length);
    await buildGameData(results[3], join(root, 'last'));
    expect(rows(join(root, 'last', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','package','cp3','X','vd'].map(Value => ({ Value })));
  });

  it('refuses an incomplete or malformed list with the entry and the fix', async () => {
    mod('VD', ids[2], 1, ids[1], "INSERT INTO ValuesTable VALUES ('vd')", { dependencies: [{ id: eui, title: '(3a) VP - EUI Compatibility Files' }] });
    mod('EUI', eui, 1, ids[1], 'SELECT 1');
    mod('X', 'x', 1, undefined, 'SELECT 1');
    mod('Y', 'y', 1, 'x', 'SELECT 1');
    mod('Z', 'z', 1, 'not-installed', 'SELECT 1');
    const all = [ids[0], ids[1], eui, ids[2]];
    const cases: [string[], RegExp][] = [
      [[ids[0], ids[1], eui], new RegExp(`VD_GAMEDATA_MODS.*Vox Deorum.*${ids[2]}.*add`, 'i')],
      [[...ids], new RegExp(`VD_GAMEDATA_MODS.*VD.*depends.*VP - EUI Compatibility Files.*${eui}.*add`, 'i')],
      [[...all, 'y'], /VD_GAMEDATA_MODS.*Y.*depends.*X.*add/i],
      [[...all, 'z'], /VD_GAMEDATA_MODS.*Z.*depends.*not-installed.*add/i],
      [[ids[0], '', ids[1]], /VD_GAMEDATA_MODS.*entry 2.*empty.*comma-separated.*d1b6328c/i],
      [[...all, ids[1].toUpperCase()], new RegExp(`VD_GAMEDATA_MODS.*${ids[1]}.*entries 2.*5.*remove`, 'i')],
      [[ids[0], 'Vox Populi', eui, ids[2]], /VD_GAMEDATA_MODS.*entry 2.*installed.*vox populi.*MODS.*comma-separated/i],
    ];
    for (const [list, message] of cases) {
      select(...list);
      await expect(resolveGameDataInputs(folders), list.join(',')).rejects.toThrow(message);
    }
    select(...all);
    await resolveGameDataInputs(folders);
    rmSync(join(folders.userDir, 'MODS/CP v3/action.sql'));
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/CP v3.action\.sql.*reinstall/i);
  });

  it('requires every installed file the chosen manifests declare, except the LUA folders EUI replaces', async () => {
    const plots = 'Core Files/Overrides/Includes/AssignStartingPlots.lua';
    mod('CP v3', ids[0], 3, undefined, "INSERT INTO ValuesTable VALUES ('cp3')", {
      files: { 'LUA/Missing.lua': null, 'lua\\Other.lua': null, 'Lua/Present.lua': 'present', [plots.replaceAll('/', '\\')]: null },
    });
    write(join(folders.userDir, 'MODS/CP v3', plots.toLowerCase()), 'plots');
    mod('CP v2', ids[0], 2, undefined, "INSERT INTO ValuesTable VALUES ('cp2')", { files: { 'Missing.lua': null } });
    mod('VP', ids[1], 1, ids[0], "INSERT INTO ValuesTable VALUES ('vp')", { files: { 'LUA/VP.lua': null } });
    mod('EUI', eui, 1, ids[1], 'SELECT 1', { files: { 'LUA/EUI.lua': 'eui' } });
    select(ids[0], ids[1], eui, ids[2]);
    const inputs = await resolveGameDataInputs(folders);
    expect(inputs.mods[0].files.map(file => file.path)).toEqual(expect.arrayContaining([
      'MODS/CP v3/Lua/Present.lua', `MODS/CP v3/${plots.toLowerCase()}`,
    ]));
    expect(inputs.mods.find(m => m.id === eui)!.files.map(file => file.path)).toContain('MODS/EUI/LUA/EUI.lua');

    select(...ids);
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/CP v3.LUA.Missing\.lua.*reinstall/i);
    select(ids[0], ids[1], eui, ids[2]);
    rmSync(join(folders.userDir, 'MODS/EUI/LUA/EUI.lua'));
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/EUI.LUA.EUI\.lua.*reinstall/i);
    write(join(folders.userDir, 'MODS/EUI/LUA/EUI.lua'), 'eui');
    rmSync(join(folders.userDir, 'MODS/CP v3', plots.toLowerCase()));
    await expect(resolveGameDataInputs(folders)).rejects
      .toThrow(/CP v3.Core Files.Overrides.Includes.AssignStartingPlots\.lua.*reinstall/i);
    write(join(folders.userDir, 'MODS/CP v3', plots), 'plots');
    mod('VD', ids[2], 1, ids[1], "INSERT INTO ValuesTable VALUES ('vd')", { files: { 'UI/Panel.lua': null } });
    await expect(resolveGameDataInputs(folders)).rejects.toThrow(/VD.UI.Panel\.lua.*reinstall/i);
    // Desktop mode keeps building from the files that are present.
    vi.stubEnv('VD_GAMEDATA_MODS', '');
    expect((await resolveGameDataInputs(folders)).mods.map(m => m.directory)).toEqual(['MODS/CP v2', 'MODS/VP', 'MODS/VD']);
  });

  it('gives a new fingerprint for a newer installed version or changed selected bytes, but not for unselected mods', async () => {
    select(...ids);
    const base = await resolveGameDataInputs(folders);
    mod('CP v4', ids[0], 4, undefined, "INSERT INTO ValuesTable VALUES ('cp4')");
    const newer = await resolveGameDataInputs(folders);
    expect(newer.mods[0].directory).toBe('MODS/CP v4');
    expect(newer.fingerprint).not.toBe(base.fingerprint);
    rmSync(join(folders.userDir, 'MODS/CP v4'), { recursive: true });
    expect((await resolveGameDataInputs(folders)).fingerprint).toBe(base.fingerprint);
    write(join(folders.userDir, 'MODS/CP v2/action.sql'), "INSERT INTO ValuesTable VALUES ('changed')");
    mod('Unlisted', 'unlisted', 1, undefined, 'SELECT 1');
    expect((await resolveGameDataInputs(folders)).fingerprint).toBe(base.fingerprint);
    write(join(folders.userDir, 'MODS/VP/action.sql'), "INSERT INTO ValuesTable VALUES ('changed')");
    expect((await resolveGameDataInputs(folders)).fingerprint).not.toBe(base.fingerprint);
  });

  it('keeps desktop fingerprints unless the list is set, and never shares one with an explicit build', async () => {
    rmSync(join(folders.userDir, 'MODS/CP v3'), { recursive: true });
    const desktop = await resolveGameDataInputs(folders);
    expect(desktop.selection).toBeUndefined();
    const { folders: _folders, fingerprint, ...description } = desktop;
    expect(JSON.stringify(description)).not.toContain('"selection"');
    expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
    for (const blank of ['', '  ']) {
      vi.stubEnv('VD_GAMEDATA_MODS', blank);
      expect((await resolveGameDataInputs(folders)).fingerprint).toBe(desktop.fingerprint);
    }
    select(ids[2], ids[1], ids[0]);
    const explicit = await resolveGameDataInputs(folders);
    expect(explicit.mods).toEqual(desktop.mods);
    expect(explicit.fingerprint).not.toBe(desktop.fingerprint);
  });

  it('verifies a build with its recorded selection, whatever the environment holds by then', async () => {
    select(...ids);
    const explicit = await resolveGameDataInputs(folders);
    mockServer('success', () => vi.stubEnv('VD_GAMEDATA_MODS', ''));
    await buildGameData(explicit, join(root, 'explicit'));
    expect(JSON.parse(readFileSync(join(root, 'explicit/manifest.json'), 'utf8')).selection).toEqual(ids);
    const desktop = await resolveGameDataInputs(folders);
    mockServer('success', () => select(...ids));
    await buildGameData(desktop, join(root, 'desktop'));
    expect(JSON.parse(readFileSync(join(root, 'desktop/manifest.json'), 'utf8')).selection).toBeUndefined();
    mockServer('success', () => write(join(folders.userDir, 'MODS/CP v3/action.sql'), "INSERT INTO ValuesTable VALUES ('changed')"));
    await expect(buildGameData(explicit, join(root, 'changed'))).rejects.toThrow(/inputs changed/i);
  });
});
