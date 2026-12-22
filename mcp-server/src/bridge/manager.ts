/**
 * BridgeManager handles all communication with the Bridge Service
 * Provides stateless APIs for HTTP REST and SSE interactions
 */

import { EventEmitter } from 'events';
import { EventSource } from 'eventsource'
import * as net from 'node:net';
import { createLogger } from '../utils/logger.js';
import { config } from '../utils/config.js';
import { LuaFunction } from './lua-function.js';
import { HttpClient, HttpError } from './http-client.js';
import { eventPipeDelimiter, eventPipePath, LuaResponseSchema, type LuaTarget } from './protocol.js';
import { FrameReader } from './frame-reader.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { fetch } from 'undici';
import type * as z from 'zod';

const logger = createLogger('BridgeManager');

/**
 * Response from Bridge Service Lua calls, derived from the shared protocol schema.
 */
export type LuaResponse = z.infer<typeof LuaResponseSchema>;

/**
 * Health check response from Bridge Service
 */
export interface HealthResponse {
  success: boolean;
  dll_connected: boolean;
  uptime: number;
  version: string;
}

/**
 * SSE event from Bridge Service
 */
export interface GameEvent {
  id?: number;
  type: string;
  payload: Record<string, unknown>;
  timestamp: string;
  extraPayload?: Record<string, unknown>;
  visibility?: number[];
  snapshot?: unknown;
  snapshotError?: { code: 'CAPTURE_FAILED' | 'SNAPSHOT_TOO_LARGE'; message: string };
}

/**
 * Queued Lua function call request. These promises are only ever resolved
 * (never rejected): callers always receive a LuaResponse, with failures carried
 * as `{ success: false, error }`. Shutdown settles them the same way.
 */
interface QueuedLuaCall {
  functionName: string;
  args: any[];
  resolve: (value: LuaResponse) => void;
}

/**
 * Manager for Bridge Service communication
 */
export class BridgeManager extends EventEmitter {
  private baseUrl: string;
  private luaFunctions: Map<string, LuaFunction>;
  private sseConnection: EventSource | null = null;
  private eventPipeSocket: net.Socket | null = null;
  private eventPipeConnected: boolean = false;
  private connectionRetryTimeout: NodeJS.Timeout | null = null;
  private isDllConnected: boolean = false;
  /** Orders health requests and received DLL status events, so a late health reply cannot undo an event. */
  private dllStatusRevision = 0;
  private httpClient: HttpClient;
  private shuttingDown = false;
  private suspended = false;

  /** Retire requests and subscriptions together, even when the replacement reused the port. */
  rebind(port: number | null): void {
    if (this.shuttingDown) return;
    this.disconnectStreams();
    this.suspended = !port;
    this.dropAllPendingCalls('Bridge restarted');
    void this.httpClient.shutdown().catch(error => logger.warn('Closing old Bridge client', error));
    // A new feed may have missed dll_status. Have knowledge refresh health on connect.
    this.isDllConnected = false;
    this.emit('disconnected');
    this.dllStatusRevision++;
    this.resetFunctions();
    if (!port) return;
    this.baseUrl = 'http://127.0.0.1:' + port;
    this.httpClient = new HttpClient(this.baseUrl);
    this.connectEventPipe();
  }

  /**
   * Create a new BridgeManager instance
   */
  constructor(baseUrl?: string) {
    super();
    this.baseUrl = baseUrl || config.bridge?.url || 'http://127.0.0.1:5000';
    this.luaFunctions = new Map();
    this.httpClient = new HttpClient(this.baseUrl);
    logger.info(`BridgeManager initialized with URL: ${this.baseUrl}`);
    // Start the queue processor loop
    this.startQueueProcessorLoop();
  }

  /**
   * Check if the Bridge Service is healthy and connected
   */
  public async checkHealth(): Promise<HealthResponse> {
    const revision = ++this.dllStatusRevision;
    try {
      const response = await this.httpClient.get<{ result: HealthResponse }>('/health');
      const data = response.result;
      if (revision === this.dllStatusRevision) this.isDllConnected = data.dll_connected;
      return data;
    } catch (error: unknown) {
      logger.error('Health check failed:', error);
      if (revision === this.dllStatusRevision) this.isDllConnected = false;
      throw error;
    }
  }

