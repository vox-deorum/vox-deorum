import ipc from 'node-ipc';
import { EventEmitter } from 'events';
import { config } from '../../../src/utils/config.js';
import bridgeService from '../../../src/service.js';
import { pauseManager } from '../../../src/services/pause-manager.js';
import { globalMockDLL, USE_MOCK } from '../../setup.js';

const delimiter = '!@#$%^!';

export interface ConnectionPeerContext {
  peer: ConnectionPeer;
  originalPipeId: string;
}

/**
 * Fake game DLL for the connection tests. It records every framed message the
 * bridge sends and never answers on its own, so a test controls each reply.
 */
export class ConnectionPeer extends EventEmitter {
  private readonly id: string;
  private running = false;
  private incoming = '';
  private readonly sockets = new Set<any>();
  private connections = 0;
  readonly messages: any[] = [];

  constructor(id: string) {
    super();
    this.id = id;
  }

  /** Point node-ipc at this pipe name before the peer listens. */
  private configure(): void {
    ipc.config.id = this.id;
    ipc.config.retry = 1500;
    ipc.config.maxRetries = false;
    ipc.config.silent = true;
    ipc.config.rawBuffer = true;
    ipc.config.encoding = 'utf8';
  }

  /** Start listening on the named pipe. */
  public start(): Promise<void> {
    if (this.running) return Promise.resolve();

    this.configure();
    return new Promise((resolve, reject) => {
      ipc.serve(() => {
        this.running = true;
        this.setupHandlers();
        resolve();
      });
      ipc.server.on('error', reject);
      ipc.server.start();
    });
  }

  /** Register the frame and connection handlers for the current server. */
  private setupHandlers(): void {
    ipc.server.on('data', (data: any) => {
      this.incoming += data.toString();

      let delimiterIndex = this.incoming.indexOf(delimiter);
      while (delimiterIndex !== -1) {
        const raw = this.incoming.slice(0, delimiterIndex);
        this.incoming = this.incoming.slice(delimiterIndex + delimiter.length);

        if (raw.trim()) {
          try {
            const message = JSON.parse(raw);
            this.messages.push(message);
            this.emit('message', message);
          } catch {
            // The bridge sends well-formed frames in these tests.
          }
        }

        delimiterIndex = this.incoming.indexOf(delimiter);
      }
    });

    ipc.server.on('connect', (socket: any) => {
      this.sockets.add(socket);
      this.connections += 1;
      this.emit('client_connected', socket);
    });

    ipc.server.on('socket.disconnected', (socket: any) => {
      this.sockets.delete(socket);
    });
  }

  /** Stop listening and drop any connected bridge. */
  public stop(): Promise<void> {
    if (!this.running) return Promise.resolve();

    this.dropSockets();
    this.incoming = '';
    ipc.server.stop();
    this.running = false;
    return Promise.resolve();
  }

  /** Close every client socket while leaving the pipe listening. */
  public dropClient(): void {
    this.dropSockets();
  }

  /** Close the sockets the peer is currently serving. */
  private dropSockets(): void {
    for (const socket of this.sockets) {
      try {
        if (typeof socket.end === 'function') socket.end();
        if (typeof socket.destroy === 'function') socket.destroy();
      } catch {
        // The socket may already be gone.
      }
    }
    this.sockets.clear();
  }

  /** Write one raw string to the connected bridge. */
  public sendRaw(raw: string): void {
    try {
      ipc.server.broadcast(raw);
    } catch {
      // No client is connected.
    }
  }

  /** Write raw bytes to the connected bridge, so a test can split inside a character. */
  public sendBytes(bytes: Buffer): void {
    for (const socket of this.sockets) {
      try {
        if (typeof socket.write === 'function') socket.write(bytes);
      } catch {
        // The socket may already be gone.
      }
    }
  }

  /** Write complete frames joined by the pipe delimiter in one call. */
  public sendFrames(...frames: string[]): void {
    this.sendRaw(frames.join(delimiter) + delimiter);
  }

  /** Wait for a recorded message that matches the predicate. */
  public waitForMessage(
    predicate: (message: any) => boolean,
    timeoutMs: number = 3000
  ): Promise<any> {
    for (const message of this.messages) {
      if (predicate(message)) return Promise.resolve(message);
    }

    return new Promise((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        this.off('message', handler);
        reject(new Error('Timed out waiting for a message from the bridge'));
      }, timeoutMs);

      const handler = (message: any) => {
        if (!predicate(message)) return;
        clearTimeout(timer);
        this.off('message', handler);
        resolve(message);
      };

      this.on('message', handler);
    });
  }

  /** Forget every message recorded so far. */
  public clearMessages(): void {
    this.messages.length = 0;
  }

  /** How many bridge connections the peer has accepted. */
  public get connectionCount(): number {
    return this.connections;
  }
}

/** Start one isolated peer for a connection test file. */
export async function startConnectionPeer(prefix: string): Promise<ConnectionPeerContext> {
  const originalPipeId = config.gamepipe.id;
  const pipeId = `${prefix}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  await bridgeService.shutdown();
  pauseManager.finalize();

  if (USE_MOCK && globalMockDLL?.getStatus().running) {
    await globalMockDLL.stop();
  }

  config.gamepipe.id = pipeId;
  const peer = new ConnectionPeer(pipeId);
  await peer.start();

  return { peer, originalPipeId };
}

/** Stop the peer and put the shared test pipe back. */
export async function stopConnectionPeer(context: ConnectionPeerContext): Promise<void> {
  await bridgeService.shutdown();
  pauseManager.finalize();
  await context.peer.stop();
  config.gamepipe.id = context.originalPipeId;

  if (USE_MOCK && globalMockDLL && !globalMockDLL.getStatus().running) {
    await globalMockDLL.start();
  }
}
