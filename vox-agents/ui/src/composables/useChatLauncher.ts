import { onScopeDispose, ref } from 'vue';
import { useRouter } from 'vue-router';
import { api } from '@/api/client';
import type { CreateChatRequest } from '@/utils/types';
import { errorMessage } from '@/utils/errors';

/** Centralize chat creation, navigation, error state, and dialog cleanup. */
export function useChatLauncher(onComplete: () => void) {
  const router = useRouter();
  const isCreatingSession = ref(false);
  const launchError = ref<string | null>(null);
  /** Rises with every launch and reset, so that an answer to an earlier launch is dropped. */
  let latest = 0;

  /** Create a chat session, navigate to it, and reset the calling dialog. */
  async function launchChat(request: CreateChatRequest, fallbackMessage: string): Promise<void> {
    const launch = ++latest;
    isCreatingSession.value = true;
    launchError.value = null;
    try {
      const session = await api.createAgentChat(request);
      if (launch !== latest) return;
      await router.push({ name: 'chat-detail', params: { sessionId: session.id } });
      onComplete();
    } catch (error) {
      if (launch === latest) launchError.value = errorMessage(error, fallbackMessage);
    } finally {
      if (launch === latest) isCreatingSession.value = false;
    }
  }

  /** Clear an earlier error and drop a launch still on its way, so it does not take the person away from where they went. */
  function resetLaunch(): void {
    latest++;
    isCreatingSession.value = false;
    launchError.value = null;
  }

  onScopeDispose(resetLaunch);

  return { isCreatingSession, launchError, launchChat, resetLaunch };
}
