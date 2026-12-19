import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { spawn } from 'node:child_process';
import { coreFiles } from '../../../src/gamedata/core-files.js';
import { buildGameData, gameplayFile, localizationFile, postProcess } from '../../../src/gamedata/build.js';
import { resolveGameDataInputs, type GameDataFolders } from '../../../src/gamedata/inputs.js';
import { compareDatabases } from '../../../src/gamedata/compare.js';
import { serverFiles, packageRoot } from '../../../src/portable/layout.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

const ids = ['d1b6328c-ff44-4b0d-aad7-c657f83610cd', '8411a7a8-dad3-4622-a18e-fcc18324c799', '04c67ca5-d408-4b9e-be1b-bbc00e67fd8e'];
let root: string;
let folders: GameDataFolders;

/** Create fixture files with their parent directories. */
function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Create a minimal installed mod with its own ordered action files. */
function mod(directory: string, id: string, version: number, after: string | undefined, sql: string) {
  const path = join(folders.userDir, 'MODS', directory);
  write(join(path, 'test.modinfo'), `<Mod id="${id}" version="${version}">
    <Properties><Name>${directory}</Name><AffectsSavedGames>1</AffectsSavedGames></Properties>
    <Dependencies>${after ? `<Mod id="${after}"/>` : ''}</Dependencies>
    <Actions><OnModActivated><UpdateDatabase>action.sql</UpdateDatabase></OnModActivated></Actions></Mod>`);
  write(join(path, 'action.sql'), sql);
}

/** Query a finished database without modifying it. */
function rows(path: string, query: string): unknown[] {
  const db = new Database(path, { readonly: true });
  try { return db.prepare(query).all(); }
  finally { db.close(); }
}

/** Simulate the database-only server, testing its staged inputs and explicit CLI contract. */
function mockServer(result: 'success' | 'usage' | 'no-marker' | 'failure', beforeExit?: () => void) {
  vi.mocked(spawn).mockImplementation(((_executable: string, args: string[]) => {
    expect(args).toHaveLength(2);
    expect(args[0]).toBe('--build-database');
    const config = Object.fromEntries(readFileSync(args[1], 'utf8').trim().split('\n').map(line => {
      const pos = line.indexOf('=');
      return [line.slice(0, pos), line.slice(pos + 1)];
    }));
    const process = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
    queueMicrotask(() => {
      if (result === 'usage') process.stderr.emit('data', Buffer.from('usage: server.exe --config <file>'));
      if (result === 'success') {
        const marker = join(config.run_dir, 'database-built-v1.ok');
        write(marker, 'database-built-v1\n');
        const script = readFileSync(join(config.game_dir, 'Assets/Maps/Fixture.lua'), 'utf8');
        const db = new Database(config.db);
        db.prepare('INSERT INTO MapScripts VALUES (?, ?)').run('Assets\\Maps\\Fixture.lua', Number(script));
        db.close();
      }
      beforeExit?.();
      process.emit('close', result === 'usage' || result === 'failure' ? 1 : 0);
    });
    return process;
  }) as typeof spawn);
}

