/** Seating a saved setup on the players of a game that Vox Deorum did not launch. */
import { describe, expect, it } from 'vitest';
import { seatSetup } from '../../../src/strategist/seats/seat-setup.js';
import type { PlayerConfig } from '../../../src/types/config.js';

const llm: PlayerConfig = { strategist: 'simple-strategist' };
const builtIn: PlayerConfig = { strategist: 'none-strategist' };
/** Eight players in the usual unbroken order. */
const eight = [0, 1, 2, 3, 4, 5, 6, 7];

/** The strategist each player gets, by player ID. */
function leaders(seated: ReturnType<typeof seatSetup>): Record<number, string> {
  return Object.fromEntries(Object.entries(seated.llmPlayers).map(([slot, player]) => [seated.seatingMap[slot], player.strategist]));
}

describe('seatSetup', () => {
  it('gives LLM leaders to the first computer players and a built-in seat to the rest', () => {
    const seated = seatSetup({ autoPlay: false, llmPlayers: { 1: llm, 2: llm, 3: llm } }, eight);
    expect(leaders(seated)).toEqual({
      1: 'simple-strategist', 2: 'simple-strategist', 3: 'simple-strategist',
      4: 'none-strategist', 5: 'none-strategist', 6: 'none-strategist', 7: 'none-strategist',
    });
  });

  it('leaves out leaders a smaller game has no player for', () => {
    const llmPlayers = Object.fromEntries(eight.slice(1).map(slot => [slot, llm]));
    const seated = seatSetup({ autoPlay: false, llmPlayers }, [0, 1, 2, 3]);
    expect(Object.keys(leaders(seated))).toEqual(['1', '2', '3']);
  });

  it('skips closed player slots', () => {
    const seated = seatSetup({ autoPlay: false, llmPlayers: { 1: llm, 2: llm } }, [0, 2, 5, 6]);
    expect(leaders(seated)).toEqual({ 2: 'simple-strategist', 5: 'simple-strategist', 6: 'none-strategist' });
  });

  it('never seats a computer leader on the person', () => {
    const seated = seatSetup({ autoPlay: false, llmPlayers: { 0: llm, 1: builtIn } }, [0, 1, 2]);
    expect(leaders(seated)).toEqual({ 1: 'none-strategist', 2: 'none-strategist' });
  });

  it('seats every player of a watched game, and the person who directs player 0', () => {
    expect(leaders(seatSetup({ autoPlay: true, llmPlayers: { 0: llm, 1: llm } }, [0, 1])))
      .toEqual({ 0: 'simple-strategist', 1: 'simple-strategist' });
    expect(leaders(seatSetup({ autoPlay: true, llmPlayers: { 0: { strategist: 'human-strategist' }, 1: llm } }, [0, 1])))
      .toEqual({ 0: 'human-strategist', 1: 'simple-strategist' });
  });

  it('keeps recorded players, and seats the others around them', () => {
    const llmPlayers = { 1: { strategist: 'a' }, 2: { strategist: 'b' }, 3: { strategist: 'c' } };
    const seated = seatSetup({ autoPlay: false, llmPlayers }, [0, 1, 2, 3], { 1: 3, 2: 9, 3: 'x' });
    expect(leaders(seated)).toEqual({ 1: 'c', 2: 'b', 3: 'a' });
  });

  it('keeps a setup without seats empty', () => {
    expect(seatSetup({ autoPlay: false, llmPlayers: {} }, eight)).toEqual({ llmPlayers: {}, seatingMap: {} });
  });

  it('does not change the setup', () => {
    const setup = { autoPlay: false, llmPlayers: { 1: llm } };
    seatSetup(setup, eight);
    expect(setup).toEqual({ autoPlay: false, llmPlayers: { 1: llm } });
  });
});
