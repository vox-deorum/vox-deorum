/**
 * Mock-tier tests for provider errors that arrive after a stream has opened.
 *
 * The AI SDK turns such an error into an `error` stream part and still resolves the step with
 * finishReason "error". streamTextWithConcurrency must rethrow it so the shared retry policy runs.
 */

import { describe, expect, it, vi } from 'vitest';
import { APICallError } from '@ai-sdk/provider';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';

// Skip the real backoff delay between attempts.
vi.mock('node:timers/promises', () => ({ setTimeout: async () => {} }));

import { streamTextWithConcurrency } from '../../../../src/agents/models/concurrency.js';
import { logger } from '../../../../src/utils/logger.js';

/** Build stream chunks that start a text reply and then fail with the given provider error. */
function failingChunks(error: unknown) {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: 'partial' },
    { type: 'error', error },
  ];
}

/** Build stream chunks for a complete text reply. */
function successChunks(text: string) {
  return [
    { type: 'stream-start', warnings: [] },
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: text },
    { type: 'text-end', id: 't' },
    {
      type: 'finish',
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } },
    },
  ];
}

/** Build a mock model that answers each call with the next chunk list in order. */
function sequencedModel(responses: unknown[][]) {
  let call = 0;
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({ chunks: responses[call++] as any }),
    }),
  });
}

/** Run one step through the concurrency wrapper. */
function runStep(model: MockLanguageModelV4) {
  return streamTextWithConcurrency({
    model,
    prompt: 'hi',
    maxRetries: 0,
    stopWhen: () => true,
  } as any, { logger, timeoutRefresh: undefined });
}

describe('streamTextWithConcurrency mid-stream errors', () => {
  it('should retry a retryable provider error and return the next attempt', async () => {
    const model = sequencedModel([
      failingChunks({ message: 'Response payload is not completed', code: '500', isRetryable: true }),
      successChunks('answer'),
    ]);

    const result: any = await runStep(model);

    expect(model.doStreamCalls).toHaveLength(2);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0].text).toBe('answer');
  });

  it.each([
    ['HTTP 503', new APICallError({
      message: 'Upstream temporarily unavailable',
      url: 'https://example.test/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 503,
      isRetryable: false,
    })],
    ['service unavailable code', { code: 'service_unavailable', message: 'The upstream model is offline' }],
    ['503 in a successful HTTP response', new APICallError({
      message: 'The upstream model is offline',
      url: 'https://example.test/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 200,
      data: { code: 503 },
    })],
    ['service unavailable message', { message: '503 Service Unavailable' }],
  ])('should retry %s even when marked non-retryable', async (_label, error) => {
    const model = sequencedModel([failingChunks(error), successChunks('answer')]);

    const result = await runStep(model);

    expect(model.doStreamCalls).toHaveLength(2);
    expect(result.steps[0].text).toBe('answer');
  });

  it.each([
    { message: 'bad request', isRetryable: false },
    { message: 'Service Unavailable', statusCode: 401, isRetryable: false },
  ])('should throw a non-retryable provider error without another attempt ($message)', async (error) => {
    const model = sequencedModel([
      failingChunks(error),
      successChunks('unused'),
    ]);

    await expect(runStep(model)).rejects.toMatchObject({ isRetryable: false });
    expect(model.doStreamCalls).toHaveLength(1);
  });
});
