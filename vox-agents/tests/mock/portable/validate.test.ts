import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  gameDataLogFile, gameDataManifestFile, gameDataPointerFile, gameplayFile, localizationFile, portableLayout,
  shippedBuildFiles,
} from '../../../src/portable/layout.js';
import { loadShippedBuild, shippedBuildFix, validatePackage, validateRuntime } from '../../../src/portable/validate.js';

let root: string;
const fingerprint = 'abc123def456';

/** Write one gameplay or localization database with a table and optional marker row. */
async function database(path: string, sql: string): Promise<void> {
  const db = new Database(path);
  db.exec(sql);
  db.close();
}

/** Create a complete shipped build under root/temp/gamedata. */
async function writeShippedBuild(value = fingerprint): Promise<ReturnType<typeof portableLayout>> {
  const layout = portableLayout(root);
  const folder = join(layout.gamedata, value);
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
  await database(join(folder, gameplayFile), "CREATE TABLE CustomModOptions AS SELECT 'IPC_CHANNEL' Name, 1 Value");
  await database(join(folder, localizationFile), "CREATE TABLE Language_en_US AS SELECT 'TXT_KEY_SPECIFIC_DIPLO_STRING_1_SELF' Tag");
  await writeFile(join(folder, gameDataLogFile), 'Built in 1.0 s, 0 database file errors\n');
  await writeFile(join(folder, gameDataManifestFile), JSON.stringify({
    fingerprint: value,
    saveMods: ['d1b6328c-ff44-4b0d-aad7-c657f83610cd|152|(1) Community Patch'],
    binaries: [],
  }, null, 2));
  await writeFile(join(layout.gamedata, gameDataPointerFile), JSON.stringify({ fingerprint: value }) + '\n');
  return layout;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vd validate '));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('shipped game data validation', () => {
  it('loads a complete build named by the pointer', async () => {
    const layout = await writeShippedBuild();
    const { build, problems } = await loadShippedBuild(root);
    expect(problems).toEqual([]);
    expect(build).toMatchObject({
      fingerprint,
      folder: join(layout.gamedata, fingerprint),
      manifest: {
        fingerprint,
        saveMods: ['d1b6328c-ff44-4b0d-aad7-c657f83610cd|152|(1) Community Patch'],
      },
    });
  });

  it('asks for a re-export when the pointer or build files are missing', async () => {
    const layout = portableLayout(root);
    const missingPointer = await loadShippedBuild(root);
    expect(missingPointer.build).toBeUndefined();
    expect(missingPointer.problems).toEqual([
      { problem: `Missing ${join(layout.gamedata, gameDataPointerFile)}`, fix: shippedBuildFix },
    ]);

    const folder = join(layout.gamedata, fingerprint);
    await writeShippedBuild();
    for (const file of shippedBuildFiles) {
      const path = join(folder, file);
      await rename(path, `${path}.saved`);
      const { build, problems } = await loadShippedBuild(root);
      expect(build, file).toBeUndefined();
      expect(problems.map(entry => entry.problem).join('\n'), file).toContain(`Missing ${path}`);
      expect(problems.every(entry => entry.fix === shippedBuildFix), file).toBe(true);
      await rename(`${path}.saved`, path);
    }
  });

  it.each([
    ['not JSON', '{'],
    ['without a fingerprint', '{}'],
    ['with a path fingerprint', '{"fingerprint":"../outside"}'],
    ['with an absolute fingerprint', '{"fingerprint":"C:\\\\outside"}'],
  ])('rejects a pointer %s', async (_label, contents) => {
    const layout = portableLayout(root);
    await mkdir(layout.gamedata, { recursive: true });
    await writeFile(join(layout.gamedata, gameDataPointerFile), contents);
    const { build, problems } = await loadShippedBuild(root);
    expect(build).toBeUndefined();
    expect(problems).toHaveLength(1);
    expect(problems[0].fix).toBe(shippedBuildFix);
    expect(problems[0].problem).toContain(gameDataPointerFile);
  });

  it('rejects a manifest for another build or without a valid save list', async () => {
    const layout = await writeShippedBuild();
    const folder = join(layout.gamedata, fingerprint);
    const manifestPath = join(folder, gameDataManifestFile);
    const original = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>;
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ ...original, fingerprint: 'other' }, /describes other, not abc123def456/],
      [{ ...original, saveMods: [] }, /has no valid save list/],
      [{ ...original, saveMods: ['missing separators'] }, /has no valid save list/],
      [{ ...original, saveMods: [123] }, /has no valid save list/],
    ];
    for (const [manifest, expected] of cases) {
      await writeFile(manifestPath, JSON.stringify(manifest));
      const { build, problems } = await loadShippedBuild(root);
      expect(build).toBeUndefined();
      expect(problems).toHaveLength(1);
      expect(problems[0].problem).toMatch(expected);
      expect(problems[0].fix).toBe(shippedBuildFix);
    }
  });

  it('rejects invalid manifest JSON and missing Vox Deorum markers in either database', async () => {
    const layout = await writeShippedBuild();
    const folder = join(layout.gamedata, fingerprint);
    const manifestPath = join(folder, gameDataManifestFile);
    const manifest = await readFile(manifestPath, 'utf8');
    await writeFile(manifestPath, '{');
    const invalid = await loadShippedBuild(root);
    expect(invalid.build).toBeUndefined();
    expect(invalid.problems[0].problem).toContain(manifestPath);
    expect(invalid.problems[0].fix).toBe(shippedBuildFix);

    await writeFile(manifestPath, manifest);
    await database(join(folder, gameplayFile), "UPDATE CustomModOptions SET Value = 0 WHERE Name = 'IPC_CHANNEL'");
    const gameplay = await loadShippedBuild(root);
    expect(gameplay.build).toBeUndefined();
    expect(gameplay.problems[0].problem).toBe(`Missing Vox Deorum data in ${join(folder, gameplayFile)}. ${shippedBuildFix}`);
    expect(gameplay.problems[0].fix).toBe(shippedBuildFix);

    await writeShippedBuild();
    await database(join(folder, localizationFile), 'DELETE FROM Language_en_US');
    const localization = await loadShippedBuild(root);
    expect(localization.build).toBeUndefined();
    expect(localization.problems[0].problem).toBe(`Missing Vox Deorum data in ${join(folder, localizationFile)}. ${shippedBuildFix}`);
    expect(localization.problems[0].fix).toBe(shippedBuildFix);
  });
});

describe('folder validation', () => {
  it('tells the owner to re-export when the copied folder is incomplete', async () => {
    const problems = await validatePackage(root);
    expect(problems.length).toBeGreaterThan(5);
    const text = problems.map(entry => entry.problem).join('\n');
    expect(text).toMatch(/VP64Server\.exe[\s\S]*Communitu_79a\.lua/);
    expect(text).toContain(`Missing ${join(portableLayout(root).gamedata, gameDataPointerFile)}`);
    expect(new Set(problems.map(entry => entry.fix))).toEqual(new Set([
      'Export the folder again on Windows with npm run package:linux and copy it over.',
    ]));
  });
});

it('loads the native and patched modules that setup installs', async () => {
  expect(await validateRuntime()).toEqual([]);
});

it('asks to run setup again when a runtime module cannot load', async () => {
  vi.spyOn(DuckDBInstance, 'create').mockRejectedValueOnce(new Error('DuckDB runtime is missing'));
  expect(await validateRuntime()).toEqual([{
    problem: 'DuckDB runtime is missing',
    fix: 'Run bash setup.sh again with a working internet connection.',
  }]);
});
