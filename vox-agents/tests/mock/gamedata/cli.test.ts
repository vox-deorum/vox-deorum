import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { main } from '../../../src/gamedata/cli.js';
import { buildGameData, resolveGameDataInputs } from '../../../src/gamedata/build.js';
import { getStandaloneFolders } from '../../../src/game/standalone-config.js';
import type { GameDataFolders } from '../../../src/gamedata/inputs.js';
import { createGameDataInstall, installMod, requiredModIds } from '../../helpers/game-data-install.js';
import { packageRoot, serverFiles } from '../../../src/portable/layout.js';

vi.mock('../../../src/gamedata/build.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/gamedata/build.js')>(),
  buildGameData: vi.fn(() => { throw new Error('Unexpected database build'); }),
}));
vi.mock('../../../src/game/standalone-config.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../src/game/standalone-config.js')>(),
  getStandaloneFolders: vi.fn(),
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
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

/** Run an action with standard output captured and any thrown error returned. */
async function capture(invoke: () => Promise<void>): Promise<{ writes: unknown[][]; error?: unknown }> {
  const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  let error: unknown;
  try { await invoke(); }
  catch (caught) { error = caught; }
  const writes = stdout.mock.calls.slice();
  stdout.mockRestore();
  return { writes, error };
}

/** Run the CLI with the fixture folders, returning standard output and any thrown error. */
function run(...args: string[]) {
  return capture(() => main(args, folders));
}

describe('game data fingerprint CLI', () => {
  it('prints only the SHA-256 fingerprint of the default install and creates no output', async () => {
    mkdirSync(join(root, 'release'), { recursive: true });
    renameSync(folders.binDir, join(root, 'release', 'bin'));
    folders.binDir = join(root, 'release', 'bin');
    vi.stubEnv('VD_BUILD_DIR', root);
    vi.mocked(getStandaloneFolders).mockResolvedValue({ gameDir: folders.gameDir, userDir: folders.userDir });
    const expected = (await resolveGameDataInputs(folders)).fingerprint;
    expect(expected).toMatch(/^[0-9a-f]{64}$/);
    vi.mocked(mkdirSync).mockClear();
    vi.mocked(mkdtempSync).mockClear();
    expect(await capture(() => main(['--fingerprint']))).toEqual({ writes: [[`${expected}\n`]], error: undefined });
    expect(buildGameData).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(mkdtempSync).not.toHaveBeenCalled();
  });

  it('fails with the builder diagnostic and prints nothing when inputs are missing', async () => {
    rmSync(join(folders.binDir, serverFiles.dll));
    const { writes, error } = await run('--fingerprint');
    expect(writes).toEqual([]);
    expect(String(error)).toMatch(/CvGameCore_Expansion2\.dll.*build_vd\.cmd --release/);
  });

  it('fingerprints the VD_GAMEDATA_MODS selection without the activation database and rejects a missing declared file', async () => {
    const script = 'Core Files/Overrides/Includes/AssignStartingPlots.lua';
    installMod(folders, 'CP v3', requiredModIds[0], 3, undefined, 'SELECT 1', { files: { [script]: 'plots' } });
    vi.stubEnv('VD_GAMEDATA_MODS', requiredModIds.join(','));
    const expected = (await resolveGameDataInputs(folders)).fingerprint;
    rmSync(join(folders.userDir, 'cache', 'Civ5ModsDatabase.db'));
    vi.mocked(mkdirSync).mockClear();
    vi.mocked(mkdtempSync).mockClear();
    expect(await run('--fingerprint')).toEqual({ writes: [[`${expected}\n`]], error: undefined });
    expect(mkdtempSync).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
    rmSync(join(folders.userDir, 'MODS', 'CP v3', script));
    const { writes, error } = await run('--fingerprint');
    expect(writes).toEqual([]);
    expect(String(error)).toContain(join(folders.userDir, 'MODS', 'CP v3', script));
    expect(String(error)).toMatch(/reinstall/i);
  });

  it('rejects invalid argument combinations with the usage message and no output', async () => {
    const cases = [['--fingerprint', '--compare'], ['--compare', '--fingerprint'], ['--fingerprint', '--fingerprint'], ['--unknown']];
    for (const args of cases) {
      const { writes, error } = await run(...args);
      expect(writes, args.join(' ')).toEqual([]);
      expect(String(error), args.join(' ')).toMatch(/Usage: .*\[--compare \| --fingerprint\]/);
    }
  });
});
