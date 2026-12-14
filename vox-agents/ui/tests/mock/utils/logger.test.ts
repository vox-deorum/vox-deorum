import { afterEach, describe, expect, it, vi } from 'vitest';
import { logger } from '@/utils/logger';

afterEach(() => vi.restoreAllMocks());

describe('UI logger', () => {
  it('forwards warnings and errors to the browser console with every detail', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const part = { type: 'mystery-part', payload: 1 };
    const cause = new Error('offline');

    logger.warn('Unknown stream part type:', part.type, part);
    logger.error('Failed to fetch telemetry sessions:', cause);

    expect(warn).toHaveBeenCalledWith('Unknown stream part type:', 'mystery-part', part);
    expect(error).toHaveBeenCalledWith('Failed to fetch telemetry sessions:', cause);
  });
});
