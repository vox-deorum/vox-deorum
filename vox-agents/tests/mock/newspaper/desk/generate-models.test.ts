import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeskRef } from '../../../../src/types/api.js';
import type { Model } from '../../../../src/types/config.js';
import { config } from '../../../../src/agents/config/load.js';
import type { DeskWriteReply, DeskWriter } from '../../../../src/newspaper/desk/generate.js';
import {
  clearAllCandidates,
  deskModelNames,
  getCandidates,
  getCurrentJob,
  startJob,
  stopJob,
  waitForJob,
} from '../../../../src/newspaper/desk/generate.js';
import { addChatAliases, deskCatalogue, deskTemplate, deskVariant, useTempDeskDrafts } from '../../../helpers/newspaper-desk.js';

const mocks = vi.hoisted(() => ({
  ensureModelsResolved: vi.fn(),
  runtimeModels: new Map<string, Model>(),
}));

vi.mock('../../../../src/agents/models/resolution.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/agents/models/resolution.js')>(),
  ensureModelsResolved: mocks.ensureModelsResolved,
  getRuntimeModel: (name: string) => mocks.runtimeModels.get(name),
}));

vi.mock('../../../../src/newspaper/desk/catalogue.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../src/newspaper/desk/catalogue.js')>(),
  readDeskCatalogue: async () => deskCatalogue([deskTemplate('press-news', [deskVariant('one')])]),
}));

const modelA = 'desk-test-model-a';
const modelB = 'desk-test-model-b';
const embed = 'desk-test-embed';
const evaluator = 'desk-test.evaluator';
const ref = { templateId: 'press-news', variantId: 'one' };

/** Answer every ref in one request with one choice. */
function replyFor(request: { refs: DeskRef[] }): DeskWriteReply {
  return { variants: request.refs.map(ref => ({ ...ref, choices: [{ headline: 'Headline', body: ['Body'] }] })) };
}

/** Start a one-variant job on one model with a local writer. */
function start(model: string, writer: DeskWriter = async input => replyFor(input)) {
  return startJob({ refs: [ref], models: [model], choices: 1 }, writer);
}

describe('newspaper desk models', () => {
  let drafts: ReturnType<typeof useTempDeskDrafts>;
  let removeAliases: () => void;
  beforeEach(() => {
    drafts = useTempDeskDrafts();
    mocks.ensureModelsResolved.mockReset().mockResolvedValue(undefined);
    mocks.runtimeModels.clear();
    removeAliases = addChatAliases([modelA, modelB]);
    config.llms[embed] = { provider: 'openai', name: 'embed', options: { embeddingSize: 8 } };
    config.llms[evaluator] = modelA;
  });

  afterEach(async () => {
    stopJob();
    await waitForJob();
    clearAllCandidates();
    await waitForJob();
    drafts.close();
    removeAliases();
    delete config.llms[embed];
    delete config.llms[evaluator];
    vi.restoreAllMocks();
  });

  it('should list configured chat models and exclude embedding and evaluation aliases', () => {
    const names = deskModelNames();
    expect(names).toEqual(expect.arrayContaining([modelA, modelB]));
    expect(names).not.toContain(embed);
    expect(names).not.toContain(evaluator);
  });

  it('should accept a discovered provider-qualified chat model without a configured alias', async () => {
    const name = 'openai/desk-discovered-chat';
    mocks.ensureModelsResolved.mockImplementation(async () => {
      mocks.runtimeModels.set(name, { provider: 'openai', name: 'desk-discovered-chat' });
    });
    const job = await start(name);
    await waitForJob();
    expect(job).toMatchObject({ status: 'done', total: 1, done: 1, failed: 0 });
    expect(getCandidates(ref)).toEqual([expect.objectContaining({ model: name })]);
  });

  it.each([
    'desk-test-missing', 'typesafe/jev', 'unknown-provider/chat', 'openai/whisper-1', 'openrouter/other/embedder', embed, evaluator,
  ])('should refuse %s as a model that is not a configured or known chat model', async name => {
    await expect(start(name)).rejects.toMatchObject({ status: 400 });
    expect(getCandidates(ref)).toEqual([]);
  });

  it.each([
    ['is discovered to be an embedding model', () => mocks.ensureModelsResolved.mockImplementation(async () => {
      mocks.runtimeModels.set('openai/desk-checked-model', { provider: 'openai', name: 'desk-checked-model', options: { embeddingSize: 8 } });
    })],
    ['cannot be found by discovery', () => mocks.ensureModelsResolved.mockRejectedValue(new Error('not in the provider catalog'))],
  ])('should refuse a provider-qualified model that %s and stop the job', async (_case, discover) => {
    discover();
    await expect(start('openai/desk-checked-model')).rejects.toMatchObject({ status: 400 });
    expect(getCandidates(ref)).toEqual([]);
    expect(getCurrentJob()?.status).toBe('stopped');
  });
});
