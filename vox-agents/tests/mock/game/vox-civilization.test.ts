/**
 * Mock-tier unit tests for the Civ5 process-lifecycle manager
 * (src/game/vox-civilization.ts). The OS/process seams are fully mocked:
 * the game/* helpers (civ5-ini, civ5-user-files, windows-process),
 * fs/promises read/write, and child_process.spawn. No real Civilization V
 * is launched. The live-game coverage lives in tests/live/game/.
 *
 * Assertions target state transitions, helper call args, and counters —
 * never logger text.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';

// --- Mock the OS/process seams (paths relative to the SOURCE file) ---

// The map script helpers stay real so tests can read back the written config.ini.
vi.mock('../../../src/game/civ5-ini.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../../src/game/civ5-ini.js')>();
  return {
    readCivConfigMapScriptContent: actual.readCivConfigMapScriptContent,
    updateCivConfigMapScriptContent: actual.updateCivConfigMapScriptContent,
    readCivLoggingEnabledContent: actual.readCivLoggingEnabledContent,
    readCivLoggingEnabledRawContent: actual.readCivLoggingEnabledRawContent,
    restoreCivLoggingEnabledContent: actual.restoreCivLoggingEnabledContent,
    updateCivLoggingEnabledContent: actual.updateCivLoggingEnabledContent,
    readCivConfigSeedsContent: vi.fn(),
    updateCivConfigLegacyMapScriptContent: vi.fn((content: string) => content),
    updateCivConfigSeedsContent: vi.fn(),
    updateCivUserSettingsSkipAnimationsContent: vi.fn(),
  };
});

vi.mock('../../../src/game/civ5-user-files.js', () => ({
  getCiv5UserFilePath: vi.fn(),
}));

vi.mock('../../../src/game/windows-process.js', () => ({
  findProcessByImageName: vi.fn(),
  isProcessRunning: vi.fn(),
  killProcess: vi.fn(),
}));

vi.mock('fs/promises', () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  mkdir: vi.fn(),
}));

// Collapse the post-kill / post-launch sleeps so tests don't block on wall time.
vi.mock('node:timers/promises', () => ({
  setTimeout: vi.fn(() => Promise.resolve()),
}));

// Fake child process returned by spawn(): an EventEmitter exposing the
// surface the source touches (.on for 'exit'/'error', .pid, .kill).
class FakeChild extends EventEmitter {
  pid = 4242;
  kill = vi.fn();
}

vi.mock('node:child_process', () => ({
  spawn: vi.fn(),
}));
// The source imports from 'child_process' (no node: prefix); alias both so
// whichever specifier resolves, it lands on the same stub.
vi.mock('child_process', () => ({
  spawn: vi.fn(),
}));

import { VoxCivilization } from '../../../src/game/vox-civilization.js';
import { resolveGameSettings } from '../../../src/game/game-settings.js';
import type { GameSettingsConfig } from '../../../src/types/config.js';
import {
  readCivConfigMapScriptContent,
  readCivConfigSeedsContent,
  updateCivConfigSeedsContent,
} from '../../../src/game/civ5-ini.js';
import { getCiv5UserFilePath } from '../../../src/game/civ5-user-files.js';
import {
  findProcessByImageName,
  isProcessRunning,
  killProcess,
} from '../../../src/game/windows-process.js';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { spawn } from 'child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const mReadConfigSeeds = vi.mocked(readCivConfigSeedsContent);
const mUpdateConfigSeeds = vi.mocked(updateCivConfigSeedsContent);
const mGetUserFilePath = vi.mocked(getCiv5UserFilePath);
const mFindProcess = vi.mocked(findProcessByImageName);
const mIsRunning = vi.mocked(isProcessRunning);
const mKillProcess = vi.mocked(killProcess);
const mReadFile = vi.mocked(readFile);
const mWriteFile = vi.mocked(writeFile);
const mMkdir = vi.mocked(mkdir);
const mSpawn = vi.mocked(spawn);

const CONFIG_PATH = '/docs/My Games/Civ5/config.ini';

/** Resolved settings for a new game with the given seat count. */
function newGame(players = 4, game?: GameSettingsConfig, mapScript?: string) {
  const llmPlayers = Object.fromEntries(Array.from({ length: players }, (_, seat) => [seat, { strategist: 'none-strategist' }]));
  return resolveGameSettings({ llmPlayers, game, mapScript });
}

beforeEach(() => {
  vi.clearAllMocks();
  // Sensible neutral defaults; individual tests override as needed.
  mGetUserFilePath.mockResolvedValue(CONFIG_PATH);
  mReadFile.mockResolvedValue('[CONFIG]\n');
  mWriteFile.mockResolvedValue(undefined as never);
  mMkdir.mockResolvedValue(undefined);
  mReadConfigSeeds.mockReturnValue({ sync: '111', map: '222' });
  mUpdateConfigSeeds.mockImplementation(() => 'UPDATED');
  mFindProcess.mockResolvedValue(null);
  mIsRunning.mockResolvedValue(true);
  mKillProcess.mockResolvedValue(undefined);
});

