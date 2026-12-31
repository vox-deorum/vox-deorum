import { describe, expect, it } from 'vitest';
import { buildLLMConfig, validateMappings } from '@/utils/config-utils';
import type { AgentMapping, LLMConfig } from '@/utils/types';

/** Checks what the page would save for the given roles, definitions and embedder. */
function check(roles: Record<string, string>, definitions: LLMConfig[] = [], embedder?: string): string[] {
  const mappings: AgentMapping[] = Object.entries(roles).map(([agent, model]) => ({ agent, model }));
  return validateMappings(mappings, buildLLMConfig(mappings, definitions, embedder));
}

describe('configuration model validation', () => {
  it.each(['openai/gpt-5', 'openrouter/vendor/model', 'openai-compatible/local-model', 'codex/gpt-5-codex@high'])(
    'accepts a provider-qualified model ID that has no saved definition: %s', model => {
      expect(check({ default: model })).toEqual([]);
    });

  it('accepts names that lead to a model through other names', () => {
    const own = { id: 'own', provider: 'openai', name: 'gpt-5' };
    expect(check({ default: 'own', small: 'default', large: 'small@high', strategist: 'large' }, [own], 'own')).toEqual([]);
  });

  it('accepts a role that uses the Main AI before one is chosen', () => {
    expect(check({ small: 'default', large: 'default@high' })).toEqual([]);
  });

  it('reports a missing name once, for the entry that points at it', () => {
    const issues = check({ strategist: 'small', small: 'garbage' });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('garbage');
    expect(issues[0]).toContain('"small"');
    expect(check({}, [], 'garbage')).toHaveLength(1);
  });

  it('reports a loop once, with its names', () => {
    const issues = check({ strategist: 'default', default: 'small@high', small: 'default' });
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('"default" → "small" → "default"');
  });

  it('reports rows that are not filled in', () => {
    expect(check({ strategist: '' })).toHaveLength(1);
    expect(check({ '': 'openai/gpt-5' })).toHaveLength(1);
  });
});