  /**
   * Execute raw Lua script through Bridge Service
   *
   * @param script - Lua source to run
   * @param target - Lua context to run it in; omit for the gameplay default
   */
  public async executeLuaScript(script: string, target?: LuaTarget): Promise<LuaResponse> {
    try {
      const body = target === undefined ? { script } : { script, target };
      const data = await this.httpClient.post<LuaResponse>('/lua/execute', body, { fast: true });

      if (!data.success) {
        logger.error('Lua script execution failed: ' + (JSON.stringify(data)), data.error);
      }

      return data;
    } catch (error: unknown) {
      logger.error('Failed to execute Lua script:', error);
      return {
        success: false,
        error: {
          code: error instanceof HttpError ? error.code : 'NETWORK_ERROR',
          message: error instanceof Error ? error.message : 'Failed to communicate with Bridge Service',
        },
      };
    }
  }

  /**
   * Call a registered Lua function through Bridge Service (queued)
   */
  public async callLuaFunction(functionName: string, args: any[]): Promise<LuaResponse> {
    // Immediately reject if DLL is not connected
    if (!this.isDllConnected) {
      return {
        success: false,
        error: {
          code: 'DLL_DISCONNECTED',
          message: 'DLL is not connected'
        }
      };
    }

    return new Promise((resolve) => {
      this.luaCallQueue.push({
        functionName,
        args,
        resolve
      });
    });
  }

  private luaCallQueue: QueuedLuaCall[] = [];
  private queueProcessorRunning: boolean = false;
  private queueOverflowing: boolean = false;
  /**
   * Start the async queue processor loop
   */
  private async startQueueProcessorLoop(): Promise<void> {
    if (this.queueProcessorRunning) return;
    this.queueProcessorRunning = true;

    // In case we crashed recently
    await this.resumeGame();
    while (this.queueProcessorRunning) {
      if (!this.isDllConnected) {
        // Drop all pending calls when DLL disconnects
        this.dropAllPendingCalls('DLL disconnected');
        // Wait before checking again
        await sleep(200);
        continue;
      }
      // Process a batch
      if (this.luaCallQueue.length > 0) {
        await this.processBatch();
      } else {
        await sleep(20);
      }
    }
    logger.info(`The queue processor has completed.`);
  }

  /**
   * Process a single batch of queued calls
   */
  private async processBatch(): Promise<void> {
    // Extract a batch from the queue
    const batch = this.luaCallQueue.splice(0, Math.min(50, this.luaCallQueue.length));

    try {
      if (this.luaCallQueue.length >= 25) {
        logger.warn(`Batch executing ${batch.length} Lua calls, ${this.luaCallQueue.length} remaining. Pausing for now`);
        if (!this.queueOverflowing) {
          await this.pauseGame();
          this.queueOverflowing = true;
        }
      } else {
        if (this.queueOverflowing) {
          await this.resumeGame();
          this.queueOverflowing = false;
        }
        logger.info(`Batch executing ${batch.length} Lua calls, ${this.luaCallQueue.length} remaining...`);
      }

      // Send the request
      const response = await this.httpClient.post<{ success: boolean; result?: { results: LuaResponse[] }; error?: { message: string } }>('/lua/batch', batch.map(call => ({
        function: call.functionName,
        args: call.args
      })));

      if (response.success && response.result?.results) {
        const results = response.result.results;

        // Match results to original calls
        batch.forEach((call, index) => {
          if (index < results.length) {
            call.resolve(results[index]);
          } else {
            // Shouldn't happen, but handle missing result
            call.resolve({
              success: false,
              error: {
                code: 'BATCH_ERROR',
                message: 'Missing result from batch call'
              }
            });
          }
        });
      } else {
        // Batch failed entirely
        batch.forEach(call => {
          call.resolve({
            success: false,
            error: {
              code: 'BATCH_ERROR',
              message: response.error?.message || 'Batch execution failed'
            }
          });
        });
      }
    } catch (error: unknown) {
      logger.error('Failed to execute batch Lua calls:', error);

      // Resolve all calls with error
      batch.forEach(call => {
        call.resolve({
          success: false,
          error: {
            code: error instanceof HttpError ? error.code : 'NETWORK_ERROR',
            message: error instanceof Error ? error.message : 'Failed to communicate with Bridge Service',
          },
        });
      });
    }
  }

