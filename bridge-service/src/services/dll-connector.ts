/**
 * DLL Connector Service
 *
 * @module bridge-service/services/dll-connector
 *
 * @description
 * Manages the IPC connection to the Community Patch DLL using node-ipc: a Windows named
 * pipe by default, or loopback TCP when `gamepipe.tcpPort` is set (for a game under Wine).
 * Handles message batching, automatic reconnection, and request/response tracking.
 *
 * Communication protocol:
 * - Messages are JSON-encoded and delimited with "!@#$%^!"
 * - Supports batch sending to reduce IPC overhead
 * - Implements exponential backoff for reconnection (capped at 5 seconds)
 * - Tracks pending requests with timeout handling
 * - Over TCP, pairs by instance name (connection_hello / connection_ready) before any traffic
 *
 * @see {@link https://github.com/yourusername/vox-deorum/blob/main/protocol.md Protocol Documentation}
 */

import ipc from 'node-ipc';
import { EventEmitter } from 'events';
import { StringDecoder } from 'node:string_decoder';
import { v4 as uuidv4 } from 'uuid';
import guardTimeout from 'guard-timeout';
import { createLogger } from '../utils/logger.js';
import { config } from '../utils/config.js';
import { IPCMessage } from '../types/event.js';
import { APIResponse, ErrorCode, respondError, respondSuccess } from '../types/api.js';

const logger = createLogger('DLLConnector');

/** Frame delimiter shared by both transports. */
const delimiter = '!@#$%^!';
/** Loopback address the game listens on in TCP mode. */
export const tcpHost = '127.0.0.1';
/** How long a TCP attempt waits for the game's connection_ready. */
export const pairingTimeoutMs = 5000;

/**
 * One TCP connection attempt. Callbacks from an earlier attempt's socket compare
 * against the current attempt and are ignored once it has finished.
 */
interface TcpAttempt {
  port: number;
  instance: string;
  paired: boolean;
  finished: boolean;
  timer?: NodeJS.Timeout;
  resolve: (connected: boolean) => void;
}

/**
 * Pending request tracking interface
 *
 * @interface PendingRequest
 * @template T - Type of the expected response data
 *
 * @remarks
 * This request never rejects. Both successful and error responses are delivered
 * through settle as APIResponse values (errors are failed APIResponse objects,
 * never thrown or promise-rejected), so a single settle callback covers every path.
 */
interface PendingRequest<T = any> {
  settle: (response: APIResponse<T>) => void;
  timeout: NodeJS.Timeout;
}

/**
 * DLL Connector class for managing IPC communication
 *
 * @class DLLConnector
 * @extends EventEmitter
 *
 * @description
 * Manages bidirectional communication with the Community Patch DLL through Windows Named Pipes.
 * Implements automatic reconnection, message batching, and request timeout handling.
 *
 * @fires DLLConnector#connected - Emitted when connection to DLL is established
 * @fires DLLConnector#disconnected - Emitted when connection to DLL is lost
 * @fires DLLConnector#game_event - Emitted when game event received from DLL
 * @fires DLLConnector#lua_register - Emitted when Lua function is registered
 * @fires DLLConnector#lua_unregister - Emitted when Lua function is unregistered
 * @fires DLLConnector#lua_clear - Emitted when Lua registry is cleared
 * @fires DLLConnector#external_call - Emitted when external function is called from Lua
 * @fires DLLConnector#ipc_send - Emitted for testing purposes when message is sent
 *
 * @example
 * ```typescript
 * import { dllConnector } from './services/dll-connector.js';
 *
 * // Connect to DLL
 * await dllConnector.connect();
 *
 * // Send a message
 * const response = await dllConnector.send({
 *   type: 'lua_call',
 *   function: 'Game.GetGameTurn',
 *   args: {}
 * });
 *
 * // Listen for game events
 * dllConnector.on('game_event', (event) => {
 *   console.log('Game event:', event.event);
 * });
 * ```
 */
export class DLLConnector extends EventEmitter {
  private connected: boolean = false;
  private shuttingDown: boolean = false;
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private reconnectAttempts: number = 0;
  private reconnectTimer?: NodeJS.Timeout;
  private messageBuffer: string = ''; // Buffer for incomplete messages
  private decoder = new StringDecoder('utf8'); // Keeps a multibyte character split across chunks
  private tcpAttempt?: TcpAttempt; // Current TCP attempt, if the TCP transport is in use

  constructor() {
    super();
    this.setupIPC();
  }

