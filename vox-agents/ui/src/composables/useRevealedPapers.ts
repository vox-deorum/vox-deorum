/** The hidden newspapers the person chose to see. They are kept only while the page is open. */

import { ref } from 'vue';
import { api, type PaperRef } from '@/api/client';
import { errorMessage } from '@/utils/errors';
import type { NewspaperIssuesResponse, NewspaperPaper } from '@/utils/types';

/** Name a paper across games. */
const keyOf = ({ past, gameID, playerID }: PaperRef) => JSON.stringify([past, gameID, playerID]);

export function useRevealedPapers() {
  const revealed = ref(new Map<string, NewspaperIssuesResponse>());
  /** Papers on their way, each with the click that asked. */
  const pending = ref(new Map<string, symbol>());
  const error = ref('');

  /** Whether the person chose to see a paper. */
  const isRevealed = (paper: PaperRef) => revealed.value.has(keyOf(paper));
  const isPending = (paper: PaperRef) => pending.value.has(keyOf(paper));

  /** Read what the server leaves out, unless the person takes the click back before it arrives. */
  async function show(paper: PaperRef): Promise<void> {
    const key = keyOf(paper);
    error.value = '';
    if (pending.value.delete(key)) return;
    const click = Symbol();
    pending.value.set(key, click);
    /** Whether this click still counts. */
    const wanted = () => pending.value.get(key) === click;
    try {
      const answer = await api.getNewspaperIssues({ ...paper, reveal: true });
      // In another game this player ID is someone else.
      if (wanted() && answer.gameID === paper.gameID) revealed.value.set(key, answer);
    } catch (cause) {
      if (wanted()) error.value = errorMessage(cause, 'Failed to load the newspaper');
    } finally {
      if (wanted()) pending.value.delete(key);
    }
  }

  /** Read a paper again that the person still sees, after it may have a new issue. */
  async function update(paper: PaperRef): Promise<void> {
    const key = keyOf(paper);
    const before = revealed.value.get(key);
    if (!before) return;
    // The paper stays as it was when this fails. The next turn tries again.
    const answer = await api.getNewspaperIssues({ ...paper, reveal: true }).catch(() => undefined);
    if (answer && answer.gameID === paper.gameID && revealed.value.get(key) === before) revealed.value.set(key, answer);
  }

  /** Hide a paper again. */
  function hide(paper: PaperRef): void {
    revealed.value.delete(keyOf(paper));
  }

  /** Forget the papers of the running game. */
  function forgetRunning(): void {
    for (const map of [revealed.value, pending.value]) {
      for (const key of [...map.keys()]) if (JSON.parse(key)[0] === false) map.delete(key);
    }
  }

  /** Fill in a list entry with what the person chose to see. */
  function fill(paper: PaperRef, entry: NewspaperPaper): NewspaperPaper {
    const known = entry.readable ? undefined : revealed.value.get(keyOf(paper));
    return known ? { ...entry, met: true, name: known.name, readable: true, latest: known.issues[0] } : entry;
  }

  return { error, isRevealed, isPending, show, update, hide, forgetRunning, fill };
}