  /**
   * Drop all pending calls with an error
   */
  private dropAllPendingCalls(reason: string): void {
    if (this.luaCallQueue.length === 0) return;

    logger.warn(`Dropping ${this.luaCallQueue.length} pending Lua calls: ${reason}`);

    const error = {
      success: false,
      error: {
        code: 'QUEUE_DROPPED',
        message: reason
      }
    };

    // Always settle pending calls, including on shutdown. Skipping this left any
    // awaiting caller hanging forever when the manager stopped.
    this.luaCallQueue.forEach(call => {
      call.resolve(error);
    });

    this.luaCallQueue = [];
  }
  
  /**
   * Add a LuaFunction to the knowledge of the manager
   */
  public addFunction(func: LuaFunction): void {
    this.luaFunctions.set(func.name, func);
  }

  /**
   * Get a registered LuaFunction by name
   */
  public getFunction(name: string): LuaFunction | undefined {
    return this.luaFunctions.get(name);
  }

  /**
   * Connect to event pipe for game events
   */
  public connectEventPipe(): void {
    if (this.suspended) return;
    if (this.shuttingDown || this.eventPipeSocket) return;
    const pipeName = config.bridgeService.eventPipe!.name;
    const pipePath = eventPipePath(pipeName);
    logger.info(`Attempting to connect to event pipe: ${pipePath}`);

    const socket = net.createConnection(pipePath);
    const reader = new FrameReader(eventPipeDelimiter);
    this.eventPipeSocket = socket;
    socket.setEncoding('utf8');

    socket.on('connect', () => {
      if (this.eventPipeSocket !== socket) return;
      this.closeSSE();
      logger.info('Event pipe connection established');
      this.eventPipeConnected = true;
      this.emit('connected');
      this.clearRetryTimeout();
    });

    socket.on('data', (data: string) => {
      if (this.eventPipeSocket !== socket || !this.eventPipeConnected) return;
      for (const message of reader.read(data)) {
        if (this.eventPipeSocket !== socket) break;
        this.receiveEvent(message);
      }
    });

    // Retire the socket before destroying it: end, close and error can all fire.
    const retire = () => {
      if (this.eventPipeSocket !== socket) return;
      const wasConnected = this.eventPipeConnected;
      this.eventPipeSocket = null;
      this.eventPipeConnected = false;
      socket.destroy();
      if (wasConnected) this.emit('disconnected');
      this.connectSSE();
      this.scheduleReconnect();
    };
    socket.on('end', retire);
    socket.on('close', retire);
    socket.on('error', (error: Error) => {
      if (this.eventPipeSocket !== socket) return;
      logger.error('Event pipe connection failed, falling back to SSE', error);
      retire();
    });
  }

  /**
   * Decode and emit one complete event from either feed. A parse or handler failure stays
   * with its own frame, and the log carries sizes and outcomes, never the snapshot or a
   * parser excerpt.
   */
  private receiveEvent(message: string): void {
    if (!message.trim()) return;
    const bytes = Buffer.byteLength(message);
    let label = `event (${bytes} bytes)`;
    let parsed = false;
    try {
      const event = JSON.parse(message) as GameEvent;
      parsed = true;
      label = `event ${event.id ?? 'unknown'} ${event.type} (${bytes} bytes)`;
      // Captures are rare and their receipt is evidence, so they log at info.
      const capture = event.snapshotError?.code ?? (event.snapshot !== undefined ? 'snapshot' : undefined);
      if (capture) logger.info(`Received ${label}, capture: ${capture}`);
      else logger.debug(`Received ${label}`);
      this.handleGameEvent(event);
    } catch (error) {
      // A parser message can quote the frame, so a parse failure logs only its size.
      if (!parsed) logger.error(`Failed to parse ${label}`);
      else logger.error(`Failed to handle ${label}: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`);
    }
  }

