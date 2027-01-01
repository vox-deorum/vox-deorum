import { api } from '../api/client';
import type { AgentInfo } from '@/utils/types';

// The server's agent registry is fixed for its lifetime, so one successful load serves the page.
let request: Promise<AgentInfo[]> | null = null;

/** Load the agent catalogue once per page. Concurrent callers share one request; a failed request is not cached, so the next call retries. */
export function loadAgentCatalogue(): Promise<AgentInfo[]> {
  return request ??= api.getAgents().then(
    r => r.agents,
    error => {
      request = null;
      throw error;
    }
  );
}
