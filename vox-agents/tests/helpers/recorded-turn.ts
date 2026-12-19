import type { VoxPlayer, TurnSource } from "../../src/strategist/seats/vox-player.js";

const timelines = new WeakMap<VoxPlayer, { generation: number; lastTurn?: number; startupTurn?: number }>();

/** Supply a recorded notification in seat-loop tests, moving to a new timeline on rewind. */
export function notifyRecordedTurn(player: VoxPlayer, turn: number, source: TurnSource = 'done', steered = true): boolean {
  const state = timelines.get(player) ?? { generation: 0 };
  timelines.set(player, state);
  if (source === 'startup') {
    state.startupTurn = turn;
    return player.notifyTurn(turn, source);
  }
  if (state.startupTurn === turn) state.startupTurn = undefined;
  else if (state.lastTurn !== undefined && turn <= state.lastTurn) state.generation++;
  state.lastTurn = turn;
  return player.notifyTurn(turn, 'done', {
    timeline: `recorded-${state.generation}`, asOf: turn * 1_000_000 + 999_999, steered
  });
}