  /**
   * Configure IPC settings
   */
  private setupIPC(): void {
    ipc.config.id = 'bridge-service';
    ipc.config.maxRetries = false; // Infinite retries
    ipc.config.silent = true; // We'll handle our own logging
    ipc.config.rawBuffer = true;
    ipc.config.encoding = 'utf8';
  }

  /**
   * Connect to the DLL via IPC, over the named pipe or loopback TCP depending on config.
   * Resolves true once connected (paired, on TCP) and false when this attempt failed;
   * a failed attempt has already scheduled the next retry.
   */
  public async connect(): Promise<boolean> {
    this.shuttingDown = false;
    if (this.connected) {
      logger.info('Already connected to DLL');
      return Promise.resolve(true);
    }
    if (config.gamepipe.tcpPort !== undefined) return this.connectTcp(config.gamepipe.tcpPort);
    return new Promise((resolve) => {
      logger.info(`Connecting to DLL over named pipe with ID: ${config.gamepipe.id}`);

      ipc.connectTo(config.gamepipe.id, () => {
        ipc.of[config.gamepipe.id].on('connect', () => {
          this.connected = true;
          this.reconnectAttempts = 0;
          logger.info('Connected to DLL successfully');
          this.emit('connected');
          
          // Wait for 100ms for Windows Named Pipe to work
          setTimeout(() => {
            resolve(true);
          }, 100);
        }).on('disconnect', () => {
          if (this.shuttingDown) {
            logger.warn('Disconnected from DLL, shutting down...');
          } else {
            if (this.connected)
              logger.warn('Disconnected from DLL, reconnecting...');
            this.handleDisconnection();
          }
          this.emit('disconnected');
        }).on('error', (error: Error) => {
          if (!this.connected) {
            // For initial connection failures, also start reconnection attempts
            logger.warn(`Could not connect to DLL: ${error.message}, waiting for the game and mod to load...`);
            this.handleDisconnection();
            resolve(false);
          } else {
            logger.error('IPC error:', error);
          }
        }).on('data', (data: Buffer) => {
          this.receive(data);
        });
      });
    });
  }

  /**
   * Dial the game on loopback TCP and pair by instance name before reporting connected.
   * Every failure before connection_ready (error, close, refusal, wrong reply, timeout)
   * goes through one completion path that settles this attempt false and schedules one retry.
   */
  private connectTcp(port: number): Promise<boolean> {
    const id = config.gamepipe.id;
    this.resetMessageState();

    return new Promise((resolve) => {
      const attempt: TcpAttempt = { port, instance: id, paired: false, finished: false, resolve };
      this.tcpAttempt = attempt;
      logger.info(`Connecting to DLL over TCP at ${tcpHost}:${port}, instance "${id}"`);

      ipc.connectToNet(id, tcpHost, port, () => {
        const client = ipc.of[id];
        client.on('connect', () => {
          if (!this.isCurrent(attempt) || attempt.paired) return;
          attempt.timer = setTimeout(() => {
            this.failTcpAttempt(attempt, `No Vox Deorum game answered on ${tcpHost}:${port} within ${pairingTimeoutMs / 1000} s (expected instance "${id}")`);
          }, pairingTimeoutMs);
          try {
            client.emit(JSON.stringify({ type: 'connection_hello', instance: id }) + delimiter);
          } catch (error) {
            this.failTcpAttempt(attempt, `Could not send connection_hello on ${tcpHost}:${port}: ${String(error)}`);
          }
        }).on('data', (data: Buffer) => {
          if (!this.isCurrent(attempt)) return;
          this.receive(data, attempt);
        }).on('error', (error: Error) => {
          if (!this.isCurrent(attempt)) return;
          if (!attempt.paired) {
            this.failTcpAttempt(attempt, `Could not connect to DLL at ${tcpHost}:${port}: ${error.message}, waiting for the game and mod to load...`);
          } else {
            logger.error('IPC error:', error);
          }
        }).on('disconnect', () => {
          if (!this.isCurrent(attempt)) return;
          if (!attempt.paired) {
            this.failTcpAttempt(attempt, `Connection to ${tcpHost}:${port} closed before the game confirmed instance "${id}"`);
            return;
          }
          attempt.finished = true;
          if (this.shuttingDown) {
            logger.warn('Disconnected from DLL, shutting down...');
          } else {
            logger.warn('Disconnected from DLL, reconnecting...');
            this.handleDisconnection();
          }
          this.emit('disconnected');
        });
      });
    });
  }

