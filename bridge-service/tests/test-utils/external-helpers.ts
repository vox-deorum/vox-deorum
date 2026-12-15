/**
 * Helpers for external function tests: a loopback HTTP callback with
 * switchable responses and a recorder for frames received by the mock DLL peer.
 */

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { IPCMessage } from '../../src/types/event.js';
import type { MockDLLServer } from './mock-dll-server.js';

/** Frame received from the bridge over the DLL pipe. */
export interface DllFrame {
  type: string;
  [key: string]: any;
}

/** Response behavior for the loopback callback. */
export type CallbackMode = 'echo' | 'fail' | 'hold';

/** Request body the bridge posts to an external callback. */
export interface CallbackRequest {
  id: string;
  args: unknown;
}

/** Pending frame wait inside a recorder. */
interface FrameWaiter {
  predicate: (frame: DllFrame) => boolean;
  resolve: (frame: DllFrame) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/** Recorder for JSON frames received by a mock DLL peer. */
export interface DllFrameRecorder {
  /** Wait for the next frame matching the predicate, including one already received. */
  waitFor(predicate: (frame: DllFrame) => boolean, timeout?: number): Promise<DllFrame>;
  /** Detach from the mock DLL peer and reject pending waits. */
  stop(): void;
}

/** Loopback callback endpoint that records each request and answers by mode. */
export class ExternalCallbackServer {
  private server?: Server;
  private mode: CallbackMode = 'echo';
  private requests: CallbackRequest[] = [];
  private held: ServerResponse[] = [];

  /** Start listening on an OS-assigned loopback port. */
  async start(): Promise<void> {
    const server = createServer((request, response) => this.handle(request, response));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
  }

  /** URL the bridge should post to. */
  get url(): string {
    const address = this.server?.address();
    if (!address || typeof address === 'string') {
      throw new Error('External callback server is not listening');
    }
    return `http://127.0.0.1:${address.port}/execute`;
  }

  /** Choose how requests received from now on are answered. */
  setMode(mode: CallbackMode): void {
    this.mode = mode;
  }

  /** Number of requests received since the last reset. */
  get callCount(): number {
    return this.requests.length;
  }

  /** Most recent request received since the last reset. */
  get lastRequest(): CallbackRequest | undefined {
    return this.requests[this.requests.length - 1];
  }

  /** Answer every held request and stop tracking it. */
  private releaseHeld(): void {
    for (const response of this.held.splice(0)) {
      if (!response.writableEnded && !response.destroyed) {
        response.end(JSON.stringify({ success: true, result: null }));
      }
    }
  }

  /** Release held responses, forget requests and return to echo mode. */
  reset(): void {
    this.releaseHeld();
    this.requests = [];
    this.mode = 'echo';
  }

  /** Stop listening and release any held response. */
  async stop(): Promise<void> {
    this.reset();
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }

  /** Record the request body and answer it according to the current mode. */
  private handle(request: IncomingMessage, response: ServerResponse): void {
    response.on('error', () => undefined); // A timed-out client can abort its response.
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      body += chunk;
    });
    request.on('end', () => {
      let parsed: CallbackRequest;
      try {
        parsed = JSON.parse(body);
      } catch {
        response.writeHead(400).end();
        return;
      }
      this.requests.push(parsed);
      if (this.mode === 'hold') {
        this.held.push(response);
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      response.statusCode = this.mode === 'fail' ? 503 : 200;
      const payload = this.mode === 'fail'
        ? { success: false, error: 'Callback failed' }
        : { success: true, result: parsed.args };
      response.end(JSON.stringify(payload));
    });
  }
}

/**
 * Record complete frames received on the mock DLL peer's connected sockets.
 * Each matching frame is handed to a wait at most once, so repeated
 * registrations of the same name produce distinct matches.
 */
export function recordDllFrames(mockDll: MockDLLServer): DllFrameRecorder {
  const delimiter = '!@#$%^!';
  const unmatched: DllFrame[] = [];
  const waiters: FrameWaiter[] = [];
  const listeners = new Map<any, (chunk: string) => void>();

  /** Resolve the first interested wait, or keep the frame for a later wait. */
  const accept = (frame: DllFrame) => {
    const index = waiters.findIndex(waiter => waiter.predicate(frame));
    if (index === -1) {
      unmatched.push(frame);
      return;
    }
    const [waiter] = waiters.splice(index, 1);
    clearTimeout(waiter.timer);
    waiter.resolve(frame);
  };

  /** Attach a buffering frame decoder to a newly connected peer socket. */
  const attach = (socket: any) => {
    let buffer = '';
    const listener = (chunk: string | Buffer) => {
      buffer += chunk.toString();
      let index = buffer.indexOf(delimiter);
      while (index !== -1) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + delimiter.length);
        if (raw.trim()) {
          try {
            accept(JSON.parse(raw));
          } catch {
            // Ignore data that does not decode to a JSON frame.
          }
        }
        index = buffer.indexOf(delimiter);
      }
    };
    listeners.set(socket, listener);
    socket.on('data', listener);
  };

  mockDll.on('client_connected', attach);

  return {
    waitFor(predicate, timeout = 2000) {
      const index = unmatched.findIndex(predicate);
      if (index !== -1) {
        return Promise.resolve(unmatched.splice(index, 1)[0]);
      }
      return new Promise<DllFrame>((resolve, reject) => {
        const waiter: FrameWaiter = {
          predicate,
          resolve,
          reject,
          timer: setTimeout(() => {
            const waiterIndex = waiters.indexOf(waiter);
            if (waiterIndex !== -1) waiters.splice(waiterIndex, 1);
            reject(new Error('Timed out waiting for a DLL frame'));
          }, timeout)
        };
        waiters.push(waiter);
      });
    },
    stop() {
      mockDll.off('client_connected', attach);
      for (const [socket, listener] of listeners) {
        socket.off('data', listener);
      }
      listeners.clear();
      for (const waiter of waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error('Frame recorder stopped'));
      }
    }
  };
}

/** Send an external_call frame to the bridge from the mock DLL peer. */
export function sendExternalCall(
  mockDll: MockDLLServer,
  call: { function: string; args: unknown; id: string; async: boolean }
): void {
  mockDll.sendRawMessage({ type: 'external_call', ...call } as unknown as IPCMessage);
}
