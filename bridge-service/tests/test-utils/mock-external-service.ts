/**
 * Mock external service for testing external function calls
 */

import express from 'express';
import type { Server } from 'node:http';
import { setTimeout } from 'node:timers/promises';

export class MockExternalService {
  private app: express.Application;
  private server?: Server;
  private callCount: number = 0;
  private lastRequest: any = null;
  private responseDelay: number = 0;
  private shouldFail: boolean = false;
  private failureStatus: number = 500;
  private response?: object;

  /** Configure an echo endpoint with controllable failures and delays. */
  constructor(private port = 0) {
    this.app = express();
    this.app.use(express.json());
    
    // Mock endpoint for external function calls
    this.app.post('/execute', async (req, res) => {
      this.callCount++;
      this.lastRequest = req.body;
      
      if (this.responseDelay > 0) {
        await setTimeout(this.responseDelay);
      }
      
      if (this.shouldFail) {
        res.status(this.failureStatus).json({
          success: false,
          error: 'Mock failure'
        });
      } else {
        res.json(this.response ?? {
          success: true,
          result: req.body.args
        });
      }
    });
  }

  /** Start a loopback listener; default to the OS assigning its port. */
  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server = this.app.listen(this.port, '127.0.0.1', resolve);
      this.server.once('error', reject);
    });
  }

  /** Return the address of the active mock endpoint. */
  get url(): string {
    const address = this.server?.address();
    if (!address || typeof address === 'string') throw new Error('Mock external service is not listening');
    return `http://127.0.0.1:${address.port}/execute`;
  }

  /** Release the mock listener and its connections. */
  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>(resolve => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  setResponseDelay(ms: number): void {
    this.responseDelay = ms;
  }

  setFailure(shouldFail: boolean, status: number = 500): void {
    this.shouldFail = shouldFail;
    this.failureStatus = status;
  }

  /** Answer later calls with this body instead of echoing their arguments. */
  setResponse(response: object): void {
    this.response = response;
  }

  getCallCount(): number {
    return this.callCount;
  }

  getLastRequest(): any {
    return this.lastRequest;
  }

  reset(): void {
    this.callCount = 0;
    this.lastRequest = null;
    this.responseDelay = 0;
    this.shouldFail = false;
    this.failureStatus = 500;
    this.response = undefined;
  }
}
