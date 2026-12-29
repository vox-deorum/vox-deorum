/** The launch dialog's answers, which this browser remembers for the next game. */

import { bigEvents, defaultLeaderOptions, llmPlayers, type LeaderOptions } from '@/utils/setup-form';
import type { StrategistSessionConfig } from '@/utils/types';

/** LLM leaders, Vox Populi leaders with LLM diplomats, or Vox Populi leaders alone. */
export type PlayStyle = 'llm' | 'diplomats' | 'vp';

/** The LLM leaders for a game set up in Civ V: how many, and how they think. */
export interface JumpInLeaders {
  count: number;
  options: LeaderOptions;
}

const styleKey = 'playStyle';
const leadersKey = 'jumpInLeaders';
const tacticalDifficultyKey = 'tacticalDifficulty';

/** The game settings for a Tactical Difficulty, or undefined when it is the same as the game's difficulty. */
export function tacticsGame(tacticalDifficulty: string): StrategistSessionConfig['game'] {
  return tacticalDifficulty ? { tacticalSearchDifficulty: tacticalDifficulty } : undefined;
}

/** Civ V has 22 players at most, and one of them is the person. */
export const maxLlmLeaders = 21;

/** Reports whether a stored or query value names a play style. */
export function isPlayStyle(value: unknown): value is PlayStyle {
  return value === 'llm' || value === 'diplomats' || value === 'vp';
}

/** Reads the player's last choice, or null when this browser has none. */
export function lastPlayStyle(): PlayStyle | null {
  const stored = localStorage.getItem(styleKey);
  return isPlayStyle(stored) ? stored : null;
}

/** Remembers the player's choice for the next launch. */
export function rememberPlayStyle(style: PlayStyle): void {
  localStorage.setItem(styleKey, style);
}

/** Reads the LLM leaders chosen last, or three with the default options. */
export function lastLeaders(): JumpInLeaders {
  const fallback = { count: 3, options: { ...defaultLeaderOptions } };
  try {
    const { count, options } = JSON.parse(localStorage.getItem(leadersKey) ?? '') as JumpInLeaders;
    const usable = Number.isInteger(count) && count >= 1 && count <= maxLlmLeaders
      && typeof options.model === 'string' && typeof options.style === 'string'
      && Number.isInteger(options.everyTurns) && options.everyTurns >= 1;
    return usable ? { count, options: { ...options, interruption: options.interruption === 'none' ? 'none' : bigEvents } } : fallback;
  } catch {
    return fallback;
  }
}

/** Remembers the LLM leaders for the next game. */
export function rememberLeaders(leaders: JumpInLeaders): void {
  localStorage.setItem(leadersKey, JSON.stringify(leaders));
}

/** Reads the Tactical Difficulty chosen last, or '' for the same as the game's difficulty. */
export function lastTacticalDifficulty(): string {
  return localStorage.getItem(tacticalDifficultyKey) ?? '';
}

/** Remembers the Tactical Difficulty for the next game. */
export function rememberTacticalDifficulty(tacticalDifficulty: string): void {
  localStorage.setItem(tacticalDifficultyKey, tacticalDifficulty);
}

/**
 * The leaders and tactics for a game the player sets up or loads in Civ V. It has no name because no saved
 * setup is behind it. Any configured player makes the server give every other computer player an
 * LLM diplomat, and a game without configured players has no LLM at all.
 */
export function jumpInConfig(style: PlayStyle, { count, options }: JumpInLeaders, tacticalDifficulty = ''): StrategistSessionConfig {
  const players = style === 'llm' ? llmPlayers(count, options)
    : style === 'diplomats' ? { 1: { strategist: 'none-strategist' } } : {};
  const game = tacticsGame(tacticalDifficulty);
  return { name: '', type: 'strategist', autoPlay: false, llmPlayers: players, ...(game && { game }) };
}