describe('VoxCivilization (mock tier)', () => {
  describe('seed save -> restore round-trip', () => {
    it('captures the original seeds, writes new ones, then restores the captured values', async () => {
      mReadConfigSeeds.mockReturnValue({ sync: '777', map: '888', lastCiv: '29', threadedExecute: '1' });
      const civ = new VoxCivilization();

      // Save: applyLaunchSettings reads config.ini, captures original, writes new.
      await civ.applyLaunchSettings({ sync: 5, map: 9 });

      expect(mGetUserFilePath).toHaveBeenCalledWith('config.ini');
      // Original values were read before overwriting.
      expect(mReadConfigSeeds).toHaveBeenCalledWith('[CONFIG]\n');
      // New seeds written as numbers, and the human slot's civ set to random.
      expect(mUpdateConfigSeeds).toHaveBeenCalledWith('[CONFIG]\n', { sync: 5, map: 9, lastCiv: -1, threadedExecute: '0' });
      expect(mWriteFile).toHaveBeenCalledWith(CONFIG_PATH, 'UPDATED', 'utf-8');

      mUpdateConfigSeeds.mockClear();
      mWriteFile.mockClear();

      // Restore: the captured original seed strings and LastCiv are written back.
      await civ.restoreLaunchSettings();

      expect(mUpdateConfigSeeds).toHaveBeenCalledWith('[CONFIG]\n', { sync: '777', map: '888', lastCiv: '29', threadedExecute: '1' });
      expect(mWriteFile).toHaveBeenCalledWith(CONFIG_PATH, 'UPDATED', 'utf-8');
    });

    it('defaults omitted seeds to 0 on save and defaults missing captured values to "0"', async () => {
      mReadConfigSeeds.mockReturnValue({}); // config had neither side set
      const civ = new VoxCivilization();

      await civ.applyLaunchSettings(); // no seeds provided

      // An unseeded run leaves LastCiv alone.
      const written = mUpdateConfigSeeds.mock.calls[0][1];
      expect(written).toMatchObject({ sync: 0, map: 0 });
      expect(written.lastCiv).toBeUndefined();

      mUpdateConfigSeeds.mockClear();
      await civ.restoreLaunchSettings();

      // Captured fallbacks were '0'/'0'.
      expect(mUpdateConfigSeeds).toHaveBeenCalledWith('[CONFIG]\n', { sync: '0', map: '0' });
    });

    it('restoreLaunchSettings is a no-op when no seeds were ever applied', async () => {
      const civ = new VoxCivilization();

      await civ.restoreLaunchSettings();

      expect(mUpdateConfigSeeds).not.toHaveBeenCalled();
      expect(mWriteFile).not.toHaveBeenCalled();
    });

    it('only captures the original once across repeated applyLaunchSettings calls', async () => {
      mReadConfigSeeds
        .mockReturnValueOnce({ sync: 'orig', map: 'origmap' })
        .mockReturnValue({ sync: '999', map: '999' });
      const civ = new VoxCivilization();

      await civ.applyLaunchSettings({ sync: 1, map: 1 });
      await civ.applyLaunchSettings({ sync: 2, map: 2 });

      mUpdateConfigSeeds.mockClear();
      await civ.restoreLaunchSettings();

      // Restores the FIRST captured original, not the second read.
      expect(mUpdateConfigSeeds).toHaveBeenCalledWith('[CONFIG]\n', { sync: 'orig', map: 'origmap' });
    });
  });

  describe('missing config.ini (Civ V never started)', () => {
    const missing = Object.assign(new Error('no such file'), { code: 'ENOENT' });

    it('leaves the settings alone when the file cannot be read for another reason', async () => {
      mReadFile.mockRejectedValue(Object.assign(new Error('in use'), { code: 'EBUSY' }));
      await expect(new VoxCivilization().applyLaunchSettings({ sync: 5, map: 9 })).rejects.toThrow('in use');
      expect(mWriteFile).not.toHaveBeenCalled();
    });

    it('skips an unseeded run without throwing or writing', async () => {
      mReadFile.mockRejectedValue(missing);
      const civ = new VoxCivilization();

      await expect(civ.applyLaunchSettings()).resolves.toBeUndefined();
      await civ.restoreLaunchSettings();

      expect(mWriteFile).not.toHaveBeenCalled();
      expect(mMkdir).not.toHaveBeenCalled();
    });

    it('creates config.ini for a seeded run and restores zeros afterwards', async () => {
      mReadFile.mockRejectedValue(missing);
      mReadConfigSeeds.mockReturnValue({});
      const civ = new VoxCivilization();

      await civ.applyLaunchSettings({ sync: 5, map: 9 });

      expect(mMkdir).toHaveBeenCalledWith(expect.any(String), { recursive: true });
      expect(mUpdateConfigSeeds).toHaveBeenCalledWith('', { sync: 5, map: 9, lastCiv: -1, threadedExecute: '0' });
      expect(mWriteFile).toHaveBeenCalledWith(CONFIG_PATH, 'UPDATED', 'utf-8');

      // Restore reads the file back, which exists by now.
      mReadFile.mockResolvedValue('[CONFIG]\n');
      mUpdateConfigSeeds.mockClear();
      await civ.restoreLaunchSettings();

      expect(mUpdateConfigSeeds).toHaveBeenCalledWith('[CONFIG]\n', { sync: '0', map: '0' });
    });
  });

  describe('bind-to-existing-process', () => {
    it('binds to a discovered PID without spawning when a process already exists', async () => {
      mFindProcess.mockResolvedValue(31337);
      const civ = new VoxCivilization();

      const started = await civ.startGame('LoadMods.lua');

      expect(started).toBe(true);
      expect(mFindProcess).toHaveBeenCalledWith('CivilizationV_DX11.exe');
      // Bound to the existing process: no spawn, no seed rewrite, state reflects PID.
      expect(mSpawn).not.toHaveBeenCalled();
      expect(mUpdateConfigSeeds).not.toHaveBeenCalled();
      expect(civ.isGameRunning()).toBe(true);
      expect(civ.getProcessId()).toBe(31337);

      civ.destroy();
    });

    it('reports not running and null PID before any bind', () => {
      const civ = new VoxCivilization();
      expect(civ.isGameRunning()).toBe(false);
      expect(civ.getProcessId()).toBe(null);
    });

    it('forgets the tracked process on destroy()', async () => {
      mFindProcess.mockResolvedValue(31338);
      const civ = new VoxCivilization();
      await civ.startGame('LoadMods.lua');

      civ.destroy();

      expect(civ.isGameRunning()).toBe(false);
      expect(civ.getProcessId()).toBe(null);
    });

    it('launches a new game after destroy() when the old process is gone', async () => {
      mFindProcess.mockResolvedValueOnce(31339);
      const civ = new VoxCivilization();
      await civ.startGame('LoadMods.lua');
      civ.destroy();

      // The player closed Civ V by hand, so tasklist finds nothing until the relaunch.
      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);
      mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(4040);

      const started = await civ.startGame('LoadMods.lua');

      expect(started).toBe(true);
      expect(mSpawn).toHaveBeenCalledTimes(1);
      expect(civ.getProcessId()).toBe(4040);

      civ.destroy();
    });
  });

  describe('exit-callback registration and firing', () => {
    it('fires all registered callbacks with the exit code, then clears running state', async () => {
      mFindProcess.mockResolvedValue(555);
      const civ = new VoxCivilization();
      await civ.startGame('LoadMods.lua'); // bind so monitoring=true

      const cbA = vi.fn();
      const cbB = vi.fn();
      civ.onGameExit(cbA);
      civ.onGameExit(cbB);

      // killGame drives handleGameExit(-1) through the mocked killProcess.
      const killed = await civ.killGame();

      expect(killed).toBe(true);
      expect(mKillProcess).toHaveBeenCalledWith(555);
      expect(cbA).toHaveBeenCalledWith(-1);
      expect(cbB).toHaveBeenCalledWith(-1);
      expect(civ.isGameRunning()).toBe(false);
      expect(civ.getProcessId()).toBe(null);

      civ.destroy();
    });

    it('does not fire a callback that was unregistered via offGameExit', async () => {
      mFindProcess.mockResolvedValue(556);
      const civ = new VoxCivilization();
      await civ.startGame('LoadMods.lua');

      const cb = vi.fn();
      civ.onGameExit(cb);
      civ.offGameExit(cb);

      await civ.killGame();

      expect(cb).not.toHaveBeenCalled();
      civ.destroy();
    });

    it('isolates a throwing callback so siblings still fire', async () => {
      mFindProcess.mockResolvedValue(557);
      const civ = new VoxCivilization();
      await civ.startGame('LoadMods.lua');

      const boom = vi.fn(() => { throw new Error('callback boom'); });
      const survivor = vi.fn();
      civ.onGameExit(boom);
      civ.onGameExit(survivor);

      await expect(civ.killGame()).resolves.toBe(true);
      expect(boom).toHaveBeenCalled();
      expect(survivor).toHaveBeenCalledWith(-1);

      civ.destroy();
    });

    it('destroy() clears callbacks so a later exit fires nothing', async () => {
      mFindProcess.mockResolvedValue(558);
      const civ = new VoxCivilization();
      await civ.startGame('LoadMods.lua');

      const cb = vi.fn();
      civ.onGameExit(cb);
      civ.destroy();

      await civ.killGame();

      expect(cb).not.toHaveBeenCalled();
    });
  });

  describe('monitoring detects a dead process (crash detection)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('resets the miss count on success and reports exit after three consecutive misses', async () => {
      mFindProcess.mockResolvedValue(909);
      const civ = new VoxCivilization();
      await civ.startGame('LoadMods.lua');

      const onExit = vi.fn();
      civ.onGameExit(onExit);
      expect(civ.isGameRunning()).toBe(true);

      mIsRunning.mockResolvedValueOnce(false).mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true).mockResolvedValue(false);

      // Two misses, a successful check, then two more misses.
      const pollMs = 3000;
      await vi.advanceTimersByTimeAsync(5 * pollMs);
      expect(mIsRunning).toHaveBeenCalledTimes(5);
      expect(onExit).not.toHaveBeenCalled();
      expect(civ.isGameRunning()).toBe(true);

      // The third consecutive miss confirms the exit.
      await vi.advanceTimersByTimeAsync(pollMs);
      expect(mIsRunning).toHaveBeenCalledWith(909);
      expect(onExit).toHaveBeenCalledWith(0);
      expect(civ.isGameRunning()).toBe(false);
      expect(civ.getProcessId()).toBe(null);

      civ.destroy();
    });
  });

  describe('launch environment forwarding', () => {
    afterEach(() => {
      delete process.env.VOX_RL_CAPTURE;
      delete process.env.VOX_RL_DANGER_TRACE;
      delete process.env.VOX_TEST_SECRET;
    });

    it('passes only Windows system variables and ignores inherited capture switches', async () => {
      process.env.VOX_RL_CAPTURE = '1';
      process.env.VOX_RL_DANGER_TRACE = '1';
      // Stand-in for the secrets our environment can carry (API keys and friends).
      process.env.VOX_TEST_SECRET = 'do-not-leak';
      // The pre-launch round finds no running game under either image name.
      // The first launch poll finds the direct child without requiring the
      // launcher script to exit.
      mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(1212);

      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);

      const civ = new VoxCivilization();
      const promise = civ.startGame('StartGame.lua', false, undefined, newGame());

      const started = await promise;

      expect(started).toBe(true);
      const options = mSpawn.mock.calls[0][2];
      expect(options?.env?.VOX_RL_CAPTURE).toBeUndefined();
      expect(options?.env?.VOX_RL_DANGER_TRACE).toBeUndefined();
      expect(options?.env?.SystemRoot).toBe(process.env.SystemRoot);
      expect(options?.env?.VOX_TEST_SECRET).toBeUndefined();
      const allowed = ['COMSPEC', 'PATHEXT', 'PATH', 'SystemDrive', 'SystemRoot', 'TEMP', 'TMP', 'windir'];
      expect(Object.keys(options?.env ?? {}).every((key) => allowed.includes(key))).toBe(true);

      civ.destroy();
    });
  });

  describe('map script override', () => {
    const savedMap = String.raw`C:\Mods\(5) Vox Deorum\Maps\Saved.lua`;
    let civ: VoxCivilization;
    let configText: string;

    /** Read the map script selection currently stored in the fake config.ini. */
    const savedSelection = () => readCivConfigMapScriptContent(configText);

    beforeEach(() => {
      civ = new VoxCivilization();
      configText = `[UserSettings]\nLastMapScript = ${savedMap}\nLastMapScriptRandom = 1\n`;
      mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(1234);
      mSpawn.mockReturnValue(new FakeChild() as never);
      // Keep config.ini in memory so writes can be read back; templates are irrelevant here.
      mReadFile.mockImplementation(async file => String(file) === CONFIG_PATH ? configText : '');
      mWriteFile.mockImplementation(async (file, data) => {
        if (String(file) === CONFIG_PATH) configText = String(data);
      });
      mUpdateConfigSeeds.mockImplementation(content => content);
    });

    afterEach(() => civ.destroy());

    it('should select the override for a new game and restore the saved selection afterwards', async () => {
      const override = String.raw`Assets\Maps\Continents.lua`;

      await expect(civ.startGame('StartGame.lua', false, undefined, newGame(4, undefined, override))).resolves.toBe(true);
      expect(savedSelection()).toEqual({ script: override, random: '0' });

      await civ.restoreLaunchSettings();
      expect(savedSelection()).toEqual({ script: savedMap, random: '1' });
    });

    it('should restore the original selection after a relaunch re-applies the override', async () => {
      await civ.applyLaunchSettings(undefined, 'first.lua');
      await civ.applyLaunchSettings(undefined, 'first.lua');

      await civ.restoreLaunchSettings();
      expect(savedSelection()).toEqual({ script: savedMap, random: '1' });
    });

    it('should remove map keys on restore that config.ini did not have', async () => {
      configText = '[CONFIG]\nSyncRandSeed = 0\n';

      await civ.applyLaunchSettings(undefined, 'override.lua');
      await civ.restoreLaunchSettings();

      expect(savedSelection()).toEqual({});
    });

    it('should create config.ini for an override when Civ V never started', async () => {
      mReadFile.mockRejectedValueOnce(Object.assign(new Error('no such file'), { code: 'ENOENT' }));

      await civ.applyLaunchSettings(undefined, 'override.lua');

      expect(mMkdir).toHaveBeenCalledWith(expect.any(String), { recursive: true });
      expect(savedSelection()).toEqual({ script: 'override.lua', random: '0' });
    });

    it.each([undefined, ''])('should keep the saved selection when the override is %j', async mapScript => {
      await civ.startGame('StartGame.lua', false, undefined, newGame(4, undefined, mapScript));
      await civ.restoreLaunchSettings();

      expect(savedSelection()).toEqual({ script: savedMap, random: '1' });
    });

    it.each(['LoadGame.lua', 'LoadMods.lua'])('should ignore the override in %s mode', async luaName => {
      await expect(civ.startGame(luaName, false, undefined, newGame(4, undefined, 'override.lua'))).resolves.toBe(true);

      expect(mWriteFile).not.toHaveBeenCalledWith(CONFIG_PATH, expect.anything(), expect.anything());
    });

    it.each([{ tacticalDecoder: '' }, { tacticalCandidates: 0 }, { tacticalTemperature: 0 }, { tacticalBeamSelection: '' }])(
      'should refuse a running game when any decoder field is set: %j', async game => {
        mFindProcess.mockReset().mockResolvedValue(9877);

        await expect(civ.startGame('StartGame.lua', false, undefined, newGame(4, game))).rejects.toThrow(/running game/);

        expect(mSpawn).not.toHaveBeenCalled();
      });

    it('should leave a running game untouched when an override is supplied', async () => {
      mFindProcess.mockReset().mockResolvedValue(9876);

      await expect(civ.startGame('StartGame.lua', false, undefined, newGame(4, undefined, 'override.lua'))).resolves.toBe(true);

      expect(mSpawn).not.toHaveBeenCalled();
      expect(mWriteFile).not.toHaveBeenCalled();
    });
  });

  describe('DirectX 11 build selection', () => {
    it('asks the launcher for the DirectX 11 build by default', async () => {
      mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(7001);
      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);
      const civ = new VoxCivilization();

      await expect(civ.startGame('LoadMods.lua')).resolves.toBe(true);

      const args = mSpawn.mock.calls[0][1] as string[];
      // Positional order: lua script, production mode, executable.
      expect(args[args.length - 1]).toBe('CivilizationV_DX11.exe');
      expect(args[args.length - 2]).toBe('standard');
      expect(civ.getGameExecutable()).toBe('CivilizationV_DX11.exe');

      civ.destroy();
    });

    it('keeps the production token in place when visual mode is on', async () => {
      mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(7002);
      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);
      const civ = new VoxCivilization();

      await civ.startGame('LoadMods.lua', true);

      const args = mSpawn.mock.calls[0][1] as string[];
      expect(args[args.length - 2]).toBe('production');
      expect(args[args.length - 1]).toBe('CivilizationV_DX11.exe');

      civ.destroy();
    });

    it('launches the default build when DX11 is off', async () => {
      mFindProcess.mockImplementation(async imageName =>
        imageName === 'CivilizationV.exe' && mSpawn.mock.calls.length > 0 ? 7003 : null);
      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);
      const civ = new VoxCivilization();
      civ.setUseDX11(false);

      await expect(civ.startGame('LoadMods.lua')).resolves.toBe(true);

      const args = mSpawn.mock.calls[0][1] as string[];
      expect(args[args.length - 1]).toBe('CivilizationV.exe');
      expect(civ.getProcessId()).toBe(7003);

      civ.destroy();
    });

    it('joins an open DX11 game when DX11 is off, without launching another', async () => {
      mFindProcess.mockImplementation(async imageName => imageName === 'CivilizationV_DX11.exe' ? 7004 : null);
      const civ = new VoxCivilization();
      civ.setUseDX11(false);

      await expect(civ.startGame('LoadMods.lua')).resolves.toBe(true);

      expect(civ.isAttached()).toBe(true);
      expect(civ.getProcessId()).toBe(7004);
      expect(mSpawn).not.toHaveBeenCalled();

      civ.destroy();
    });

    it('binds to the default build when the launcher falls back to it', async () => {
      // DX11 is requested but the install has no such binary, so the game
      // only ever shows up under the default image name.
      mFindProcess.mockImplementation(async (imageName: string) =>
        imageName === 'CivilizationV.exe' ? 8008 : null
      );
      const civ = new VoxCivilization();
      const bound: string[] = [];
      civ.onGameBound((imageName) => bound.push(imageName));

      await expect(civ.startGame('LoadMods.lua')).resolves.toBe(true);

      expect(civ.getProcessId()).toBe(8008);
      expect(civ.getGameExecutable()).toBe('CivilizationV.exe');
      expect(bound).toEqual(['CivilizationV.exe']);

      civ.destroy();
    });
  });

  describe('crash-recovery / launch-failure handling', () => {
    it('restores seeds when the launch script fails for a brand-new StartGame', async () => {
      // No existing process under either image name -> spawns the launch script.
      mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      mReadConfigSeeds.mockReturnValue({ sync: 'origSync', map: 'origMap' });

      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);
      mFindProcess.mockImplementationOnce(async () => {
        child.emit('exit', 1);
        return null;
      });

      const civ = new VoxCivilization();
      const promise = civ.startGame('StartGame.lua', false, undefined, newGame());

      const started = await promise;

      expect(started).toBe(false);
      // Seeds were applied (saved as 0/0) before launching...
      expect(mUpdateConfigSeeds).toHaveBeenCalledWith('[CONFIG]\n', { sync: 0, map: 0, threadedExecute: '0' });
      // ...then recovery restored the captured originals after the failed launch.
      expect(mUpdateConfigSeeds).toHaveBeenLastCalledWith('[CONFIG]\n', {
        sync: 'origSync',
        map: 'origMap',
      });

      civ.destroy();
    });

    it('waits through a delayed direct launch and binds when Civilization V appears', async () => {
      // The game does not exist before the spawn, and stays invisible for the
      // first two poll rounds after it. Rounds are counted on the preferred
      // (DX11) image name, which every round checks first.
      const visibleFromRound = 3;
      let launched = false;
      let launchRounds = 0;
      const child = new FakeChild();
      mSpawn.mockImplementation(() => {
        launched = true;
        return child as never;
      });
      mFindProcess.mockImplementation(async (imageName: string) => {
        if (!launched || imageName !== 'CivilizationV_DX11.exe') return null;
        launchRounds++;
        return launchRounds >= visibleFromRound ? 4321 : null;
      });

      const civ = new VoxCivilization();

      await expect(civ.startGame('LoadMods.lua')).resolves.toBe(true);
      expect(launchRounds).toBe(visibleFromRound);
      // One sleep between each pair of poll rounds, none after the hit.
      expect(vi.mocked(sleep)).toHaveBeenCalledTimes(visibleFromRound - 1);
      expect(civ.getProcessId()).toBe(4321);
      expect(civ.getGameExecutable()).toBe('CivilizationV_DX11.exe');
      civ.destroy();
    });

    it('restores seeds when the launcher reports an error before Civilization V appears', async () => {
      mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
      mReadConfigSeeds.mockReturnValue({ sync: 'origSync', map: 'origMap' });
      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);
      mFindProcess.mockImplementationOnce(async () => {
        child.emit('error', new Error('launcher failed'));
        return null;
      });

      const civ = new VoxCivilization();
      await expect(civ.startGame('StartGame.lua', false, undefined, newGame())).resolves.toBe(false);
      expect(mUpdateConfigSeeds).toHaveBeenLastCalledWith('[CONFIG]\n', {
        sync: 'origSync',
        map: 'origMap',
      });
      civ.destroy();
    });

    it('fails and restores seeds when Civilization V never appears', async () => {
      mFindProcess.mockResolvedValue(null);
      mReadConfigSeeds.mockReturnValue({ sync: 'origSync', map: 'origMap' });
      const child = new FakeChild();
      mSpawn.mockReturnValue(child as never);

      const civ = new VoxCivilization();

      await expect(civ.startGame('StartGame.lua', false, undefined, newGame())).resolves.toBe(false);
      expect(mFindProcess).toHaveBeenCalledTimes(62);
      expect(mUpdateConfigSeeds).toHaveBeenLastCalledWith('[CONFIG]\n', {
        sync: 'origSync',
        map: 'origMap',
      });
      civ.destroy();
    });

    it('killGame is a safe no-op (returns true, no taskkill) when nothing is bound', async () => {
      const civ = new VoxCivilization();

      const killed = await civ.killGame();

      expect(killed).toBe(true);
      expect(mKillProcess).not.toHaveBeenCalled();
    });
  });
});

