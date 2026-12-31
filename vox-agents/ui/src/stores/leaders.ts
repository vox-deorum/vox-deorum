/** Whom the person can talk to in the running game, read again while the Chat page is open. */

import { api } from '@/api/client';
import { createGameFeed } from './game-feed';

export const {
  state: leadersState, data: gameLeaders, error: leadersError, refresh: fetchLeaders, start: startLeadersPolling,
} = createGameFeed(() => api.getGameLeaders(), 'the leaders');
