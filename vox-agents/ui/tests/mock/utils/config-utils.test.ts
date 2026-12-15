import { describe, expect, it } from 'vitest';
import { validateMappings } from '@/utils/config-utils';

describe('configuration model validation', () => {
  it('accepts provider-qualified model IDs that have no saved definition', () => {
    const models = ['openai/gpt-5', 'openrouter/vendor/model', 'openai-compatible/local-model', 'codex/gpt-5-codex'];
    expect(validateMappings(models.map(model => ({ agent: 'default', model })), [])).toEqual([]);
  });

  it('reports a missing unqualified model for the agent that uses it', () => {
    const issues = validateMappings([{ agent: 'strategist', model: 'garbage' }], []);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('garbage');
    expect(issues[0]).toContain('strategist');
  });
});
