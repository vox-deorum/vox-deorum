/**
 * Tests for `npm run update:dll` (scripts/upstream/update-dll-pin.mjs): it pins the published DLL
 * build that matches the civ5-dll checkout, and leaves the pin unchanged when no verified build exists.
 * Git and GitHub CLI queries are faked; the repository files are real temporary files.
 */

import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateDllPin } from '../../../../scripts/upstream/update-dll-pin.mjs';

vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));

const commit = '0123456789abcdef0123456789abcdef01234567';
const tag = `vd-x64-${commit}`;
const sha256 = 'a'.repeat(64);
const asset = { name: 'CvGameCore_Expansion2.dll', size: 100, digest: `sha256:${sha256}` };
const release = { tag_name: tag, target_commitish: commit, assets: [asset] };
const oldPin = JSON.stringify({ commit: '9'.repeat(40), sha256: 'b'.repeat(64) });
let root: string;
let pin: string;
let candidate: unknown;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vox-dll-pin-'));
  await mkdir(join(root, 'scripts'));
  const source = join(root, 'civ5-dll');
  await mkdir(source);
  pin = join(root, 'scripts/dll-release-info.json');
  await writeFile(pin, oldPin);
  candidate = release;
  vi.mocked(spawnSync).mockImplementation(((command: string, args: string[]) => {
    if (command === 'git') {
      return { status: 0, stdout: args.includes('--show-toplevel') ? source : commit };
    }
    return candidate ? { status: 0, stdout: JSON.stringify(candidate) } : { status: 1, stderr: 'offline' };
  }) as unknown as typeof spawnSync);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('updateDllPin', () => {
  it('pins the x64 release digest and detects an unchanged pin', async () => {
    expect(updateDllPin(root)).toMatchObject({ tag, changed: true });
    expect(JSON.parse(await readFile(pin, 'utf8'))).toEqual({ commit, sha256 });
    expect(updateDllPin(root).changed).toBe(false);
  });

  it.each([
    ['draft', { ...release, draft: true }],
    ['prerelease', { ...release, prerelease: true }],
    ['wrong tag', { ...release, tag_name: 'another' }],
    ['wrong revision', { ...release, target_commitish: 'f'.repeat(40) }],
    ['missing DLL', { ...release, assets: [] }],
    ['empty DLL', { ...release, assets: [{ ...asset, size: 0 }] }],
    ['missing digest', { ...release, assets: [{ ...asset, digest: null }] }],
    ['failed query', null],
  ])('preserves the pin for %s', async (_label, invalid) => {
    candidate = invalid;
    expect(() => updateDllPin(root)).toThrow();
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
  });

  it('rejects a replacement binary under an existing tag', async () => {
    updateDllPin(root);
    candidate = { ...release, assets: [{ ...asset, digest: `sha256:${'c'.repeat(64)}` }] };
    expect(() => updateDllPin(root)).toThrow();
    expect(JSON.parse(await readFile(pin, 'utf8')).sha256).toBe(sha256);
  });

  it('leaves the pin untouched on dry runs', async () => {
    expect(updateDllPin(root, true).changed).toBe(true);
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
  });
});
