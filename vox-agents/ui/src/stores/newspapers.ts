/** The newspapers of the running game, read again while the Newspaper page is open. */

import { api } from '@/api/client';
import { createGameFeed } from './game-feed';

/** A turn brings the new issues, so within one the lists are read less often. */
export const {
  state: newspapersState, data: gameNewspapers, error: newspapersError, refresh: fetchNewspapers, start: startNewspapersPolling,
} = createGameFeed(() => api.getGameNewspapers(), 'the newspapers', 30000);
