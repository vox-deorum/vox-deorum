import { ref } from 'vue';
import { api } from '../api/client';
import type { HealthStatus } from '@/utils/types';
import { createPoller, shareInFlight } from '@/utils/polling';

const pollIntervalMs = 5000;

export const healthStatus = ref<HealthStatus | null>(null);

/** Fetch service health, reusing a request already in progress. A failure shows as disconnected. */
const fetchHealth = shareInFlight(() => api.getHealth().then((status) => {
  healthStatus.value = status;
}).catch(() => {
  healthStatus.value = null;
}));

const healthPoller = createPoller(() => {
  void fetchHealth();
}, pollIntervalMs);

/** Start health polling and return its cleanup handle. */
export function startHealthPolling(): () => void {
  void fetchHealth();
  return healthPoller.acquire();
}
