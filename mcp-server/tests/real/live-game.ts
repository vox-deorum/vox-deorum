/** Reads of the live test game that real-tier tests compare MCP results against. */
import { expect } from 'vitest';
import { lua, liveGame, waitFor } from '../../../scripts/tests/real-tier-mcp.js';
import { gameEvents, mcpClient } from '../setup.js';

/** The IDs of the game's living major civilizations, in seat order. */
export async function majorPlayers(): Promise<number[]> {
  const ids = await lua(mcpClient, `
    local ids = {}
    for id = 0, GameDefines.MAX_MAJOR_CIVS - 1 do
      local player = Players[id]
      if player ~= nil and player:IsAlive() and not player:IsMinorCiv() and not player:IsBarbarian() then
        table.insert(ids, id)
      end
    end
    return ids
  `);
  expect(ids.length).toBeGreaterThanOrEqual(3);
  return ids;
}

/** The current turn of a game that is paused, so it cannot change while a test reads and writes. */
export async function pausedTurn(): Promise<number> {
  const live = await liveGame(mcpClient);
  expect(live.pausePlayer, 'the test game should be paused').not.toBe(-1);
  return live.turn;
}

/**
 * Let a live turn pass before recording a synthetic report. The store's first ordinary event
 * after a connection lifts its resync read cap. A later turn also avoids reusing synthetic IDs
 * when the stdio server is restarted between files.
 */
export async function advanceToRecordedTurn(): Promise<number> {
  const start = await liveGame(mcpClient);
  expect(start.pausePlayer).not.toBe(-1);
  const from = gameEvents.length;
  try {
    await lua(mcpClient, 'Game.SetPausePlayer(-1)', 'client');
    await waitFor('a recorded later turn', 120_000, () => gameEvents.slice(from)
      .find(event => event.event === 'PlayerDoneTurn' && event.turn > start.turn));
  } finally {
    await lua(mcpClient, `Game.SetPausePlayer(${start.pausePlayer})`, 'client');
  }
  const turn = await pausedTurn();
  expect(turn).toBeGreaterThan(start.turn);
  // Let the event queue catch up to the game before writing a report at its current turn.
  await waitFor('the paused turn in the event stream', 60_000, () => gameEvents.slice(from)
    .find(event => event.event === 'PlayerDoneTurn' && event.turn === turn));
  expect(await pausedTurn()).toBe(turn);
  return turn;
}
