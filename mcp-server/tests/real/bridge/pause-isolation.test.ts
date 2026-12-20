/**
 * Manual pause through the run's own Bridge Service and private mutex: it holds a released game still,
 * and resuming lets it play on. Only the private mutex is ever opened, never the desktop TurnByTurn.
 */
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { bridgeRequest, liveGame, lua, waitFor } from '../../../../scripts/tests/real-tier-mcp.js';
import { gameEvents, mcpClient, run } from '../../setup.js';

it('should hold and release the live game with the private pause mutex', async () => {
  expect(run.pauseMutex).toMatch(/^TurnByTurn_vd-[a-f0-9]{32}$/);
  expect((await bridgeRequest(run, '/stats')).dll.pauseMutex).toBe(run.pauseMutex);
  const { isActive }: typeof import('windows-mutex-prebuilt') = createRequire(import.meta.url)('windows-mutex-prebuilt');
  expect(isActive(run.pauseMutex)).toBe(false);
  const start = await liveGame(mcpClient);
  expect(start.pausePlayer).not.toBe(-1);

  try {
    await bridgeRequest(run, '/external/pause', 'POST');
    expect((await bridgeRequest(run, '/external/paused-players')).isGamePaused).toBe(true);
    expect(isActive(run.pauseMutex)).toBe(true);
    // Release the game's own pause; only the manual pause holds it now.
    await lua(mcpClient, 'Game.SetPausePlayer(-1)', 'client');
    await delay(1000);
    const held = await liveGame(mcpClient);
    expect(held.pausePlayer).toBe(-1);
    await delay(5000);
    expect((await liveGame(mcpClient)).turn).toBe(held.turn);

    const from = gameEvents.length;
    await bridgeRequest(run, '/external/resume', 'POST');
    expect((await bridgeRequest(run, '/external/paused-players')).isGamePaused).toBe(false);
    // The game may still have a handle open from its pause poll until that poll finishes.
    await waitFor('private mutex to disappear after resuming', 10_000, () => !isActive(run.pauseMutex));
    const done = await waitFor('a turn after resuming', 180_000, () => gameEvents.slice(from)
      .find(event => event.event === 'PlayerDoneTurn' && event.turn > held.turn));
    expect((await liveGame(mcpClient)).turn).toBeGreaterThanOrEqual(done.turn);
  } finally {
    // Restore the game's own pause directly, even if resuming left the native poll's mutex handle open.
    try {
      await lua(mcpClient, `Game.SetPausePlayer(${start.pausePlayer})`, 'client');
    } finally {
      await bridgeRequest(run, '/external/resume', 'POST');
    }
  }
  expect((await liveGame(mcpClient)).pausePlayer).toBe(start.pausePlayer);
  await waitFor('private mutex to disappear after restoring pause', 10_000, () => !isActive(run.pauseMutex));
}, 300_000);
