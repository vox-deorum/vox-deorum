/**
 * Fake game DLL on loopback TCP, built on Node `net` so a test can run several
 * games on several ports in one process. It follows the game's side of the
 * pairing contract and serves one bridge at a time.
 */

import net from 'node:net';
import { EventEmitter } from 'node:events';

const delimiter = '!@#$%^!';

/**
 * How the peer answers a new connection:
 * - `pair`: check the hello like the real game (ready on a match, refused and closed otherwise)
 * - `silent`: accept and never answer
 * - `close`: close every connection at once
 * - `garbage`: answer the hello with a message that is not a pairing reply
 */
export type TcpPeerMode = 'pair' | 'silent' | 'close' | 'garbage';

/** Fake game listening on 127.0.0.1 that records the frames the bridge sends. */
export class TcpDllPeer extends EventEmitter {
  private server?: net.Server;
  private client?: net.Socket;
  private paired = false;
  private incoming = '';
  /** Frames received after pairing, which is the only traffic a real game would act on. */
  readonly messages: any[] = [];
  /** Every hello received, paired or not. */
  readonly hellos: any[] = [];
  /** Frames received on connections that never paired. */
  readonly unpairedFrames: any[] = [];
  /** Connections accepted, including refused and extra ones. */
  connections = 0;
  mode: TcpPeerMode = 'pair';
  pauseMutex?: string;
  port = 0;
  /**
   * Bytes sent with every reply that ends an unpaired connection, in the same write: after
   * a refusal or a garbage reply, before a `close`, or after the hello in `silent` mode.
   * Lets a test leave partial frames or partial characters on a failed attempt.
   */
  failureTail: string | Buffer = '';

  constructor(public instance: string) {
    super();
  }

  /** Listen on 127.0.0.1, on the given port or a free one. */
  async start(port: number = this.port): Promise<number> {
    const server = net.createServer((socket) => this.accept(socket));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
    this.port = (server.address() as net.AddressInfo).port;
    return this.port;
  }

  /** Stop listening and drop the current bridge. */
  async stop(): Promise<void> {
    this.dropClient();
    const server = this.server;
    this.server = undefined;
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Close the current bridge connection but keep listening, optionally sending a last chunk first. */
  dropClient(tail?: string | Buffer): void {
    if (tail !== undefined) this.client?.end(tail);
    else this.client?.destroy();
    this.client = undefined;
    this.paired = false;
    this.incoming = '';
  }

  /** Whether a bridge is paired right now. */
  get isPaired(): boolean {
    return this.paired && !!this.client && !this.client.destroyed;
  }

  /** Handle a new connection according to the mode and the one-client rule. */
  private accept(socket: net.Socket): void {
    this.connections += 1;
    socket.on('error', () => undefined);
    this.emit('connection', socket);

    if (this.client && !this.client.destroyed) {
      socket.destroy();
      return;
    }
    if (this.mode === 'close') {
      if (this.failureTail.length > 0) {
        // Read and discard the hello so the bridge's close is seen and the socket finishes
        socket.resume();
        socket.end(this.failureTail);
      } else {
        socket.destroy();
      }
      return;
    }

    this.client = socket;
    this.paired = false;
    this.incoming = '';
    socket.setNoDelay(true);
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      if (this.client !== socket) return;
      this.incoming += chunk;
      let index = this.incoming.indexOf(delimiter);
      while (index !== -1 && this.client === socket) {
        const raw = this.incoming.slice(0, index);
        this.incoming = this.incoming.slice(index + delimiter.length);
        if (raw.trim()) this.handleFrame(socket, JSON.parse(raw));
        index = this.incoming.indexOf(delimiter);
      }
    });
    socket.on('close', () => {
      if (this.client !== socket) return;
      this.client = undefined;
      this.paired = false;
      this.incoming = '';
      this.emit('client_closed');
    });
  }

  /** Apply the pairing rules to the first frame and record the rest. */
  private handleFrame(socket: net.Socket, message: any): void {
    if (this.paired) {
      this.messages.push(message);
      this.emit('message', message);
      return;
    }
    if (message?.type !== 'connection_hello') {
      this.unpairedFrames.push(message);
      return;
    }

    this.hellos.push(message);
    if (this.mode === 'silent') {
      if (this.failureTail.length > 0) socket.write(this.failureTail);
      return;
    }
    if (this.mode === 'garbage') {
      socket.write(this.withTail(JSON.stringify({ type: 'game_event', event: 'NotAPairingReply' }) + delimiter));
      return;
    }
    if (message.instance !== this.instance) {
      socket.end(this.withTail(JSON.stringify({
        type: 'connection_refused',
        reason: 'instance mismatch',
        instance: this.instance
      }) + delimiter));
      this.emit('refused', message);
      return;
    }
    this.paired = true;
    socket.write(JSON.stringify({ type: 'connection_ready', instance: this.instance, pauseMutex: this.pauseMutex }) + delimiter);
    this.emit('paired', socket);
  }

  /** A reply followed by failureTail, as one buffer so both go out in one write. */
  private withTail(reply: string): Buffer {
    return Buffer.concat([Buffer.from(reply, 'utf8'), Buffer.from(this.failureTail)]);
  }

  /** Write raw text or bytes to the paired bridge. */
  sendRaw(data: string | Buffer): void {
    this.client?.write(data);
  }

  /** Write complete frames joined by the delimiter in one write. */
  sendFrames(...frames: object[]): void {
    this.sendRaw(frames.map((frame) => JSON.stringify(frame)).join(delimiter) + delimiter);
  }

  /** Answer a lua_call or external_register frame the bridge sent. */
  reply(request: any, result: unknown = null): void {
    this.sendFrames({ type: 'lua_response', id: request.id, success: true, result });
  }

  /** Wait for a recorded post-pairing frame that matches the predicate. */
  waitForMessage(predicate: (message: any) => boolean, timeoutMs: number = 3000): Promise<any> {
    const found = this.messages.find(predicate);
    if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.off('message', handler);
        reject(new Error(`Timed out waiting for a message on port ${this.port}`));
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
}
