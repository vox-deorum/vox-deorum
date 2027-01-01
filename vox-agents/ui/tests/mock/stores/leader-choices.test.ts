import { describe, expect, it, vi } from 'vitest';
import { api } from '@/api/client';
import { useLeaderChoices } from '@/stores/leader-choices';
import type { AgentInfo } from '@/utils/types';

/** Build an agent of the catalogue. */
const agent = (name: string): AgentInfo => ({ name, description: name, tags: [], modelSize: 'default' });

describe('leader choices', () => {
  it('offers every strategist an LLM leads as a thinking style', async () => {
    const llm = ['simple-strategist', 'simple-strategist-briefed', 'simple-strategist-staffed', 'simple-strategist-learned', 'evaluator-strategist'];
    const others = ['none-strategist', 'null-strategist', 'human-strategist', 'diplomat'];
    vi.spyOn(api, 'getAgents').mockResolvedValue({ agents: [...others, ...llm].map(agent) });

    const { choices, loadChoices } = useLeaderChoices();
    await loadChoices();

    expect(choices.strategists.map(choice => choice.name)).toEqual(llm);
  });
});
