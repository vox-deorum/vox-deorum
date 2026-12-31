/** Follows something about the running game while a page that shows it is open. */

import { ref, shallowRef } from 'vue';
import { api, RequestError } from '@/api/client';
import { hasGame } from '@/presentation/running-game';
import { errorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { createPoller, shareInFlight } from '@/utils/polling';

/** Where the game stands: none is running, one is still opening, its data is known, or reading it failed. */
export type GameFeedState = 'loading' | 'none' | 'waiting' | 'ready' | 'error';

/**
 * Poll data of the running game, and drop it once that game is no longer loaded.
 * @param read - Reads the data from the server
 * @param what - What is read, for error messages
 * @param freshFor - How long data of the same turn is not read again, in milliseconds
 */
export function createGameFeed<T extends { gameID: string; turn: number }>(read: () => Promise<T>, what: string, freshFor = 0) {
  const state = ref<GameFeedState>('loading');
  const data = shallowRef<T | null>(null);
  const error = ref('');
  let readAt = 0;

  /** Drop the data of a game that is no longer loaded. */
  function clear(next: 'none' | 'waiting' | 'loading'): void {
    data.value = null;
    state.value = next;
  }

  /** Read the running game's data. A failure keeps what is already shown for the same game. */
  const refresh = shareInFlight(async () => {
    try {
      const { active, session, starting } = await api.getSessionStatus();
      if (!active || !session) return clear(starting ? 'waiting' : 'none');
      if (!hasGame(session) || session.turn === undefined) return clear('waiting');
      if (data.value && data.value.gameID !== session.gameID) clear('loading');
      if (data.value?.turn === session.turn && Date.now() - readAt < freshFor) return;
      data.value = await read();
      readAt = Date.now();
      state.value = 'ready';
    } catch (cause) {
      // The server refuses while a game is opening, when it does not know yet whom the person plays.
      if (cause instanceof RequestError && cause.status === 409) return clear('waiting');
      logger.error(`Failed to fetch ${what}:`, cause);
      if (data.value) return;
      error.value = errorMessage(cause, `Failed to load ${what}`);
      state.value = 'error';
    }
  });

  const poller = createPoller(() => {
    void refresh();
  }, 10000);

  /** Start loading and polling for a page, and return its cleanup handle. What an earlier visit read is dropped. */
  function start(): () => void {
    clear('loading');
    void refresh();
    return poller.acquire();
  }

  return { state, data, error, refresh, start };
}
