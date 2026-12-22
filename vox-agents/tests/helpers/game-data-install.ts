/**
 * @module tests/helpers/game-data-install
 *
 * A minimal game install, Civ V user folder and Release server for game data build tests. The
 * required mods are activated with Community Patch v2 installed beside v3, and a fake
 * database-only server stands in for VP64 through a mocked `spawn`.
 */

import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, vi } from 'vitest';
import { coreFiles } from '../../src/gamedata/core-files.js';
import type { GameDataFolders } from '../../src/gamedata/inputs.js';
import { serverFiles } from '../../src/portable/layout.js';

/** Community Patch, Vox Populi and Vox Deorum mod IDs. */
export const requiredModIds = ['d1b6328c-ff44-4b0d-aad7-c657f83610cd', '8411a7a8-dad3-4622-a18e-fcc18324c799', '04c67ca5-d408-4b9e-be1b-bbc00e67fd8e'];

/** Create a fixture file with its parent directories. */
export function writeFixture(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** VP - EUI Compatibility Files, whose installer leaves out the top-level LUA folders of CP and VP. */
export const euiCompatibilityId = '24923240-e4fb-4bf6-8f0e-6e5b6cf4d3c2';

/** More manifest content for {@link installMod}. */
export interface ModOptions {
  /** Further dependencies, with the title Civ V shows for a missing one. */
  dependencies?: { id: string; title?: string }[];
  /** Mods this one loads after when both are selected. */
  references?: string[];
  /** Files declared under `<Files>` with their contents; null declares a file that is not installed. */
  files?: Record<string, string | null>;
}

/** Create a minimal installed mod with one ordered SQL action file. */
export function installMod(folders: GameDataFolders, directory: string, id: string, version: number, after: string | undefined, sql: string,
  options: ModOptions = {}): void {
  const path = join(folders.userDir, 'MODS', directory);
  const dependencies = [...(after ? [{ id: after }] : []), ...options.dependencies ?? []]
    .map(mod => `<Mod id="${mod.id}"${mod.title ? ` title="${mod.title}"` : ''}/>`).join('');
  const references = options.references?.map(mod => `<Mod id="${mod}"/>`).join('');
  const declared = options.files && Object.keys(options.files).map(file => `<File import="0">${file}</File>`).join('');
  writeFixture(join(path, 'test.modinfo'), `<Mod id="${id}" version="${version}">
    <Properties><Name>${directory}</Name><AffectsSavedGames>1</AffectsSavedGames></Properties>
    <Dependencies>${dependencies}</Dependencies>${references ? `<References>${references}</References>` : ''}${
  declared ? `<Files>${declared}</Files>` : ''}
    <Actions><OnModActivated><UpdateDatabase>action.sql</UpdateDatabase></OnModActivated></Actions></Mod>`);
  writeFixture(join(path, 'action.sql'), sql);
  for (const [file, text] of Object.entries(options.files ?? {})) if (text !== null) writeFixture(join(path, file), text);
}

/** Query a finished database without modifying it. */
export function queryRows(path: string, query: string): unknown[] {
  const db = new Database(path, { readonly: true });
  try { return db.prepare(query).all(); }
  finally { db.close(); }
}

/** Simulate the database-only server through the mocked `spawn`, checking its explicit CLI contract. */
export function mockDatabaseServer(result: 'success' | 'usage' | 'no-marker' | 'failure', beforeExit?: () => void): void {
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
        writeFixture(marker, 'database-built-v1\n');
        const db = new Database(config.db);
        const insert = db.prepare('INSERT INTO MapScripts VALUES (?, ?)');
        for (const path of readFileSync(config.map_scripts, 'utf8').split('\n').filter(Boolean)) {
          const script = readFileSync(join(config.game_dir, path.replaceAll('\\', '/')), 'utf8');
          insert.run(path, Number(script));
        }
        db.close();
      }
      beforeExit?.();
      process.emit('close', result === 'usage' || result === 'failure' ? 1 : 0);
    });
    return process;
  }) as typeof spawn);
}

/**
 * Write the fixture install under `root`: base and DLC data, user text, a Fixture map script,
 * the server binaries, and CP v2 and v3, VP and VD mods with CP v2 activated.
 */
