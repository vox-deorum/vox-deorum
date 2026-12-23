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
 *
 * Pausing can land on a turn before any player has finished it, leaving the paused live turn
 * ahead of the event stream. Resume and retry within one deadline until the paused live turn
 * matches a recorded PlayerDoneTurn.
 */
export async function advanceToRecordedTurn(): Promise<number> {
  const start = await liveGame(mcpClient);
  expect(start.pausePlayer).not.toBe(-1);
  const from = gameEvents.length;
  const timeoutMs = 120_000;
  const deadline = Date.now() + timeoutMs;
  /** The PlayerDoneTurn events received since this call started, in arrival order. */
  const completions = () => gameEvents.slice(from)
    .filter(event => event.event === 'PlayerDoneTurn');
  let targetTurn = start.turn + 1;
  let turn = start.turn;
  let failure: unknown;
  try {
    for (;;) {
      await lua(mcpClient, 'Game.SetPausePlayer(-1)', 'client');
      await waitFor('a recorded later turn', Math.max(0, deadline - Date.now()), () =>
        completions().find(event => event.turn >= targetTurn));
      await lua(mcpClient, `Game.SetPausePlayer(${start.pausePlayer})`, 'client');
      turn = await pausedTurn();
      if (turn > start.turn && completions().some(event => event.turn === turn)) break;
      targetTurn = turn;
    }
  } catch (error) {
    failure = error;
  } finally {
    await lua(mcpClient, `Game.SetPausePlayer(${start.pausePlayer})`, 'client');
  }
  if (failure !== undefined) {
    const live = await liveGame(mcpClient);
    const lastRecorded = completions().at(-1)?.turn;
    throw new Error(
      `${failure instanceof Error ? failure.message : String(failure)}; ` +
      `paused live turn ${live.turn}, last recorded turn ${lastRecorded ?? 'none'}`,
      { cause: failure },
    );
  }
  expect(turn).toBeGreaterThan(start.turn);
  expect(await pausedTurn()).toBe(turn);
  return turn;
}
