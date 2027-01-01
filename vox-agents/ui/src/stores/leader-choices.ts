/** The thinking styles an LLM leader can have. Their models come from the model catalog. */

import { reactive } from 'vue';
import { loadAgentCatalogue } from '@/stores/agents';
import { errorMessage } from '@/utils/errors';
import { leadOf } from '@/utils/session-summary';
import type { AgentInfo } from '@/utils/types';

/** What the leader options offer. The list stays empty until it loads. */
export interface LeaderChoices {
  strategists: AgentInfo[];
  /** Why the list is missing, or ''. */
  problem: string;
}

/** Create the choices for one page, with a function that loads them when a dialog first needs them. */
export function useLeaderChoices(): { choices: LeaderChoices; loadChoices: () => Promise<void> } {
  const choices = reactive<LeaderChoices>({ strategists: [], problem: '' });
  let request: Promise<void> | null = null;

  /** Load the styles. The editor stays usable without them, and a failed load is tried again next time. */
  async function load(): Promise<void> {
    try {
      // The Vox Populi and human strategists are chosen as who leads a player, not as a style.
      choices.strategists = (await loadAgentCatalogue())
        .filter(agent => agent.name.includes('strategist') && leadOf({ strategist: agent.name }) === 'llm');
      choices.problem = '';
    } catch (caught) {
      choices.problem = errorMessage(caught, 'Could not load the thinking styles.');
      request = null;
    }
  }

  return { choices, loadChoices: () => request ??= load() };
}
