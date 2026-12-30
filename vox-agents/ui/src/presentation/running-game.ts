/** Reads where the running game stands from the status of its session. */

import type { PlayerLeftReason, SessionStatus } from '@/utils/types';

/** How the player left the game, while the session waits for the next one. Quitting Civ V ends the session instead. */
export function leftGame({ state, playerLeft }: SessionStatus): Exclude<PlayerLeftReason, 'quit'> | undefined {
  const waits = state === 'starting' || state === 'running' || state === 'recovering';
  return waits && playerLeft !== 'quit' ? playerLeft : undefined;
}

/** Whether a game is loaded, so its turn and its setup are known. */
export function hasGame(session: SessionStatus): boolean {
  return !!session.gameID && !leftGame(session);
}
