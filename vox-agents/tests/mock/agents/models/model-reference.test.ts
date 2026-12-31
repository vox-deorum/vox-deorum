/** Tests for shared model-reference parsing and formatting. */

import { describe, expect, it } from 'vitest';
import type { Model } from '../../../../src/types/index.js';
import { followReference, formatModelReference, parseModelReference } from '../../../../src/agents/models/model-reference.js';

describe('model references', () => {
  it('should parse recognized reasoning suffixes case-insensitively', () => {
    expect(parseModelReference('codex/GPT-5.6-Sol@HIGH')).toEqual({
      fullKey: 'codex/GPT-5.6-Sol', provider: 'codex', name: 'GPT-5.6-Sol', reasoningEffort: 'high',
    });
  });

  it('should preserve unrecognized suffixes in provider-native names', () => {
    expect(parseModelReference('openrouter/team/model@preview')).toEqual({
      fullKey: 'openrouter/team/model@preview', provider: 'openrouter', name: 'team/model@preview',
    });
  });

  it('should support legacy empty telemetry suffixes and formatting', () => {
    expect(parseModelReference('anthropic/claude-sonnet@')).toMatchObject({ fullKey: 'anthropic/claude-sonnet' });
    expect(formatModelReference({ provider: 'codex', name: 'gpt-5.6-sol', options: { reasoningEffort: 'high' } }))
      .toBe('codex/gpt-5.6-sol@high');
  });

  it('should follow names to a definition, a missing name or a loop', () => {
    const plain = { provider: 'openai', name: 'plain' };
    const literal = { provider: 'openai', name: 'literal' };
    const llms: Record<string, Model | string> = {
      own: plain, 'openai/native@high': literal, 'openai/native': plain,
      small: 'own@high', default: 'small', typo: 'nothing@low', first: 'second@high', second: 'first',
    };
    const follow = (reference: string) => followReference(reference, name => llms[name]);

    expect(follow('own')).toEqual({ names: ['own'], end: 'definition', model: plain });
    expect(follow('default@low')).toEqual({ names: ['default', 'small', 'own'], end: 'definition', model: plain });
    expect(follow('own@low@high').model).toBe(plain);
    // A key that contains an effort comes before the name without it.
    expect(follow('openai/native@high').model).toBe(literal);
    expect(follow('typo')).toEqual({ names: ['typo', 'nothing@low'], end: 'missing', missing: 'nothing' });
    expect(follow('first')).toEqual({ names: ['first', 'second', 'first'], end: 'loop' });
  });
});
