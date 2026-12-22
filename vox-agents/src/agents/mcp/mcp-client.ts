/**
 * @module agents/mcp/mcp-client
 *
 * MCP Client wrapper for Vox Agents.
 * Provides a high-level interface for connecting to the MCP server via stdio or HTTP transport,
 * handling game event notifications, and calling MCP tools with retry logic.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Tool, NotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createLogger } from '../../utils/logger.js';
import { config } from '../config/load.js';
import { loadVersionInfo } from '../config/version.js';
import { Dispatcher, fetch, Pool, RetryAgent } from 'undici';
import { URL } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import { EventEmitter } from 'node:events';

import { ensureServices, serviceEvents, serviceStatus } from '../runtime/services.js';

const logger = createLogger('MCPClient');
const connectTimeoutMs = 3_600_000;
const toolTimeoutMs = 660_000;
const sessionTerminationTimeoutMs = 5_000;
const readinessPollIntervalMs = 200;

/** Control how a tool call handles failures. */
export interface MCPToolCallOptions {
  /** Set to false to dispatch once without waiting for a reconnect. */
  retry?: boolean;
  /** Set to false when the caller handles failures without session recovery. */
  emitToolError?: boolean;
  /** Cancel an in-flight read and any wait for a reconnect. */
  signal?: AbortSignal;
}

/**
 * Schema for Vox Deorum game event notifications
 */
const GameEventNotificationSchema = NotificationSchema.extend({
  method: z.literal("vox-deorum/game-event"),
  params: z.object({
    event: z.string(),
    playerID: z.number(),
    turn: z.number(),
    latestID: z.number(),
    gameID: z.string().optional(),
    data: z.record(z.string(), z.unknown()).optional(),
  }).passthrough()
});

/**
 * Notification data for game state changes
 */
export interface GameStateNotification {
  PlayerID: number;
  Turn: number;
}

/**
 * Full game event notification params emitted by the MCP client.
 * Extends GameStateNotification with event-specific fields from the server.
 */
export interface GameEventNotification extends GameStateNotification {
  event: string;
  playerID: number;
  turn: number;
  latestID: number;
  gameID?: string;
  data?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * MCP Client wrapper with notification support.
 * Manages connection to MCP server and provides event-driven access to game state changes.
 * Implements automatic reconnection and retry logic for resilient communication.
 *
 * @class
 * @extends EventEmitter
 *
 * @example
 * ```typescript
 * import { mcpClient } from './agents/mcp/mcp-client.js';
 *
 * await mcpClient.connect();
 * mcpClient.onNotification((data) => {
 *   console.log(`Turn ${data.Turn} for Player ${data.PlayerID}`);
 * });
 *
 * const tools = await mcpClient.getTools();
 * const result = await mcpClient.callTool('get-players', {});
 * ```
 */
export class MCPClient extends EventEmitter {
  private client!: Client;
  private transport!: StdioClientTransport | StreamableHTTPClientTransport;
  private isConnected: boolean = false;
  private connectPromise: Promise<void> | null = null;
  private disconnectPromise: Promise<void> | null = null;
  private dispatcher?: Dispatcher;
  private connectionPool: Pool | undefined;
  private healthUrl: URL | undefined;

  private connecting?: AbortController;
  private restore = false;

  constructor() {
    super();
    if (!process.env.VD_LAUNCH_MODE) this.initializeClient();
    else {
      serviceEvents.on('lost', () => {
        this.restore ||= this.isConnected || !!this.connectPromise || !!this.disconnectPromise;
        this.emit('connectionLost');
        this.cachedTools = undefined;
        this.connecting?.abort();
        // A surviving MCP still needs DELETE to release the retiring session.
        if (!serviceStatus().mcp) void this.connectionPool?.destroy();
        void this.disconnect().catch(error => logger.warn('Closing retired transport', error));
      });
      serviceEvents.on('ready', () => {
        if (this.restore) void this.restoreConnection();
      });
    }
  }