describe('VoxCivilization new-game settings (mock tier)', () => {
  const LUA_LOG = '/docs/My Games/Civ5/Logs/Lua.log';
  const TEMP_LUA = /StartGame\.temp\.lua$/;
  let civ: VoxCivilization;
  let configText: string;
  let luaLog: string;
  let template: string;

  /** The StartGame Lua written by the last launch. */
  const generatedLua = () => String(mWriteFile.mock.calls.findLast(([file]) => TEMP_LUA.test(String(file)))![1]);
  /** This launch's failure marker, read from the generated settings table. */
  const launchMarker = () => generatedLua().match(/failureMarker = "([^"]+)"/)![1];

  beforeEach(async () => {
    template = await (await vi.importActual<typeof import('fs/promises')>('fs/promises'))
      .readFile(new URL('../../../scripts/StartGame.template.lua', import.meta.url), 'utf-8');
    civ = new VoxCivilization();
    configText = '[CONFIG]\nSyncRandSeed = 0\n[DEBUG]\nLoggingEnabled = 0\n';
    luaLog = '';
    mGetUserFilePath.mockImplementation(async name => `/docs/My Games/Civ5/${name}`);
    mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(2468);
    mSpawn.mockReturnValue(new FakeChild() as never);
    mReadFile.mockImplementation(async file => {
      const path = String(file).replaceAll('\\', '/');
      if (path === CONFIG_PATH) return configText;
      if (path === LUA_LOG) return luaLog;
      if (path.endsWith('StartGame.template.lua')) return template;
      return '';
    });
    mWriteFile.mockImplementation(async (file, data) => {
      if (String(file) === CONFIG_PATH) configText = String(data);
    });
    mUpdateConfigSeeds.mockImplementation(content => content);
    vi.useFakeTimers();
  });

  afterEach(() => {
    civ.destroy();
    vi.useRealTimers();
  });

  it('fills the old template values from the defaults, with sea level now Medium and no PreGame changes', async () => {
    await expect(civ.startGame('StartGame.lua', false, undefined, newGame(5))).resolves.toBe(true);

    const lua = generatedLua();
    expect(lua).toContain('t.slot = { 2, 2, 2, 2, 2, 2 }');
    expect(lua).toMatch(/mapSize = "WORLDSIZE_SMALL"/);
    expect(lua).toMatch(/seaLevel = "SEALEVEL_MEDIUM"/);
    expect(lua).toMatch(/era = "ERA_ANCIENT"/);
    expect(lua).toMatch(/climate = "CLIMATE_TEMPERATE"/);
    expect(lua).toMatch(/assignCivilizations = false/);
    // Unset fields keep Civ V's saved setup choice.
    expect(lua).not.toMatch(/^\s+(difficulty|speed|victories|cityStates) = /m);
    expect(lua).not.toContain('{{');
  });

  it.each(['StartGame', 'LoadGame', 'LoadMods'])('puts the shared main menu protection into %s', async name => {
    const { readFile } = await vi.importActual<typeof import('fs/promises')>('fs/promises');
    const script = (file: string) => readFile(new URL(`../../../scripts/${file}`, import.meta.url), 'utf-8');
    const [source, shared] = await Promise.all([script(`${name}.template.lua`), script('KeepModsActive.lua')]);
    mReadFile.mockImplementation(async file => {
      const path = String(file);
      if (path.endsWith(`${name}.template.lua`)) return source;
      if (path.endsWith('KeepModsActive.lua')) return shared;
      return path === CONFIG_PATH ? configText : '';
    });

    await expect(civ.startGame(`${name}.lua`, false, undefined, name === 'StartGame' ? newGame(2) : undefined)).resolves.toBe(true);

    const lua = String(mWriteFile.mock.calls.findLast(([file]) => String(file).endsWith(`${name}.temp.lua`))![1]);
    expect(lua).toContain(shared);
    expect(lua).not.toContain('{{');
  });

  it('asks the generated Lua to set every seat with a game block, so a saved LastCiv cannot fill an unpicked seat', async () => {
    await civ.startGame('StartGame.lua', false, undefined, newGame(4, { civilizations: { 1: 'CIVILIZATION_ROME' } }));

    const lua = generatedLua();
    expect(lua).toMatch(/assignCivilizations = true/);
    expect(lua).toMatch(/majors = 4/);
    expect(lua).toContain('civilizations = { { seat = 1, type = "CIVILIZATION_ROME" } }');
  });

  it('places AI difficulty on the rotated desktop seat without changing the saved world difficulty', async () => {
    const settings = resolveGameSettings({ llmPlayers: {
      0: { strategist: 'none-strategist', difficulty: 'Deity' },
      1: { strategist: 'none-strategist' },
    } }, { 0: 1, 1: 0 });
    await civ.startGame('StartGame.lua', false, undefined, settings);
    const lua = generatedLua();
    expect(lua).toMatch(/seatDifficulties = \{ \{\s*\}, \{ difficulty = "HANDICAP_DEITY".*overrideAI = true/);
    expect(lua).not.toMatch(/^\s+difficulty = /m);
    expect(configText).toMatch(/LoggingEnabled\s*=\s*1/);
  });

  it.each([true, false])('grants rotated seat zero AI bonuses only for desktop autoplay=%s', async autoPlay => {
    const settings = resolveGameSettings({ autoPlay, game: { difficulty: 'Prince' }, llmPlayers: {
      0: { strategist: 'none-strategist' },
      1: { strategist: 'none-strategist', difficulty: 'Deity' },
    } }, { 0: 1, 1: 0 });
    await civ.startGame('StartGame.lua', false, undefined, settings);
    const lua = generatedLua();
    expect(lua.includes('desktopAutoPlayStart = true')).toBe(autoPlay);
    expect(lua).toContain('PreGame.SetGameOption("VD_AI_AUTOPLAY_START", true)');
    expect(settings.seatDifficulties?.[0].difficulty).toBe(autoPlay ? 'HANDICAP_DEITY' : 'HANDICAP_PRINCE');
    expect(lua.includes('overrideAI = true')).toBe(autoPlay);
  });

  it('restores opt-in logging on a load without changing the saved seeds', async () => {
    configText = '[CONFIG]\nSyncRandSeed = 321\n';
    await civ.startGame('LoadGame.lua', false, undefined, undefined, true);
    expect(configText).toMatch(/LoggingEnabled\s*=\s*1/);
    expect(configText).toContain('321');
    await civ.restoreLaunchSettings();
    expect(configText).not.toMatch(/LoggingEnabled/);
    expect(configText).toContain('321');
  });

  it('turns on logging for civilization picks and restores the original value once the game is in', async () => {
    await civ.startGame('StartGame.lua', false, undefined, newGame(4, { civilizations: { 1: 'CIVILIZATION_ROME' } }));
    expect(configText).toMatch(/LoggingEnabled\s*=\s*1/);

    await civ.restoreLaunchSettings();
    expect(configText).toMatch(/LoggingEnabled\s*=\s*0/);
  });

  it('removes a LoggingEnabled key the config did not have, also when the launch fails', async () => {
    configText = '[CONFIG]\nSyncRandSeed = 0\n';
    mFindProcess.mockReset().mockResolvedValue(null);

    await expect(civ.startGame('StartGame.lua', false, undefined, newGame(4, { civilizations: { 1: 'CIVILIZATION_ROME' } })))
      .resolves.toBe(false);

    expect(configText).not.toMatch(/LoggingEnabled/);
  });

  it('leaves logging alone without game settings or when it is already on', async () => {
    await civ.startGame('StartGame.lua', false, undefined, newGame(4));
    expect(configText).toMatch(/LoggingEnabled\s*=\s*0/);
    await civ.restoreLaunchSettings();
    civ.destroy();

    civ = new VoxCivilization();
    configText = '[DEBUG]\nLoggingEnabled = 1\n';
    mFindProcess.mockResolvedValueOnce(null).mockResolvedValueOnce(null).mockResolvedValue(2469);
    await civ.startGame('StartGame.lua', false, undefined, newGame(4, { civilizations: { 1: 'CIVILIZATION_ROME' } }));
    await civ.restoreLaunchSettings();
    expect(configText).toMatch(/LoggingEnabled\s*=\s*1/);
  });

  it('stops the game and reports the field when Lua.log shows this launch failed', async () => {
    const onExit = vi.fn();
    civ.onGameExit(onExit);
    await civ.startGame('StartGame.lua', false, undefined, newGame(4, { civilizations: { 1: 'CIVILIZATION_RMOE' } }));

    // A marker from an earlier launch is ignored.
    luaLog = '[1.0] Automation Monitor: VoxDeorumLaunchFailure 00000000-old: game.civilizations[1]: CIVILIZATION_OLD is unknown\n';
    await vi.advanceTimersByTimeAsync(1000);
    expect(mKillProcess).not.toHaveBeenCalled();

    luaLog += `[2.0] Automation Monitor: ${launchMarker()} game.civilizations[1]: CIVILIZATION_RMOE is unknown\r\n`;
    await vi.advanceTimersByTimeAsync(1000);

    expect(mKillProcess).toHaveBeenCalledWith(2468);
    expect(onExit).toHaveBeenCalledTimes(1);
    const [code, error] = onExit.mock.calls[0];
    expect(code).toBe(-1);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('game.civilizations[1]: CIVILIZATION_RMOE is unknown');
  });

  it('reports the refusal once, naming the running game, when the game cannot be stopped', async () => {
    const onExit = vi.fn();
    civ.onGameExit(onExit);
    await civ.startGame('StartGame.lua', false, undefined, newGame(4, { civilizations: { 1: 'CIVILIZATION_RMOE' } }));
    // taskkill fails and Civ V stays open at the front end.
    mKillProcess.mockRejectedValue(new Error('taskkill failed'));
    mIsRunning.mockResolvedValue(true);

    luaLog = `${launchMarker()} game.civilizations[1]: CIVILIZATION_RMOE is unknown\n`;
    await vi.advanceTimersByTimeAsync(1000);

    expect(mKillProcess).toHaveBeenCalledWith(2468);
    expect(onExit).toHaveBeenCalledTimes(1);
    const [, error] = onExit.mock.calls[0];
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('game.civilizations[1]: CIVILIZATION_RMOE is unknown');
    expect(error.message).toContain('2468');

    // Later polls of the open game deliver nothing more.
    await vi.advanceTimersByTimeAsync(15000);
    expect(onExit).toHaveBeenCalledTimes(1);
    expect(mKillProcess).toHaveBeenCalledTimes(1);
  });

  it('stops watching Lua.log once the game is in', async () => {
    await civ.startGame('StartGame.lua', false, undefined, newGame(4, { civilizations: { 1: 'CIVILIZATION_ROME' } }));
    await civ.restoreLaunchSettings();

    luaLog = `${launchMarker()} late\n`;
    await vi.advanceTimersByTimeAsync(5000);

    expect(mKillProcess).not.toHaveBeenCalled();
    expect(mReadFile).not.toHaveBeenCalledWith(expect.stringContaining('Lua.log'), 'utf-8');
  });

  it('reports any other setting the game refuses, such as an era of a missing mod', async () => {
    const onExit = vi.fn();
    civ.onGameExit(onExit);
    await civ.startGame('StartGame.lua', false, undefined, newGame(4, { era: 'ERA_ENLIGHTENMENT' }));

    luaLog = `${launchMarker()} game.era: ERA_ENLIGHTENMENT is unknown\n`;
    await vi.advanceTimersByTimeAsync(1000);

    expect(onExit.mock.calls[0]?.[1]?.message).toBe('game.era: ERA_ENLIGHTENMENT is unknown');
  });

  it('does not watch Lua.log without game settings', async () => {
    await civ.startGame('StartGame.lua', false, undefined, newGame(4));
    await vi.advanceTimersByTimeAsync(5000);

    expect(mReadFile).not.toHaveBeenCalledWith(expect.stringContaining('Lua.log'), 'utf-8');
  });

  it('refuses a new game without resolved settings and reports whether it attached to a running game', async () => {
    await expect(civ.startGame('StartGame.lua')).resolves.toBe(false);
    expect(mSpawn).not.toHaveBeenCalled();
    expect(civ.isAttached()).toBe(false);

    mFindProcess.mockReset().mockResolvedValue(1357);
    await expect(civ.startGame('StartGame.lua', false, undefined, newGame())).resolves.toBe(true);
    expect(civ.isAttached()).toBe(true);
  });
});
