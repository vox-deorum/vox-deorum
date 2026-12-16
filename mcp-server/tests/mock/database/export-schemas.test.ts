/** Exercise the debug database schema exporter against throwaway SQLite fixtures. */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { exportSchemas, getTableDescription } from '../../../docs/database/export-schemas.js';

const execFileAsync = promisify(execFile);
const scriptPath = resolve('docs/database/export-schemas.js');
const temporaryDirectories: string[] = [];

/** Create a temporary directory tracked for test cleanup. */
async function makeTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'vox-schema-export-'));
  temporaryDirectories.push(directory);
  return directory;
}

/** Write a small fixture database with a primary key, a foreign key and an index. */
function createFixture(databasePath: string): void {
  const db = new Database(databasePath);
  try {
    db.exec(`
      CREATE TABLE Units (
        ID INTEGER PRIMARY KEY,
        Type TEXT NOT NULL UNIQUE,
        Cost INTEGER DEFAULT 0
      );
      CREATE TABLE Building_Flavors (
        BuildingType TEXT NOT NULL,
        FlavorType TEXT,
        Flavor INTEGER DEFAULT 0,
        FOREIGN KEY (BuildingType) REFERENCES Units(Type)
      );
      CREATE INDEX Building_Flavors_FlavorType ON Building_Flavors (FlavorType);
      INSERT INTO Units (ID, Type, Cost) VALUES (1, 'UNIT_FIXTURE', 10);
      INSERT INTO Building_Flavors VALUES ('UNIT_FIXTURE', 'FLAVOR_SCIENCE', 5);
    `);
  } finally {
    db.close();
  }
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('export-schemas script', () => {
  it('should write the index and one schema file per table', async () => {
    const root = await makeTempDirectory();
    const databasePath = join(root, 'Civ5DebugDatabase.db');
    const outputDir = join(root, 'json');
    createFixture(databasePath);

    await exportSchemas({ dbPath: databasePath, outputDir });

    expect((await readdir(outputDir)).sort()).toEqual(['Building_Flavors.json', 'Units.json', '_index.json']);

    const units = JSON.parse(await readFile(join(outputDir, 'Units.json'), 'utf8'));
    expect(units).toMatchObject({
      tableName: 'Units',
      rowCount: 1,
      primaryKeys: ['ID'],
      columns: [
        { name: 'ID', type: 'INTEGER', primaryKey: true, position: 0 },
        { name: 'Type', type: 'TEXT', notNull: true, position: 1 },
        { name: 'Cost', type: 'INTEGER', position: 2 }
      ],
      foreignKeys: [],
    });
    expect(Date.parse(units.metadata.exportDate)).not.toBeNaN();

    const flavors = JSON.parse(await readFile(join(outputDir, 'Building_Flavors.json'), 'utf8'));
    expect(flavors.rowCount).toBe(1);
    expect(flavors.foreignKeys).toEqual([
      { column: 'BuildingType', referencedTable: 'Units', referencedColumn: 'Type', onUpdate: 'NO ACTION', onDelete: 'NO ACTION' },
    ]);
    expect(flavors.indexes).toEqual([
      { name: 'Building_Flavors_FlavorType', unique: false, partial: false },
    ]);

    const index = JSON.parse(await readFile(join(outputDir, '_index.json'), 'utf8'));
    expect(index).toMatchObject({
      database: 'Civ5DebugDatabase',
      description: 'Civilization V debug database containing game state and configuration data',
      tableCount: 2,
      tables: [
        { name: 'Building_Flavors', description: 'Game data table for Building_Flavors', schemaFile: 'Building_Flavors.json' },
        { name: 'Units', description: 'Tracks all military and civilian units, their positions, health, and ownership', schemaFile: 'Units.json' },
      ],
    });
    expect(Date.parse(index.exportDate)).not.toBeNaN();
  });

  it('should run from the command line and exit zero on success', async () => {
    const root = await makeTempDirectory();
    const databasePath = join(root, 'Civ5DebugDatabase.db');
    const outputDir = join(root, 'json');
    createFixture(databasePath);

    // A lowercase drive letter names the same file, so the command-line guard must still run the export.
    const invokedPath = process.platform === 'win32' ? scriptPath.replace(/^[A-Z]:/, (drive) => drive.toLowerCase()) : scriptPath;
    const { stdout } = await execFileAsync(process.execPath, [invokedPath, databasePath, outputDir]);

    expect(stdout).toContain('Export complete');
    expect((await readdir(outputDir)).sort()).toEqual(['Building_Flavors.json', 'Units.json', '_index.json']);
  });

  it('should exit nonzero when the database is missing', async () => {
    const root = await makeTempDirectory();
    const missingDatabase = join(root, 'missing.db');
    const outputDir = join(root, 'json');

    const result = await execFileAsync(process.execPath, [scriptPath, missingDatabase, outputDir])
      .then(() => null, (error: { code?: number; stderr?: string }) => error);

    expect(result).toMatchObject({ code: 1 });
    expect(result?.stderr).toContain('Database file not found');
    await expect(readdir(outputDir)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('should keep the descriptions in the committed index', async () => {
    const index = JSON.parse(await readFile(resolve('docs/database/json/_index.json'), 'utf8')) as {
      tables: { name: string; description: string }[];
    };

    const mismatches = index.tables
      .filter((table) => getTableDescription(table.name) !== table.description)
      .map((table) => table.name);

    expect(mismatches).toEqual([]);
    expect(getTableDescription('UnitPromotions_Features')).toBe('Natural features like forests, hills, and rivers');
    expect(getTableDescription('AICityStrategy_PersonalityFlavorThresholdMods')).toBe('Installed mods and their configurations');
    expect(getTableDescription('Unlisted_Table')).toBe('Game data table for Unlisted_Table');
  });
});
