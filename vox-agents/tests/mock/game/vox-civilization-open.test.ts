/**
 * How the Civ V process manager recognizes the open game as one Vox Deorum opened.
 * Windows is a fake process table, and no real Civilization V is launched.
 */

import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The running Civ V, as Windows reports it. */
interface FakeProcess { image: string; pid: number; startedAt?: string }
const windows = vi.hoisted(() => ({ game: undefined as FakeProcess | undefined }));

vi.mock('../../../src/game/windows-process.js', () => ({
  findProcessByImageName: async (image: string) => windows.game?.image === image ? windows.game.pid : null,
  isProcessRunning: async (pid: number) => windows.game?.pid === pid,
  killProcess: vi.fn(),
  processStartTime: async (pid: number) => {
    if (windows.game?.pid !== pid || !windows.game.startedAt) throw new Error('Access is denied');
    return windows.game.startedAt;
  },
}));
vi.mock('fs/promises', () => ({ readFile: async () => '', writeFile: vi.fn(), mkdir: vi.fn() }));
vi.mock('child_process', async importOriginal => ({
  ...await importOriginal<typeof import('child_process')>(), spawn: vi.fn(),
}));

import { spawn } from 'child_process';
import { VoxCivilization } from '../../../src/game/vox-civilization.js';

const dx11 = 'CivilizationV_DX11.exe';
let civ: VoxCivilization;

/** Open Civ V through Vox Deorum, with the launch script starting the given process. */
async function launch(game: FakeProcess) {
  vi.mocked(spawn).mockImplementation(() => {
    windows.game = game;
    return new EventEmitter() as never;
  });
  expect(await civ.startGame('LoadMods.lua')).toBe(true);
}

beforeEach(() => {
  windows.game = undefined;
  civ = new VoxCivilization();
});
afterEach(() => civ.destroy());

it('finds nothing when Civ V is closed', async () => {
  expect(await civ.findOpenGame()).toBeNull();
});

it('remembers the game it opened after the session stops', async () => {
  await launch({ image: dx11, pid: 100, startedAt: '1' });
  expect(await civ.findOpenGame()).toEqual({ pid: 100, launched: true });
  civ.destroy();
  expect(await civ.findOpenGame()).toEqual({ pid: 100, launched: true });
});

it('still recognizes that game after a later session joined it', async () => {
  await launch({ image: dx11, pid: 100, startedAt: '1' });
  civ.destroy();
  await civ.startGame('LoadMods.lua');
  expect(civ.isAttached()).toBe(true);
  civ.destroy();
  expect(await civ.findOpenGame()).toEqual({ pid: 100, launched: true });
});

it('does not claim a game it only joined', async () => {
  windows.game = { image: dx11, pid: 100, startedAt: '1' };
  await civ.startGame('LoadMods.lua');
  civ.destroy();
  expect(await civ.findOpenGame()).toEqual({ pid: 100, launched: false });
});

it.each([
  ['another PID', { image: dx11, pid: 200, startedAt: '1' }],
  ['the reused PID', { image: dx11, pid: 100, startedAt: '2' }],
  ['a start time Windows does not tell', { image: dx11, pid: 100 }],
])('does not claim a later game with %s', async (_, later) => {
  await launch({ image: dx11, pid: 100, startedAt: '1' });
  civ.destroy();
  windows.game = later;
  expect(await civ.findOpenGame()).toEqual({ pid: later.pid, launched: false });
});

it('finds the build that the settings do not ask for', async () => {
  civ.setUseDX11(false);
  windows.game = { image: dx11, pid: 100, startedAt: '1' };
  expect(await civ.findOpenGame()).toEqual({ pid: 100, launched: false });
});
