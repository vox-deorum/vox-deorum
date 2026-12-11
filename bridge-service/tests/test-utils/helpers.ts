/**
 * Common test helper functions for bridge-service tests
 */

import { expect } from 'vitest';
import request from 'supertest';
import { Application } from 'express';
import type { Server } from 'node:http';
import { setTimeout } from 'node:timers/promises';
import bridgeService from '../../src/service';
import { pauseManager } from '../../src/services/pause-manager.js';

/**
 * Standard response assertions
 */
export function expectSuccessResponse(response: any, additionalChecks?: (response: any) => void) {
  expect(response.body.success).toBe(true);
  if (additionalChecks) {
    additionalChecks(response);
  }
}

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
export async function cleanupAllExternalFunctions(app: Application) {
  const response = await request(app).get('/external/functions');
  if (response.body.success && response.body.result.functions) {
    for (const func of response.body.result.functions) {
      await request(app).delete(`/external/register/${func.name}`);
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
 * Standard success log helper
 */
export function logSuccess(message: string): void {
  console.log(`✅ ${message}`);
}

/**
 * Delay helper for async operations
 */
export function delay(ms: number): Promise<void> {
  return setTimeout(ms);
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

  /** Report whether the helper has started a listener. */
  isRunning(): boolean {
    return this.server !== null;
  }
}
