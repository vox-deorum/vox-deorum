/** Follows the newspapers of one past game, closely while some of them are being built. */

import { onUnmounted, ref, shallowRef, watch } from 'vue';
import { api, RequestError, type PaperRef } from '@/api/client';
import { errorMessage } from '@/utils/errors';
import { logger } from '@/utils/logger';
import { createPoller } from '@/utils/polling';
import type { NewspaperPaper, PastGameNewspapersResponse } from '@/utils/types';

/**
 * @param gameID - The past game to follow, or undefined for none
 * @param onGone - Called when there is no such past game, or it is being played again
 * @param onBuilt - Called with each player whose newspaper was just built
 */
export function usePastGame(gameID: () => string | undefined, onGone: () => void, onBuilt: (playerID: number) => void) {
  const pastGame = shallowRef<PastGameNewspapersResponse | null>(null);
  const error = ref('');
  let latest = 0;
  /** The last request that is over, so that a slow answer is waited for instead of being replaced. */
  let settled = 0;

  const poller = createPoller(() => {
    if (settled === latest) void load();
  }, 1000);
  let stopPolling: (() => void) | undefined;

  /** Read the game again. A failure keeps what is shown. */
  async function load(): Promise<void> {
    const wanted = gameID();
    const request = ++latest;
    error.value = '';
    if (wanted === undefined) {
      settled = request;
      return;
    }
    try {
      const answer = await api.getPastGameNewspapers(wanted);
      if (request !== latest) return;
      const before = pastGame.value?.papers ?? [];
      pastGame.value = answer;
      for (const { playerID, build } of answer.papers) {
        if (!build && before.some(paper => paper.playerID === playerID && paper.build)) onBuilt(playerID);
      }
    } catch (cause) {
      if (request !== latest) return;
      if (cause instanceof RequestError && [404, 409].includes(cause.status ?? 0)) return onGone();
      logger.error('Failed to fetch a past game:', cause);
      if (!pastGame.value) error.value = errorMessage(cause, 'Failed to load the game');
    } finally {
      if (request === latest) settled = request;
    }
  }

  /** Put what became of one build into the list. */
  function setBuild(playerID: number, build: NewspaperPaper['build']): void {
    if (!pastGame.value) return;
    pastGame.value = {
      ...pastGame.value,
      papers: pastGame.value.papers.map(paper => paper.playerID === playerID ? { ...paper, build } : paper),
    };
  }

  /** Build a newspaper from the recorded game. */
  async function build(paper: PaperRef): Promise<void> {
    setBuild(paper.playerID, { progress: 0 });
    // An answer on its way does not know of this build yet, and polling waits until the server does.
    const request = ++latest;
    try {
      await api.buildNewspaper(paper);
      if (request === latest) await load();
    } catch (cause) {
      if (request !== latest) return;
      settled = request;
      if (cause instanceof RequestError && cause.status === 409) return onGone();
      setBuild(paper.playerID, { error: errorMessage(cause, 'Failed to build the newspaper') });
    }
  }

  watch(gameID, () => {
    pastGame.value = null;
    void load();
  }, { immediate: true });

  // A build goes on in the server, so its progress is read until the last one is over.
  watch(() => !!pastGame.value?.papers.some(({ build }) => build?.progress !== undefined), building => {
    stopPolling?.();
    stopPolling = building ? poller.acquire() : undefined;
  }, { immediate: true });
  onUnmounted(() => {
    latest++;
    stopPolling?.();
  });

  return { pastGame, error, load, build };
}