  /** Replace the SDK session and event stream after an owned service restart. */
  private async restoreConnection() {
    await this.connectPromise?.catch(() => {});
    try {
      await this.connect();
      this.restore = false;
      this.emit('reconnected');
    } catch (error) {
      logger.error('Could not restore MCP session', error);
    }
  }

  /**
   * Initialize client based on config.
   * Creates transport (stdio or HTTP) and sets up the MCP client with capabilities.
   *
   * @private
   */
  private initializeClient(endpoint?: string) {
    this.healthUrl = undefined;
    this.client = new Client(
      {
        name: config.agent.name,
        version: loadVersionInfo()?.version ?? "unknown"
      },
      {
        capabilities: {
          elicitation: {}
        }
      }
    );

    const transportConfig = endpoint
      ? { ...config.mcpServer.transport, type: 'http', endpoint }
      : config.mcpServer.transport;
    if (transportConfig.type === 'stdio') {
      if (!transportConfig.command) {
        throw new Error('Command is required for stdio transport');
      }
      this.transport = new StdioClientTransport({
        command: transportConfig.command,
        args: transportConfig.args || []
      });
      logger.info('Created stdio transport', { 
        command: transportConfig.command, 
        args: transportConfig.args 
      });
    } else if (transportConfig.type === 'http') {
      if (this.connectionPool) this.connectionPool.close();
      this.connectionPool = new Pool(new URL(transportConfig.endpoint!).origin, {
        connections: 50,
        // Allow the DLL's ten-minute message timeout plus time for the MCP response.
        bodyTimeout: toolTimeoutMs,
        headersTimeout: toolTimeoutMs,
      });
      this.dispatcher = new RetryAgent(
        this.connectionPool,
        {
          // Retry configuration for connection failures
          maxRetries: 1000000,          // More retries for initial connection
          minTimeout: 200,        // Start with 0.2 second delay
          maxTimeout: 2000,       // Cap at 2 seconds
          timeoutFactor: 2,       // Exponential backoff factor
          retryAfter: true,        // Respect Retry-After headers
          // Include connection errors and server unavailable statuses
          errorCodes: [
            'ECONNRESET',
            'ECONNREFUSED',
            'ENOTFOUND',
            'ENETDOWN',
            'ENETUNREACH',
            'EHOSTDOWN',
            'EHOSTUNREACH',
            'EPIPE',
            'ETIMEDOUT'
          ],
          statusCodes: [500, 502, 503, 504, 429],  // Standard retry status codes
          methods: ['GET', 'HEAD', 'OPTIONS']
        }
      );
      // Global pooling for HTTP requests
      const mcpUrl = new URL(transportConfig.endpoint!);
      this.healthUrl = new URL('/health', mcpUrl);
      const { generation, mcpGeneration } = serviceStatus();
      const pool = this.connectionPool;
      const reader = this.dispatcher;
      this.transport = new StreamableHTTPClientTransport(mcpUrl, {
        fetch: (url, init) => {
          const method = (init?.method ?? 'GET').toUpperCase();
          const live = serviceStatus();
          if (mcpGeneration !== live.mcpGeneration || (method !== 'DELETE' && generation !== live.generation)) {
            throw new Error('Retired MCP transport');
          }
          const dispatcher = method === 'POST' || method === 'DELETE' ? pool : reader;
          // A retiring session must not wait for server readiness or the long tool timeout.
          const signal = method === 'DELETE'
            ? AbortSignal.any([AbortSignal.timeout(sessionTerminationTimeoutMs), ...(init?.signal ? [init.signal] : [])])
            : init?.signal;
          const response = fetch(url, { ...init, dispatcher, signal } as Parameters<typeof fetch>[1]);
          // The SDK uses the shared Fetch API; the browser build's DOM headers additionally type their iterators as disposable.
          return response as unknown as ReturnType<typeof globalThis.fetch>;
        },
        // SDK default maxRetries is 2, which is far too aggressive given Civ V
        // sessions routinely run for hours. We let the transport reconnect
        // effectively forever with a constant 1s delay (growFactor 1 disables
        // exponential backoff). The application-level onerror handler below
        // covers the case where the SDK still ends up surfacing an error.
        reconnectionOptions: {
          maxRetries: 1_000_000,
          initialReconnectionDelay: 1000,
          maxReconnectionDelay: 1000,
          reconnectionDelayGrowFactor: 1,
        },
      });
      logger.info('Created HTTP transport', { url: mcpUrl.toString() });
    } else {
      throw new Error(`Unsupported transport type: ${transportConfig.type}`);
    }
    
    // Set up error handlers for transports
    this.setupErrorHandlers();

    // Set up notification handlers
    this.setupNotificationHandlers();
  }

