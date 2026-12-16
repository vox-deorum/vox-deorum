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
const tag55 = 'build-5.5.0-20260928-010203-0123456';
const tag56 = 'build-5.6.1-20260928-010203-0123456';
const requiredAssets = ['CvGameCore_Expansion2-Release.dll', 'CvGameCore_Expansion2-Debug.dll', 'version.txt'];
const oldPin = `RELEASE_TAG=PENDING\nCOMMIT=${'9'.repeat(40)}\n`;

let root: string;
let topLevel: string;
let pages: unknown[][];
let ghFails: boolean;

/** Creates a complete published 5.5 release for the checkout's commit, with optional overrides. */
function release(overrides: Record<string, unknown> = {}) {
  return {
    tag_name: tag55,
    draft: false,
    prerelease: false,
    body: `**Commit:** ${commit}\n**Branch:** vox-deorum-5.5\n`,
    assets: requiredAssets.map((name) => ({ name, size: 100 })),
    ...overrides,
  };
}

/** Creates a complete published 5.6 release for the checkout's commit. */
function release56() {
  return release({ tag_name: tag56, body: `**Commit:** ${commit}\n**Branch:** vox-deorum-5.6\n` });
}

/** Reads a line's pin file from the temporary repository. */
function readPin(line = '5.5'): Promise<string> {
  return readFile(join(root, 'scripts', `dll-release-info-${line}.txt`), 'utf8');
}

/** Writes the supported lines and the 5.5 pin into the temporary repository. */
async function writeRepo(lines: string, pin = oldPin): Promise<void> {
  await writeFile(join(root, 'scripts', 'vp-lines.txt'), lines);
  await writeFile(join(root, 'scripts', 'dll-release-info-5.5.txt'), pin);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vox-dll-pin-'));
  await mkdir(join(root, 'scripts'));
  await mkdir(join(root, 'civ5-dll'));
  await writeRepo('DEFAULT_LINE=5.5\nLINES=5.5\n');
  topLevel = join(root, 'civ5-dll');
  pages = [[release()]];
  ghFails = false;
  vi.mocked(spawnSync).mockReset();
  vi.mocked(spawnSync).mockImplementation(((command: string, args: string[]) => {
    if (command === 'git') {
      return { status: 0, stdout: args.includes('--show-toplevel') ? topLevel : commit, stderr: '' };
    }
    if (ghFails) return { status: 1, stdout: '', stderr: 'API unavailable' };
    const page = Number(/[?&]page=(\d+)/.exec(args[1])?.[1]);
    return { status: 0, stdout: JSON.stringify(pages[page - 1] ?? []), stderr: '' };
  }) as unknown as typeof spawnSync);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('updateDllPin', () => {
  it('should pin the verified build for the checkout on DEFAULT_LINE, not the first listed line', async () => {
    await writeRepo('DEFAULT_LINE=5.6\nLINES=5.5 5.6\n');
    await writeFile(join(root, 'scripts', 'dll-release-info-5.6.txt'), oldPin);
    pages = [[release(), release56()]];

    const result = updateDllPin(root);

    expect(result).toMatchObject({ line: '5.6', commit, tag: tag56, changed: true });
    expect(await readPin('5.6')).toBe(`RELEASE_TAG=${tag56}\nCOMMIT=${commit}\n`);
    expect(await readPin('5.5')).toBe(oldPin);
  });

  it('should pin another listed line from that line\'s build only', async () => {
    await writeRepo('DEFAULT_LINE=5.5\nLINES=5.5 5.6\n');
    await writeFile(join(root, 'scripts', 'dll-release-info-5.6.txt'), oldPin);
    pages = [[release(), release56()]];

    expect(updateDllPin(root, '5.6').tag).toBe(tag56);
    expect(await readPin('5.6')).toBe(`RELEASE_TAG=${tag56}\nCOMMIT=${commit}\n`);
    expect(await readPin('5.5')).toBe(oldPin);
  });

  it('should find a matching build past the first page of releases', () => {
    pages = [Array.from({ length: 100 }, () => release({ tag_name: 'unrelated' })), [release()]];

    expect(updateDllPin(root).tag).toBe(tag55);
  });

  it.each([
    ['a draft', release({ draft: true })],
    ['a prerelease', release({ prerelease: true })],
    ['a build of another line', release({ tag_name: tag56 })],
    ['a build of another commit', release({ tag_name: 'build-5.5.0-20260928-010203-abcdef0' })],
    ...requiredAssets.flatMap((missing) => [
      [`a build without ${missing}`, release({ assets: requiredAssets
        .filter((name) => name !== missing).map((name) => ({ name, size: 100 })) })],
      [`a build with an empty ${missing}`, release({ assets: requiredAssets
        .map((name) => ({ name, size: name === missing ? 0 : 100 })) })],
    ] as [string, ReturnType<typeof release>][]),
  ])('should keep the pin when the only build is %s', async (_label, candidate) => {
    pages = [[candidate]];

    expect(() => updateDllPin(root)).toThrow();
    expect(await readPin()).toBe(oldPin);
  });

  it.each([
    ['a different full commit', `**Commit:** ${commit.slice(0, 7)}${'f'.repeat(33)}\n**Branch:** vox-deorum-5.5\n`],
    ['another branch', `**Commit:** ${commit}\n**Branch:** vox-deorum-5.6\n`],
    ['no build source', ''],
  ])('should keep the pin when the release body records %s', async (_label, body) => {
    pages = [[release({ body })]];

    expect(() => updateDllPin(root)).toThrow();
    expect(await readPin()).toBe(oldPin);
  });

  it('should report a dry-run change without writing the pin', async () => {
    expect(updateDllPin(root, undefined, true)).toMatchObject({ tag: tag55, changed: true });
    expect(await readPin()).toBe(oldPin);
  });

  it('should report a CRLF pin that already matches as current', async () => {
    const currentPin = `RELEASE_TAG=${tag55}\r\nCOMMIT=${commit}\r\n`;
    await writeRepo('DEFAULT_LINE=5.5\nLINES=5.5\n', currentPin);

    expect(updateDllPin(root).changed).toBe(false);
    expect(await readPin()).toBe(currentPin);
  });

  it.each(['../5.5', '5.6'])('should reject the unsupported line %s without querying', async (line) => {
    expect(() => updateDllPin(root, line)).toThrow(/Unsupported VP line/);
    expect(spawnSync).not.toHaveBeenCalled();
    expect(await readPin()).toBe(oldPin);
  });

  it('should reject an uninitialized submodule that resolves to the outer repo', async () => {
    topLevel = root;

    expect(() => updateDllPin(root)).toThrow(/Initialize the civ5-dll submodule/);
    expect(await readPin()).toBe(oldPin);
  });

  it('should keep the pin when the GitHub query fails', async () => {
    ghFails = true;

    expect(() => updateDllPin(root)).toThrow();
    expect(await readPin()).toBe(oldPin);
  });
});
