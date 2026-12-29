/** What the player's own game offers for a new game: its civilizations, maps, sizes and rules, with their names. */

import { computed, shallowRef } from 'vue';
import { api } from '@/api/client';
import { errorMessage } from '@/utils/errors';
import { createPoller, shareInFlight } from '@/utils/polling';
import type { GameOptionsState } from '@/utils/types';

const pollIntervalMs = 3000;

/** The server's last answer, or null before the first one. */
export const gameOptionsState = shallowRef<GameOptionsState | null>(null);

/** The options, or undefined while they are not known. */
export const gameOptions = computed(() => gameOptionsState.value?.state === 'ready' ? gameOptionsState.value.options : undefined);

/** Ask for the options. A failed request leaves an earlier answer in place, so a build is still followed. */
const refresh = shareInFlight(async () => {
  try {
    gameOptionsState.value = await api.getGameOptions();
  } catch (caught) {
    gameOptionsState.value ??= { state: 'unavailable', reason: errorMessage(caught, 'Vox Deorum did not answer.') };
  }
});

const poller = createPoller(() => {
  if (gameOptionsState.value?.state === 'building') void refresh();
}, pollIntervalMs);

/**
 * Load the options for an open screen, and follow a build until the returned function is called.
 * Without options, returning to the window asks again, since opening Civ V once is enough to have them.
 */
export function watchGameOptions(): () => void {
  void refresh();
  const release = poller.acquire();
  /** Ask again after the player was away. */
  const onFocus = (): void => {
    if (gameOptionsState.value?.state === 'unavailable') void refresh();
  };
  window.addEventListener('focus', onFocus);
  return () => {
    release();
    window.removeEventListener('focus', onFocus);
  };
}