  /** Whether a TCP callback still belongs to the live attempt. */
  private isCurrent(attempt: TcpAttempt): boolean {
    return this.tcpAttempt === attempt && !attempt.finished;
  }

  /**
   * End an unpaired TCP attempt: log once, close its socket, drop partial data,
   * settle connect() false and schedule exactly one retry unless shutting down.
   */
  private failTcpAttempt(attempt: TcpAttempt, reason: string): void {
    if (!this.isCurrent(attempt)) return;
    attempt.finished = true;
    clearTimeout(attempt.timer);
    if (!this.shuttingDown) logger.warn(reason);
    ipc.disconnect(attempt.instance);
    this.handleDisconnection();
    this.emit('disconnected');
    attempt.resolve(false);
  }

  /**
   * Check the game's first reply on a TCP attempt. Only connection_ready carrying exactly
   * our instance name pairs; anything else fails the attempt.
   */
  private handlePairingReply(message: string, attempt: TcpAttempt): void {
    let reply: Record<string, unknown> | undefined;
    try {
      reply = JSON.parse(message.trim());
    } catch {
      reply = undefined;
    }
    const where = `${tcpHost}:${attempt.port}`;
    if (reply?.type === 'connection_ready' && reply.instance === attempt.instance) {
      clearTimeout(attempt.timer);
      attempt.paired = true;
      this.connected = true;
      this.reconnectAttempts = 0;
      logger.info(`Connected to DLL at ${where} as instance "${attempt.instance}"`);
      this.emit('connected');
      attempt.resolve(true);
      return;
    }
    if (reply?.type === 'connection_refused') {
      this.failTcpAttempt(attempt, `Game at ${where} refused instance "${attempt.instance}": ${String(reply.reason ?? 'no reason')} (game instance "${String(reply.instance ?? 'unknown')}")`);
    } else if (reply?.type === 'connection_ready') {
      this.failTcpAttempt(attempt, `Game at ${where} is instance "${String(reply.instance)}", expected "${attempt.instance}"`);
    } else {
      this.failTcpAttempt(attempt, `Unexpected first message from ${where} while pairing instance "${attempt.instance}": ${message.slice(0, 200)}`);
    }
  }

  /**
   * Append received bytes and handle every complete frame. While a TCP attempt is
   * still pairing, the first frame is the pairing reply; frames after it in the same
   * read go through the normal handler.
   */
  private receive(data: Buffer, attempt?: TcpAttempt): void {
    // Add incoming data to the buffer, decoding only whole characters
    this.messageBuffer += this.decoder.write(data);

    // Process all complete messages (those ending with delimiter)
    let delimiterIndex = this.messageBuffer.indexOf(delimiter);
    while (delimiterIndex !== -1) {
      // Extract the complete message (without delimiter) and remove it from the buffer
      const message = this.messageBuffer.substring(0, delimiterIndex);
      this.messageBuffer = this.messageBuffer.substring(delimiterIndex + delimiter.length);

      if (message.trim()) {
        logger.debug('Received message: ' + message);
        if (attempt && !attempt.paired) {
          this.handlePairingReply(message, attempt);
          // A failed pairing has dropped the buffer and closed the socket
          if (!this.isCurrent(attempt)) return;
        } else {
          this.handleMessage(message);
        }
      }

      delimiterIndex = this.messageBuffer.indexOf(delimiter);
    }

    // Any remaining data in the buffer is an incomplete message
    // It will be processed when the rest arrives
    if (this.messageBuffer.length > 0) {
      logger.debug(`Buffering incomplete message (${this.messageBuffer.length} bytes)`);
    }
  }

  /**
   * Handle incoming messages
   */
  private handleMessage(message: string): void {
    try {
      // Parse message if it's a string
      let data: IPCMessage & Record<string, unknown>;
      try {
        // Sanitize control characters that may not be properly escaped by the DLL
        // This escapes all control chars (0x00-0x1F) as Unicode escape sequences
        // TODO: Fix the DLL
        // eslint-disable-next-line no-control-regex -- matching control characters is the point here
        const sanitized = message.trim().replace(/[\x00-\x1f]/g, (char) => {
          return '\\u' + ('0000' + char.charCodeAt(0).toString(16)).slice(-4);
        });
        if (sanitized === "") return;
        data = JSON.parse(sanitized);
      } catch (parseError) {
        logger.error('Failed to parse JSON message from DLL:' + parseError, message);
        return;
      }
      // Route based on message type
      switch (data.type) {
        case 'lua_response':
          this.handleResponse(data as unknown as APIResponse & { id: string });
          break;
        default:
          this.emit(data.type, data);
      }
    } catch (error) {
      logger.error('Failed to handle message:', error);
    }
  }

