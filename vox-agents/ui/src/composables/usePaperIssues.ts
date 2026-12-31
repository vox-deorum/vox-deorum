/** Reads one newspaper's issues, and reads them again when it has a new one. */

import { ref, shallowRef, watch } from 'vue';
import { api, RequestError, type PaperRef } from '@/api/client';
import { errorMessage } from '@/utils/errors';
import type { NewspaperIssuesResponse } from '@/utils/types';

/** A newspaper to follow. Another version of it is read while the last one stays. */
export interface PaperSource {
  paper: PaperRef;
  version: string | number;
}

/**
 * @param source - The newspaper to read, or undefined for none
 * @param onRefused - Called when the person may not read it, or it does not exist
 */
export function usePaperIssues(source: () => PaperSource | undefined, onRefused: () => void = () => undefined) {
  const issues = shallowRef<NewspaperIssuesResponse | null>(null);
  const error = ref('');
  let latest = 0;

  /** Read the newspaper as it is now. A slower answer to an earlier request is dropped. */
  async function load(): Promise<void> {
    const wanted = source();
    const request = ++latest;
    error.value = '';
    if (!wanted) return;
    try {
      const answer = await api.getNewspaperIssues(wanted.paper);
      if (request === latest) issues.value = answer;
    } catch (cause) {
      if (request !== latest) return;
      if (cause instanceof RequestError && [403, 404, 409].includes(cause.status ?? 0)) return onRefused();
      if (!issues.value) error.value = errorMessage(cause, 'Failed to load the newspaper');
    }
  }

  // An answer still on its way is for the newspaper before.
  watch(() => JSON.stringify(source()?.paper), () => {
    latest++;
    issues.value = null;
  }, { flush: 'sync' });
  watch(() => JSON.stringify(source()), () => void load(), { immediate: true });

  return { issues, error, load };
}