  /**
   * Set up error handlers for transport layer.
   * Handles server restart scenarios by reconnecting automatically.
   *
   * @private
   */
  private setupErrorHandlers(): void {
    const transport = this.transport;
    transport.onerror = async (error: Error) => {
      // The `isConnected` guard prevents recursive reconnects: `disconnect()`
      // re-initializes the transport, which would re-attach onerror, and any
      // error during that path could otherwise feedback-loop. It also avoids
      // racing with an in-flight reconnect that hasn't flipped the flag yet.
      if (!this.isConnected || this.transport !== transport) return;
      const msg = error.message ?? String(error);
      logger.warn(`MCP transport error, reconnecting: ${msg}`);
      if (process.env.VD_LAUNCH_MODE) this.restore = true;
      // Listeners cancel work bound to the old connection before any call can reach a new one.
      this.emit('connectionLost');
      try {
        await this.disconnect();
        await this.connect();
        this.restore = false;
        this.emit('reconnected');
      } catch (err) {
        // Swallow — rethrowing makes this an unhandledRejection, which is
        // exactly what we're trying to escape. callTool's retry loop will
        // wait on `isConnected` and trigger another attempt when needed.
        logger.error('MCP reconnect failed:', err);
      }
    };
  }

  /**
   * Set up handlers for server-side notifications.
   * Listens for vox-deorum/game-event notifications and emits them as events.
   *
   * @private
   */
  private setupNotificationHandlers(): void {
    // Handle vox-deorum/game-event notifications from the server
    const generation = serviceStatus().generation;
    const source = this.client;
    this.client.setNotificationHandler(GameEventNotificationSchema, async (notification) => {
      if (this.client !== source || generation !== serviceStatus().generation) return;
      if (notification.method != "vox-deorum/game-event") return;
      logger.debug('Received game event notification', notification);

      const params = notification.params;
      const { event, playerID, turn } = params;
      const data = params.data;
      const gameID = params.gameID ?? (typeof data?.gameID === 'string' ? data.gameID : undefined);

      // Trigger the appropriate handler based on event type
      if (event && playerID !== undefined && turn !== undefined) {
        this.emit('notification', {
          ...params,
          gameID,
          PlayerID: playerID,  // Keep backward compatibility with capitalized field name
          Turn: turn
        });
      }
    });
  }