  /**
   * Handle game event from either event pipe or SSE
   */
  private handleGameEvent(data: GameEvent): void {
    if (data.type == "dll_status") {
      this.dllStatusRevision++;
      if (this.isDllConnected != data.payload.connected as boolean) {
        this.isDllConnected = data.payload.connected as boolean;
        logger.warn("DLL connected status changed: " + this.isDllConnected);
        // If disconnected, reset functions
        if (!this.dllConnected) this.resetFunctions();
      }
    }
    this.emit('gameEvent', data);
  }

  /**
   * Reset all registered functions (mark as unregistered)
   */
  public resetFunctions(): void {
    if (this.luaFunctions.size == 0) return;
    logger.info('Resetting all registered functions');
    this.luaFunctions.forEach(func => {
      func.resetRegistration();
    });
  }

  /**
   * Connect to SSE stream for game events
   */
  public connectSSE(): void {
    // An owned Bridge has a private event pipe. Never follow its old HTTP port on loss.
    if (process.env.VD_OWNED_SERVICE === '1') return;
    // Don't switch to SSE if we're already connected via event pipe
    if (this.shuttingDown || this.eventPipeConnected) {
      logger.debug('Event pipe is connected, not switching to SSE');
      return;
    }

    // If SSE is already open or mid-connect, leave it alone. This method used to
    // unconditionally tear down and reopen the stream, which (paired with the
    // event-pipe retry loop) reconnected SSE roughly once a second.
    if (this.sseConnection) {
      logger.debug('SSE connection already active, not reconnecting');
      return;
    }

    try {
      logger.info('Connecting to SSE stream');
      const source = new EventSource(`${this.baseUrl}/events`, {
        fetch
      });
      this.sseConnection = source;

      source.onopen = () => {
        if (this.sseConnection !== source) return;
        logger.info('SSE connection established');
        this.emit('connected');
        if (!config.bridgeService.eventPipe?.enabled) this.clearRetryTimeout();
        else this.scheduleReconnect();
      };

      source.onmessage = (event) => {
        if (this.sseConnection !== source) return;
        this.receiveEvent(event.data);
      };

      source.onerror = (error) => {
        if (this.sseConnection !== source) return;
        logger.error('SSE connection error:', error);
        this.emit('disconnected');
        this.closeSSE();
        this.scheduleReconnect();
      };
    } catch (error) {
      logger.error('Failed to create SSE connection:', error);
      this.scheduleReconnect();
    }
  }

  /**
   * Schedule reconnection (tries event pipe first if enabled, then SSE)
   */
  private scheduleReconnect(): void {
    if (this.shuttingDown || this.connectionRetryTimeout) return;
    const delay = 1000; // Start with 1 second delay
    logger.info(`Scheduling reconnection in ${delay}ms`);
    this.connectionRetryTimeout = setTimeout(() => {
      this.connectionRetryTimeout = null;
      if (this.shuttingDown) return;
      // Try event pipe first if enabled
      if (config.bridgeService.eventPipe?.enabled) {
        this.connectEventPipe();
      } else {
        this.connectSSE();
      }
    }, delay);
  }

  /**
   * Clear reconnection timeout
   */
  private clearRetryTimeout(): void {
    if (this.connectionRetryTimeout) {
      clearTimeout(this.connectionRetryTimeout);
      this.connectionRetryTimeout = null;
    }
  }

  /**
   * Disconnect from event streams (both event pipe and SSE)
   */
  public disconnectStreams(): void {
    this.clearRetryTimeout();

    // Disconnect event pipe if connected. Drop listeners first so its 'close'
    // does not try to fall back to SSE while we are intentionally shutting down.
    if (this.eventPipeSocket) {
      const socket = this.eventPipeSocket;
      this.eventPipeSocket = null;
      this.eventPipeConnected = false;
      socket.destroy();
      logger.info('Event pipe connection closed');
    }

    this.closeSSE();
  }

