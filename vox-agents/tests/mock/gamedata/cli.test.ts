import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../../../src/gamedata/cli.js';
import { buildGameData, resolveGameDataInputs } from '../../../src/gamedata/build.js';
import type { GameDataFolders } from '../../../src/gamedata/inputs.js';
import { createGameDataInstall } from '../../helpers/game-data-install.js';
import { packageRoot, serverFiles } from '../../../src/portable/layout.js';

vi.mock('../../../src/gamedata/build.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/gamedata/build.js')>(),
  buildGameData: vi.fn(() => { throw new Error('Unexpected database build'); }),
}));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  return { ...fs, mkdirSync: vi.fn(fs.mkdirSync), mkdtempSync: vi.fn(fs.mkdtempSync) };
});

let root: string;
let folders: GameDataFolders;

beforeEach(() => {
  const parent = join(packageRoot, 'temp');
  mkdirSync(parent, { recursive: true });
  root = mkdtempSync(join(parent, 'vd-fingerprint-test-'));
  folders = createGameDataInstall(root);
  vi.mocked(buildGameData).mockClear();
  vi.mocked(mkdirSync).mockClear();
  vi.mocked(mkdtempSync).mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

describe('game data fingerprint CLI', () => {
  it('prints only the resolved fingerprint and does not build databases', async () => {
    const expected = (await resolveGameDataInputs(folders)).fingerprint;
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    await main(['--fingerprint'], folders);
    const writes = stdout.mock.calls.slice();
    stdout.mockRestore();
    expect(writes).toEqual([[`${expected}\n`]]);
    expect(buildGameData).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(mkdtempSync).not.toHaveBeenCalled();
  });

  it('fails without a fingerprint or a build when inputs are missing', async () => {
    rmSync(join(folders.binDir, serverFiles.dll));
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const result = main(['--fingerprint'], folders);
    await expect(result).rejects.toThrow();
    const writes = stdout.mock.calls.slice();
    stdout.mockRestore();
    expect(writes).toEqual([]);
    expect(buildGameData).not.toHaveBeenCalled();
  });

  it('rejects combining fingerprint and compare', async () => {
    await expect(main(['--fingerprint', '--compare'], folders)).rejects.toThrow();
    expect(buildGameData).not.toHaveBeenCalled();
  });
});