  /**
   * Connect to the MCP server.
   * Uses configured transport (stdio or HTTP) with retry logic.
   *
   * @throws Error if connection fails after retries
   */
  async connect(): Promise<void> {
    while (this.disconnectPromise) await this.disconnectPromise;
    if (this.isConnected) return;
    if (this.connectPromise) return this.connectPromise;
    this.connectPromise = this._doConnect();
    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  /**
   * Internal connection logic, called by connect() with deduplication.
   */
  private async _doConnect(): Promise<void> {
    const endpoint = await ensureServices();
    if (endpoint) this.initializeClient(endpoint);
    const abortController = this.connecting = new AbortController();
    const timeout = globalThis.setTimeout(() => abortController.abort(), connectTimeoutMs);

    try {
      logger.info('Connecting to MCP server...');
      const deadline = Date.now() + connectTimeoutMs;

      if (this.healthUrl && this.connectionPool) {
        await this.waitForHttpReadiness(deadline, abortController.signal);
      }

      const remainingTimeout = deadline - Date.now();
      if (remainingTimeout <= 0) {
        throw this.createConnectTimeoutError();
      }

      await this.client.connect(this.transport, {
        timeout: remainingTimeout
      });
      abortController.signal.throwIfAborted();
      this.isConnected = true;
      logger.info('Successfully connected to MCP server');
    } catch (error) {
      if (abortController.signal.aborted) {
        throw this.createConnectTimeoutError();
      }
      logger.error('Failed to connect to MCP server:', error);
      throw error;
    } finally {
      this.connecting = undefined;
      globalThis.clearTimeout(timeout);
    }
  }

  /**
   * Wait until the HTTP MCP server reports that initialization is complete.
   */
  private async waitForHttpReadiness(deadline: number, signal: AbortSignal): Promise<void> {
    const healthUrl = this.healthUrl;
    const connectionPool = this.connectionPool;
    if (!healthUrl || !connectionPool) return;

    while (!signal.aborted) {
      if (Date.now() >= deadline) {
        throw this.createConnectTimeoutError();
      }

      try {
        const response = await fetch(healthUrl, {
          dispatcher: connectionPool,
          signal,
        });

        if (response.ok) {
          const health = await response.json() as { status?: unknown };
          if (health.status === 'healthy') {
            return;
          }
        } else {
          await response.body?.cancel();
        }
      } catch (error) {
        if (signal.aborted) {
          throw this.createConnectTimeoutError();
        }
      }

      const remainingDelay = deadline - Date.now();
      if (remainingDelay <= 0) {
        throw this.createConnectTimeoutError();
      }

      try {
        await setTimeout(Math.min(readinessPollIntervalMs, remainingDelay), undefined, { signal });
      } catch (error) {
        if (signal.aborted) {
          throw this.createConnectTimeoutError();
        }
        throw error;
      }
    }

    throw this.createConnectTimeoutError();
  }

  /**
   * Create the shared timeout error used for HTTP readiness and MCP connection attempts.
   */
  private createConnectTimeoutError(): Error {
    return new Error(`MCP connection timed out after ${connectTimeoutMs}ms`);
  }
  /**
   * Disconnect from the MCP server.
   * Closes the connection and reinitializes the client for future connections.
   *
   * @throws Error if disconnection fails
   */
  async disconnect(): Promise<void> {
    if (this.disconnectPromise) return this.disconnectPromise;
    if (!this.isConnected) return;
    this.isConnected = false;
    this.disconnectPromise = this.closeClient();
    try {
      await this.disconnectPromise;
    } finally {
      this.disconnectPromise = null;
    }
  }

  /** Close the old connection and prepare a new client before reconnecting. */
  private async closeClient(): Promise<void> {
    try {
      logger.info('Disconnecting from MCP server...');
      try {
        if (this.transport instanceof StreamableHTTPClientTransport && this.transport.sessionId) {
          try {
            // Closing the SDK client only aborts local streams. DELETE releases the server session.
            await this.transport.terminateSession();
          } catch (error) {
            logger.warn('Could not terminate MCP HTTP session:', error);
          }
        }
        await this.client.close();
      } finally {
        if (!process.env.VD_LAUNCH_MODE) this.initializeClient();
      }
      logger.info('Disconnected from MCP server');
    } catch (error) {
      logger.error('Error disconnecting from MCP server:', error);
      throw error;
    }
  }
  /**
   * Check if client is connected to the MCP server.
   *
   * @returns True if connected, false otherwise
   */
  get connected(): boolean {
    return this.isConnected;
  }

  /**
   * Register a handler for server-side notification (PlayerID/Turn notifications).
   * Handler will be called whenever a game event notification is received.
   *
   * @param handler - Callback function to handle game state notifications
   * @returns A function that removes this handler
   */
  onNotification(handler: (data: GameEventNotification) => void): () => void {
    this.on('notification', handler);
    logger.info('Registered game state update handler');
    return () => this.off('notification', handler);
  }

  /**
   * Register handlers for a transport failure and for the reconnect that follows it.
   *
   * @returns A function that removes both handlers
   */
  onConnectionChange(handlers: { lost: () => void; reconnected: () => void }): () => void {
    this.on('connectionLost', handlers.lost);
    this.on('reconnected', handlers.reconnected);
    return () => {
      this.off('connectionLost', handlers.lost);
      this.off('reconnected', handlers.reconnected);
    };
  }

  /**
   * Register a handler for tool errors.
   * Handler will be called when tool execution fails.
   *
   * @param handler - Callback function to handle tool errors
   * @returns A function that removes this handler
   */
  onToolError(handler: (error: { toolName: string, error: unknown }) => void): () => void {
    this.on('toolError', handler);
    logger.info('Registered tool error handler');
    return () => this.off('toolError', handler);
  }

  /**
   * Call a tool on the MCP server.
   * Retries transient failures up to three times unless the caller disables retries.
   *
   * @param name - Tool name to execute
   * @param args - Arguments to pass to the tool
   * @param options - Optional retry and error notification policy
   * @returns Tool execution result
   * @throws Error if the tool call fails after retries or if arguments are invalid
   */
  async callTool(name: string, args: Record<string, unknown> = {}, options: MCPToolCallOptions = {}): Promise<unknown> {
    options.signal?.throwIfAborted();
    if (!this.isConnected) {
      throw new Error('Not connected to MCP server');
    }

    const client = this.client;
    const generation = serviceStatus().generation;
    for (let I = 0; I <= 3; I++) {
      try {
        // Leave time for the bridge to report a ten-minute DLL timeout.
        const result = await this.client.callTool({ name, arguments: args }, undefined, {
          timeout: toolTimeoutMs,
          resetTimeoutOnProgress: true,
          signal: options.signal,
        });
        if (generation !== serviceStatus().generation || client !== this.client) throw new Error('Retired MCP result');
        return result;
      } catch (error) {
        // The SDK can reject on socket loss before the owner's child exit callback.
        // Never replay a retired request or count a dead transport as a hung game.
        const cause = error instanceof Error ? error.cause as NodeJS.ErrnoException | undefined : undefined;
        if (process.env.VD_LAUNCH_MODE && (!this.isConnected || this.restore ||
            generation !== serviceStatus().generation || client !== this.client ||
            ['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET'].includes(cause?.code ?? ''))) throw error;
        options.signal?.throwIfAborted();
        if (error instanceof Error && error.message?.indexOf("Invalid arguments") !== -1) {
          throw error;
        } else if (options.retry === false || I === 3) {
          if (options.emitToolError !== false) this.emit('toolError', { toolName: name, error });
          throw error;
        } else logger.error(`Failed to call tool ${name}. Retrying ${I}...`, error);
        // Wait until reconnected
        while (!this.isConnected) {
          await setTimeout(100, undefined, { signal: options.signal });
        }
      }
    }
    // Unreachable — loop always returns or throws
    throw new Error(`Failed to call tool ${name} after retries`);
  }

  private cachedTools?: Tool[] = undefined;
  /**
   * List available tools from the MCP server.
   * Results are cached after the first call for performance.
   *
   * @returns Array of available MCP tools
   */
  async getTools(): Promise<Tool[]> {
    // Get all tools
    if (!this.cachedTools)
      this.cachedTools = (await this.client.listTools()).tools;
    return this.cachedTools;
  }
}

/**
 * Singleton MCP client instance.
 * This is the primary interface for interacting with the MCP server.
 *
 * @example
 * ```typescript
 * import { mcpClient } from './agents/mcp/mcp-client.js';
 * await mcpClient.connect();
 * ```
 */
export const mcpClient = new MCPClient();
