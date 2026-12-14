import { ref, shallowRef } from 'vue';
import { api } from '../api/client';
import type { TelemetryMetadata, TelemetrySession, EnvoyThread } from '@/utils/types';
import { createPoller, shareInFlight } from '@/utils/polling';
import { logger } from '@/utils/logger';

const pollIntervalMs = 5000;

export const activeSessions = ref<TelemetrySession[]>([]);
export const chatSessions = shallowRef<EnvoyThread[]>([]);
export const databases = ref<TelemetryMetadata[]>([]);
export const loading = ref(false);
export const loadingChats = ref(false);

let chatRevision = 0;

/** Fetch active telemetry sessions, reusing a request already in progress. */
const fetchSessions = shareInFlight(() => api.getTelemetrySessions().then((response) => {
  activeSessions.value = response.sessions;
}).catch((error) => {
  logger.error('Failed to fetch telemetry sessions:', error);
}));

/** Fetch telemetry databases newest first, reusing a request already in progress. */
const fetchDatabases = shareInFlight(() => api.getTelemetryDatabases().then((response) => {
  databases.value = response.databases.sort((a, b) => {
    const dateA = new Date(a.lastModified).getTime();
    const dateB = new Date(b.lastModified).getTime();
    return dateB - dateA;
  });
}).catch((error) => {
  logger.error('Failed to fetch telemetry databases:', error);
}));

/** Fetch chat threads, reusing a request already in progress and dropping replies older than a delete. */
const fetchChatSessions = shareInFlight(() => {
  const requestRevision = chatRevision;
  return api.getAgentChats().then((response) => {
    if (requestRevision === chatRevision) {
      chatSessions.value = response.chats;
    }
  }).catch((error) => {
    logger.error('Failed to fetch chat threads:', error);
  });
});

/** Fetch active sessions and telemetry databases once. */
export const fetchTelemetryData = shareInFlight(() => {
  loading.value = true;
  return Promise.all([fetchSessions(), fetchDatabases()]).then(() => undefined).finally(() => {
    loading.value = false;
  });
});

/** Fetch chat sessions once. */
export const fetchChatData = shareInFlight(() => {
  loadingChats.value = true;
  return fetchChatSessions().finally(() => {
    loadingChats.value = false;
  });
});

/** Remove a deleted chat immediately, invalidate older reads, then load a fresh list. */
export async function refreshChatDataAfterDelete(sessionId: string): Promise<void> {
  chatRevision++;
  chatSessions.value = chatSessions.value.filter((session) => session.id !== sessionId);

  let pending = fetchChatSessions.current();
  while (pending) {
    await pending;
    pending = fetchChatSessions.current();
  }

  await fetchChatSessions();
}

const sessionPoller = createPoller(() => {
  void fetchSessions();
}, pollIntervalMs);

const chatPoller = createPoller(() => {
  void fetchChatSessions();
}, pollIntervalMs);

/** Start telemetry-page loading and polling for one mounted consumer. */
export function startTelemetryPolling(): () => void {
  void fetchTelemetryData();
  return sessionPoller.acquire();
}

/** Start active-session loading and polling for one mounted consumer. */
export function startActiveSessionPolling(): () => void {
  void fetchSessions();
  return sessionPoller.acquire();
}

/** Start chat-page loading and polling for one mounted consumer. */
export function startChatPolling(): () => void {
  void fetchTelemetryData();
  void fetchChatData();
  const releaseSessions = sessionPoller.acquire();
  const releaseChats = chatPoller.acquire();
  return () => {
    releaseSessions();
    releaseChats();
  };
}
