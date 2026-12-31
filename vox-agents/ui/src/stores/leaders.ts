/** Whom the person can talk to in the running game, read again while the Chat page is open. */

import { ref, shallowRef } from 'vue';
import { api, RequestError } from '@/api/client';
import { hasGame } from '@/presentation/running-game';
import type { GameLeadersResponse } from '@/utils/types';
import { errorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { createPoller, shareInFlight } from '@/utils/polling';

/** Where the game stands: none is running, one is still opening, its leaders are known, or reading them failed. */
export type LeadersState = 'loading' | 'none' | 'waiting' | 'ready' | 'error';

export const leadersState = ref<LeadersState>('loading');
export const gameLeaders = shallowRef<GameLeadersResponse | null>(null);
export const leadersError = ref('');

/** Drop the leaders of a game that is no longer loaded. */
function clearLeaders(state: 'none' | 'waiting' | 'loading'): void {
  gameLeaders.value = null;
  leadersState.value = state;
}

/** Read the running game's leaders. A failure keeps the ones already shown for the same game. */
export const fetchLeaders = shareInFlight(async () => {
  try {
    const { active, session, starting } = await api.getSessionStatus();
    if (!active || !session) return clearLeaders(starting ? 'waiting' : 'none');
    if (!hasGame(session) || session.turn === undefined) return clearLeaders('waiting');
    if (gameLeaders.value && gameLeaders.value.gameID !== session.gameID) clearLeaders('loading');
    gameLeaders.value = await api.getGameLeaders();
    leadersState.value = 'ready';
  } catch (error) {
    // The server refuses while a game is opening, when it does not know yet whom the person plays.
    if (error instanceof RequestError && error.status === 409) return clearLeaders('waiting');
    logger.error('Failed to fetch the leaders:', error);
    if (gameLeaders.value) return;
    leadersError.value = errorMessage(error, 'Failed to load the leaders');
    leadersState.value = 'error';
  }
});

const poller = createPoller(() => {
  void fetchLeaders();
}, 10000);

/** Start loading and polling for the Chat page, and return its cleanup handle. What an earlier visit read is dropped. */
export function startLeadersPolling(): () => void {
  clearLeaders('loading');
  void fetchLeaders();
  return poller.acquire();
}
