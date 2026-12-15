import { describe, expect, it, vi } from 'vitest';
import { logger } from '@/utils/logger';

describe('UI logger', () => {
  it('forwards warnings and errors with the given diagnostics to the browser console', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const event = { type: 'stream-part', seat: 3 };
    const cause = new Error('offline');

    logger.warn('Unknown stream part type:', event.type, event);
    logger.error('Failed to load telemetry:', cause);

    expect(warn).toHaveBeenCalledWith('Unknown stream part type:', 'stream-part', event);
    expect(error).toHaveBeenCalledWith('Failed to load telemetry:', cause);
  });
});
