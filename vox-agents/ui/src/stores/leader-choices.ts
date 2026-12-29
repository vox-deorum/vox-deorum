/** The models and thinking styles an LLM leader can have, shared by the launch dialog and the setup editor. */

import { reactive } from 'vue';
import { api } from '@/api/client';
import { loadAgentCatalogue } from '@/stores/agents';
import { errorMessage } from '@/utils/errors';
import type { AgentInfo, DiscoveredModel } from '@/utils/types';

/** What the leader options offer. The lists stay empty until they load. */
export interface LeaderChoices {
  models: DiscoveredModel[];
  /** The model an LLM leader uses without a choice of its own. */
  defaultModel?: DiscoveredModel;
  strategists: AgentInfo[];
  /** Why a list is missing or incomplete, or ''. */
  problem: string;
}

/** Create the choices for one page, with a function that loads them when a dialog first needs them. */
export function useLeaderChoices(): { choices: LeaderChoices; loadChoices: () => Promise<void> } {
  const choices = reactive<LeaderChoices>({ models: [], strategists: [], problem: '' });
  let request: Promise<void> | null = null;

  /** Load both lists. The dialogs stay usable without them, and a failed load is tried again next time. */
  async function load(): Promise<void> {
    const [models, agents] = await Promise.allSettled([api.getConfigModels(), loadAgentCatalogue()]);
    const problems: string[] = [];
    if (models.status === 'fulfilled') {
      choices.models = models.value.models;
      choices.defaultModel = models.value.defaultModel;
      if (models.value.failures.length) problems.push(`Some models are missing. ${models.value.failures.join(' ')}`);
    } else {
      problems.push(errorMessage(models.reason, 'Could not load the models.'));
    }
    if (agents.status === 'fulfilled') {
      choices.strategists = agents.value.filter(agent => agent.name.includes('strategist'));
    } else {
      problems.push(errorMessage(agents.reason, 'Could not load the thinking styles.'));
    }
    choices.problem = problems.join(' ');
    if (problems.length) request = null;
  }

  return { choices, loadChoices: () => request ??= load() };
}