beforeEach(() => {
  const parent = join(packageRoot, 'temp');
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(join(parent, 'gamedata-test-'));
  folders = { gameDir: join(root, 'game'), userDir: join(root, 'user'), binDir: join(root, 'bin') };
  const game = folders.gameDir;
  mkdirSync(game, { recursive: true });
  writeFileSync(join(game, 'CivilizationV.exe'), Buffer.from('FileVersion\0\u00001, 0, 3, 279, (403694) (11/19/2014)\0', 'utf16le'));
  write(join(game, 'Assets/SQL/Civ5EngineDatabaseSchema.sql'), `
    CREATE TABLE ApplicationInfo(Version TEXT NOT NULL);
    CREATE TABLE ScannedFiles(Path TEXT PRIMARY KEY, DateTime INTEGER);
    CREATE TABLE DownloadableContent(PackageID, FriendlyNameKey, DescriptionKey, Version, IsFiraxisContent, IsActive, IsBaseContentUpgrade);
    CREATE TABLE MapScripts(FileName TEXT, DefaultValue INTEGER);
    CREATE TABLE Civilizations(Type TEXT UNIQUE, PackageID TEXT);
    CREATE TABLE Leaders(Type TEXT UNIQUE, PackageID TEXT);
    CREATE TABLE ValuesTable(Value TEXT);
    CREATE TABLE CustomModOptions(Name TEXT, Value INTEGER);
    INSERT INTO CustomModOptions VALUES ('IPC_CHANNEL',1);
  `);
  write(join(game, 'Assets/SQL/Civ5LocalizationDatabaseSchema.sql'), `
    CREATE TABLE Languages(ID INTEGER PRIMARY KEY AUTOINCREMENT, Type, TableName);
    CREATE TABLE LanguagePriorities(LanguageSet, Language, Priority);
    CREATE TABLE LocalizedText(Language,Tag,Text,Gender,Plurality,PRIMARY KEY(Language,Tag));
    CREATE TABLE Language_en_US(ID INTEGER PRIMARY KEY AUTOINCREMENT, Tag TEXT UNIQUE, Text, Gender, Plurality);
    CREATE TABLE ScannedFiles(Path, DateTime);
  `);
  write(join(game, 'Assets/SQL/Civ5DlcLocalizationDatabaseSchema.sql'), `
    CREATE TABLE LocalizedText(Language,Tag,Text,Gender,Plurality,PRIMARY KEY(Language,Tag));
    CREATE VIEW Language_en_US AS SELECT Tag,Text,Gender,Plurality FROM LocalizedText WHERE Language='en_US';
    CREATE TRIGGER Language_en_US_insert INSTEAD OF INSERT ON Language_en_US BEGIN
      INSERT INTO LocalizedText VALUES ('en_US',NEW.Tag,NEW.Text,NEW.Gender,NEW.Plurality);
    END;
  `);
  for (const file of coreFiles) write(join(game, file), '<GameData/>');
  write(join(game, coreFiles[0]), '<GameData><ValuesTable><Row Value="base"/></ValuesTable><Civilizations><Row Type="base"/></Civilizations></GameData>');
  for (const file of ['Civ5ArtDefines_UnitMembers.xml', 'Civ5ArtDefines_Units.xml', 'Civ5ArtDefines_UnitMemberTemplates.xml'])
    write(join(game, 'Assets/Units', file), '<GameData/>');
  write(join(game, 'Assets/Gameplay/XML/NewText/English.xml'), '<GameData><Languages><Row ID="0" Type="en_US" TableName="Language_en_US"/></Languages></GameData>');
  write(join(game, 'Assets/Gameplay/XML/NewText/en_US/text.xml'), '<GameData><Language_en_US><Row Tag="TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF" Text="base"/></Language_en_US></GameData>');
  write(join(folders.userDir, 'Text/user.xml'), '<GameData><Language_en_US><Row Tag="user" Text="old"/></Language_en_US></GameData>');
  write(join(game, 'Assets/DLC/Fixture/Test.Civ5Pkg'), '<Civ5Package><GUID>{AAA}</GUID><SteamApp>1</SteamApp><GameData>action.xml</GameData><TextData>text.xml</TextData></Civ5Package>');
  write(join(game, 'Assets/DLC/Fixture/action.xml'), '<GameData><ValuesTable><Row Value="package"/></ValuesTable><Civilizations><Row Type="dlc"/></Civilizations><Leaders><Row Type="dlc-leader"/></Leaders></GameData>');
  write(join(game, 'Assets/DLC/Fixture/Text/en_US/text.xml'), '<GameData><Language_en_US><Row Tag="dlc" Text="package text"/></Language_en_US></GameData>');
  write(join(game, 'Assets/Maps/Fixture.lua'), '3');
  write(join(game, 'Assets/Gameplay/Lua/include.lua'), 'include');
  for (const file of Object.values(serverFiles)) write(join(folders.binDir, file), 'binary');
  mkdirSync(join(folders.userDir, 'cache'), { recursive: true });
  const db = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
  db.exec('CREATE TABLE Mods(RowID INTEGER PRIMARY KEY, ModID TEXT, Version TEXT, Activated INTEGER); CREATE TABLE ModProperties(ModID,Version,Name,Value)');
  [2, 1, 0].forEach(i => db.prepare('INSERT INTO Mods(ModID,Version,Activated) VALUES (?, ?, 1)').run(ids[i], i === 0 ? '2' : '1'));
  db.close();
  mod('CP v2', ids[0], 2, undefined, "INSERT INTO ValuesTable VALUES ('cp2')");
  mod('CP v3', ids[0], 3, undefined, "INSERT INTO ValuesTable VALUES ('cp3')");
  mod('VP', ids[1], 1, ids[0], "INSERT INTO ValuesTable VALUES ('vp'); INSERT INTO Language_en_US(Tag,Text) VALUES ('mod','attached')");
  mod('VD', ids[2], 1, ids[1], "INSERT INTO ValuesTable VALUES ('vd')");
  mockServer('success');
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('game data build', () => {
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
    expect(inputs.notices).toContainEqual(expect.stringContaining('Multiple copies'));
    await buildGameData(inputs, join(root, 'ordered'));
    expect(rows(join(root, 'ordered', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','package','cp2','vp','A'].map(Value => ({ Value })));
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

  it('rejects input membership changes during the native phase before publishing the manifest', async () => {
    const inputs = await resolveGameDataInputs(folders);
    mockServer('success', () => write(join(folders.userDir, 'Text/new.xml'), '<GameData/>'));
    const folder = join(root, 'changed-membership');
    await expect(buildGameData(inputs, folder)).rejects.toThrow(/inputs changed/i);
    expect(() => readFileSync(join(folder, 'manifest.json'))).toThrow();
  });

  it('does not use stale gameplay, localization or map caches', async () => {
    for (const file of ['Civ5CoreDatabase.db', gameplayFile, localizationFile]) {
      const db = new Database(join(folders.userDir, 'cache', file));
      db.exec("CREATE TABLE ValuesTable(Value TEXT); INSERT INTO ValuesTable VALUES ('stale DLC'); CREATE TABLE ModTable(Stale); CREATE TABLE MapScripts(FileName,DefaultValue); INSERT INTO MapScripts VALUES('stale',99); CREATE TABLE LocalizedText(Tag,Text); INSERT INTO LocalizedText VALUES('stale','stale')");
      db.close();
    }
    const first = await resolveGameDataInputs(folders);
    await buildGameData(first, join(root, 'first'));
    for (const file of ['Civ5CoreDatabase.db', gameplayFile, localizationFile]) rmSync(join(folders.userDir, 'cache', file));
    const withoutCaches = await resolveGameDataInputs(folders);
    expect(withoutCaches.fingerprint).toBe(first.fingerprint);
    await buildGameData(withoutCaches, join(root, 'without-caches'));
    for (const [file, kind] of [[gameplayFile, 'gameplay'], [localizationFile, 'localization']] as const)
      expect(compareDatabases(join(root, 'first', file), join(root, 'without-caches', file), kind)).toEqual([]);
    expect(rows(join(root, 'first', gameplayFile), 'SELECT Value FROM ValuesTable'))
      .toEqual(['base','package','cp2','vp','vd'].map(Value => ({ Value })));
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

  it.each(['usage', 'no-marker', 'failure'] as const)('rejects a native %s', async mode => {
    mockServer(mode);
    const inputs = await resolveGameDataInputs(folders);
    await expect(postProcess(inputs, root, resolve(root, gameplayFile), resolve(root, localizationFile))).rejects.toThrow(mode === 'failure' ? /server\.log/ : /build_vd\.cmd --release/);
    expect(vi.mocked(spawn).mock.calls.at(-1)?.[1]).not.toContain('--config');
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

  it('reports row multiplicities and sequences with only permitted map and statistics differences accepted', () => {
    const a = join(root,'a.db'), b = join(root,'b.db');
    const da = new Database(a), db = new Database(b);
    da.exec("CREATE TABLE MapScripts(FileName, Value); CREATE TABLE Fact(a,b); INSERT INTO Fact VALUES(1,2)");
    db.exec("CREATE TABLE MapScripts(Value, FileName); CREATE TABLE Fact(b,a); INSERT INTO Fact VALUES(2,1),(2,1); INSERT INTO MapScripts VALUES(1,'D:/MODS/other.lua')");
    for (const database of [da, db]) {
      database.exec('CREATE TABLE Auto(ID INTEGER PRIMARY KEY AUTOINCREMENT); INSERT INTO Auto DEFAULT VALUES; CREATE INDEX TestIndex ON Fact(a); ANALYZE');
    }
    db.exec("UPDATE sqlite_sequence SET seq=2; UPDATE sqlite_stat1 SET stat='100 10' WHERE idx='TestIndex'; DROP TABLE sqlite_stat4");
    da.close(); db.close();
    expect(compareDatabases(a,b,'gameplay')).toEqual([
      expect.objectContaining({ table: 'Fact', accepted: false }),
      expect.objectContaining({ table: 'MapScripts', accepted: true }),
      expect.objectContaining({ table: 'sqlite_sequence', accepted: false }),
      expect.objectContaining({ table: 'sqlite_stat1', accepted: true }),
      expect.objectContaining({ table: 'sqlite_stat4', accepted: true }),
    ]);
  });
});