export function createGameDataInstall(root: string): GameDataFolders {
  const folders = { gameDir: join(root, 'game'), userDir: join(root, 'user'), binDir: join(root, 'release', 'bin') };
  const game = folders.gameDir;
  mkdirSync(game, { recursive: true });
  writeFileSync(join(game, 'CivilizationV.exe'), Buffer.from('FileVersion\0\u00001, 0, 3, 279, (403694) (11/19/2014)\0', 'utf16le'));
  writeFixture(join(game, 'Assets/SQL/Civ5EngineDatabaseSchema.sql'), `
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
  writeFixture(join(game, 'Assets/SQL/Civ5LocalizationDatabaseSchema.sql'), `
    CREATE TABLE Languages(ID INTEGER PRIMARY KEY AUTOINCREMENT, Type, TableName);
    CREATE TABLE LanguagePriorities(LanguageSet, Language, Priority);
    CREATE TABLE LocalizedText(Language,Tag,Text,Gender,Plurality,PRIMARY KEY(Language,Tag));
    CREATE TABLE Language_en_US(ID INTEGER PRIMARY KEY AUTOINCREMENT, Tag TEXT UNIQUE, Text, Gender, Plurality);
    CREATE TABLE ScannedFiles(Path, DateTime);
  `);
  writeFixture(join(game, 'Assets/SQL/Civ5DlcLocalizationDatabaseSchema.sql'), `
    CREATE TABLE LocalizedText(Language,Tag,Text,Gender,Plurality,PRIMARY KEY(Language,Tag));
    CREATE VIEW Language_en_US AS SELECT Tag,Text,Gender,Plurality FROM LocalizedText WHERE Language='en_US';
    CREATE TRIGGER Language_en_US_insert INSTEAD OF INSERT ON Language_en_US BEGIN
      INSERT INTO LocalizedText VALUES ('en_US',NEW.Tag,NEW.Text,NEW.Gender,NEW.Plurality);
    END;
  `);
  for (const file of coreFiles) writeFixture(join(game, file), '<GameData/>');
  writeFixture(join(game, coreFiles[0]), '<GameData><ValuesTable><Row Value="base"/></ValuesTable><Civilizations><Row Type="base"/></Civilizations></GameData>');
  for (const file of ['Civ5ArtDefines_UnitMembers.xml', 'Civ5ArtDefines_Units.xml', 'Civ5ArtDefines_UnitMemberTemplates.xml'])
    writeFixture(join(game, 'Assets/Units', file), '<GameData/>');
  writeFixture(join(game, 'Assets/Gameplay/XML/NewText/English.xml'), '<GameData><Languages><Row ID="0" Type="en_US" TableName="Language_en_US"/></Languages></GameData>');
  writeFixture(join(game, 'Assets/Gameplay/XML/NewText/en_US/text.xml'), '<GameData><Language_en_US><Row Tag="TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF" Text="base"/></Language_en_US></GameData>');
  writeFixture(join(folders.userDir, 'Text/user.xml'), '<GameData><Language_en_US><Row Tag="user" Text="old"/></Language_en_US></GameData>');
  writeFixture(join(game, 'Assets/DLC/Fixture/Test.Civ5Pkg'), '<Civ5Package><GUID>{AAA}</GUID><SteamApp>1</SteamApp><GameData>action.xml</GameData><TextData>text.xml</TextData></Civ5Package>');
  writeFixture(join(game, 'Assets/DLC/Fixture/action.xml'), '<GameData><ValuesTable><Row Value="package"/></ValuesTable><Civilizations><Row Type="dlc"/></Civilizations><Leaders><Row Type="dlc-leader"/></Leaders></GameData>');
  writeFixture(join(game, 'Assets/DLC/Fixture/Text/en_US/text.xml'), '<GameData><Language_en_US><Row Tag="dlc" Text="package text"/></Language_en_US></GameData>');
  writeFixture(join(game, 'Assets/Maps/Fixture.lua'), '3');
  writeFixture(join(game, 'Assets/Gameplay/Lua/include.lua'), 'include');
  for (const file of Object.values(serverFiles)) writeFixture(join(folders.binDir, file), 'binary');
  mkdirSync(join(folders.userDir, 'cache'), { recursive: true });
  const db = new Database(join(folders.userDir, 'cache/Civ5ModsDatabase.db'));
  db.exec(`BEGIN;
    CREATE TABLE Mods(RowID INTEGER PRIMARY KEY, ModID TEXT, Version TEXT, Activated INTEGER);
    CREATE TABLE ModProperties(ModID,Version,Name,Value);`);
  const activate = db.prepare('INSERT INTO Mods(ModID,Version,Activated) VALUES (?, ?, 1)');
  for (const i of [2, 1, 0]) activate.run(requiredModIds[i], i === 0 ? '2' : '1');
  db.exec('COMMIT');
  db.close();
  installMod(folders, 'CP v2', requiredModIds[0], 2, undefined, "INSERT INTO ValuesTable VALUES ('cp2')");
  installMod(folders, 'CP v3', requiredModIds[0], 3, undefined, "INSERT INTO ValuesTable VALUES ('cp3')");
  installMod(folders, 'VP', requiredModIds[1], 1, requiredModIds[0], "INSERT INTO ValuesTable VALUES ('vp'); INSERT INTO Language_en_US(Tag,Text) VALUES ('mod','attached')");
  installMod(folders, 'VD', requiredModIds[2], 1, requiredModIds[1], "INSERT INTO ValuesTable VALUES ('vd')");
  return folders;
}
