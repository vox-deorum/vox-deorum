/**
 * Log level configuration - config.json sets the level of every Bridge Service
 * logger, LOG_LEVEL overrides it, and info is the fallback.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../../../src/utils/logger.js';
import { loadConfig } from '../../../src/utils/config.js';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'vd-logger-'));
const configPath = path.join(folder, 'config.json');

/** Write a config.json with the given logging level, or with no logging section. */
function writeConfig(level?: string): void {
  fs.writeFileSync(configPath, JSON.stringify(level === undefined ? {} : { logging: { level } }));
}

/** Collect the messages that reach the console transport while running the given log calls. */
async function consoleMessages(run: () => void): Promise<string[]> {
  const messages: string[] = [];
  // Child loggers write through the shared logger's transports
  const consoleTransport = createLogger('LoggerTest').transports.find((transport) => transport.name === 'console');
  if (!consoleTransport) throw new Error('Console transport not found');
  const record = (info: { message?: unknown }) => messages.push(String(info.message));

  consoleTransport.on('logged', record);
  try {
    run();
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    consoleTransport.off('logged', record);
  }
  return messages;
}

beforeEach(() => {
  vi.stubEnv('LOG_LEVEL', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  fs.rmSync(folder, { recursive: true, force: true });
});

describe('logging level', () => {
  it('shows debug output when config.json sets debug and LOG_LEVEL is unset', async () => {
    writeConfig('debug');
    const ordinary = createLogger('Ordinary');
    loadConfig(configPath);

    const messages = await consoleMessages(() => ordinary.debug('debug from config.json'));

    expect(messages).toContain('debug from config.json');
  });

  it('lets LOG_LEVEL override the config.json level', async () => {
    writeConfig('debug');
    vi.stubEnv('LOG_LEVEL', 'warn');
    const ordinary = createLogger('Ordinary');
    loadConfig(configPath);

    const messages = await consoleMessages(() => {
      ordinary.debug('hidden debug');
      ordinary.warn('shown warning');
    });

    expect(messages).not.toContain('hidden debug');
    expect(messages).toContain('shown warning');
  });

  it('falls back to info when neither source sets a level', async () => {
    writeConfig();
    const ordinary = createLogger('Ordinary');
    loadConfig(configPath);

    const messages = await consoleMessages(() => {
      ordinary.debug('hidden debug');
      ordinary.info('shown info');
    });

    expect(messages).not.toContain('hidden debug');
    expect(messages).toContain('shown info');
  });
});
