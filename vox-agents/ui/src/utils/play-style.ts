/** The launch dialog's answer to "How would you like to play?", and what follows from it. */

import { isAgenticPlayer } from '@/utils/session-summary';
import type { StrategistSessionConfig } from '@/utils/types';

/** LLM leaders, Vox Populi leaders with LLM diplomats, or Vox Populi leaders alone. */
export type PlayStyle = 'llm' | 'diplomats' | 'vp';

const storageKey = 'playStyle';

/** Reports whether a stored or query value names a play style. */
export function isPlayStyle(value: unknown): value is PlayStyle {
  return value === 'llm' || value === 'diplomats' || value === 'vp';
}

/** Reads the player's last choice, or null when this browser has none. */
export function lastPlayStyle(): PlayStyle | null {
  const stored = localStorage.getItem(storageKey);
  return isPlayStyle(stored) ? stored : null;
}

/** Remembers the player's choice for the next launch. */
export function rememberPlayStyle(style: PlayStyle): void {
  localStorage.setItem(storageKey, style);
}

/** Reports whether a saved game has the kind of leaders a play style asks for: LLM or Vox Populi. */
export function fitsPlayStyle(config: Pick<StrategistSessionConfig, 'llmPlayers'>, style: PlayStyle): boolean {
  const hasLlmLeaders = Object.values(config.llmPlayers).some(isAgenticPlayer);
  return hasLlmLeaders === (style === 'llm');
}
