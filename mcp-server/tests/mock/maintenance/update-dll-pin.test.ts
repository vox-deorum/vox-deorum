/**
 * Tests for `npm run update:dll` (scripts/upstream/update-dll-pin.mjs): it pins the published DLL and
 * desktop server that match the civ5-dll checkout, and leaves the pin unchanged without a verified pair.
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
const serverSha256 = 'd'.repeat(64);
const asset = { name: 'CvGameCore_Expansion2.dll', size: 100, digest: `sha256:${sha256}` };
const server = { name: 'VP64Server.exe', size: 200, digest: `sha256:${serverSha256}` };
const release = { tag_name: tag, target_commitish: commit, assets: [asset, server] };
const oldPin = JSON.stringify({ commit: '9'.repeat(40), sha256: 'b'.repeat(64) });
let root: string;
let pin: string;
let topLevel: string;
let candidate: unknown;
let ghFailure: string | null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vox-dll-pin-'));
  await mkdir(join(root, 'scripts'));
  const source = join(root, 'civ5-dll');
  await mkdir(source);
  topLevel = source;
  pin = join(root, 'scripts/dll-release-info.json');
  await writeFile(pin, oldPin);
  candidate = release;
  ghFailure = null;
  vi.mocked(spawnSync).mockImplementation(((command: string, args: string[]) => {
    if (command === 'git') {
      return { status: 0, stdout: args.includes('--show-toplevel') ? topLevel : commit };
    }
    if (ghFailure) return { status: 1, stderr: ghFailure };
    return { status: 0, stdout: JSON.stringify(candidate) };
  }) as unknown as typeof spawnSync);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('updateDllPin', () => {
  it('pins both release digests and detects an unchanged pin', async () => {
    expect(updateDllPin(root)).toMatchObject({ tag, changed: true, sha256, serverSha256 });
    expect(JSON.parse(await readFile(pin, 'utf8'))).toEqual({ commit, sha256, serverSha256 });
    expect(updateDllPin(root).changed).toBe(false);

    await writeFile(pin, JSON.stringify({ commit: '8'.repeat(40), sha256, serverSha256 }));
    expect(updateDllPin(root).changed).toBe(true);
    expect(JSON.parse(await readFile(pin, 'utf8'))).toEqual({ commit, sha256, serverSha256 });
  });

  it('adds the server digest to a matching pin that only has the DLL', async () => {
    await writeFile(pin, JSON.stringify({ commit, sha256 }));
    expect(updateDllPin(root).changed).toBe(true);
    expect(JSON.parse(await readFile(pin, 'utf8'))).toEqual({ commit, sha256, serverSha256 });
  });

  const binaries = [['DLL', asset, server], ['server', server, asset]] as const;
  const invalidBinaries = binaries.flatMap(([label, broken, other]) => [
    [`missing ${label}`, { ...release, assets: [other] }],
    [`empty ${label}`, { ...release, assets: [{ ...broken, size: 0 }, other] }],
    [`missing ${label} digest`, { ...release, assets: [{ ...broken, digest: null }, other] }],
    [`invalid ${label} digest`, { ...release, assets: [{ ...broken, digest: 'sha256:abc' }, other] }],
  ]) as [string, unknown][];

  it.each([
    ['draft', { ...release, draft: true }],
    ['prerelease', { ...release, prerelease: true }],
    ['wrong tag', { ...release, tag_name: 'another' }],
    ['wrong revision', { ...release, target_commitish: 'f'.repeat(40) }],
    ...invalidBinaries,
  ] as [string, unknown][])('preserves the pin for %s', async (_label, invalid) => {
    candidate = invalid;
    expect(() => updateDllPin(root)).toThrow();
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
  });

  it('preserves the pin and reports a failed GitHub query', async () => {
    ghFailure = 'API unavailable';
    expect(() => updateDllPin(root)).toThrow(/API unavailable/);
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
  });

  it('preserves the pin and explains a missing release', async () => {
    ghFailure = 'gh: release not found (HTTP 404)';
    expect(() => updateDllPin(root)).toThrow(/publish/i);
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
  });

  it('rejects an uninitialized submodule and preserves the pin', async () => {
    topLevel = root;
    expect(() => updateDllPin(root)).toThrow(/submodule/i);
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
  });

  it.each([
    ['DLL', [{ ...asset, digest: `sha256:${'c'.repeat(64)}` }, server]],
    ['server', [asset, { ...server, digest: `sha256:${'c'.repeat(64)}` }]],
  ])('rejects a replacement %s under a pinned revision', async (_label, assets) => {
    updateDllPin(root);
    candidate = { ...release, assets };
    expect(() => updateDllPin(root)).toThrow();
    expect(JSON.parse(await readFile(pin, 'utf8'))).toEqual({ commit, sha256, serverSha256 });
  });

  it('pins a local build only when both published digests match it', async () => {
    const built = { commit, sha256, serverSha256 };
    for (const field of ['sha256', 'serverSha256']) {
      expect(() => updateDllPin(root, false, { ...built, [field]: 'c'.repeat(64) })).toThrow();
    }
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
    updateDllPin(root, false, built);
    expect(JSON.parse(await readFile(pin, 'utf8'))).toEqual(built);
  });

  it('reports both digests and leaves the pin untouched on dry runs', async () => {
    expect(updateDllPin(root, true)).toMatchObject({ changed: true, sha256, serverSha256 });
    expect(await readFile(pin, 'utf8')).toBe(oldPin);
  });
});