  /**
   * Handle response messages
   */
  private handleResponse(data: APIResponse & { id: string }): void {
    const request = this.pendingRequests.get(data.id);
    if (request) {
      clearTimeout(request.timeout);
      this.pendingRequests.delete(data.id);

      request.settle(data);
    } else {
      logger.warn('Received response for unknown request: ' + data.id);
    }
  }

  /**
   * Drop any buffered text and partial character so a new connection starts clean.
   */
  private resetMessageState(): void {
    this.messageBuffer = '';
    this.decoder = new StringDecoder('utf8');
  }

  /**
   * Handle disconnection and attempt reconnection
   */
  private handleDisconnection(): void {
    this.connected = false;

    // Clear the message buffer on disconnection
    this.resetMessageState();

    // Reject all pending requests immediately when the DLL goes away.
    // Note: disconnect() also clears pending requests before triggering this handler,
    // so this loop is a no-op during graceful shutdown but handles unexpected disconnects.
    for (const [, request] of this.pendingRequests) {
      clearTimeout(request.timeout);
      request.settle(respondError(
        ErrorCode.DLL_DISCONNECTED,
        'Lost connection to DLL while waiting for a response'
      ));
    }
    this.pendingRequests.clear();

    if (this.shuttingDown) return;
    // Prevent parallel reconnection attempts
    if (this.reconnectTimer) return;

    // Attempt reconnection (infinite retries)
    this.reconnectAttempts++;
    const delay = Math.min(200 * Math.pow(1.5, this.reconnectAttempts), 5000); // Cap exponential backoff at 5000ms
    
    logger.debug(`Attempting reconnection ${this.reconnectAttempts} in ${delay}ms`);
    
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined; // Clear the timer reference before attempting
      if (this.shuttingDown) return; // Don't reconnect if shutting down
      this.connect().catch((error) => {
        logger.error('Reconnection failed:', error);
      });
    }, delay);
  }

  /**
   * Send multiple messages to the DLL in batch
   *
   * @description
   * Sends multiple IPC messages to the DLL in a single batch operation.
   * This reduces IPC overhead compared to sending messages individually.
   * All messages are sent together using the "!@#$%^!" delimiter.
   *
   * @template T - Type of expected response data
   * @param messages - Array of IPC messages to send
   * @param timeout - Timeout in milliseconds for each message (default: 600000ms)
   * @returns Promise resolving to array of API responses, one per message
   *
   * @example
   * ```typescript
   * const messages = [
   *   { type: 'lua_call', function: 'Game.GetGameTurn', args: {} },
   *   { type: 'lua_call', function: 'Game.GetCurrentEra', args: {} }
   * ];
   * const responses = await dllConnector.sendBatch(messages);
   * console.log('Turn:', responses[0].result);
   * console.log('Era:', responses[1].result);
   * ```
   */
  public async sendBatch<T>(messages: IPCMessage[], timeout: number = 600000): Promise<APIResponse<T>[]> {
    if (!this.connected) {
      logger.warn('Cannot send messages, DLL is disconnected');
      return messages.map(() => respondError(ErrorCode.DLL_DISCONNECTED));
    }

    // Add IDs if not present and prepare batch data
    const messagesWithIds = messages.map(message => ({
      ...message,
      id: String(message.id || uuidv4())
    }));

    // Create promises for all messages
    const promises = messagesWithIds.map(messageWithId => {
      return new Promise<APIResponse<T>>((resolve) => {
        const request: PendingRequest<T> = {
          settle: resolve,
          timeout: guardTimeout(() => {
            if (this.pendingRequests.delete(messageWithId.id)) {
              logger.error('Message timeout: ' + messageWithId.id);
              resolve(respondError(ErrorCode.CALL_TIMEOUT));
            }
          }, timeout)
        };

        this.pendingRequests.set(messageWithId.id, request);
      });
    });

    // Send all messages as a batch
    try {
      const batchData = messagesWithIds.map(msg => JSON.stringify(msg)).join(delimiter);
      ipc.of[config.gamepipe.id].emit(batchData + delimiter);
      logger.debug(`Sent batch of ${messagesWithIds.length} messages to DLL`);
      // Emit event for testing
      messagesWithIds.forEach(msg => this.emit('ipc_send', msg));
    } catch (error) {
      // Clear all pending requests and return error for all
      messagesWithIds.forEach(msg => {
        const request = this.pendingRequests.get(msg.id);
        if (request) {
          clearTimeout(request.timeout);
          this.pendingRequests.delete(msg.id);
        }
      });
      return messages.map(() => respondError(ErrorCode.NETWORK_ERROR));
    }

    return Promise.all(promises);
  }

  /**
   * Send a single message to the DLL
   *
   * @description
   * Sends a single IPC message to the DLL and waits for a response.
   * This is a convenience wrapper around sendBatch for single messages.
   *
   * @template T - Type of expected response data
   * @param message - IPC message to send
   * @param timeout - Timeout in milliseconds (default: 600000ms)
   * @returns Promise resolving to API response
   *
   * @example
   * ```typescript
   * const response = await dllConnector.send({
   *   type: 'lua_call',
   *   function: 'Game.GetGameTurn',
   *   args: {}
   * });
   * if (response.success) {
   *   console.log('Current turn:', response.result);
   * }
   * ```
   */
  public async send<T>(message: IPCMessage, timeout: number = 600000): Promise<APIResponse<T>> {
    const results = await this.sendBatch<T>([message], timeout);
    return results[0];
  }

  /**
   * Send a message without waiting for response
   */
  public sendNoWait(message: IPCMessage): APIResponse<any> {
    if (!this.connected) {
      logger.warn('Cannot send message, DLL is disconnected');
      return respondError(ErrorCode.DLL_DISCONNECTED);
    }

    try {
      ipc.of[config.gamepipe.id].emit(JSON.stringify(message) + delimiter);
      logger.debug('Sent no-wait message to DLL:', message);
      // Emit event for testing
      this.emit('ipc_send', message);
      return respondSuccess();
    } catch (error) {
      logger.error('Failed to send no-wait message:', error);
      return respondError(ErrorCode.NETWORK_ERROR);
    }
  }

  /**
   * Check if connected to DLL
   */
  public isConnected(): boolean {
    return this.connected;
  }

  /**
   * Disconnect from the DLL
   */
  public async disconnect(): Promise<void> {
    logger.info('Disconnecting from DLL');
    const wasConnected = this.connected;
    this.shuttingDown = true;
    this.connected = false;
    this.resetMessageState();

    // Clear pending requests
    for (const [, request] of this.pendingRequests) {
      clearTimeout(request.timeout);
      request.settle(respondError(
        ErrorCode.DLL_DISCONNECTED,
        'The service was shutting down'
      ));
    }
    this.pendingRequests.clear();

    // Avoid reconnection attempts during shutdown
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }

    // Settle a TCP attempt that is still pairing so its connect() caller is not left waiting
    const attempt = this.tcpAttempt;
    if (attempt && !attempt.paired && !attempt.finished) {
      attempt.finished = true;
      clearTimeout(attempt.timer);
      attempt.resolve(false);
    }

    if (!ipc.of[config.gamepipe.id]) {
      logger.info('Already disconnected from DLL');
      return;
    }

    if (!wasConnected) {
      ipc.disconnect(config.gamepipe.id);
      logger.info('Cleaned up disconnected DLL IPC client');
      return;
    }

    // Create a promise that resolves when disconnected event is emitted
    const disconnectedPromise = new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        // If disconnected event doesn't fire within 2 seconds, resolve anyway
        logger.warn('Disconnect timeout - resolving without event');
        resolve();
      }, 2000);

      this.once('disconnected', () => {
        clearTimeout(timeout);
        setTimeout(() => {
          resolve();
        }, 200);
      });
    });

    // Disconnect IPC
    if (ipc.of[config.gamepipe.id]) {
      ipc.disconnect(config.gamepipe.id);
    }

    // Wait for disconnected event or timeout
    await disconnectedPromise;
    logger.info('Disconnected from DLL successfully');
  }

  /**
   * Get connection statistics
   */
  public getStats(): {
    connected: boolean;
    pendingRequests: number;
    reconnectAttempts: number;
  } {
    return {
      connected: this.connected,
      pendingRequests: this.pendingRequests.size,
      reconnectAttempts: this.reconnectAttempts
    };
  }
}

// Export singleton instance
export const dllConnector = new DLLConnector();
export default dllConnector;
