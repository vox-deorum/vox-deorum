/**
 * Common test helper functions for bridge-service tests
 */

import { expect, vi } from 'vitest';
import request from 'supertest';
import { Application } from 'express';
import type { Server } from 'node:http';
import bridgeService from '../../src/service.js';
import { pauseManager } from '../../src/services/pause-manager.js';
import { logger } from '../../src/utils/logger.js';

/**
 * Record the text of every log entry at any level, including debug, until restored.
 * Each entry joins the message with its extra arguments, so a test can check what a
 * log line would show.
 */
export function recordLogs(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const text = (value: unknown) => {
    if (value instanceof Error) return value.message;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  };
  const spy = vi.spyOn(logger, 'write').mockImplementation((info: any) => {
    lines.push([String(info.message), ...(info[Symbol.for('splat')] ?? []).map(text)].join(' '));
    return true;
  });
  return { lines, restore: () => spy.mockRestore() };
}

/**
 * Check the HTTP error envelope and, if requested, part of its message.
 */
export function expectErrorResponse(
  response: any, 
  errorCode: string, 
  messageContains?: string
) {
  expect(response.body.success).toBe(false);
  expect(response.body.error.code).toBe(errorCode);
  if (messageContains) {
    expect(response.body.error.message).toContain(messageContains);
  }
}

/**
 * Clean up all registered external functions
 */
export async function cleanupAllExternalFunctions(server: Server) {
  const response = await request(server).get('/external/functions');
  if (response.body.success && response.body.result.functions) {
    for (const func of response.body.result.functions) {
      await request(server).delete(`/external/register/${func.name}`);
    }
  }
}

/**
 * Wait for an event with timeout
 */
export function waitForEvent<T = any>(
  emitter: any,
  eventName: string,
  timeout: number = 5000,
  filter?: (data: any) => boolean
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      emitter.off(eventName, handler);
      reject(new Error(`Timeout waiting for event: ${eventName}`));
    }, timeout);

    const handler = (data: any) => {
      if (!filter || filter(data)) {
        clearTimeout(timer);
        emitter.off(eventName, handler);
        resolve(data);
      }
    };

    emitter.on(eventName, handler);
  });
}

/**
 * Test server lifecycle management
 */
export class TestServer {
  private server: Server | null = null;

  /** Start the bridge and return the HTTP listener's actual address. */
  async start(app: Application, port: number, host = '127.0.0.1'): Promise<string> {
    if (!bridgeService.isServiceRunning()) await bridgeService.start();
    const server = app.listen(port, host);
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a Bridge Service TCP listener');
    return `http://${host}:${address.port}`;
  }

  /** Shut down the Bridge Service and test HTTP listener. */
  async stop(): Promise<void> {
    const server = this.server;
    if (server) {
      await bridgeService.shutdown();
      pauseManager.finalize();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      this.server = null;
    }
  }

}
