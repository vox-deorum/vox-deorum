/**
 * Background log streaming service
 * Maintains a single SSE connection for log streaming
 * Provides reactive log data for UI components
 */

import { ref, shallowRef } from 'vue';
import { api } from '../api/client';
import type { LogEntry } from '@/utils/types';
import { logger } from '@/utils/logger';

export const logs = shallowRef<LogEntry[]>([]);
export const isConnected = ref(false);

const MAX_LOGS = 1000;

/**
 * Clear all logs from the store
 */
export function clearLogs() {
  logs.value = [];
}

// Connect to the log stream for the life of the page
api.streamLogs(
  (log) => {
    logs.value = logs.value.length < MAX_LOGS
      ? [...logs.value, log]
      : [...logs.value.slice(1 - MAX_LOGS), log];
    isConnected.value = true;
  },
  (error) => {
    logger.error('Log stream error:', error);
    isConnected.value = false;
  },
  () => {
    isConnected.value = true;
  }
);

isConnected.value = true;
