import { describe, expect, it } from 'vitest';
import { catalogNote, modelGroups, serviceToSetUp, type ModelRole } from '@/presentation/model-options';
import type { ListedModel } from '@/utils/types';

/** Build a model of a connected service. */
const model = (id: string, extra: Partial<ListedModel> = {}): ListedModel => {
  const [provider, name] = id.split('/') as [string, string];
  return { id, provider, name, ...extra };
};
const catalog = {
  ready: true,
  connected: ['openai', 'typesafe'],
  models: [
    { id: 'careful', provider: 'openai', name: 'chat', recommendedOptions: { reasoningEffort: 'high' as const }, saved: true },
    model('aws/titan', { saved: true }),
    model('aws/vectors', { saved: true, recommendedOptions: { embeddingSize: 1024 } }),
    model('openai/chat'), model('openai/text-embedding-3'), model('openai/whisper-1'), model('typesafe/jev'),
  ],
};

/** The values a role offers, with the services to set up apart from the models. */
function offered(role: ModelRole): { models: string[]; services: string[] } {
  const values = modelGroups(catalog, role).flatMap(({ items }) => items.map(({ value }) => value));
  return {
    models: values.filter(value => !serviceToSetUp(value)),
    services: values.flatMap(value => serviceToSetUp(value) ?? []),
  };
}

describe('model lists', () => {
  it('offers each job the models and services that can do it', () => {
    const chat = offered('chat');
    expect(chat.models.sort()).toEqual(['aws/titan', 'careful', 'openai/chat']);
    expect(chat.services).toEqual(expect.arrayContaining(['codex', 'claude-code', 'openrouter', 'openai-compatible']));
    // A saved definition alone does not connect a service, and AWS cannot be set up here.
    for (const service of ['openai', 'typesafe', 'aws']) expect(chat.services).not.toContain(service);

    const judge = offered('judge');
    expect(judge.models.sort()).toEqual(['aws/titan', 'careful', 'openai/chat', 'typesafe/jev']);
    expect(modelGroups({ ...catalog, connected: [] }, 'judge').at(-1)!.items.map(({ value }) => serviceToSetUp(value))).toContain('typesafe');

    const embedding = offered('embedding');
    expect(embedding.models.sort()).toEqual(['aws/vectors', 'openai/text-embedding-3']);
    expect(embedding.services).toEqual(['openai-compatible']);
  });

  it('offers nothing to set up until it knows what is connected', () => {
    expect(modelGroups({ ready: false, connected: [], models: [] }, 'chat')).toEqual([]);
  });

  it('keeps the page\'s own choices first, the value in use selectable and every model once', () => {
    const groups = modelGroups(catalog, 'chat', {
      first: { label: 'Mine', items: [{ label: 'Same', value: 'same' }, { label: 'careful', value: 'careful' }] },
      definitions: [model('openai/chat', { name: 'edited', saved: true })],
      current: 'gone/model',
      modelsOnly: true,
    });
    expect(groups[0]).toEqual({ label: 'Mine', items: [{ label: 'Same', value: 'same' }, { label: 'careful', value: 'careful' }, { label: 'gone/model', value: 'gone/model' }] });
    const values = groups.flatMap(({ items }) => items.map(({ value }) => value));
    expect(values.sort()).toEqual([...new Set(values)].sort());
    expect(values).toContain('openai/chat');
    expect(values.some(value => serviceToSetUp(value))).toBe(false);
  });

  it('explains which models are missing', () => {
    const known = { ready: true, problem: '', loading: [], failures: [] };
    expect(catalogNote(known)).toBe('');
    const note = catalogNote({ ...known, loading: ['codex'], failures: ['OpenAI refused its key.'] });
    expect(note).toContain('ChatGPT');
    expect(note).toContain('OpenAI refused its key.');
  });
});