  /** Invalidate SSE callbacks before closing the original source. */
  private closeSSE(): void {
    const source = this.sseConnection;
    this.sseConnection = null;
    if (source) {
      source.close();
      logger.info('SSE connection closed');
    }
  }

  /**
   * Get DLL connection status
   */
  public get dllConnected(): boolean {
    return this.isDllConnected;
  }

  /**
   * Pause the game through Bridge Service
   */
  public async pauseGame(): Promise<boolean> {
    try {
      const data = await this.httpClient.post<{ success: boolean }>('/external/pause', undefined, { fast: true });
      logger.debug('Game pause requested: ' + data.success);
      return data.success === true;
    } catch (error: unknown) {
      logger.error('Failed to pause game:', error);
      return false;
    }
  }

  /**
   * Resume the game through Bridge Service
   */
  public async resumeGame(): Promise<boolean> {
    try {
      const data = await this.httpClient.post<{ success: boolean }>('/external/resume', undefined, { fast: true });
      logger.debug('Game resume requested: ' + data.success);
      return data.success === true;
    } catch (error: unknown) {
      logger.error('Failed to resume game:', error);
      return false;
    }
  }

  /**
   * Register a player for auto-pause when it's their turn
   */
  public async pausePlayer(playerId: number): Promise<boolean> {
    try {
      const data = await this.httpClient.post<{ success: boolean; error?: { code: string; message: string } }>(`/external/pause-player/${playerId}`, undefined, { fast: true });
      if (data.success) {
        logger.info(`Player ${playerId} registered for auto-pause`);
      } else {
        logger.warn(`Failed to register player ${playerId} for auto-pause: ${data.error?.code} ${data.error?.message}`);
      }
      return data.success === true;
    } catch (error: unknown) {
      logger.warn(`Failed to register player ${playerId} for auto-pause:`, error);
      return false;
    }
  }

  /**
   * Set production mode (enables AI turn cooldown in DLL)
   */
  public async setProductionMode(enabled: boolean): Promise<boolean> {
    try {
      const data = await this.httpClient.post<{ success: boolean; error?: { code: string; message: string } }>('/external/production-mode', { enabled }, { fast: true });
      if (data.success) {
        logger.info(`Production mode ${enabled ? 'enabled' : 'disabled'}`);
      } else {
        logger.warn(`Failed to set production mode ${enabled ? 'enabled' : 'disabled'}: ${data.error?.code} ${data.error?.message}`);
      }
      return data.success === true;
    } catch (error: unknown) {
      logger.warn('Failed to set production mode:', error);
      return false;
    }
  }

  /**
   * Unregister a player from auto-pause (resume)
   */
  public async resumePlayer(playerId: number): Promise<boolean> {
    try {
      const data = await this.httpClient.delete<{ success: boolean; error?: { code: string; message: string } }>(`/external/pause-player/${playerId}`, { fast: true });
      if (data.success) {
        logger.info(`Player ${playerId} unregistered from auto-pause`);
      } else {
        logger.error(`Failed to unregister player ${playerId} from auto-pause: ${data.error?.code} ${data.error?.message}`);
      }
      return data.success === true;
    } catch (error: unknown) {
      logger.error(`Failed to unregister player ${playerId} from auto-pause:`, error);
      return false;
    }
  }

  /**
   * Shutdown the manager
   */
  public async shutdown(): Promise<void> {
    logger.info('Shutting down BridgeManager');

    // Stop queue processor
    this.queueProcessorRunning = false;
    this.shuttingDown = true;

    // Drop all pending queue items
    this.dropAllPendingCalls('BridgeManager shutting down');

    this.disconnectStreams();
    this.resetFunctions();
    this.removeAllListeners();
    await this.httpClient.shutdown();
  }
}
