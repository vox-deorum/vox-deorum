/** The New setup dialog's answers, which this browser remembers for the next one. */

import { describeLeaders } from '@/utils/session-summary';
import { defaultLeaderOptions, newSetup } from '@/utils/setup-form';
import type { StrategistSessionConfig } from '@/utils/types';

/** LLM leaders, Vox Populi leaders with LLM diplomats, or Vox Populi leaders alone. */
export type PlayStyle = 'llm' | 'diplomats' | 'vp';

/** The two ways to play a setup: a new game right away, or Civ V open for the player to start or load one. */
export type PlayWay = 'new' | 'open';

const styleKey = 'playStyle';
const leadersKey = 'llmLeaders';
const tacticalDifficultyKey = 'tacticalDifficulty';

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

/** Remembers the player's choice for the next setup. */
export function rememberPlayStyle(style: PlayStyle): void {
  localStorage.setItem(styleKey, style);
}

/** Reads how many LLM leaders the player chose last, or three. */
export function lastLlmLeaders(): number {
  const count = Number(localStorage.getItem(leadersKey));
  return Number.isInteger(count) && count >= 1 && count <= maxLlmLeaders ? count : 3;
}

/** Remembers the number of LLM leaders for the next setup. */
export function rememberLlmLeaders(count: number): void {
  localStorage.setItem(leadersKey, String(count));
}

/** Reads the Tactical Difficulty chosen last, or '' for the same as the game's difficulty. */
export function lastTacticalDifficulty(): string {
  return localStorage.getItem(tacticalDifficultyKey) ?? '';
}

/** Remembers the Tactical Difficulty for the next setup. */
export function rememberTacticalDifficulty(tacticalDifficulty: string): void {
  localStorage.setItem(tacticalDifficultyKey, tacticalDifficulty);
}

/**
 * The setup that the dialog's answers describe, with a name that says so. Listed Vox Populi leaders have
 * an LLM diplomat, so Vox Populi leaders alone are left out.
 *
 * @param tactics The Tactical Difficulty and its name, or undefined for the same as the game's difficulty
 */
export function launchSetup(style: PlayStyle, llmLeaders: number, tactics?: { key: string; name: string }): StrategistSessionConfig {
  const leaders = style === 'diplomats' ? 'Vox Populi with LLM diplomats' : describeLeaders(style === 'llm' ? llmLeaders : 0);
  const setup = newSetup(tactics ? `${leaders}, ${tactics.name} tactics` : leaders, style === 'llm' ? llmLeaders : 0, defaultLeaderOptions);
  return {
    ...setup,
    ...(style === 'vp' ? { llmPlayers: {} } : {}),
    game: tactics ? { tacticalSearchDifficulty: tactics.key } : {},
  };
}
