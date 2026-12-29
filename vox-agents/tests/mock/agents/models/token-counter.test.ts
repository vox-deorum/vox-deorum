import { describe, it, expect, vi } from 'vitest';
import * as tiktoken from 'tiktoken';
import { countTokens } from '../../../../src/agents/models/token-counter.js';

vi.mock('tiktoken', async (importOriginal) => {
  const original = await importOriginal<typeof import('tiktoken')>();
  return { ...original, get_encoding: vi.fn(original.get_encoding) };
});

describe('countTokens', () => {
  it('should build the encoder once and count the same as a fresh encoder', () => {
    const texts = ['Rome builds a settler.', '{"Turn":40,"Gold":-3}', 'Österreich, 東京, 🏛️'];
    const counts = texts.map(countTokens);
    expect(tiktoken.get_encoding).toHaveBeenCalledTimes(1);

    const fresh = tiktoken.get_encoding('o200k_base');
    expect(counts).toEqual(texts.map(text => fresh.encode(text).length));
    fresh.free();
  });

  it('should count an empty text as zero', () => {
    expect(countTokens('')).toBe(0);
  });
});
