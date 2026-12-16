/**
 * Export Civilization V Debug Database table schemas to JSON files.
 * Reads the database and creates one JSON file per table plus _index.json.
 *
 * Usage: node export-schemas.js [database file] [output folder]
 * Both arguments default to the Civ V cache and this folder's json/ directory.
 */

import Database from 'better-sqlite3';
import { promises as fs, realpathSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import { execSync } from 'child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const defaultOutputDir = path.join(__dirname, 'json');

/**
 * Return the Documents folder, asking PowerShell on Windows and falling back to the profile.
 * @returns {string} Documents folder path
 */
function getDocumentsFolder() {
  try {
    // Use PowerShell to get the Documents folder path
    const documentsPath = execSync('powershell -Command "[Environment]::GetFolderPath(\'MyDocuments\')"', {
      encoding: 'utf8'
    }).trim();

    console.log('Documents folder found:', documentsPath);
    return documentsPath;
  } catch (error) {
    console.error('Failed to get Documents folder from PowerShell:', error.message);
    // Fallback to environment variable
    return path.join(process.env.USERPROFILE || os.homedir(), 'Documents');
  }
}

/**
 * Build the default path of the Civ V debug database.
 * @returns {string} Database file path
 */
function getDefaultDatabasePath() {
  return path.join(
    getDocumentsFolder(),
    'My Games',
    "Sid Meier's Civilization 5",
    'cache',
    'Civ5DebugDatabase.db'
  );
}

/**
 * Table name keywords and the description they give in _index.json.
 * The first keyword found in a table name wins, so narrower groups come first.
 */
const tableDescriptions = [
  ['Features', 'Natural features like forests, hills, and rivers'],
  ['Promotions', 'Unit promotion definitions and requirements'],
  ['Mods', 'Installed mods and their configurations'],
  ['UnitClasses', 'Unit class definitions and upgrade paths'],
  ['Units', 'Tracks all military and civilian units, their positions, health, and ownership'],
  ['Buildings', 'Defines all building types and their effects in the game'],
  ['Plots', 'Individual map tiles, their terrain type, improvements, and resources'],
  ['Cities', 'Contains data for all cities in the game, their ownership, population, and production'],
  ['Yields', 'Resource yields like food, production, gold, science, culture, faith'],
  ['Resources', 'Strategic, luxury, and bonus resource definitions'],
  ['Improvements', 'Tile improvements like farms, mines, and roads'],
  ['Eras', 'Historical era definitions and progression'],
  ['Religions', 'Religion and belief system data'],
  ['Victory', 'Victory condition definitions and requirements'],
  ['Policies', 'Social policy definitions and their effects'],
  ['Technologies', 'Technology tree definitions and research requirements'],
  ['Specialists', 'Specialist citizen types and their yields'],
  ['Speed', 'Game speed settings and their modifiers'],
  ['Colors', 'Color definitions for civilizations and UI elements'],
  ['Civilizations', 'Civilization definitions, unique abilities, and starting bonuses'],
  ['Diplomacy', 'Diplomatic relationships and agreements between civilizations'],
  ['CombatInfos', 'Combat resolution and battle history'],
  ['MapScript', 'Map scripts and custom map data'],
  ['Maps', 'Map scripts and custom map data']
];

/**
 * Describe a table for _index.json.
 * @param {string} tableName - Table name from the database
 * @returns {string} Description, generic when no keyword matches
 */
export function getTableDescription(tableName) {
  const lowerName = tableName.toLowerCase();
  const match = tableDescriptions.find(([keyword]) => lowerName.includes(keyword.toLowerCase()));
  return match ? match[1] : `Game data table for ${tableName}`;
}

/**
 * Parse column information from CREATE TABLE statement
 * @param {string} sql - CREATE TABLE SQL statement
 * @returns {Array} Array of column definitions
 */
function parseColumns(sql) {
  // Extract content between parentheses
  const match = sql.match(/\(([\s\S]*)\)/);
  if (!match) return [];

  const content = match[1];
  const columns = [];

  // Split by comma but respect nested parentheses
  const parts = [];
  let current = '';
  let parenDepth = 0;

  for (let i = 0; i < content.length; i++) {
    const char = content[i];
    if (char === '(') parenDepth++;
    if (char === ')') parenDepth--;
    if (char === ',' && parenDepth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  if (current.trim()) {
    parts.push(current.trim());
  }

  // Parse each column definition
  for (const part of parts) {
    // Skip constraints that start with keywords
    if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)/i.test(part)) {
      continue;
    }

    // Parse column name and type
    const tokens = part.split(/\s+/);
    if (tokens.length >= 2) {
      const name = tokens[0].replace(/["`\[\]]/g, '');
      const type = tokens[1];
      const constraints = tokens.slice(2).join(' ');

      columns.push({
        name,
        type,
        constraints: constraints || null,
        isPrimaryKey: constraints.includes('PRIMARY KEY'),
        isNotNull: constraints.includes('NOT NULL'),
        isUnique: constraints.includes('UNIQUE'),
        defaultValue: extractDefault(constraints)
      });
    }
  }

  return columns;
}

/**
 * Extract default value from constraints
 * @param {string} constraints - Column constraints string
 * @returns {string|null} Default value or null
 */
function extractDefault(constraints) {
  if (!constraints) return null;
  const match = constraints.match(/DEFAULT\s+([^\s,)]+)/i);
  return match ? match[1] : null;
}

/**
 * Quote an identifier for use in a SQLite statement.
 * @param {string} identifier - Table name from sqlite_master
 * @returns {string} Identifier wrapped in single quotes
 */
function quoteIdentifier(identifier) {
  return `'${identifier.replace(/'/g, "''")}'`;
}

/**
 * Export the schema of every table to JSON files and write _index.json.
 * @param {{dbPath?: string, outputDir?: string}} [options] - Database file and output folder
 * @returns {Promise<void>} Resolves after the index is written
 */
export async function exportSchemas(options = {}) {
  const databasePath = options.dbPath ?? getDefaultDatabasePath();
  const outputDir = options.outputDir ?? defaultOutputDir;

  console.log('Opening database:', databasePath);

  try {
    // Check if database exists
    await fs.access(databasePath);
  } catch (error) {
    throw new Error(`Database file not found: ${databasePath}. ` +
      'Please ensure Civilization V has been run at least once and created the debug database.');
  }

  // Open database connection
  const db = new Database(databasePath, { readonly: true, fileMustExist: true });

  try {
    // Create output directory if it doesn't exist
    await fs.mkdir(outputDir, { recursive: true });
    console.log('Created output directory:', outputDir);

    // Get all tables
    const tables = db.prepare(`
      SELECT name, sql
      FROM sqlite_master
      WHERE type='table'
      AND name NOT LIKE 'sqlite_%'
      ORDER BY name
    `).all();

    console.log(`Found ${tables.length} tables`);

    // Process each table
    for (const table of tables) {
      const { name, sql } = table;
      const identifier = quoteIdentifier(name);
      console.log(`Processing table: ${name}`);

      // Get table info
      const columns = db.pragma(`table_info(${identifier})`);
      const foreignKeys = db.pragma(`foreign_key_list(${identifier})`);
      const indexes = db.pragma(`index_list(${identifier})`);

      // Get row count
      const countResult = db.prepare(`SELECT COUNT(*) as count FROM ${identifier}`).get();
      const rowCount = countResult.count;

      // Parse columns from CREATE TABLE statement for more details
      const parsedColumns = parseColumns(sql);

      // Combine PRAGMA info with parsed info
      const enrichedColumns = columns.map(col => {
        const parsed = parsedColumns.find(p => p.name === col.name) || {};
        return {
          name: col.name,
          type: col.type,
          notNull: col.notnull === 1,
          defaultValue: col.dflt_value,
          primaryKey: col.pk > 0,
          position: col.cid,
          ...parsed
        };
      });

      // Create schema object
      const schema = {
        tableName: name,
        rowCount,
        columns: enrichedColumns,
        primaryKeys: enrichedColumns.filter(c => c.primaryKey).map(c => c.name),
        foreignKeys: foreignKeys.map(fk => ({
          column: fk.from,
          referencedTable: fk.table,
          referencedColumn: fk.to,
          onUpdate: fk.on_update,
          onDelete: fk.on_delete
        })),
        indexes: indexes.map(idx => ({
          name: idx.name,
          unique: idx.unique === 1,
          partial: idx.partial === 1
        })),
        createStatement: sql,
        metadata: {
          exportDate: new Date().toISOString()
        }
      };

      // Write to JSON file
      const outputPath = path.join(outputDir, `${name}.json`);
      await fs.writeFile(
        outputPath,
        JSON.stringify(schema, null, 2),
        'utf8'
      );

      console.log(`  ✓ Exported to ${path.basename(outputPath)} (${rowCount} rows)`);
    }

    // Create index file with all table names
    const indexData = {
      database: 'Civ5DebugDatabase',
      description: 'Civilization V debug database containing game state and configuration data',
      tableCount: tables.length,
      tables: tables.map(t => ({
        name: t.name,
        description: getTableDescription(t.name),
        schemaFile: `${t.name}.json`
      })),
      exportDate: new Date().toISOString()
    };

    await fs.writeFile(
      path.join(outputDir, '_index.json'),
      JSON.stringify(indexData, null, 2),
      'utf8'
    );

    console.log('\n✓ Export complete!');
    console.log(`  ${tables.length} table schemas exported to ${outputDir}`);
    console.log('  Index file created: _index.json');
  } finally {
    db.close();
  }
}

/**
 * Run the export with the command-line arguments or their defaults.
 * @returns {Promise<void>} Resolves after a successful export
 */
export async function main() {
  const [databasePath, outputDirectory] = process.argv.slice(2);
  await exportSchemas({
    dbPath: databasePath ? path.resolve(databasePath) : undefined,
    outputDir: outputDirectory ? path.resolve(outputDirectory) : undefined
  });
}

/**
 * Say whether this module is the script Node was asked to run.
 * @returns {boolean} True when the command-line entry point is this file
 */
function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync.native(process.argv[1]) === realpathSync.native(__filename);
  } catch {
    return false;
  }
}

// Run the export from the command line and exit nonzero when it fails
if (isMainModule()) {
  main().catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
