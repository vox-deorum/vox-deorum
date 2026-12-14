/**
 * Background log streaming service
 * Maintains a single SSE connection for log streaming
 * Provides reactive log data for UI components
 */

import { ref, shallowRef } from 'vue';
import { api } from '../api/client';
import type { LogEntry } from '@/utils/types';

// Reactive state
export const logs = shallowRef<LogEntry[]>([]);
export const isConnected = ref(false);

// Configuration
const MAX_LOGS = 1000;

// Internal state
let cleanupSse: (() => void) | null = null;

/**
 * Add a new log entry to the store
 */
function addLog(log: LogEntry) {
  logs.value = logs.value.length < MAX_LOGS
    ? [...logs.value, log]
    : [...logs.value.slice(1 - MAX_LOGS), log];
}

/**
 * Clear all logs from the store
 */
export function clearLogs() {
  logs.value = [];
}

/**
 * Connect to the log stream
 */
function connect() {
  // Establish new SSE connection
  cleanupSse = api.streamLogs(
    (log) => {
      addLog(log);
      isConnected.value = true;
    },
    (error) => {
      console.error('Log stream error:', error);
      isConnected.value = false;
    },
    () => {
      // Heartbeat callback
      isConnected.value = true;
    }
  );

  // Initial connection established
  isConnected.value = true;
}

/**
 * Disconnect from the log stream
 */
function disconnect() {
  if (cleanupSse) {
    cleanupSse();
    cleanupSse = null;
  }

  isConnected.value = false;
}

// Start connection immediately when module is loaded
connect();

// Cleanup on page unload
window.addEventListener('beforeunload', disconnect);
